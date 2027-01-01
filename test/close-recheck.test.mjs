import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { closeSync, mkdirSync, mkdtempSync, openSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import test from 'node:test';
import { createWorkbench, verifyCodexLockOwner } from '../src/workbench.mjs';
import { removeTemp } from './remove-temp.mjs';

const rangeId = '11111111-1111-4111-8111-111111111111';
const paneId = '22222222-2222-4222-8222-222222222222';
const other = '01a2b99f-1a80-7350-b884-444444444444';
const mine = '01a2b99f-1a80-7350-b884-555555555555';

/** A Codex pane whose ownership check answers from `owned`, after `delay` ms. */
async function codexPane(t, delay, check) {
  const dir = mkdtempSync(join(tmpdir(), 'jk-close-recheck-'));
  const [root, stateDirectory, homeDir] = ['project', 'state', 'home'].map((name) => join(dir, name));
  for (const path of [root, stateDirectory, homeDir]) mkdirSync(path);
  const owned = new Set(), checks = [];
  let pid = 81000;
  const wb = createWorkbench({
    root, stateDirectory, homeDir,
    startTerminal: async ({ log }) => {
      const session = { transport: 'herdr', format: 'ansi', active: true, shellPid: pid++, identity: Promise.resolve(null), log, name: 'codex', labels: { jk_agent: 'codex' }, input() {}, resize() {}, async stop() { session.active = false; } };
      return session;
    },
    verifySessionProcess: async ({ conversationId, shellPid, scan }) => { checks.push(conversationId); if (check) return check({ conversationId, shellPid, scan }); await wait(delay); return owned.has(conversationId); },
  });
  t.after(async () => { await wb.close(); await removeTemp(dir); });
  await wb.handle('tool.rangeSave', { id: rangeId, name: 'project', root });
  await wb.handle('state.save', { state: { activeRange: rangeId, ranges: [{ id: rangeId, layout: { id: '55555555-5555-4555-8555-555555555555', tabs: [{ id: paneId, kind: 'terminal', startedAgent: 'codex' }], active: paneId } }] } });
  const { id } = await wb.handle('tool.terminalStart', { rangeId, agent: 'codex', paneId });
  const record = (conversation) => {
    const sessions = join(homeDir, '.codex', 'sessions', '2026', '12', '27'), locks = join(homeDir, '.codex', 'thread-writer-locks');
    mkdirSync(sessions, { recursive: true }); mkdirSync(locks, { recursive: true });
    writeFileSync(join(sessions, `rollout-${conversation}.jsonl`), JSON.stringify({ type: 'session_meta', payload: { id: conversation, session_id: conversation, cwd: root, timestamp: new Date().toISOString(), originator: 'codex-tui', source: 'vscode' } }) + '\n');
    closeSync(openSync(join(locks, `${conversation}.lock`), 'w'));
  };
  const saved = () => JSON.parse(readFileSync(join(stateDirectory, 'layout.json'), 'utf8')).ranges[0].layout.tabs[0].conversation?.id;
  return { wb, id, owned, checks, record, saved };
}

for (const close of ['pane', 'app']) {
  const end = ({ wb, id }) => close === 'app' ? wb.handle('app.shutdown') : wb.handle('tool.terminalStop', { id });

  test(`${close} close checks again after a recent miss`, async (t) => {
    const pane = await codexPane(t, 10);
    pane.record(mine);
    await pane.wb.handle('tool.terminalRead', { id: pane.id });
    assert.deepEqual(pane.checks, [mine], 'the first check ran and missed');
    pane.owned.add(mine);
    await end(pane);
    assert.equal(pane.saved(), mine);
  });

  test(`${close} close looks again when a check began before the conversation existed`, async (t) => {
    const pane = await codexPane(t, 300);
    pane.record(other);
    const early = pane.wb.handle('tool.terminalRead', { id: pane.id });
    await wait(50);
    pane.record(mine);
    pane.owned.add(mine);
    await Promise.all([early, end(pane)]);
    assert.equal(pane.saved(), mine);
  });
}

test('closing with nothing new to find does not repeat the check', async (t) => {
  const pane = await codexPane(t, 300);
  pane.record(other);
  const early = pane.wb.handle('tool.terminalRead', { id: pane.id });
  await wait(50);
  await Promise.all([early, pane.wb.handle('tool.terminalStop', { id: pane.id })]);
  assert.deepEqual(pane.checks, [other]);
});

test('a check that ran out of time is not started again on close', { timeout: 30000 }, async (t) => {
  const pane = await codexPane(t, 0, ({ scan }) => new Promise((done) => {
    scan.signal.addEventListener('abort', () => { scan.failed = true; done(false); }, { once: true });
  }));
  pane.record(mine);
  const early = pane.wb.handle('tool.terminalRead', { id: pane.id });
  await wait(50);
  const started = Date.now();
  await Promise.all([early, pane.wb.handle('tool.terminalStop', { id: pane.id })]);
  assert.deepEqual(pane.checks, [mine]);
  assert.ok(Date.now() - started < 20000, 'closing waits for one time limit, not two');
});

test('closing keeps the conversation when a refresh already started a slow first check', { timeout: 40000 }, async (t) => {
  const pane = await codexPane(t, 0, async () => { await wait(17000); return true; });
  pane.record(mine);
  const refresh = pane.wb.handle('tool.terminalRead', { id: pane.id });
  await wait(50);
  const [stopped] = await Promise.all([pane.wb.handle('tool.terminalStop', { id: pane.id }), refresh]);
  assert.equal(stopped.conversation?.id, mine);
});

test('closing a pane keeps its conversation while another new pane is open in the folder', async (t) => {
  const holder = new Map([[other, 81001], [mine, 81000]]);
  const pane = await codexPane(t, 0, async ({ conversationId, shellPid }) => holder.get(conversationId) === shellPid);
  const second = await pane.wb.handle('tool.terminalStart', { rangeId, agent: 'codex', paneId: '33333333-3333-4333-8333-333333333333' });
  pane.record(mine);
  pane.record(other);
  assert.equal((await pane.wb.handle('tool.terminalStop', { id: pane.id })).conversation?.id, mine);
  assert.equal((await pane.wb.handle('tool.terminalStop', { id: second.id })).conversation?.id, other);
});

test('closing a pane keeps its conversation when a new pane opens during the check', async (t) => {
  const pane = await codexPane(t, 0, async ({ conversationId, shellPid }) => { await wait(300); return conversationId === mine && shellPid === 81000; });
  pane.record(mine);
  const stop = pane.wb.handle('tool.terminalStop', { id: pane.id });
  await wait(50);
  await pane.wb.handle('tool.terminalStart', { rangeId, agent: 'codex', paneId: '33333333-3333-4333-8333-333333333333' });
  assert.equal((await stop).conversation?.id, mine);
});

test('closing the app keeps every new conversation in one folder, with real Windows locks', { skip: process.platform !== 'win32', timeout: 60000 }, async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'jk-close-locks-'));
  const [root, stateDirectory, homeDir] = ['project', 'state', 'home'].map((name) => join(dir, name));
  const locks = join(homeDir, '.codex', 'thread-writer-locks'), records = join(homeDir, '.codex', 'sessions', '2026', '12', '27');
  for (const path of [root, stateDirectory, homeDir, locks, records]) mkdirSync(path, { recursive: true });
  const panes = [1, 2, 3, 4].map((n) => ({ paneId: `22222222-2222-4222-8222-22222222222${n}`, conversation: `01a2b99f-1a80-7350-b884-77777777777${n}` }));
  // Each stands in for one Codex: it holds its own lock file until it is stopped.
  for (const pane of panes) {
    pane.lock = join(locks, `${pane.conversation}.lock`);
    writeFileSync(pane.lock, '');
    pane.holder = spawn(process.execPath, ['-e', 'require("node:fs").openSync(process.argv[1], "r+"); console.log("held"); setInterval(() => {}, 1000)', pane.lock], { stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true });
  }
  let started = 0;
  const wb = createWorkbench({
    root, stateDirectory, homeDir,
    startTerminal: async ({ log }) => {
      const session = { transport: 'herdr', format: 'ansi', active: true, shellPid: panes[started++].holder.pid, identity: Promise.resolve(null), log, name: 'codex', labels: { jk_agent: 'codex' }, input() {}, resize() {}, async stop() { session.active = false; } };
      return session;
    },
  });
  t.after(async () => {
    await wb.close();
    await Promise.all(panes.map(({ holder }) => new Promise((done) => { holder.once('exit', done); holder.kill(); })));
    await removeTemp(dir);
  });
  await Promise.all(panes.map(({ holder }) => new Promise((done) => holder.stdout.once('data', done))));
  await wb.handle('tool.rangeSave', { id: rangeId, name: 'project', root });
  await wb.handle('state.save', { state: { activeRange: rangeId, ranges: [{ id: rangeId, layout: { id: '55555555-5555-4555-8555-555555555555', tabs: panes.map(({ paneId: id }) => ({ id, kind: 'terminal', startedAgent: 'codex' })), active: panes[0].paneId } }] } });
  for (const pane of panes) await wb.handle('tool.terminalStart', { rangeId, agent: 'codex', paneId: pane.paneId });
  for (const { conversation } of panes) {
    writeFileSync(join(records, `rollout-${conversation}.jsonl`), JSON.stringify({ type: 'session_meta', payload: { id: conversation, session_id: conversation, cwd: root, timestamp: new Date().toISOString(), originator: 'codex-tui', source: 'vscode' } }) + '\n');
  }
  // A fresh machine's first PowerShell start is slow. This test is about several panes, so that start is done first.
  assert.equal(await verifyCodexLockOwner({ shellPid: process.pid, lockPath: panes[0].lock, scan: { signal: AbortSignal.timeout(30000) } }), true);
  await wb.handle('app.shutdown');
  const tabs = JSON.parse(readFileSync(join(stateDirectory, 'layout.json'), 'utf8')).ranges[0].layout.tabs;
  assert.deepEqual(tabs.map((tab) => tab.conversation?.id), panes.map(({ conversation }) => conversation));
});
