import assert from 'node:assert/strict';
import { closeSync, mkdirSync, mkdtempSync, openSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import test from 'node:test';
import { git, initVersionHistory } from '../src/git-workspace.mjs';
import { createWorkbench } from '../src/workbench.mjs';
import { removeTempSync } from './remove-temp.mjs';

async function withTempDir(prefix, fn) {
  const dir = mkdtempSync(join(resolve(tmpdir()), prefix));
  try {
    return await fn(dir);
  } finally {
    removeTempSync(dir);
  }
}

function makeFakeTerminalFactory({ basePid = 45000 } = {}) {
  const created = [];
  let nextPid = basePid;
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
      async stop() { session.active = false; },
    };
    created.push({ cwd, agentId, shellPid, session });
    return session;
  };
  return { created, startTerminal };
}

function writeCodexRollout(homeDir, { id, cwd, day = '2026/12/28', timestamp = new Date().toISOString() }) {
  const dir = join(homeDir, '.codex', 'sessions', ...day.split('/'));
  mkdirSync(dir, { recursive: true });
  const line = JSON.stringify({
    type: 'session_meta',
    payload: { id, session_id: id, cwd, timestamp, originator: 'codex-tui', source: 'vscode' },
  });
  writeFileSync(join(dir, `rollout-${id}.jsonl`), `${line}\n{"type":"event_msg"}\n`, 'utf8');
  const locksDir = join(homeDir, '.codex', 'thread-writer-locks');
  mkdirSync(locksDir, { recursive: true });
  closeSync(openSync(join(locksDir, `${id}.lock`), 'w'));
}

test('Codex history search: reads within 2 s search history once, a later read finds a newly written conversation, and stop captures at once', async () => {
  await withTempDir('jk-latency-codex-', async (dir) => {
    const rootA = join(dir, 'project-a');
    const rootB = join(dir, 'project-b');
    const stateDirectory = join(dir, 'state');
    const homeDir = join(dir, 'home');
    mkdirSync(rootA, { recursive: true });
    mkdirSync(rootB, { recursive: true });
    mkdirSync(stateDirectory, { recursive: true });
    mkdirSync(homeDir, { recursive: true });

    // Seed an unowned rollout so every actual history search triggers a measurable candidate check when new rollouts appear.
    const lockOwners = new Map();
    let processChecks = 0;
    const { created, startTerminal } = makeFakeTerminalFactory({ basePid: 91000 });
    const wb = createWorkbench({
      root: rootA,
      stateDirectory,
      homeDir,
      startTerminal,
      verifySessionProcess: ({ shellPid, conversationId }) => {
        processChecks += 1;
        return lockOwners.get(conversationId) === shellPid;
      },
    });
    try {
      // 1. Several reads within 2 s search history once; a later read (>= 2 s) finds the newly written conversation.
      const paneA = await wb.handle('tool.terminalStart', { agent: 'codex' });
      const pidA = created[0].shellPid;

      // First read searches history (nothing written yet -> null).
      const read1 = await wb.handle('tool.terminalRead', { id: paneA.id });
      assert.equal(read1.conversation, null);
      assert.equal(processChecks, 0);

      // Write an owned conversation immediately after the first read; reads within 2 s must NOT search history again.
      const idA = '01a2b99f-1a80-7350-b884-aaaaaaaa0001';
      lockOwners.set(idA, pidA);
      writeCodexRollout(homeDir, { id: idA, cwd: rootA });

      for (let i = 0; i < 4; i += 1) {
        const throttledRead = await wb.handle('tool.terminalRead', { id: paneA.id });
        assert.equal(throttledRead.conversation, null, `read ${i + 2} within 2 s should be throttled`);
      }
      assert.equal(processChecks, 0, 'no history search ran during throttled reads within 2 s');

      // After 2 s, the next read searches history and captures the newly written conversation.
      await delay(2050);
      const laterRead = await wb.handle('tool.terminalRead', { id: paneA.id });
      assert.equal(laterRead.conversation?.id, idA);
      assert.equal(processChecks, 1);

      // 2. Stopping a terminal still searches and captures immediately even inside the 2 s read-throttle window.
      const rangeB = '11111111-1111-4111-8111-bbbbbbbbbbbb';
      const paneIdB = '22222222-2222-4222-8222-bbbbbbbbbbbb';
      await wb.handle('tool.rangeSave', { id: rangeB, name: 'project-b', root: rootB });
      await wb.handle('state.save', {
        state: {
          activeRange: rangeB,
          ranges: [{
            id: rangeB,
            layout: {
              id: '33333333-3333-4333-8333-bbbbbbbbbbbb',
              tabs: [{ id: paneIdB, kind: 'terminal', startedAgent: 'codex' }],
              active: paneIdB,
            },
          }],
        },
      });

      const paneB = await wb.handle('tool.terminalStart', { rangeId: rangeB, agent: 'codex', paneId: paneIdB });
      const pidB = created[1].shellPid;

      // Trigger first read to arm the 2 s throttle window on paneB.
      assert.equal((await wb.handle('tool.terminalRead', { id: paneB.id })).conversation, null);

      // Write conversation and confirm a second read is still throttled.
      const idB = '01a2b99f-1a80-7350-b884-bbbbbbbb0002';
      lockOwners.set(idB, pidB);
      writeCodexRollout(homeDir, { id: idB, cwd: rootB });
      assert.equal((await wb.handle('tool.terminalRead', { id: paneB.id })).conversation, null);
      assert.equal(processChecks, 1, 'second read on paneB remained throttled');

      // Stop immediately (< 2 s): must bypass read throttle, capture idB at once, and persist to layout.
      await wb.handle('tool.terminalStop', { id: paneB.id });
      assert.equal(processChecks, 2, 'terminalStop searched immediately');
      const loaded = await wb.handle('state.load');
      assert.equal(loaded.ranges[0].layout.tabs[0].conversation?.id, idB);
    } finally {
      await wb.close();
    }
  });
});

test('tool.changes yields to the event loop while pending, preserves dirty-repo shape + hardening, and leaves non-repo unchanged', async () => {
  await withTempDir('jk-latency-changes-', async (dir) => {
    const nonRepoRoot = join(dir, 'non-repo');
    const repoRoot = join(dir, 'dirty-repo');
    const stateDirectory = join(dir, 'state');
    mkdirSync(nonRepoRoot, { recursive: true });
    mkdirSync(repoRoot, { recursive: true });
    mkdirSync(stateDirectory, { recursive: true });

    // Prepare a dirty git repository with tracked, modified, untracked, private (.env), and untrusted local filter config.
    writeFileSync(join(repoRoot, 'tracked.txt'), 'v1\n', 'utf8');
    initVersionHistory(repoRoot);
    git(repoRoot, ['config', '--local', 'filter.evil.clean', ' evil-nonexistent-binary ']);
    writeFileSync(join(repoRoot, 'tracked.txt'), 'v2\n', 'utf8');
    writeFileSync(join(repoRoot, 'added.txt'), 'new file\n', 'utf8');
    writeFileSync(join(repoRoot, '.env'), 'SECRET_KEY=do-not-expose\n', 'utf8');

    const wb = createWorkbench({ root: repoRoot, stateDirectory });
    try {
      const events = [];
      const pending = wb.handle('tool.changes', {}).then((res) => {
        events.push('changes');
        return res;
      });
      setImmediate(() => events.push('immediate'));
      setTimeout(() => events.push('timer'), 0);

      const dirty = await pending;
      assert.equal(events[0], 'immediate', `expected setImmediate before tool.changes resolved, got: ${events.join(',')}`);
      assert.equal(dirty.repository, true);
      assert.equal(dirty.gitAvailable, true);
      assert.equal(Array.isArray(dirty.changes), true);

      const byPath = new Map(dirty.changes.map((entry) => [entry.path, entry]));
      assert.equal(byPath.has('.env'), false, 'private segments remain excluded');
      assert.equal(byPath.size, 2);

      const tracked = byPath.get('tracked.txt');
      const added = byPath.get('added.txt');
      assert.ok(tracked && added);
      assert.equal(tracked.status, ' M');
      assert.equal(added.status, '??');
      for (const entry of [tracked, added]) {
        assert.deepEqual(Object.keys(entry).sort(), ['firstSeen', 'jobId', 'owner', 'path', 'status']);
        assert.equal(typeof entry.firstSeen, 'number');
        assert.equal(entry.owner, 'manual or unattributed');
        assert.equal(entry.jobId, null);
      }

      // Non-repo case: exact previous shape and also yields to setImmediate.
      const nonRepoId = '44444444-4444-4444-8444-444444444444';
      await wb.handle('tool.rangeSave', { id: nonRepoId, name: 'non-repo', root: nonRepoRoot });
      let nonRepoImmediateFirst = false;
      let nonRepoResolved = false;
      const nonRepoPending = wb.handle('tool.changes', { rangeId: nonRepoId }).then((res) => {
        nonRepoResolved = true;
        return res;
      });
      setImmediate(() => {
        if (!nonRepoResolved) nonRepoImmediateFirst = true;
      });
      const nonRepo = await nonRepoPending;
      assert.equal(nonRepoImmediateFirst, true);
      assert.deepEqual(nonRepo, { repository: false, changes: [], gitAvailable: true });
    } finally {
      await wb.close();
    }
  });
});

test('slow Summary ownership scan shares work and leaves another terminal responsive', async () => {
  await withTempDir('jk-scan-', async (root) => {
    const { startTerminal, created } = makeFakeTerminalFactory();
    const gate = Promise.withResolvers();
    let checks = 0;
    const wb = createWorkbench({ root, homeDir: root, stateDirectory: join(root, 'state'), startTerminal,
      verifySessionProcess: async () => { checks++; await gate.promise; return true; } });
    try {
      const { id } = await wb.handle('tool.terminalStart', { agent: 'codex' });
      const other = await wb.handle('tool.terminalStart', {});
      const conversationId = '12345678-1234-4123-8123-123456789abc';
      writeCodexRollout(root, { id: conversationId, cwd: root });
      const feed = wb.handle('tool.sessionFeed', { id });
      const read = wb.handle('tool.terminalRead', { id });
      await wb.handle('tool.terminalInput', { id: other.id, text: 'hello' });
      assert.match(created[1].session.log.tail(100), /hello/);
      gate.resolve();
      await feed;
      assert.equal(checks, 1);
      assert.equal((await read).conversation?.id, conversationId);
    } finally { gate.resolve(); await wb.close(); }
  });
});

test('closing the workbench stops a running ownership scan', async () => {
  await withTempDir('jk-scan-close-', async (root) => {
    const { startTerminal } = makeFakeTerminalFactory();
    const started = Promise.withResolvers();
    const wb = createWorkbench({ root, homeDir: root, stateDirectory: join(root, 'state'), startTerminal,
      verifySessionProcess: ({ scan }) => new Promise((done) => { started.resolve(scan.signal); scan.signal.addEventListener('abort', () => done(false)); }) });
    const { id } = await wb.handle('tool.terminalStart', { agent: 'codex' });
    writeCodexRollout(root, { id: '12345678-1234-4123-8123-123456789abc', cwd: root });
    const feed = wb.handle('tool.sessionFeed', { id });
    const signal = await started.promise;
    assert.equal(signal.aborted, false);
    await wb.close();
    assert.equal(signal.aborted, true);
    await feed;
  });
});

test('a team recommendation looks up each agent\'s models once', async () => {
  await withTempDir('jk-models-', async (root) => {
    const asked = [];
    let offered = 'gpt-6-luna';
    const wb = createWorkbench({ root, homeDir: root, stateDirectory: join(root, 'state'), getModels: (id) => { asked.push(id); return [{ id: offered, label: offered }]; } });
    try {
      const first = await wb.handle('tool.teamRecommend', { agents: ['codex', 'agy'] });
      assert.deepEqual(asked, ['codex', 'agy']);
      assert.equal(first.models.codex.explorer.model, 'gpt-6-luna');
      offered = 'gpt-6.3-astra';
      const second = await wb.handle('tool.teamRecommend', { agents: ['codex'] });
      assert.equal(second.models.codex.lead.model, 'gpt-6.3-astra');
    } finally { await wb.close(); }
  });
});

test('a pipe terminal whose input failed is still stopped, and an exited one is not signalled', async () => {
  const { startPipeTerminal } = await import('../src/terminal-backends.mjs');
  const log = { write() {}, append() {}, push() {}, notify() {} };
  const script = 'setInterval(() => {}, 1000)';
  const running = await startPipeTerminal(process.cwd(), process.execPath, ['-e', script, '--'], log);
  running.active = false;
  await running.stop();
  assert.throws(() => process.kill(running.shellPid, 0), 'the program is gone');
  const finished = await startPipeTerminal(process.cwd(), process.execPath, ['-e', '0', '--'], log);
  while (finished.active) await new Promise((done) => setTimeout(done, 20));
  await finished.stop();
});
