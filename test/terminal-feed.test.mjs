import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import test from 'node:test';
import { createWorkbench } from '../src/workbench.mjs';
import { sessionLog } from '../src/terminal-backends.mjs';
import { createTerminalFeed } from '../public/terminal-feed.mjs';
import { removeTemp } from './remove-temp.mjs';

function makeFakeTerminalFactory() {
  const created = [];
  let nextPid = 55000;
  const startTerminal = async ({ cwd, log, terminalName, agentId }) => {
    const shellPid = nextPid++;
    const session = {
      transport: 'herdr',
      format: 'ansi',
      active: true,
      shellPid,
      identity: Promise.resolve(null),
      log,
      name: terminalName || `fake-${created.length + 1}`,
      adopted: false,
      labels: agentId ? { jk_agent: agentId } : {},
      input(bytes) { log.append(String(bytes)); },
      resize() {},
      async stop() { session.active = false; log.notify(); },
    };
    created.push({ cwd, agentId, shellPid, session, log });
    return session;
  };
  return { created, startTerminal };
}

async function fixture(t) {
  const temp = resolve(tmpdir());
  const directory = await mkdtemp(join(temp, 'jackalope-terminal-feed-'));
  const root = join(directory, 'workspace');
  const stateDirectory = join(root, '.jackalope');
  await mkdir(root);
  const { created, startTerminal } = makeFakeTerminalFactory();
  const workbench = createWorkbench({ root, stateDirectory, startTerminal });
  t.after(async () => {
    await workbench.close();
    if (dirname(directory) === temp && /^jackalope-terminal-feed-[a-z0-9]+$/i.test(basename(directory))) {
      await removeTemp(directory);
    }
  });
  return { root, created, run: workbench.handle };
}

test('sessionLog subscribe notifies on append and removes listeners on unsubscribe', () => {
  const log = sessionLog(false);
  assert.equal(log.listenerCount, 0);
  let calls = 0;
  const unsub = log.subscribe(() => { calls += 1; });
  assert.equal(log.listenerCount, 1);
  log.append('');
  assert.equal(calls, 0);
  log.append('hello');
  assert.equal(calls, 1);
  unsub();
  assert.equal(log.listenerCount, 0);
  log.append('world');
  assert.equal(calls, 1);
});

test('tool.terminalWait resolves < 100 ms after output, coalesces bursts, and leaves no listeners', async (t) => {
  const { created, run } = await fixture(t);
  const t1 = await run('tool.terminalStart');
  const t2 = await run('tool.terminalStart');
  const log1 = created[0].log;
  const log2 = created[1].log;

  const initial1 = await run('tool.terminalRead', { id: t1.id });
  const initial2 = await run('tool.terminalRead', { id: t2.id });

  const waitPromise = run('tool.terminalWait', {
    reads: [
      { id: t1.id, offset: initial1.nextOffset },
      { id: t2.id, offset: initial2.nextOffset },
    ],
    waitMs: 500,
  });

  // Listeners attached while waiting
  assert.equal(log1.listenerCount, 1);
  assert.equal(log2.listenerCount, 1);

  await delay(15);
  const appendAt = performance.now();
  log1.append('chunk-a ');
  setTimeout(() => log1.append('chunk-b'), 2);

  const res = await waitPromise;
  const elapsed = performance.now() - appendAt;
  assert.ok(elapsed < 100, `expected wait to resolve in < 100 ms after output, took ${elapsed.toFixed(1)} ms`);

  assert.equal(log1.listenerCount, 0, 'no listeners left on log1');
  assert.equal(log2.listenerCount, 0, 'no listeners left on log2');

  assert.equal(res.results.length, 2);
  const r1 = res.results.find((r) => r.id === t1.id);
  const r2 = res.results.find((r) => r.id === t2.id);
  assert.equal(r1.output, 'chunk-a chunk-b');
  assert.equal(r1.active, true);
  assert.equal(r1.format, 'ansi');
  assert.equal(typeof r1.nextOffset, 'number');
  assert.equal(typeof r1.truncated, 'boolean');
  assert.equal(typeof r1.state, 'string');
  assert.equal(typeof r1.lastOutputAt, 'number');
  assert.equal(typeof r1.settingsStale, 'boolean');
  assert.ok('conversation' in r1);
  assert.ok('resume' in r1);
  assert.equal(r2.output, '');
});

test('tool.terminalWait wakes quickly when a session stops during wait', async (t) => {
  const { created, run } = await fixture(t);
  const t1 = await run('tool.terminalStart');
  const log1 = created[0].log;
  const snap = await run('tool.terminalRead', { id: t1.id });

  const waitPromise = run('tool.terminalWait', {
    reads: [{ id: t1.id, offset: snap.nextOffset }],
    waitMs: 500,
  });

  await delay(15);
  const stopAt = performance.now();
  created[0].session.active = false;
  log1.notify();

  const res = await waitPromise;
  const elapsed = performance.now() - stopAt;
  assert.ok(elapsed < 100, `expected stop wakeup < 100 ms, took ${elapsed.toFixed(1)} ms`);
  assert.equal(res.results[0].active, false);
  assert.equal(log1.listenerCount, 0);
});

test('tool.terminalWait times out with empty output after waitMs (capped at 500) and cleans up listeners', async (t) => {
  const { created, run } = await fixture(t);
  const t1 = await run('tool.terminalStart');
  const log1 = created[0].log;
  const snap = await run('tool.terminalRead', { id: t1.id });

  const startAt = performance.now();
  const res = await run('tool.terminalWait', {
    reads: [{ id: t1.id, offset: snap.nextOffset }],
    waitMs: 60,
  });
  const elapsed = performance.now() - startAt;
  assert.ok(elapsed >= 45, `expected wait >= 45 ms, got ${elapsed.toFixed(1)} ms`);
  assert.equal(res.results.length, 1);
  assert.equal(res.results[0].id, t1.id);
  assert.equal(res.results[0].output, '');
  assert.equal(res.results[0].nextOffset, snap.nextOffset);
  assert.equal(log1.listenerCount, 0);

  // Verify cap at 500 ms when caller passes a larger waitMs
  const capStart = performance.now();
  await run('tool.terminalWait', {
    reads: [{ id: t1.id, offset: snap.nextOffset }],
    waitMs: 5000,
  });
  const capElapsed = performance.now() - capStart;
  assert.ok(capElapsed < 900, `expected waitMs to be capped at 500 ms, took ${capElapsed.toFixed(1)} ms`);
  assert.equal(log1.listenerCount, 0);
});

test('tool.terminalWait returns per-item error for unknown id beside a good one without failing the rest', async (t) => {
  const { created, run } = await fixture(t);
  const good = await run('tool.terminalStart');
  const goodLog = created[0].log;
  const snap = await run('tool.terminalRead', { id: good.id });

  const waitPromise = run('tool.terminalWait', {
    reads: [
      { id: '00000000-0000-4000-8000-000000000000', offset: 0 },
      { id: good.id, offset: snap.nextOffset },
    ],
    waitMs: 500,
  });

  await delay(10);
  goodLog.append('still-works');

  const res = await waitPromise;
  assert.equal(res.results.length, 2);
  assert.equal(res.results[0].id, '00000000-0000-4000-8000-000000000000');
  assert.equal(typeof res.results[0].error, 'string');
  assert.equal(res.results[1].id, good.id);
  assert.equal(res.results[1].output, 'still-works');
  assert.equal(res.results[1].error, undefined);
  assert.equal(goodLog.listenerCount, 0);
});

test('client feed keeps one request outstanding with 3 panes, restarts on add/remove/reset, and drops stale results', async () => {
  const inFlight = [];
  let maxConcurrent = 0;

  const fetchFn = (_url, options = {}) => {
    const body = JSON.parse(options.body);
    assert.equal(body.action, 'tool.terminalWait');
    return new Promise((resolveFetch, rejectFetch) => {
      const req = {
        reads: body.reads,
        signal: options.signal,
        settled: false,
        resolve(results) {
          if (req.settled) return;
          req.settled = true;
          inFlight.splice(inFlight.indexOf(req), 1);
          resolveFetch({
            ok: true,
            status: 200,
            async json() { return { result: { results } }; },
          });
        },
        reject(err) {
          if (req.settled) return;
          req.settled = true;
          inFlight.splice(inFlight.indexOf(req), 1);
          rejectFetch(err);
        },
      };
      inFlight.push(req);
      if (inFlight.length > maxConcurrent) maxConcurrent = inFlight.length;
      options.signal?.addEventListener('abort', () => {
        const abortErr = new Error('The operation was aborted.');
        abortErr.name = 'AbortError';
        req.reject(abortErr);
      }, { once: true });
    });
  };

  const feed = createTerminalFeed({ fetchFn, waitMs: 500 });
  const received = { p1: [], p2: [], p3: [], p4: [] };
  const p1 = {}, p2 = {}, p3 = {}, p4 = {};

  feed.register(p1, { id: 's1', offset: 0, onResult: (r) => received.p1.push(r) });
  feed.register(p2, { id: 's2', offset: 5, onResult: (r) => received.p2.push(r) });
  feed.register(p3, { id: 's3', offset: 10, onResult: (r) => received.p3.push(r) });

  await delay(10);
  assert.equal(inFlight.length, 1, 'exactly one request outstanding for 3 panes');
  assert.equal(maxConcurrent, 1, 'never exceeded 1 concurrent request');
  assert.deepEqual(inFlight[0].reads, [
    { id: 's1', offset: 0 },
    { id: 's2', offset: 5 },
    { id: 's3', offset: 10 },
  ]);

  // Adding a 4th pane aborts the in-flight request and starts a new one with all 4
  const prevReq = inFlight[0];
  feed.register(p4, { id: 's4', offset: 0, onResult: (r) => received.p4.push(r) });
  assert.equal(prevReq.signal.aborted, true, 'previous request was aborted when pane added');

  await delay(10);
  assert.equal(inFlight.length, 1);
  assert.equal(maxConcurrent, 1);
  assert.equal(inFlight[0].reads.length, 4);

  // Removing a pane aborts and restarts with remaining 3
  const beforeRemove = inFlight[0];
  feed.unregister(p4);
  assert.equal(beforeRemove.signal.aborted, true, 'previous request aborted when pane removed');
  await delay(10);
  assert.equal(inFlight.length, 1);
  assert.equal(inFlight[0].reads.length, 3);

  // Resetting offset on an existing pane aborts and restarts with new offset
  const beforeReset = inFlight[0];
  feed.register(p3, { id: 's3', offset: 0, onResult: (r) => received.p3.push(r) });
  assert.equal(beforeReset.signal.aborted, true, 'previous request aborted when pane offset reset');
  await delay(10);
  assert.equal(inFlight.length, 1);
  assert.deepEqual(inFlight[0].reads, [
    { id: 's1', offset: 0 },
    { id: 's2', offset: 5 },
    { id: 's3', offset: 0 },
  ]);

  // Simulate p2 being disposed and p3 restarting on a new session id BEFORE the response arrives
  // We capture a custom pending resolver that doesn't abort-reject immediately so we can test late resolution
  let manualResolve;
  const lateFetch = (_url, options = {}) => {
    const body = JSON.parse(options.body);
    return new Promise((res) => {
      manualResolve = (results) => res({
        ok: true,
        status: 200,
        async json() { return { result: { results } }; },
      });
      // Ignore abort on the first manual call to simulate response racing with unregister/re-register
      void body;
      void options;
    });
  };

  const raceFeed = createTerminalFeed({ fetchFn: lateFetch, waitMs: 500 });
  const raceGot = { a: [], bOld: [], bNew: [], cDisposed: [] };
  const tokA = {}, tokB = {}, tokC = {};
  raceFeed.register(tokA, { id: 'sa', offset: 0, onResult: (r) => raceGot.a.push(r) });
  raceFeed.register(tokB, { id: 'sb-old', offset: 0, onResult: (r) => raceGot.bOld.push(r) });
  raceFeed.register(tokC, { id: 'sc', offset: 0, onResult: (r) => raceGot.cDisposed.push(r) });

  await delay(5);
  const resolveFirst = manualResolve;
  // Dispose C and restart B onto sb-new while the first request is about to resolve
  raceFeed.unregister(tokC);
  raceFeed.register(tokB, { id: 'sb-new', offset: 0, onResult: (r) => raceGot.bNew.push(r) });

  // First response lands late with results for sa, sb-old, and sc
  resolveFirst([
    { id: 'sa', output: 'ok-a', nextOffset: 4, active: true },
    { id: 'sb-old', output: 'stale-b', nextOffset: 7, active: true },
    { id: 'sc', output: 'stale-c', nextOffset: 7, active: true },
  ]);
  await delay(10);

  assert.equal(raceGot.a.length, 1, 'unchanged pane A still accepts result');
  assert.equal(raceGot.bOld.length, 0, 'restarted pane B dropped stale result for old session');
  assert.equal(raceGot.bNew.length, 0, 'restarted pane B did not receive old session result');
  assert.equal(raceGot.cDisposed.length, 0, 'disposed pane C dropped stale result');

  // Clean up feeds
  feed.unregister(p1);
  feed.unregister(p2);
  feed.unregister(p3);
  feed.unregister(p4);
  raceFeed.unregister(tokA);
  raceFeed.unregister(tokB);
  assert.equal(inFlight.length, 0);
});

test('client feed keeps polling all panes after one throws', { timeout: 2000 }, async (t) => {
  const errors = t.mock.method(console, 'error', () => {});
  const bad = {}, good = {};
  const seen = [];
  const done = Promise.withResolvers();
  const feed = createTerminalFeed({ post: async (_, { reads }, { signal }) => {
    await delay(1);
    signal.throwIfAborted();
    return { results: reads.map(({ id, offset }) => ({ id, nextOffset: offset + 1 })) };
  } });
  t.after(() => { feed.unregister(bad); feed.unregister(good); });
  feed.register(bad, { id: 'bad', onResult: r => {
    if (r.nextOffset === 1) throw new Error('preview failed');
    seen.push('recovered');
  } });
  feed.register(good, { id: 'good', onResult: r => {
    seen.push(r.nextOffset);
    if (r.nextOffset === 2) done.resolve();
  } });
  await done.promise;
  assert.deepEqual(seen, [1, 'recovered', 2]);
  assert.equal(errors.mock.callCount(), 1);
});

test('client feed backs off on error (no tight loop) and recovers when server succeeds', async () => {
  const callTimes = [];
  const contacts = [];
  let shouldFail = true;

  const fetchFn = async () => {
    callTimes.push(performance.now());
    if (shouldFail) {
      const err = new TypeError('Failed to fetch');
      throw err;
    }
    await delay(30);
    return {
      ok: true,
      status: 200,
      async json() {
        return { result: { results: [{ id: 's1', output: 'recovered', nextOffset: 9, active: true }] } };
      },
    };
  };

  const feed = createTerminalFeed({ fetchFn, waitMs: 500, minBackoffMs: 60, maxBackoffMs: 240 });
  const tok = {};
  const outputs = [];
  feed.register(tok, {
    id: 's1',
    offset: 0,
    onResult: (r) => outputs.push(r.output),
    onContact: (ok) => contacts.push(ok),
  });

  // Let it fail for ~220 ms: with 60 ms -> 120 ms backoff, it must make at most 4 attempts (not dozens/hundreds)
  await delay(210);
  const failCalls = callTimes.length;
  assert.ok(failCalls >= 2 && failCalls <= 4, `expected bounded backoff retries (2..4), got ${failCalls}`);
  assert.ok(contacts.every((c) => c === false));

  shouldFail = false;
  await delay(350);
  feed.unregister(tok);

  assert.ok(outputs.includes('recovered'), 'feed recovered once server responded');
  assert.ok(contacts.includes(true), 'contact restored after recovery');
});
