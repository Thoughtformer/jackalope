import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import {
  archiveOldGateRecord,
  autoArchiveOldGateRecords,
  checkGate,
  computeDiffHash,
  freezeGate,
  gateArchiveDir,
  gateRecordPath,
  isBeforeSealingRecord,
  listGateTasks,
  receiptView,
  reviewGate,
  verifyGate,
} from '../src/gate.mjs';
import { appSigner } from '../src/app-seal.mjs';
import { createWorkbench } from '../src/workbench.mjs';
import { showStageViewDialog, summarizeTask, weakProofPoints } from '../public/stage-view.mjs';
import { removeTempSync } from './remove-temp.mjs';

const DECLARED = { ancestors: [], runHc: () => '{"terminals":[]}' };
const TERMINAL_AGY = {
  ancestors: [4242],
  runHc: (args) => (args[0] === 'ls'
    ? JSON.stringify({ terminals: [{ address: 't1', agent: 'agy', pid: 4242 }] })
    : JSON.stringify({ pid: 4242 })),
};
const PASS = async () => ({ ran: true, passed: true, exitCode: 0, command: 'verify', output: 'ok' });

function makeTempProject(t, { twoAgent = false } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'jk-archive-'));
  const root = join(dir, 'project');
  const stateDir = join(dir, 'state');
  const homeDir = join(dir, 'home');
  for (const sub of ['src', 'test', '.agent/tasks', '.agent/results']) mkdirSync(join(root, sub), { recursive: true });
  mkdirSync(stateDir, { recursive: true });
  mkdirSync(homeDir, { recursive: true });
  t.after(() => { try { removeTempSync(dir); } catch {} });

  execFileSync('git', ['init', '-q'], { cwd: root, windowsHide: true });
  execFileSync('git', ['config', 'user.name', 'Test'], { cwd: root, windowsHide: true });
  execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: root, windowsHide: true });
  writeFileSync(join(root, 'src', 'app.mjs'), 'export const v = 1;\n', 'utf8');
  writeFileSync(join(root, 'test', 'acc.test.mjs'), 'import { test } from "node:test"; test("ok", () => {});\n', 'utf8');
  writeFileSync(join(root, 'jackalope.toml'), twoAgent
    ? [
      'verify_command = ["node", "-e", "process.exit(0)"]',
      'agents = ["claude", "codex"]',
      '[team]',
      'enabled = true',
      'workflow = "engineering-loop"',
      'orchestrator = "claude"',
      'planner = "claude"',
      'builder = "codex"',
      'reviewer = "claude"',
      '',
    ].join('\n')
    : [
      'verify_command = ["node", "-e", "process.exit(0)"]',
      'agents = ["claude", "codex", "agy", "grok"]',
      '[team]',
      'enabled = true',
      'workflow = "engineering-loop"',
      'orchestrator = "claude"',
      'planner = "grok"',
      'builder = "codex"',
      'reviewer = "agy"',
      '',
    ].join('\n'), 'utf8');
  execFileSync('git', ['add', '.'], { cwd: root, windowsHide: true });
  execFileSync('git', ['commit', '-q', '-m', 'init'], { cwd: root, windowsHide: true });
  return { dir, root, stateDir, homeDir };
}

function writeSmallTask(root, id, extra = []) {
  writeFileSync(join(root, '.agent', 'tasks', `${id}.md`), [
    `# Task: ${id}`,
    'Path: small',
    'Builder: codex',
    'Owned paths: src/**',
    ...extra,
    'Stage: scope | done | scoped',
    'Stage: build | done | built',
    'Stage: verify | done | verified',
    'Stage: review | done | reviewed',
    '',
  ].join('\n'), 'utf8');
  const learnFile = join(root, '.agent', 'learnings.md');
  let prev = '';
  try { prev = readFileSync(learnFile, 'utf8'); } catch {}
  if (!prev.includes(`- ${id}:`)) writeFileSync(learnFile, `${prev}- ${id}: none\n`, 'utf8');
}

function installFakeDom() {
  class FakeEl {
    constructor(tag) {
      this.tagName = tag.toUpperCase();
      this.children = [];
      this.listeners = {};
      this.disabled = false;
      this.textContent = '';
      this.open = false;
      this.className = '';
      this.id = '';
      this.dataset = {};
    }
    setAttribute(k, v) { this[k] = String(v); }
    prepend(...nodes) { this.children.unshift(...nodes); }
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
    fullText() {
      return [this.textContent, ...this.children.map((c) => (c instanceof FakeEl ? c.fullText() : String(c)))].filter(Boolean).join('\n');
    }
  }
  const previous = globalThis.document;
  const body = new FakeEl('body');
  globalThis.document = {
    body,
    hidden: false,
    createElement: (tag) => new FakeEl(tag),
    getElementById: (id) => body.findAll((n) => n.id === id)[0] ?? null,
  };
  return { body, restore: () => { globalThis.document = previous; } };
}

test('1. before-sealing record (no seal or kid anywhere) is shown as "made before sealing", archived to .jackalope/gate/archive/ via app-only button, and never deleted', async (t) => {
  const { root, stateDir, homeDir } = makeTempProject(t);
  writeSmallTask(root, 'legacy-1');
  mkdirSync(join(root, '.jackalope', 'gate'), { recursive: true });
  const legacyJson = `${JSON.stringify({
    id: 'legacy-1',
    approvals: { spec: { at: '2026-12-26T10:00:00.000Z' } },
    verify: { passed: true, exitCode: 0, diffHash: 'old', at: '2026-12-26T11:00:00.000Z' },
    review: { by: 'agy', standards: 'pass', spec: 'pass', diffHash: 'old', at: '2026-12-26T12:00:00.000Z' },
  }, null, 2)}\n`;
  writeFileSync(gateRecordPath(root, 'legacy-1'), legacyJson, 'utf8');

  assert.equal(isBeforeSealingRecord(root, 'legacy-1'), true);
  const checked = checkGate(root, 'legacy-1', { readOnly: true });
  assert.equal(checked.ok, false);
  assert.equal(checked.beforeSealing, true);
  assert.match(checked.reasons.join('\n'), /^Made before sealing:/m);
  assert.doesNotMatch(checked.reasons.join('\n'), /edited or written by hand/i);
  assert.doesNotMatch(checked.reasons.join('\n'), /delete/i);

  const summary = summarizeTask({ gate: checked, beforeSealing: true });
  assert.equal(summary.badge, 'made before sealing');
  assert.match(summary.line, /made before sealing/i);
  assert.doesNotMatch(summary.line, /delete/i);

  const receipt = receiptView(root, 'legacy-1');
  assert.match(receipt.text, /Made before sealing:/);
  assert.doesNotMatch(receipt.text, /edited or written by hand/i);

  // App-only enforcement: refuses without appSigner or without confirmed=true
  assert.equal(archiveOldGateRecord(root, 'legacy-1', { confirmed: true }).ok, false);
  assert.equal(archiveOldGateRecord(root, 'legacy-1', { confirmed: false, signer: appSigner(root) }).ok, false);
  assert.equal(existsSync(gateRecordPath(root, 'legacy-1')), true);

  const wb = createWorkbench({ root, stateDirectory: stateDir, homeDir });
  t.after(() => wb.close());
  await assert.rejects(() => wb.handle('tool.gateArchiveOld', { id: 'legacy-1', confirmed: false }), /confirm/i);

  const dom = installFakeDom();
  try {
    let confirmAnswer = false;
    const calls = [];
    const post = (action, payload) => { calls.push({ action, payload }); return wb.handle(action, payload ?? {}); };
    await showStageViewDialog({ folderName: 'demo', rangeId: undefined, post, tell: () => {}, confirmFn: () => confirmAnswer });
    const dialog = globalThis.document.getElementById('jackalope-stage-dialog');
    const archiveBtn = dialog.findAll((n) => n.tagName === 'BUTTON' && n.textContent === 'Archive old record')[0];
    assert.ok(archiveBtn, 'Archive old record button is shown for before-sealing record');

    // Declining confirmation leaves file untouched
    await archiveBtn.listeners.click[0]();
    assert.equal(existsSync(gateRecordPath(root, 'legacy-1')), true);

    // Confirming moves file to .jackalope/gate/archive/legacy-1.json without deleting content
    confirmAnswer = true;
    await archiveBtn.listeners.click[0]();
    assert.equal(existsSync(gateRecordPath(root, 'legacy-1')), false);
    const archivedPath = join(gateArchiveDir(root), 'legacy-1.json');
    assert.equal(existsSync(archivedPath), true);
    assert.equal(readFileSync(archivedPath, 'utf8'), legacyJson);

    // If a second before-sealing record with same id is archived, neither file is overwritten or deleted
    writeFileSync(gateRecordPath(root, 'legacy-1'), legacyJson.replace('2026-12-26T12', '2026-12-26T13'), 'utf8');
    const second = await wb.handle('tool.gateArchiveOld', { id: 'legacy-1', confirmed: true });
    assert.equal(second.ok, true);
    assert.equal(readFileSync(archivedPath, 'utf8'), legacyJson);
    assert.equal(existsSync(join(gateArchiveDir(root), 'legacy-1.1.json')), true);
  } finally {
    dom.restore();
  }
});

test('2. any record with a seal that does not verify (or any kid/seal property) is NEVER shown as before-sealing and NEVER archived by button or automatically', async (t) => {
  const { root, stateDir, homeDir } = makeTempProject(t);
  writeSmallTask(root, 'sealed-bad');
  await verifyGate(root, 'sealed-bad', { runVerify: PASS });
  const original = JSON.parse(readFileSync(gateRecordPath(root, 'sealed-bad'), 'utf8'));

  const variants = [
    ['tampered-body', (() => { const r = structuredClone(original); r.verify.output = 'forged'; return r; })()],
    ['stripped-seal-with-kid', (() => { const r = structuredClone(original); delete r.verify.seal; return r; })()],
    ['null-seal-no-kid', (() => { const r = structuredClone(original); r.verify.seal = null; delete r.verify.kid; return r; })()],
    ['empty-seal-no-kid', (() => { const r = structuredClone(original); r.verify.seal = ''; delete r.verify.kid; return r; })()],
    ['mixed-sealed-and-unsealed', (() => {
      const r = structuredClone(original);
      r.review = { by: 'agy', standards: 'pass', spec: 'pass', diffHash: r.verify.diffHash, at: '2026-01-01T00:00:00.000Z' };
      return r;
    })()],
  ];

  const wb = createWorkbench({ root, stateDirectory: stateDir, homeDir });
  t.after(() => wb.close());

  for (const [name, mutated] of variants) {
    const id = `bad-${name}`;
    writeSmallTask(root, id);
    if (mutated.verify) mutated.verify.at = '2026-01-01T00:00:00.000Z';
    mutated.id = id;
    writeFileSync(gateRecordPath(root, id), `${JSON.stringify(mutated, null, 2)}\n`, 'utf8');

    assert.equal(isBeforeSealingRecord(root, id), false, `${name} must not be classified before-sealing`);
    assert.equal(archiveOldGateRecord(root, id, { confirmed: true, signer: appSigner(root) }).ok, false, `${name} must refuse manual archive`);
    await assert.rejects(() => wb.handle('tool.gateArchiveOld', { id, confirmed: true }), /seal|cannot be archived/i);
  }

  // Corrupt JSON file is also never archived
  writeSmallTask(root, 'bad-json');
  writeFileSync(gateRecordPath(root, 'bad-json'), '{not-json', 'utf8');
  assert.equal(isBeforeSealingRecord(root, 'bad-json'), false);
  assert.equal(archiveOldGateRecord(root, 'bad-json', { confirmed: true, signer: appSigner(root) }).ok, false);

  // Automatic sweep >7 days later must archive 0 of these records
  const sweep = autoArchiveOldGateRecords(root, { now: Date.parse('2026-12-28T12:00:00.000Z') });
  assert.equal(sweep.count, 0);
  for (const [name] of variants) {
    assert.equal(existsSync(gateRecordPath(root, `bad-${name}`)), true, `bad-${name} must remain in .jackalope/gate/`);
  }
  assert.equal(existsSync(gateRecordPath(root, 'bad-json')), true);

  // UI renders NO "Archive old record" button for any of them
  const dom = installFakeDom();
  try {
    await showStageViewDialog({
      folderName: 'demo',
      rangeId: undefined,
      post: (action, payload) => wb.handle(action, payload ?? {}),
      tell: () => {},
      confirmFn: () => true,
    });
    const dialog = globalThis.document.getElementById('jackalope-stage-dialog');
    const archiveBtns = dialog.findAll((n) => n.tagName === 'BUTTON' && n.textContent === 'Archive old record');
    assert.equal(archiveBtns.length, 0, 'tampered/unverified records must never show Archive old record button');
  } finally {
    dom.restore();
  }
});

test('3. automatic archive on Tasks list load runs at most once a day per project, archives before-sealing records >7 days old, and reports count on screen', async (t) => {
  const projA = makeTempProject(t);
  const projB = makeTempProject(t);
  const baseNow = Date.parse('2026-12-28T12:00:00.000Z');
  const isoDaysAgo = (days) => new Date(baseNow - days * 86_400_000).toISOString();

  mkdirSync(join(projA.root, '.jackalope', 'gate'), { recursive: true });
  for (const id of ['old-a1', 'old-a2', 'fresh-a', 'tampered-a', 'old-a3']) writeSmallTask(projA.root, id);

  // old-a1: newest event 8 days old (> 7 days) -> archive
  writeFileSync(gateRecordPath(projA.root, 'old-a1'), JSON.stringify({
    id: 'old-a1',
    verify: { passed: true, exitCode: 0, at: isoDaysAgo(10) },
    review: { by: 'agy', standards: 'pass', spec: 'pass', at: isoDaysAgo(8) },
  }), 'utf8');
  // old-a2: newest event 20 days old (> 7 days) -> archive
  writeFileSync(gateRecordPath(projA.root, 'old-a2'), JSON.stringify({
    id: 'old-a2',
    verify: { passed: true, exitCode: 0, at: isoDaysAgo(20) },
  }), 'utf8');
  // fresh-a: verify 15 days old, but review 3 days old (newest event <= 7 days) -> keep
  writeFileSync(gateRecordPath(projA.root, 'fresh-a'), JSON.stringify({
    id: 'fresh-a',
    verify: { passed: true, exitCode: 0, at: isoDaysAgo(15) },
    review: { by: 'agy', standards: 'pass', spec: 'pass', at: isoDaysAgo(3) },
  }), 'utf8');
  // tampered-a: sealed then tampered, 30 days old -> NEVER archive
  await verifyGate(projA.root, 'tampered-a', { runVerify: PASS });
  const tamperedRec = JSON.parse(readFileSync(gateRecordPath(projA.root, 'tampered-a'), 'utf8'));
  tamperedRec.verify.at = isoDaysAgo(30);
  tamperedRec.verify.output = 'tampered';
  writeFileSync(gateRecordPath(projA.root, 'tampered-a'), JSON.stringify(tamperedRec), 'utf8');

  const wbA = createWorkbench({ root: projA.root, stateDirectory: projA.stateDir, homeDir: projA.homeDir });
  t.after(() => wbA.close());

  let currentNow = baseNow;
  const dom = installFakeDom();
  try {
    const notices = [];
    const postA = (action, payload) => wbA.handle(action, action === 'tool.stageViewGet' ? { ...payload, now: currentNow } : (payload ?? {}));
    await showStageViewDialog({ folderName: 'projA', rangeId: undefined, post: postA, tell: (m) => notices.push(m), confirmFn: () => true });
    const dialog = globalThis.document.getElementById('jackalope-stage-dialog');

    assert.equal(existsSync(gateRecordPath(projA.root, 'old-a1')), false);
    assert.equal(existsSync(join(gateArchiveDir(projA.root), 'old-a1.json')), true);
    assert.equal(existsSync(gateRecordPath(projA.root, 'old-a2')), false);
    assert.equal(existsSync(join(gateArchiveDir(projA.root), 'old-a2.json')), true);
    assert.equal(existsSync(gateRecordPath(projA.root, 'fresh-a')), true, 'record with newest event <=7d stays');
    assert.equal(existsSync(gateRecordPath(projA.root, 'tampered-a')), true, 'tampered sealed record never archived');
    assert.match(dialog.fullText(), /Archived 2 old before-sealing records/i);
    assert.ok(notices.some((m) => /Archived 2/i.test(m)));

    // Add old-a3 (14 days old) and reload 2 hours later on same day -> skipped (at most once a day)
    writeFileSync(gateRecordPath(projA.root, 'old-a3'), JSON.stringify({
      id: 'old-a3',
      verify: { passed: true, exitCode: 0, at: isoDaysAgo(14) },
    }), 'utf8');
    currentNow = baseNow + 2 * 3600_000;
    await showStageViewDialog({ folderName: 'projA', rangeId: undefined, post: postA, tell: () => {}, confirmFn: () => true });
    assert.equal(existsSync(gateRecordPath(projA.root, 'old-a3')), true, 'same-day reload does not run a second sweep');

    // Another project (projB) at the exact same time has its own once-a-day schedule
    mkdirSync(join(projB.root, '.jackalope', 'gate'), { recursive: true });
    writeSmallTask(projB.root, 'old-b1');
    writeFileSync(gateRecordPath(projB.root, 'old-b1'), JSON.stringify({
      id: 'old-b1',
      verify: { passed: true, exitCode: 0, at: isoDaysAgo(12) },
    }), 'utf8');
    const wbB = createWorkbench({ root: projB.root, stateDirectory: projB.stateDir, homeDir: projB.homeDir });
    t.after(() => wbB.close());
    const viewB = await wbB.handle('tool.stageViewGet', { archiveOld: true, now: currentNow });
    assert.equal(viewB.archivedOldCount, 1);
    assert.equal(existsSync(join(gateArchiveDir(projB.root), 'old-b1.json')), true);

    // Reload projA >24 hours later -> archives old-a3 and reports 1 record on screen
    currentNow = baseNow + 86_400_000 + 1000;
    await showStageViewDialog({ folderName: 'projA', rangeId: undefined, post: postA, tell: () => {}, confirmFn: () => true });
    assert.equal(existsSync(gateRecordPath(projA.root, 'old-a3')), false);
    assert.equal(existsSync(join(gateArchiveDir(projA.root), 'old-a3.json')), true);
    assert.match(dialog.fullText(), /Archived 1 old before-sealing record\b/i);
  } finally {
    dom.restore();
  }
});

test('4. weak proof points are counted in the row ("Accepted, 2 weak points" / "Ready, ...") and listed when opened without changing acceptance rules', async (t) => {
  const { root, stateDir, homeDir } = makeTempProject(t);

  // Task A: strong proof (frozen checks + exercise_command + terminal-confirmed independent reviewer agy) -> 0 weak points
  writeSmallTask(root, 't-strong', [
    'acceptance_paths: test/acc.test.mjs',
    'exercise_command: ["node", "-e", "process.exit(0)"]',
  ]);
  assert.equal(freezeGate(root, 't-strong').ok, true);
  assert.equal((await verifyGate(root, 't-strong', { runVerify: PASS, runCommand: PASS })).ok, true);
  assert.equal(reviewGate(root, 't-strong', { by: 'agy', standards: 'pass', spec: 'pass', ...TERMINAL_AGY }).ok, true);
  const strongAccepted = checkGate(root, 't-strong');
  assert.equal(strongAccepted.ok, true);
  assert.equal(weakProofPoints({ gate: strongAccepted }).length, 0);
  assert.equal(summarizeTask({ gate: strongAccepted }).line, 'Tested, reviewed and accepted.');

  // Task B: accepted with 2 weak points (no exercise_command + declared reviewer; has frozen checks & independent reviewer)
  writeSmallTask(root, 't-weak2', ['acceptance_paths: test/acc.test.mjs']);
  assert.equal(freezeGate(root, 't-weak2').ok, true);
  assert.equal((await verifyGate(root, 't-weak2', { runVerify: PASS, runCommand: PASS })).ok, true);
  assert.equal(reviewGate(root, 't-weak2', { by: 'agy', standards: 'pass', spec: 'pass', ...DECLARED }).ok, true);
  const readyWeak2 = checkGate(root, 't-weak2', { readOnly: true });
  assert.equal(readyWeak2.ok, true);
  assert.equal(readyWeak2.status, 'ready');
  assert.equal(summarizeTask({ gate: readyWeak2 }).line, 'Ready, 2 weak points');

  const acceptedWeak2 = checkGate(root, 't-weak2');
  assert.equal(acceptedWeak2.ok, true);
  assert.equal(acceptedWeak2.status, 'accepted');
  assert.equal(summarizeTask({ gate: acceptedWeak2 }).line, 'Accepted, 2 weak points');
  assert.equal(summarizeTask({ gate: acceptedWeak2 }).badge, 'accepted, 2 weak points');

  // Task C: ready with all 4 weak points (no frozen checks, no exercise command, declared reviewer, reviewer is orchestrator claude)
  writeSmallTask(root, 't-weak4');
  assert.equal((await verifyGate(root, 't-weak4', { runVerify: PASS })).ok, true);
  assert.equal(reviewGate(root, 't-weak4', { by: 'claude', standards: 'pass', spec: 'pass', ...DECLARED }).ok, true);
  const readyWeak4 = checkGate(root, 't-weak4', { readOnly: true });
  assert.equal(readyWeak4.ok, true, 'acceptance rule unchanged');
  assert.equal(weakProofPoints({ gate: readyWeak4 }).length, 4);
  assert.equal(summarizeTask({ gate: readyWeak4 }).line, 'Ready, 4 weak points');

  // 2-agent team where reviewer is also planner: still accepted, weak point recorded
  const two = makeTempProject(t, { twoAgent: true });
  writeSmallTask(two.root, 't-two', [
    'acceptance_paths: test/acc.test.mjs',
    'exercise_command: ["node", "-e", "process.exit(0)"]',
  ]);
  assert.equal(freezeGate(two.root, 't-two').ok, true);
  assert.equal((await verifyGate(two.root, 't-two', { runVerify: PASS, runCommand: PASS })).ok, true);
  const TERMINAL_CLAUDE = {
    ancestors: [5151],
    runHc: () => JSON.stringify({ terminals: [{ address: 't2', agent: 'claude', pid: 5151 }] }),
  };
  assert.equal(reviewGate(two.root, 't-two', { by: 'claude', standards: 'pass', spec: 'pass', ...TERMINAL_CLAUDE }).ok, true);
  const twoChecked = checkGate(two.root, 't-two');
  assert.equal(twoChecked.ok, true);
  assert.equal(summarizeTask({ gate: twoChecked }).line, 'Accepted, 1 weak point');
  assert.match(weakProofPoints({ gate: twoChecked })[0], /also the planner/i);

  // Verify UI renders row summary and lists weak points when opened
  const wb = createWorkbench({ root, stateDirectory: stateDir, homeDir });
  t.after(() => wb.close());
  const dom = installFakeDom();
  try {
    await showStageViewDialog({
      folderName: 'demo',
      rangeId: undefined,
      post: (action, payload) => wb.handle(action, payload ?? {}),
      tell: () => {},
      confirmFn: () => true,
    });
    const dialog = globalThis.document.getElementById('jackalope-stage-dialog');
    const lines = dialog.findAll((n) => n.className === 'stage-line').map((n) => n.textContent);
    assert.ok(lines.includes('Tested, reviewed and accepted.'));
    assert.ok(lines.includes('Accepted, 2 weak points'));
    assert.ok(lines.includes('Ready, 4 weak points'));

    const weakLists = dialog.findAll((n) => n.className === 'stage-weak-points');
    assert.equal(weakLists.length, 2, 'only the 2 weak-proof tasks render weak-point lists');
    const allWeakText = weakLists.map((n) => n.fullText()).join('\n');
    assert.match(allWeakText, /No frozen checks/i);
    assert.match(allWeakText, /No exercise command/i);
    assert.match(allWeakText, /only declared/i);
    assert.match(allWeakText, /also the orchestrator/i);
  } finally {
    dom.restore();
  }
});

test('5. cached listGateTasks matches standalone checkGate/computeDiffHash across modified, unowned, untracked, and staged-add/rename files, and stageViewGet loads under 1.5s', async (t) => {
  const { root, stateDir, homeDir } = makeTempProject(t);
  mkdirSync(join(root, 'src', 'sub'), { recursive: true });
  for (let i = 0; i < 12; i += 1) {
    writeFileSync(join(root, 'src', `m${i}.mjs`), `export const x = ${i};\n`, 'utf8');
  }
  writeFileSync(join(root, 'src', 'sub', 'a b.mjs'), 'export const space = 1;\n', 'utf8');
  writeFileSync(join(root, 'README.md'), 'base\n', 'utf8');
  execFileSync('git', ['add', '.'], { cwd: root, windowsHide: true });
  execFileSync('git', ['commit', '-q', '-m', 'seed files'], { cwd: root, windowsHide: true });

  // 12 gated tasks with distinct owned_paths + 100 plain tasks
  const gatedIds = [];
  for (let i = 0; i < 12; i += 1) {
    const id = `gated-${i}`;
    gatedIds.push(id);
    const owned = i === 11 ? '-' : `src/m${i}.mjs, src/sub/**`;
    writeSmallTask(root, id, [`Owned paths: ${owned}`]);
    await verifyGate(root, id, { runVerify: PASS });
    reviewGate(root, id, { by: 'agy', standards: 'pass', spec: 'pass', ...DECLARED });
  }
  for (let i = 0; i < 100; i += 1) {
    writeFileSync(join(root, '.agent', 'tasks', `plain-${i}.md`), `# Plain ${i}\nGoal: note ${i}\n`, 'utf8');
    writeFileSync(join(root, '.agent', 'results', `plain-${i}.md`), `# Result ${i}\nCompleted item ${i}.\n`, 'utf8');
  }

  // Dirty multiple owned files, path-with-spaces, unowned README.md, and untracked file
  for (let i = 0; i < 6; i += 1) {
    writeFileSync(join(root, 'src', `m${i}.mjs`), `export const x = ${i + 100};\n`, 'utf8');
  }
  writeFileSync(join(root, 'src', 'sub', 'a b.mjs'), 'export const space = 2;\n', 'utf8');
  writeFileSync(join(root, 'README.md'), 'unowned edit\n', 'utf8');
  writeFileSync(join(root, 'src', 'untracked.mjs'), 'export const u = 1;\n', 'utf8');

  const wb = createWorkbench({ root, stateDirectory: stateDir, homeDir });
  t.after(() => wb.close());
  // Warm one-time process capability/key lookup, then time full stageViewGet
  await wb.handle('tool.stageViewGet', {});
  const t0 = performance.now();
  const view = await wb.handle('tool.stageViewGet', { archiveOld: true });
  const elapsedMs = performance.now() - t0;
  assert.equal(view.tasks.length, 112);
  assert.ok(elapsedMs < 1500, `expected stageViewGet < 1500ms, took ${Math.round(elapsedMs)}ms`);

  // Verify every gated task's gate result & diffHash matches standalone uncached checkGate
  for (const id of gatedIds) {
    const fromList = view.tasks.find((row) => row.id === id).gate;
    const standalone = checkGate(root, id, { readOnly: true });
    assert.equal(fromList.diffHash, standalone.diffHash, `diffHash mismatch for ${id}`);
    assert.deepEqual(fromList, standalone, `gate result mismatch for ${id}`);
  }

  // Also test fallback when staged new/renamed files exist
  writeFileSync(join(root, 'src', 'brand-new.mjs'), 'export const n = 1;\n', 'utf8');
  execFileSync('git', ['add', 'src/brand-new.mjs'], { cwd: root, windowsHide: true });
  execFileSync('git', ['mv', 'src/m10.mjs', 'src/m10-renamed.mjs'], { cwd: root, windowsHide: true });
  const afterRename = listGateTasks(root);
  for (const row of afterRename) {
    const standalone = checkGate(root, row.id, { readOnly: true });
    assert.equal(row.gate.diffHash, standalone.diffHash, `post-rename diffHash mismatch for ${row.id}`);
    assert.deepEqual(row.gate, standalone, `post-rename gate mismatch for ${row.id}`);
  }
  assert.equal(computeDiffHash(root, []), checkGate(root, 'gated-11', { readOnly: true }).diffHash);
});
