import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { checkGate, gateRecordPath, readGateRecord, reviewGate, verifyGate } from '../src/gate.mjs';
import { detectMattPocockSkillVersions } from '../src/skill-status.mjs';
import { createWorkbench } from '../src/workbench.mjs';
import { showStageViewDialog } from '../public/stage-view.mjs';

const OUTSIDE = { ancestors: [], runHc: () => '{"terminals":[]}' };

function controlEnv(t, vars) {
  const saved = {};
  for (const [key, value] of Object.entries(vars)) {
    saved[key] = process.env[key];
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  t.after(() => {
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });
}

function makeTempRepo(t, { enabled = true, workflow = 'engineering-loop', planner = 'claude' } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'jk-stage-'));
  const root = join(dir, 'project');
  const stateDir = join(dir, 'state');
  const fakeHome = join(dir, 'home');
  mkdirSync(join(root, 'src'), { recursive: true });
  mkdirSync(stateDir, { recursive: true });
  mkdirSync(fakeHome, { recursive: true });
  t.after(() => { try { rmSync(dir, { recursive: true, force: true, maxRetries: 5 }); } catch {} });

  execFileSync('git', ['init', '-q'], { cwd: root });
  execFileSync('git', ['config', 'user.name', 'Test'], { cwd: root });
  execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: root });
  writeFileSync(join(root, 'src', 'app.mjs'), 'export const v = 1;\n', 'utf8');
  writeFileSync(join(root, 'jackalope.toml'), [
    'verify_command = ["node", "-e", "process.exit(0)"]',
    'agents = ["claude", "codex", "agy"]',
    '[team]',
    `enabled = ${enabled ? 'true' : 'false'}`,
    ...(workflow ? [`workflow = "${workflow}"`] : []),
    `orchestrator = "${planner}"`,
    `planner = "${planner}"`,
    'builder = "codex"',
    'reviewer = "agy"',
    '',
  ].join('\n'), 'utf8');
  execFileSync('git', ['add', '.'], { cwd: root });
  execFileSync('git', ['commit', '-q', '-m', 'init'], { cwd: root });
  return { dir, root, stateDir, fakeHome };
}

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

test('1. detectMattPocockSkillVersions reads plugin manifests from injected home and reports "not found" when absent', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'jk-skill-home-'));
  t.after(() => { try { rmSync(dir, { recursive: true, force: true, maxRetries: 5 }); } catch {} });

  assert.deepEqual(detectMattPocockSkillVersions({ homeDir: dir }), {
    claude: 'not found',
    codex: 'not found',
    agy: 'not found', grok: 'not found', gemini: 'not found',
  });

  // Populate fake plugin manifests
  mkdirSync(join(dir, '.claude', 'plugins'), { recursive: true });
  writeFileSync(join(dir, '.claude', 'plugins', 'installed_plugins.json'), JSON.stringify({
    plugins: { 'mattpocock-skills@mattpocock': [{ version: '1.3.2' }] },
  }));
  mkdirSync(join(dir, '.codex', 'plugins', 'cache', 'mattpocock', 'mattpocock-skills', '1.3.2'), { recursive: true });
  writeFileSync(join(dir, '.codex', 'plugins', 'cache', 'mattpocock', 'mattpocock-skills', '1.3.2', 'package.json'), JSON.stringify({ version: '1.3.2' }));
  mkdirSync(join(dir, '.gemini', 'config', 'plugins', 'mattpocock-skills', '.claude-plugin'), { recursive: true });
  writeFileSync(join(dir, '.gemini', 'config', 'plugins', 'mattpocock-skills', '.claude-plugin', 'plugin.json'), JSON.stringify({ version: '1.3.1' }));

  assert.deepEqual(detectMattPocockSkillVersions({ homeDir: dir }), {
    claude: '1.3.2',
    codex: '1.3.2',
    agy: '1.3.1', grok: '1.3.2', gemini: 'not found',
  });
});

test('2. stageViewGet lists every task file, never records acceptance (read-only), and gateApprove requires confirmation', async (t) => {
  for (const envCase of [
    { HC_TERMINAL_ID: undefined, CLAUDECODE: undefined },
    { HC_TERMINAL_ID: 't-hermetic', CLAUDECODE: '1' },
  ]) {
    controlEnv(t, envCase);
    await assertStageViewReady(t);
  }
});

async function assertStageViewReady(t) {
  const { root, stateDir, fakeHome } = makeTempRepo(t);
  mkdirSync(join(root, '.agent', 'tasks'), { recursive: true });
  // A task without Stage lines is listed but not gate-checked
  writeFileSync(join(root, '.agent', 'tasks', 'no-stages.md'), '# Plain task\nGoal: test\n', 'utf8');
  // An audit writes the report it owns instead of a result file
  mkdirSync(join(root, '.agent', 'audit'), { recursive: true });
  writeFileSync(join(root, '.agent', 'audit', 'gaps.md'), '# Gaps\nTwo findings.\n', 'utf8');
  writeFileSync(join(root, '.agent', 'tasks', 'audit-gaps.md'), 'owned_paths: .agent/audit/gaps.md\n', 'utf8');
  // Small passing task (ready, not yet accepted)
  writeFileSync(join(root, '.agent', 'tasks', 't-ready.md'), [
    '# Task t-ready',
    'Path: small',
    'Builder: codex',
    'Owned paths: src/**',
    'Gate waiver: existing fixture has no frozen checks',
    'Stage: scope | done | ok',
    'Stage: build | done | ok',
    'Stage: verify | done | ok',
    'Stage: review | done | ok',
  ].join('\n'), 'utf8');
  // Full task missing approvals
  writeFileSync(join(root, '.agent', 'tasks', 't-full.md'), [
    '# Task t-full',
    'Path: full',
    'Builder: codex',
    'Blocked by: t-ready',
    'Owned paths: src/**',
    'Stage: align | done | ok',
    'Stage: spec | done | spec.md',
    'Stage: tickets | done | t-full.md',
    'Stage: build | done | result.md',
    'Stage: verify | done | pass',
    'Stage: review | done | accept',
  ].join('\n'), 'utf8');
  writeFileSync(join(root, '.agent', 'learnings.md'), '- t-ready: none\n- t-full: none\n', 'utf8');

  await verifyGate(root, 't-ready');
  reviewGate(root, 't-ready', { by: 'agy', standards: 'pass', spec: 'pass', ...OUTSIDE });

  const wb = createWorkbench({ root, stateDirectory: stateDir, homeDir: fakeHome });
  t.after(() => wb.close());

  const view = await wb.handle('tool.stageViewGet', {});
  assert.equal(view.isEngineeringLoop, true);
  assert.deepEqual(view.tasks.map((x) => x.id).sort(), ['audit-gaps', 'no-stages', 't-full', 't-ready']);
  assert.equal(view.tasks.find((x) => x.id === 'audit-gaps').result.line, 'Two findings.');
  assert.equal(view.tasks.find((x) => x.id === 'no-stages').plain, true);
  const readyTask = view.tasks.find((x) => x.id === 't-ready');
  assert.equal(readyTask.gate.ok, true);
  assert.equal(readyTask.gate.status, 'ready');
  // Viewing MUST NOT record acceptance!
  assert.equal(readGateRecord(root, 't-ready').accepted, undefined);

  // checkGate readOnly option directly does not write accepted
  const ro = checkGate(root, 't-ready', { readOnly: true });
  assert.equal(ro.ok, true);
  assert.equal(ro.status, 'ready');
  assert.equal(readGateRecord(root, 't-ready').accepted, undefined);

  // gateApprove refuses unconfirmed, records when confirmed
  await assert.rejects(async () => wb.handle('tool.gateApprove', { id: 't-full', stage: 'spec', confirmed: false }), /confirmation/i);
  assert.equal(readGateRecord(root, 't-full').approvals?.spec, undefined);
  const app = await wb.handle('tool.gateApprove', { id: 't-full', stage: 'spec', confirmed: true });
  assert.equal(app.ok, true);
  assert.ok(readGateRecord(root, 't-full').approvals?.spec?.at);
}

test('3. stageSkillSend types /mattpocock-skills:<skill> to Claude planner pane, blocks prompted pane, offers copy-only for Codex/Antigravity, and records no evidence', async (t) => {
  // Case A: Claude planner
  const { root, stateDir, fakeHome } = makeTempRepo(t, { planner: 'claude' });
  const f = makeFakeTerminalFactory();
  const wb = createWorkbench({ root, stateDirectory: stateDir, startTerminal: f.startTerminal, homeDir: fakeHome, roleDelivery: { delayMs: 5000, maxWaitMs: 6000, pollMs: 500 } });
  t.after(async () => { f.stopAll(); await wb.close(); });

  const claudePane = await wb.handle('tool.terminalStart', { agent: 'claude' });
  const sClaude = f.created[0].session;
  const before = sClaude.inputs.length;

  const sent = await wb.handle('tool.stageSkillSend', { skill: 'grill-with-docs' });
  assert.equal(sent.sent, true);
  assert.equal(sent.command, '/mattpocock-skills:grill-with-docs');
  assert.equal(sClaude.inputs.length, before + 1);
  assert.equal(sClaude.inputs.at(-1), '/mattpocock-skills:grill-with-docs\r');
  // Sending changes no stage and writes no gate evidence
  assert.equal(existsSync(join(root, '.jackalope', 'gate')), false);

  // Blocked (prompted) pane is refused and never typed into
  await wb.handle('tool.terminalInput', { id: claudePane.id, text: 'work', submit: true });
  sClaude.emitOutput('Approve? [y/n]: ');
  const beforeBlocked = sClaude.inputs.length;
  await assert.rejects(async () => wb.handle('tool.stageSkillSend', { skill: 'to-spec' }), /waiting at a prompt/i);
  assert.equal(sClaude.inputs.length, beforeBlocked);

  // Case B: Codex planner -> copy-only, never types
  const cRepo = makeTempRepo(t, { planner: 'codex' });
  const f2 = makeFakeTerminalFactory();
  const wb2 = createWorkbench({ root: cRepo.root, stateDirectory: cRepo.stateDir, startTerminal: f2.startTerminal, homeDir: cRepo.fakeHome, roleDelivery: { delayMs: 5000, maxWaitMs: 6000, pollMs: 500 } });
  t.after(async () => { f2.stopAll(); await wb2.close(); });
  await wb2.handle('tool.terminalStart', { agent: 'codex' });
  const beforeCodex = f2.created[0].session.inputs.length;
  const copyRes = await wb2.handle('tool.stageSkillSend', { skill: 'to-tickets' });
  assert.equal(copyRes.sent, false);
  assert.equal(copyRes.mode, 'copy');
  assert.equal(f2.created[0].session.inputs.length, beforeCodex);
});

test('4. Off: stageViewGet shows "not checked"; gateApprove and stageSkillSend are refused and write nothing', async (t) => {
  const { root, stateDir, fakeHome } = makeTempRepo(t, { enabled: false, planner: 'claude' });
  mkdirSync(join(root, '.agent', 'tasks'), { recursive: true });
  writeFileSync(join(root, '.agent', 'tasks', 't1.md'), '# Task t1\nPath: full\nBuilder: codex\nStage: align | done | ok\n', 'utf8');
  const f = makeFakeTerminalFactory();
  const wb = createWorkbench({ root, stateDirectory: stateDir, startTerminal: f.startTerminal, homeDir: fakeHome });
  t.after(async () => { f.stopAll(); await wb.close(); });
  await wb.handle('tool.terminalStart', { agent: 'claude' });

  const view = await wb.handle('tool.stageViewGet', {});
  assert.equal(view.enabled, false);
  assert.equal(view.tasks[0].gate.status, 'not checked');
  assert.equal(view.planner.canSend, false);
  await assert.rejects(async () => wb.handle('tool.gateApprove', { id: 't1', stage: 'spec', confirmed: true }), /Orchestration is off/i);
  await assert.rejects(async () => wb.handle('tool.stageSkillSend', { skill: 'handoff' }), /Orchestration is off/i);
  assert.equal(existsSync(gateRecordPath(root, 't1')), false);
});

test('5. showStageViewDialog renders no skills section, asks for confirmation on Approve, and disabled controls when Off', async () => {
  class FakeEl {
    constructor(tag) { this.tagName = tag.toUpperCase(); this.children = []; this.attrs = {}; this.listeners = {}; this.disabled = false; this.textContent = ''; this.open = false; this.className = ''; }
    setAttribute(k, v) { this.attrs[k] = String(v); }
    append(...nodes) { this.children.push(...nodes); }
    replaceChildren(...nodes) { this.children = [...nodes]; }
    addEventListener(type, fn) { (this.listeners[type] ??= []).push(fn); }
    showModal() { this.open = true; }
    close() { this.open = false; }
    findAll(pred, out = []) {
      if (pred(this)) out.push(this);
      for (const c of this.children) if (c instanceof FakeEl) c.findAll(pred, out);
      return out;
    }
  }
  const origDoc = globalThis.document;
  const body = new FakeEl('body');
  globalThis.document = { body, createElement: (tag) => new FakeEl(tag), getElementById: (id) => body.findAll((n) => n.id === id)[0] ?? null };
  try {
    let approvedSpec = false;
    let enabled = true;
    const calls = [];
    const post = async (action, payload) => {
      calls.push({ action, payload });
      if (action === 'tool.stageViewGet') {
        return {
          enabled,
          workflow: 'engineering-loop',
          skillVersions: { claude: '1.3.2', codex: '1.3.2', agy: '1.3.1' },
          stageSkills: ['grill-with-docs', 'to-spec'],
          planner: { agent: 'codex', paneId: null, state: null, canSend: false },
          tasks: [{
            id: 't1', path: 'full', blockedBy: [], stages: [{ name: 'spec', status: 'done', detail: 'spec.md' }],
            approvals: { spec: approvedSpec, tickets: false },
            gate: enabled ? { ok: false, status: 'failed', reasons: ['Missing approval'] } : { ok: false, skipped: true, status: 'not checked', reasons: [] },
          }],
        };
      }
      if (action === 'tool.gateApprove') { approvedSpec = true; return { ok: true }; }
      return {};
    };

    // Cancel confirmation -> does not call tool.gateApprove
    await showStageViewDialog({ folderName: 'demo', rangeId: 'r1', post, tell: () => {}, confirmFn: () => false });
    const dlg = globalThis.document.getElementById('jackalope-stage-dialog');
    assert.equal(dlg.findAll((n) => n.className.startsWith('stage-skill')).length, 0, 'no skills section');

    const approveSpecBtn = dlg.findAll((n) => n.tagName === 'BUTTON' && n.textContent === 'Approve spec')[0];
    await approveSpecBtn.listeners.click[0]();
    assert.equal(calls.some((c) => c.action === 'tool.gateApprove'), false);

    // Confirm -> calls tool.gateApprove
    await showStageViewDialog({ folderName: 'demo', rangeId: 'r1', post, tell: () => {}, confirmFn: () => true });
    const approveSpecBtn2 = dlg.findAll((n) => n.tagName === 'BUTTON' && n.textContent === 'Approve spec')[0];
    await approveSpecBtn2.listeners.click[0]();
    assert.equal(calls.some((c) => c.action === 'tool.gateApprove' && c.payload.confirmed === true), true);

    // Off -> Approve buttons disabled and "not checked" shown
    enabled = false;
    await showStageViewDialog({ folderName: 'demo', rangeId: 'r1', post, tell: () => {}, confirmFn: () => true });
    const badges = dlg.findAll((n) => n.className.includes('stage-badge'));
    assert.equal(badges[0].textContent, 'not checked');
    const approveTicketsBtn = dlg.findAll((n) => n.tagName === 'BUTTON' && n.textContent === 'Approve tickets')[0];
    assert.equal(approveTicketsBtn.disabled, true);
  } finally {
    globalThis.document = origDoc;
  }
});

test('6. showStageViewDialog shows before-sealing rows, weak-proof summaries, and automatic archive banner', async () => {
  class FakeEl {
    constructor(tag) { this.tagName = tag.toUpperCase(); this.children = []; this.attrs = {}; this.listeners = {}; this.disabled = false; this.textContent = ''; this.open = false; this.className = ''; }
    setAttribute(k, v) { this.attrs[k] = String(v); }
    append(...nodes) { this.children.push(...nodes); }
    replaceChildren(...nodes) { this.children = [...nodes]; }
    addEventListener(type, fn) { (this.listeners[type] ??= []).push(fn); }
    showModal() { this.open = true; }
    close() { this.open = false; }
    findAll(pred, out = []) {
      if (pred(this)) out.push(this);
      for (const c of this.children) if (c instanceof FakeEl) c.findAll(pred, out);
      return out;
    }
  }
  const origDoc = globalThis.document;
  const body = new FakeEl('body');
  globalThis.document = { body, createElement: (tag) => new FakeEl(tag), getElementById: (id) => body.findAll((n) => n.id === id)[0] ?? null };
  try {
    const calls = [];
    const post = async (action, payload) => {
      calls.push({ action, payload });
      if (action === 'tool.stageViewGet') {
        return {
          enabled: true,
          archivedOldCount: 3,
          planner: { agent: 'claude', paneId: null, state: null, canSend: false },
          tasks: [
            {
              id: 't-weak',
              path: 'small',
              blockedBy: [],
              stages: [{ name: 'review', status: 'done', detail: 'ok' }],
              gate: {
                ok: true,
                status: 'accepted',
                reasons: [],
                warnings: [
                  'No frozen checks are recorded for this task.',
                  'Reviewer identity is declared rather than confirmed by terminal.',
                ],
              },
            },
            {
              id: 't-legacy',
              path: 'small',
              blockedBy: [],
              beforeSealing: true,
              stages: [{ name: 'verify', status: 'done', detail: 'ok' }],
              gate: {
                ok: false,
                status: 'failed',
                beforeSealing: true,
                reasons: ['Made before sealing: verify may be older records created before sealing.'],
                warnings: [],
              },
            },
          ],
        };
      }
      if (action === 'tool.gateArchiveOld') return { ok: true };
      return {};
    };

    await showStageViewDialog({ folderName: 'demo', rangeId: 'r1', post, tell: () => {}, confirmFn: () => true });
    assert.equal(calls[0].action, 'tool.stageViewGet');
    assert.equal(calls[0].payload.archiveOld, true);

    const dlg = globalThis.document.getElementById('jackalope-stage-dialog');
    const notice = dlg.findAll((n) => n.className === 'stage-archive-notice')[0];
    assert.ok(notice);
    assert.match(notice.textContent, /Archived 3 old before-sealing records/);

    const lines = dlg.findAll((n) => n.className === 'stage-line').map((n) => n.textContent);
    assert.ok(lines.includes('Accepted, 2 weak points'));
    assert.ok(lines.some((l) => /Made before sealing/i.test(l)));

    const weakItems = dlg.findAll((n) => n.className === 'stage-weak-points')[0].children.map((n) => n.textContent);
    assert.equal(weakItems.length, 2);

    const archiveBtn = dlg.findAll((n) => n.tagName === 'BUTTON' && n.textContent === 'Archive old record')[0];
    assert.ok(archiveBtn);
    await archiveBtn.listeners.click[0]();
    assert.ok(calls.some((c) => c.action === 'tool.gateArchiveOld' && c.payload.id === 't-legacy' && c.payload.confirmed === true));
  } finally {
    globalThis.document = origDoc;
  }
});
