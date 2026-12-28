import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { acquireInstanceLock } from '../src/instance-lock.mjs';
import { startWorkspace } from '../src/server.mjs';

test('only the first instance on a state directory is primary; stale locks are taken over', () => {
  const dir = mkdtempSync(join(tmpdir(), 'jk-lock-'));
  try {
    const first = acquireInstanceLock(dir);
    assert.equal(first.primary, true);
    // Same live pid already owns it, so a second claim is secondary.
    assert.equal(acquireInstanceLock(dir).primary, false);
    first.release();
    assert.equal(existsSync(join(dir, 'instance.lock')), false);
    writeFileSync(join(dir, 'instance.lock'), JSON.stringify({ pid: 2 ** 22 + 12345 }));
    const taken = acquireInstanceLock(dir);
    assert.equal(taken.primary, true);
    taken.release();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a second instance does not interrupt jobs running in the first', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'jk-two-'));
  const a = await startWorkspace({ port: 0, stateDirectory: dir, workspaceRoot: dir, quotaPollMs: 3_600_000 });
  try {
    const b = await startWorkspace({ port: 0, stateDirectory: dir, workspaceRoot: dir, quotaPollMs: 3_600_000 });
    await b.close();
    assert.equal(existsSync(join(dir, 'instance.lock')), true, 'primary keeps its lock after secondary closes');
  } finally {
    await a.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('two instances keep independent session cookies in a shared browser profile', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'jk-cookie-'));
  const a = await startWorkspace({ port: 0, stateDirectory: dir, workspaceRoot: dir, quotaPollMs: 3_600_000, token: 'token-a' });
  const b = await startWorkspace({ port: 0, stateDirectory: dir, workspaceRoot: dir, quotaPollMs: 3_600_000, token: 'token-b' });
  try {
    const sessionCookie = async (runtime) => {
      const boot = await fetch(runtime.bootstrapUrl, { redirect: 'manual' });
      const match = String(boot.headers.get('set-cookie') || '').match(/^(jackalope_session_\d+)=([^;]+)/i);
      assert.ok(match, `missing session cookie for ${runtime.origin}`);
      assert.notEqual(match[2], runtime.token, 'session cookie must not be the API token');
      return `${match[1]}=${match[2]}`;
    };
    // One cookie jar holding both instances' cookies, as a shared WebView2 profile would.
    const jar = `${await sessionCookie(a)}; ${await sessionCookie(b)}`;
    for (const runtime of [a, b]) {
      const response = await fetch(`${runtime.origin}/api/status`, { headers: { cookie: jar } });
      assert.equal(response.status, 200, `${runtime.origin} accepts its own cookie despite the other's`);
    }
  } finally {
    await b.close();
    await a.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

async function deadPid() {
  const { spawn } = await import('node:child_process');
  const child = spawn(process.execPath, ['-e', '']);
  await new Promise((resolve) => child.once('exit', resolve));
  return child.pid;
}

test('host watchdog: does nothing while the host lives, and exits quietly once it is gone', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'jk-host-'));
  let gone = 0;
  const live = await startWorkspace({ port: 0, stateDirectory: join(dir, 'live'), workspaceRoot: dir, quotaPollMs: 3_600_000, hostPid: process.ppid, hostWatchMs: 20, onHostGone: async () => { gone += 1; } });
  const dead = await startWorkspace({ port: 0, stateDirectory: join(dir, 'dead'), workspaceRoot: dir, quotaPollMs: 3_600_000, hostPid: await deadPid(), hostWatchMs: 20, onHostGone: async (workspace) => { gone += 10; await workspace.close({ keepTerminals: true }); } });
  try {
    await new Promise((resolve) => setTimeout(resolve, 300));
    assert.equal(gone, 10, 'only the instance whose host disappeared reacts');
    assert.equal(existsSync(join(dir, 'dead', 'instance.lock')), false, 'quiet exit releases the instance lock');
    assert.equal(existsSync(join(dir, 'live', 'instance.lock')), true);
  } finally {
    await live.close();
    await dead.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('host watchdog waits for a running job to finish before exiting', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'jk-drain-'));
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  let gone = 0;
  const { spawn } = await import('node:child_process');
  const host = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 60000)']);
  const runtime = await startWorkspace({
    port: 0, stateDirectory: dir, workspaceRoot: dir, quotaPollMs: 3_600_000,
    adapters: {
      discoverProviders: async () => [{ id: 'codex', mode: 'cli', available: true, label: 'Codex', models: ['m'], supportsWorkspaceWrite: false }],
      runProvider: async () => { await gate; return { ok: true, text: 'done', exitCode: 0, usage: {} }; },
      readClaudeRateLimits: () => null, readClaudeLocalUsage: () => null,
      inspectClaudeStatusLine: () => ({ kind: 'none', stale: false, command: null }),
    },
    hostPid: host.pid, hostWatchMs: 20, hostDrainMaxMs: 60_000, onHostGone: async () => { gone += 1; },
  });
  try {
    const call = async (action, input) => (await (await fetch(`${runtime.origin}/api/control`, {
      method: 'POST', headers: { 'content-type': 'application/json', origin: runtime.origin, 'x-jackalope-token': runtime.token }, body: JSON.stringify({ action, ...input }),
    })).json()).result;
    const note = await call('note.add', { text: 'Project decision and objective' });
    const job = await call('job.create', { noteId: note.id });
    await call('job.run', { jobId: job.id });
    host.kill(); // the host disappears while the job is running
    await new Promise((resolve) => setTimeout(resolve, 250));
    assert.equal(gone, 0, 'a running job keeps the server alive');
    release();
    for (let i = 0; i < 100 && gone === 0; i += 1) await new Promise((resolve) => setTimeout(resolve, 30));
    assert.equal(gone, 1, 'exits once the job has finished');
  } finally {
    host.kill();
    release();
    await runtime.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
