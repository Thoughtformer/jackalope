import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { test } from 'node:test';
import { createControl } from '../src/control.mjs';
import { createWorkbench } from '../src/workbench.mjs';
import { openStore } from '../src/store.mjs';
import { workflows } from '../src/workflows.mjs';
import { runCli } from '../src/mux/cli.mjs';
import { saveProjectProfile } from '../src/project-team.mjs';
import { showProjectTeamDialog } from '../public/project-team-dialog.mjs';
import { removeTempSync } from './remove-temp.mjs';

const TEAM_TOML = (enabled = true) => [
  'agents = ["claude", "codex", "agy"]',
  '',
  '[team]',
  `enabled = ${enabled ? 'true' : 'false'}`,
  'orchestrator = "claude"',
  'planner = "claude"',
  'builder = "codex"',
  'explorer = "agy"',
  'reviewer = "agy"',
  '',
].join('\n');

const fakeProviders = [
  { id: 'codex', mode: 'cli', available: true, label: 'Codex', models: ['gpt-sol'], supportsWorkspaceWrite: true },
  { id: 'gemini', mode: 'cli', available: true, label: 'Gemini', models: ['gemini-neon-high'], supportsWorkspaceWrite: true },
];

function makeFakeTerminalFactory() {
  const created = [];
  const startTerminal = async ({ cwd, log, terminalName, agentId }) => {
    const inputs = [];
    const session = {
      transport: 'pipe',
      active: true,
      log,
      inputs,
      input(text) { inputs.push(text); },
      resize() {},
      stop() { session.active = false; },
      identity: Promise.resolve(null),
      emitOutput(chunk) { log.append(chunk); },
    };
    created.push({ cwd, terminalName, agentId, session });
    return session;
  };
  const stopAll = () => { for (const c of created) c.session.stop(); };
  return { created, startTerminal, stopAll };
}

function tempProject(enabled = true) {
  const dir = mkdtempSync(join(tmpdir(), 'jk-off-'));
  const root = join(dir, 'project');
  const stateDir = join(dir, 'state');
  mkdirSync(root, { recursive: true });
  mkdirSync(stateDir, { recursive: true });
  writeFileSync(join(root, 'jackalope.toml'), TEAM_TOML(enabled), 'utf8');
  return { dir, root, stateDir, cleanup: () => { removeTempSync(dir); } };
}

async function waitForJob(control, id, status) {
  for (let i = 0; i < 120; i += 1) {
    const job = control.snapshot().jobs.find((j) => j.id === id);
    if (job?.status === status) return job;
    await delay(15);
  }
  throw new Error(`Expected job ${id} to reach ${status}, got ${control.snapshot().jobs.find((j) => j.id === id)?.status}`);
}

test('startup prompts block queued, muster and direct role delivery until answered', async (t) => {
  const proj = tempProject();
  const { created, startTerminal, stopAll } = makeFakeTerminalFactory();
  const wb = createWorkbench({ root: proj.root, stateDirectory: proj.stateDir, startTerminal, roleDelivery: { delayMs: 5, maxWaitMs: 25, pollMs: 5 } });
  t.after(async () => { stopAll(); await wb.close(); proj.cleanup(); });
  const { id } = await wb.handle('tool.terminalStart', { agent: 'codex' });
  const { session } = created[0];
  session.emitOutput('Approve? [y/n]: ');
  await delay(60);
  assert.equal(session.inputs.length, 1);
  assert.deepEqual((await wb.handle('tool.muster', {})).briefed, []);
  await assert.rejects(wb.handle('tool.roleSend', { sessionId: id, role: 'builder' }), /Answer the terminal prompt/);
  assert.equal(session.inputs.length, 1);
  session.emitOutput('\nReady');
  assert.equal((await wb.handle('tool.muster', {})).briefed.length, 1);
  assert.equal(session.inputs.length, 2);
});

test('Dot terminals are excluded from team status, muster, sync and direct briefing', async (t) => {
  const proj = tempProject();
  const { created, startTerminal, stopAll } = makeFakeTerminalFactory();
  const wb = createWorkbench({ root: proj.root, stateDirectory: proj.stateDir, startTerminal });
  t.after(async () => { stopAll(); await wb.close(); proj.cleanup(); });
  const { id } = await wb.handle('tool.terminalStart', { agent: 'codex', dot: true });
  const { session } = created[0];
  assert.match(session.inputs[0], /tui_dots/);
  assert.equal((await wb.handle('tool.teamGet', {})).roles.builder.pane, null);
  assert.deepEqual((await wb.handle('tool.muster', {})).briefed, []);
  await assert.rejects(wb.handle('tool.roleSend', { sessionId: id, role: 'builder' }), /Dot/);
  session.profileVersion = null;
  assert.equal((await wb.handle('tool.teamSync', {})).panesUpdated, 0);
  assert.equal(session.inputs.length, 1);
  await wb.handle('tool.terminalAgent', { id, agent: 'codex', dot: false });
  assert.equal((await wb.handle('tool.teamSync', {})).panesUpdated, 1);
  await wb.handle('tool.terminalAgent', { id, agent: 'codex', dot: true });
  assert.deepEqual((await wb.handle('tool.muster', {})).briefed, []);
});

test('same pane ID in two ranges keeps conversation capture and layout saves separate', async (t) => {
  const proj = tempProject(false);
  const { startTerminal, stopAll } = makeFakeTerminalFactory();
  const wb = createWorkbench({ root: proj.root, stateDirectory: proj.stateDir, startTerminal });
  t.after(async () => { stopAll(); await wb.close(); proj.cleanup(); });
  const paneId = randomUUID();
  const ranges = [randomUUID(), randomUUID()].map(id => ({
    id, layout: { id: randomUUID(), active: paneId, tabs: [{ id: paneId, kind: 'terminal' }] },
  }));
  for (const { id } of ranges) await wb.handle('tool.rangeSave', { id, root: proj.root });
  const save = () => wb.handle('state.save', { state: { activeRange: ranges[0].id, ranges } });
  const read = async () => (await wb.handle('state.load')).ranges.map(r => r.layout.tabs[0].conversation?.id);
  await save();
  const first = await wb.handle('tool.terminalStart', { agent: 'claude', paneId, rangeId: ranges[0].id });
  assert.deepEqual(await read(), [first.conversation.id, undefined]);
  const second = await wb.handle('tool.terminalStart', { agent: 'claude', paneId, rangeId: ranges[1].id });
  await save();
  assert.deepEqual(await read(), [first.conversation.id, second.conversation.id]);
});

test('1. queued role preamble is not typed if orchestration is turned Off before delivery', async (t) => {
  const proj = tempProject(true);
  const { created, startTerminal, stopAll } = makeFakeTerminalFactory();
  const wb = createWorkbench({ root: proj.root, stateDirectory: proj.stateDir, startTerminal, roleDelivery: { delayMs: 80, maxWaitMs: 250, pollMs: 25 } });
  t.after(async () => { stopAll(); await wb.close(); proj.cleanup(); });

  await wb.handle('tool.terminalStart', { agent: 'codex' });
  assert.equal(created.length, 1);
  // Only launch line sent so far; role preamble is queued in deliverRoleText.
  assert.equal(created[0].session.inputs.length, 1);
  // Turn Off before deliverRoleText fires.
  await wb.handle('tool.teamSave', { edits: { team: { enabled: false } } });
  created[0].session.emitOutput('Codex ready\n');
  await delay(320);
  // Still only the initial launch line; queued role preamble was dropped and pane is marked stale.
  assert.equal(created[0].session.inputs.length, 1);
  const stale = await wb.handle('tool.teamGet', {});
  assert.equal(stale.roles.builder.pane.settingsStale, true, 'dropped preamble marks pane stale');

  // Blocked pane dropping a queued preamble also marks stale, and a later sync briefs it once unblocked.
  const proj2 = tempProject(true);
  const f2 = makeFakeTerminalFactory();
  const wb2 = createWorkbench({ root: proj2.root, stateDirectory: proj2.stateDir, startTerminal: f2.startTerminal, roleDelivery: { delayMs: 60, maxWaitMs: 200, pollMs: 20 } });
  t.after(async () => { f2.stopAll(); await wb2.close(); proj2.cleanup(); });
  const started2 = await wb2.handle('tool.terminalStart', { agent: 'codex' });
  await wb2.handle('tool.terminalInput', { id: started2.id, text: 'run', submit: true });
  f2.created[0].session.emitOutput('Approve? [y/n]: ');
  await delay(260);
  const beforeSync = f2.created[0].session.inputs.length;
  assert.equal((await wb2.handle('tool.teamGet', {})).roles.builder.pane.settingsStale, true, 'blocked dropped preamble marks pane stale');
  f2.created[0].session.emitOutput('\nPS C:\\> ');
  const synced = await wb2.handle('tool.teamSync', {});
  assert.equal(synced.panesUpdated, 1);
  assert.equal(f2.created[0].session.inputs.length, beforeSync + 1);
  assert.equal((await wb2.handle('tool.teamGet', {})).roles.builder.pane.settingsStale, false);
});

test('2. Off blocks muster, roleSend, teamSync, terminalStart preambles, workflow.start, and mux task (while dry-run still reports)', async (t) => {
  const proj = tempProject(false);
  const { root, stateDir } = proj;
  const { created, startTerminal, stopAll } = makeFakeTerminalFactory();
  const wb = createWorkbench({ root, stateDirectory: stateDir, startTerminal, roleDelivery: { delayMs: 30, maxWaitMs: 80, pollMs: 15 } });
  const base = openStore(':memory:');
  const control = createControl({
    root, base, stateDirectory: stateDir,
    adapters: { discoverProviders: async () => fakeProviders, runProvider: async () => ({ ok: true, text: 'ok', exitCode: 0, usage: {} }), readClaudeRateLimits: () => null, readClaudeLocalUsage: () => null, inspectClaudeStatusLine: () => ({ kind: 'none', stale: false, command: null }) },
  });
  t.after(async () => { stopAll(); await wb.close(); await control.close(); base.close(); proj.cleanup(); });

  const started = await wb.handle('tool.terminalStart', { agent: 'codex' });
  created[0].session.emitOutput('ready\n');
  await delay(120);
  assert.equal(created[0].session.inputs.length, 1, 'terminalStart sends no role preamble when Off');

  await assert.rejects(() => wb.handle('tool.muster', {}), /Orchestration is off/i);
  await assert.rejects(() => wb.handle('tool.roleSend', { sessionId: started.id, role: 'builder' }), /Orchestration is off/i);
  const synced = await wb.handle('tool.teamSync', {});
  assert.equal(synced.panesUpdated, 0);
  assert.equal(created[0].session.inputs.length, 1, 'teamSync sends no role preamble when Off');

  // workflow.start refused with clear message
  await control.refresh();
  const note = await control.handle('note.add', { text: 'Test workflow' });
  await assert.rejects(() => control.handle('workflow.start', { workflowId: workflows[0].id, noteId: note.id }), /Orchestration is off/i);

  // mux task refused when Off, while --dry-run still succeeds
  const out = []; const err = [];
  const dryCode = await runCli([
    'task', '--project', root, '--type', 'Fix', '--goal', 'Check dry-run', '--own-only', 'src/a.mjs', '--acceptance', 'tests pass', '--stop-when', 'green', '--dry-run',
  ], { cwd: root, stdout: (m) => out.push(m), stderr: (m) => err.push(m) });
  assert.equal(dryCode, 0, `dry-run should pass, stderr=${err.join('\n')}`);
  assert.match(out.join('\n'), /Route:/);

  const err2 = [];
  const liveCode = await runCli([
    'task', '--project', root, '--type', 'Fix', '--goal', 'Blocked task', '--own-only', 'src/a.mjs', '--acceptance', 'tests pass', '--stop-when', 'green',
  ], { cwd: root, stdout: () => {}, stderr: (m) => err2.push(m) });
  assert.equal(liveCode, 1);
  assert.match(err2.join('\n'), /Orchestration is off/i);
});

test('3. queued workflow jobs are held while Off, running jobs finish alone, and held jobs run once each after On', async (t) => {
  const proj = tempProject(true);
  const { root, stateDir } = proj;
  let releaseFirst;
  const firstStarted = new Promise((r) => { releaseFirst = r; });
  let finishFirst;
  const holdFirst = new Promise((r) => { finishFirst = r; });
  let calls = 0;

  const base = openStore(':memory:');
  const control = createControl({
    root, base, stateDirectory: stateDir,
    adapters: {
      discoverProviders: async () => fakeProviders,
      runProvider: async () => {
        calls += 1;
        const callNum = calls;
        if (callNum === 1) {
          releaseFirst();
          await holdFirst;
        }
        return { ok: true, text: `done ${callNum}`, exitCode: 0, usage: {} };
      },
      readClaudeRateLimits: () => null, readClaudeLocalUsage: () => null,
      inspectClaudeStatusLine: () => ({ kind: 'none', stale: false, command: null }),
    },
  });
  t.after(async () => { await control.close(); base.close(); proj.cleanup(); });
  await control.refresh();
  const note = await control.handle('note.add', { text: 'Multi-step workflow' });
  const wf = workflows.find((w) => w.id === 'fix') ?? workflows[0];
  const jobs = await control.handle('workflow.start', { workflowId: wf.id, noteId: note.id, requireSignoff: false });
  assert.ok(jobs.length >= 2);
  if (jobs[1].status === 'awaiting-approval') await control.handle('job.approve', { jobId: jobs[1].id });
  await firstStarted;

  // Turn Off while step 1 is running and step 2 is queued
  saveProjectProfile(root, { team: { enabled: false } });

  // Running job finishes normally (not cancelled or failed)
  finishFirst();
  await waitForJob(control, jobs[0].id, 'completed');
  await delay(80);

  // Subsequent queued job is held in queued state, not started, not cancelled/failed
  const held = control.snapshot().jobs.find((j) => j.id === jobs[1].id);
  assert.equal(held.status, 'queued');
  assert.equal(calls, 1);

  // Turn On and resume -> held jobs run once each (calling resume twice does not duplicate)
  saveProjectProfile(root, { team: { enabled: true } });
  await control.handle('workflow.resume', {});
  await control.handle('workflow.resume', {});
  await waitForJob(control, jobs[1].id, 'completed');
  await waitForJob(control, jobs[2].id, 'completed');
  assert.equal(calls, 3);
  assert.equal(control.snapshot().jobs.find((j) => j.id === jobs[1].id).attempts.length, 1);
  assert.equal(control.snapshot().jobs.find((j) => j.id === jobs[2].id).attempts.length, 1);
});

test('4. Off still allows user chat, single job, and terminalInput', async (t) => {
  const proj = tempProject(false);
  const { root, stateDir } = proj;
  const { created, startTerminal, stopAll } = makeFakeTerminalFactory();
  const wb = createWorkbench({ root, stateDirectory: stateDir, startTerminal });
  const base = openStore(':memory:');
  const control = createControl({
    root, base, stateDirectory: stateDir,
    adapters: {
      discoverProviders: async () => fakeProviders,
      runProvider: async () => ({ ok: true, text: 'user-ok', exitCode: 0, usage: {} }),
      readClaudeRateLimits: () => null, readClaudeLocalUsage: () => null,
      inspectClaudeStatusLine: () => ({ kind: 'none', stale: false, command: null }),
    },
  });
  t.after(async () => { stopAll(); await wb.close(); await control.close(); base.close(); proj.cleanup(); });
  const started = await wb.handle('tool.terminalStart', { agent: 'codex' });
  await wb.handle('tool.terminalInput', { id: started.id, text: 'echo hi', submit: true });
  assert.ok(created[0].session.inputs.includes('echo hi\r'));

  await control.refresh();

  const chatJob = await control.handle('chat.ask', { text: 'hello' });
  await waitForJob(control, chatJob.id, 'completed');

  const note = await control.handle('note.add', { text: 'Single job' });
  const single = await control.handle('job.create', { noteId: note.id, task: 'analysis', access: 'read-only', requireSignoff: false });
  await control.handle('job.run', { jobId: single.id });
  await waitForJob(control, single.id, 'completed');
});

test('5. another On project is unaffected; re-enabling sends at most one update per open pane and skips blocked panes (keeping them stale)', async (t) => {
  const pA = tempProject(false);
  const pB = tempProject(true);
  const { created, startTerminal, stopAll } = makeFakeTerminalFactory();
  const wb = createWorkbench({ root: pA.root, stateDirectory: pA.stateDir, startTerminal, roleDelivery: { delayMs: 30, maxWaitMs: 80, pollMs: 15 } });
  t.after(async () => { stopAll(); await wb.close(); pA.cleanup(); pB.cleanup(); });
  const rangeB = randomUUID();
  await wb.handle('tool.rangeSave', { id: rangeB, name: 'project-b', root: pB.root });

  // Project B (On) still musters normally even while Project A is Off
  await wb.handle('tool.terminalStart', { rangeId: rangeB, agent: 'codex' });
  const musterB = await wb.handle('tool.muster', { rangeId: rangeB });
  assert.equal(musterB.briefed.length, 1);

  // Project A: open two codex panes + one claude pane that is blocked at a prompt (needs-you)
  const codex1 = await wb.handle('tool.terminalStart', { agent: 'codex' });
  const codex2 = await wb.handle('tool.terminalStart', { agent: 'codex' });
  const claude1 = await wb.handle('tool.terminalStart', { agent: 'claude' });
  const sCodex1 = created.find((c) => c.cwd === pA.root && c.agentId === 'codex' && c.terminalName === codex1.terminalName).session;
  const sCodex2 = created.find((c) => c.cwd === pA.root && c.agentId === 'codex' && c.terminalName === codex2.terminalName).session;
  const sClaude1 = created.find((c) => c.cwd === pA.root && c.agentId === 'claude' && c.terminalName === claude1.terminalName).session;

  // Put claude1 at an approval prompt (terminalState -> 'blocked')
  await wb.handle('tool.terminalInput', { id: claude1.id, text: 'run', submit: true });
  sClaude1.emitOutput('Approve tool call? [y/n]: ');
  const claudeInputsBefore = sClaude1.inputs.length;
  const codex1InputsBefore = sCodex1.inputs.length;
  const codex2InputsBefore = sCodex2.inputs.length;

  // Re-enable Project A
  const saved = await wb.handle('tool.teamSave', { edits: { team: { enabled: true } } });
  // Both codex panes updated once each; claude blocked pane skipped!
  assert.equal(saved.panesUpdated, 2);
  assert.equal(sCodex1.inputs.length - codex1InputsBefore, 1);
  assert.equal(sCodex2.inputs.length - codex2InputsBefore, 1);
  assert.equal(sClaude1.inputs.length, claudeInputsBefore, 'blocked pane was not typed into');
  // A second sync sends nothing more to already-updated panes (at most one update per open pane)
  const resync = await wb.handle('tool.teamSync', {});
  assert.equal(resync.panesUpdated, 0);

  const teamState = await wb.handle('tool.teamGet', {});
  assert.equal(teamState.roles.orchestrator.pane.state, 'blocked');
  assert.equal(teamState.roles.orchestrator.pane.settingsStale, true, 'blocked pane stays marked stale');
});

test('6. UI switches disable while save is pending, restore real state on failure, and note briefed sessions on Off', async () => {
  // Minimal DOM harness for showProjectTeamDialog
  const listeners = new Map();
  class FakeEl {
    constructor(tag) {
      this.tagName = tag.toUpperCase();
      this.children = [];
      this.attrs = {};
      this.listeners = {};
      this.disabled = false;
      this.checked = false;
      this.value = '';
      this.textContent = '';
      this.open = false;
    }
    setAttribute(k, v) { this.attrs[k] = String(v); }
    getAttribute(k) { return this.attrs[k] ?? null; }
    append(...nodes) { this.children.push(...nodes); }
    replaceChildren(...nodes) { this.children = [...nodes]; }
    addEventListener(type, fn) { (this.listeners[type] ??= []).push(fn); }
    showModal() { this.open = true; }
    close() { this.open = false; }
    find(pred) {
      if (pred(this)) return this;
      for (const c of this.children) { if (c instanceof FakeEl) { const hit = c.find(pred); if (hit) return hit; } }
      return null;
    }
  }
  const origDoc = globalThis.document;
  const origOption = globalThis.Option;
  const body = new FakeEl('body');
  globalThis.Option = function Option(text, value) { const o = new FakeEl('option'); o.textContent = text; o.value = value; return o; };
  globalThis.document = {
    body,
    createElement: (tag) => new FakeEl(tag),
    getElementById: (id) => body.find((n) => n.id === id),
  };

  try {
    let savedEnabled = true;
    let releaseSave;
    let failNextSave = true;
    const told = [];
    const baseData = () => ({
      found: true, enabled: savedEnabled, resolutionOrder: ['1'], warnings: [],
      roles: Object.fromEntries(['orchestrator', 'planner', 'builder', 'explorer', 'reviewer'].map((r) => [r, { role: r, label: r, agent: 'claude', teamValue: 'claude', backup: null, why: 'team' }])),
      agents: [{ id: 'claude', label: 'Claude' }], workflows: ['plan-build-verify'], workflow: null,
      verifyCommand: null, ownedPaths: [], protectedPaths: [], matchCounts: {}, recommended: null,
    });
    const post = async (action, payload) => {
      if (action === 'tool.teamGet') return baseData();
      if (action === 'tool.teamSave') {
        await new Promise((r) => { releaseSave = r; });
        if (failNextSave) throw new Error('disk write failed');
        savedEnabled = payload.edits.team.enabled;
        return { changed: ['team.enabled'], panesUpdated: 0 };
      }
      return {};
    };
    await showProjectTeamDialog({ folderName: 'demo', rangeId: 'r1', post, tell: (m, e) => told.push({ m, e }) });
    const dlg = globalThis.document.getElementById('jackalope-team-dialog');
    let sw = dlg.find((n) => n.attrs?.role === 'switch');
    assert.equal(sw.checked, true);

    // Toggle Off with failing save: disabled while pending, restored to true on failure
    sw.checked = false;
    const failRun = sw.listeners.change[0]();
    assert.equal(sw.disabled, true, 'dialog switch disabled while save is pending');
    releaseSave();
    await failRun;
    sw = dlg.find((n) => n.attrs?.role === 'switch');
    assert.equal(sw.disabled, false);
    assert.equal(sw.checked, true, 'failed save restores real saved state');
    assert.ok(told.some((t) => t.e && /disk write failed/.test(t.m)));

    // Toggle Off with succeeding save: message states briefed sessions keep instructions until restarted
    failNextSave = false;
    sw.checked = false;
    const okRun = sw.listeners.change[0]();
    assert.equal(sw.disabled, true, 'dialog switch disabled while save is pending');
    releaseSave();
    await okRun;
    sw = dlg.find((n) => n.attrs?.role === 'switch');
    assert.equal(sw.checked, false);
    assert.ok(told.some((t) => !t.e && /already briefed sessions keep their instructions until restarted/i.test(t.m)));
  } finally {
    globalThis.document = origDoc;
    globalThis.Option = origOption;
    listeners.clear();
  }
});
