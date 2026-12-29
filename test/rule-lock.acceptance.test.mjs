import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import * as gate from '../src/gate.mjs';
import { createWorkbench } from '../src/workbench.mjs';
import { showStageViewDialog } from '../public/stage-view.mjs';
import { removeTempSync } from './remove-temp.mjs';

const CLI = join(process.cwd(), 'bin', 'jackalope.mjs');
const ID = 'lock-test';
const config = [
  'verify_command = ["node", "-e", "process.exit(0)"]',
  'verify_timeout_seconds = 60',
  'agents = ["claude", "codex", "agy"]',
  '[team]', 'enabled = true', 'orchestrator = "claude"', 'builder = "codex"', 'reviewer = "agy"', '',
].join('\n');
const task = [
  '# Task lock-test', 'Protect the original intent.', 'Risk: high', 'Path: small', 'Builder: codex',
  'Owned paths: src/**', 'acceptance_paths: test/acceptance.test.mjs',
  'exercise_command: ["node", "-e", "process.exit(0)"]',
  'Stage: scope | done | scoped', 'Stage: build | done | built',
  'Stage: verify | done | verified', 'Stage: review | done | reviewed', '',
].join('\n');

function fixture(t, { planned = true, enabled = true } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'jk-rules-'));
  const root = join(dir, 'project');
  for (const path of ['.agent/tasks', 'src', 'test']) mkdirSync(join(root, path), { recursive: true });
  writeFileSync(join(root, 'jackalope.toml'), enabled ? config : config.replace('enabled = true', 'enabled = false'));
  writeFileSync(join(root, '.agent', 'tasks', `${ID}.md`), planned ? task : '# Task lock-test\nProtect the original intent.\n');
  writeFileSync(join(root, 'src', 'app.mjs'), 'export const value = 1;\n');
  writeFileSync(join(root, 'test', 'acceptance.test.mjs'), 'import { test } from "node:test"; test("ok", () => {});\n');
  t.after(() => removeTempSync(dir));
  return root;
}

function mutate(path, from, to) {
  const value = readFileSync(path, 'utf8');
  assert.ok(value.includes(from), `fixture must contain ${from}`);
  writeFileSync(path, value.replace(from, to));
}

function cli(root, args, input = '') {
  return spawnSync(process.execPath, [CLI, ...args, '--cwd', root], { input, encoding: 'utf8', windowsHide: true });
}

function snapshot(dir) {
  if (!existsSync(dir)) return null;
  return readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name)).map((entry) => {
    const path = join(dir, entry.name);
    return [entry.name, entry.isDirectory() ? snapshot(path) : readFileSync(path, 'base64')];
  });
}

test('rule lock detects every altered rule even after gate record deletion and disabling orchestration', (t) => {
  const root = fixture(t);
  assert.equal(typeof gate.startGate, 'function', 'startGate must be provided');
  assert.equal(gate.startGate(root, ID).ok, true);
  assert.equal(existsSync(join(root, '.jackalope', 'locks')), true, 'temporary projects keep locks under .jackalope/locks');
  const project = join(root, 'jackalope.toml');
  const plan = join(root, '.agent', 'tasks', `${ID}.md`);
  mutate(project, 'enabled = true', 'enabled = false');
  mutate(project, 'process.exit(0)', 'process.exit(1)');
  mutate(project, 'verify_timeout_seconds = 60', 'verify_timeout_seconds = 10');
  mutate(project, 'builder = "codex"', 'builder = "agy"');
  mutate(plan, 'Risk: high\n', '');
  mutate(plan, 'acceptance_paths: test/acceptance.test.mjs', 'acceptance_paths: test/other.test.mjs');
  mutate(plan, 'Owned paths: src/**', 'Owned paths: test/**');
  mutate(plan, 'exercise_command: ["node", "-e", "process.exit(0)"]', 'exercise_command: ["node", "-e", "process.exit(1)"]');
  rmSync(gate.gateRecordPath(root, ID), { force: true });
  const result = gate.checkGate(root, ID, { readOnly: true });
  assert.equal(result.ok, false);
  assert.notEqual(result.status, 'not checked');
  const reasons = result.reasons.join('\n');
  for (const field of [/orchestration|enabled/i, /verify.command/i, /verify.timeout/i, /team/i, /risk/i, /acceptance.paths/i, /owned.paths/i, /exercise.command/i]) assert.match(reasons, field);
});

test('first gate write locks project settings and each task field when first stated', async (t) => {
  const root = fixture(t, { planned: false });
  assert.equal(gate.askGate(root, ID, { by: 'agy', asked: 'Keep the original intention.', ancestors: [], runHc: () => '{"terminals":[]}' }).ok, true);
  writeFileSync(join(root, '.agent', 'tasks', `${ID}.md`), task);
  const result = await gate.verifyGate(root, ID, { runVerify: async () => ({ ran: true, passed: true, exitCode: 0, command: 'verify', output: '' }), runCommand: async () => ({ ran: true, passed: true, exitCode: 0, command: 'exercise', output: '' }) });
  assert.equal(result.ok, true);
  mutate(join(root, '.agent', 'tasks', `${ID}.md`), 'Risk: high', 'Risk: low');
  assert.match(gate.checkGate(root, ID, { readOnly: true }).reasons.join('\n'), /risk.*(changed|lock)|(?:changed|lock).*risk/i);

  const noRisk = fixture(t);
  mutate(join(noRisk, '.agent', 'tasks', `${ID}.md`), 'Risk: high\n', '');
  assert.equal(gate.reviewGate(noRisk, ID, { by: 'agy', standards: 'pass', spec: 'pass', ancestors: [], runHc: () => '{"terminals":[]}' }).ok, true);
  mutate(join(noRisk, '.agent', 'tasks', `${ID}.md`), 'Path: small', 'Risk: high\nPath: small');
  assert.match(gate.checkGate(noRisk, ID, { readOnly: true }).reasons.join('\n'), /risk.*(changed|lock)|(?:changed|lock).*risk/i);
});

test('only confirmed app approval accepts changed rules and the CLI always refuses', async (t) => {
  const root = fixture(t);
  assert.equal(typeof gate.startGate, 'function');
  assert.equal(typeof gate.approveRules, 'function');
  assert.equal(gate.startGate(root, ID).ok, true);
  mutate(join(root, 'jackalope.toml'), 'verify_timeout_seconds = 60', 'verify_timeout_seconds = 90');
  const { appSigner } = await import('../src/app-seal.mjs');
  const refused = gate.approveRules(root, ID, { confirmed: false, signer: appSigner(root) });
  assert.equal(refused.ok, false);
  const shell = cli(root, ['gate', 'approve-rules', ID], 'approve\n');
  assert.notEqual(shell.status, 0, shell.stdout + shell.stderr);
  assert.match((shell.stdout + shell.stderr), /refus|user|app/i);
  const wb = createWorkbench({ root, stateDirectory: join(root, '.jackalope'), homeDir: join(root, 'fake-home') });
  t.after(() => wb.close());
  await assert.rejects(async () => wb.handle('tool.gateApproveRules', { id: ID, confirmed: false }), /confirm/i);
  const approved = await wb.handle('tool.gateApproveRules', { id: ID, confirmed: true });
  assert.equal(approved.ok, true);
  assert.doesNotMatch(gate.checkGate(root, ID, { readOnly: true }).reasons.join('\n'), /verify.timeout.*(changed|lock)/i);
  const receipt = gate.receiptView(root, ID);
  assert.match(receipt.text, /60/);
  assert.match(receipt.text, /90/);
  assert.match(receipt.text, /approv/i);
});

test('receipt lists missing evidence and reading it is read-only', (t) => {
  const root = fixture(t);
  assert.equal(typeof gate.receiptView, 'function', 'receiptView must be provided');
  const before = snapshot(root);
  const receipt = gate.receiptView(root, ID);
  assert.equal(receipt.ok, true);
  assert.equal(receipt.id, ID);
  const headings = ['What was asked', 'Who did what', 'Verdicts', 'Tests', 'Rules', 'Not checked'];
  let last = -1;
  for (const heading of headings) { const at = receipt.text.indexOf(heading); assert.ok(at > last, `${heading} must appear in order`); last = at; }
  assert.match(receipt.text, /Protect the original intent/);
  const gaps = receipt.text.slice(receipt.text.indexOf('Not checked'));
  for (const gap of [/second reading/i, /independent checks/i, /exercise/i, /passing test/i, /no review/i]) assert.match(gaps, gap);
  assert.deepEqual(snapshot(root), before, 'receiptView must not write files');
  const shell = cli(root, ['gate', 'receipt', ID]);
  assert.equal(shell.status, 0, shell.stderr);
  assert.match(shell.stdout, /What was asked/);
  assert.deepEqual(snapshot(root), before, 'CLI receipt must not write files');
});

test('receipt includes the second reading, each verdict, redacted test output and stale work', async (t) => {
  const root = fixture(t, { planned: false });
  assert.equal(typeof gate.receiptView, 'function');
  assert.equal(gate.askGate(root, ID, { by: 'agy', asked: 'Preserve the exact requested outcome.', ancestors: [], runHc: () => '{"terminals":[]}' }).ok, true);
  writeFileSync(join(root, '.agent', 'tasks', `${ID}.md`), task);
  const verify = await gate.verifyGate(root, ID, { runVerify: async () => ({ ran: true, passed: true, exitCode: 0, command: 'node verify', output: 'test output token=sk-test-123456789012345678901234' }), runCommand: async () => ({ ran: true, passed: true, exitCode: 0, command: 'node exercise', output: 'exercise passed' }) });
  assert.equal(verify.ok, true);
  const options = { by: 'agy', ancestors: [], runHc: () => '{"terminals":[]}' };
  assert.equal(gate.reviewGate(root, ID, { ...options, standards: 'fail', spec: 'fail', verdict: 'send-back', findings: 'First review found a defect.' }).ok, true);
  assert.equal(gate.reviewGate(root, ID, { ...options, standards: 'pass', spec: 'pass', verdict: 'accept', findings: 'Second review accepted the fix.' }).ok, true);
  writeFileSync(join(root, 'src', 'app.mjs'), 'export const value = 2;\n');
  writeFileSync(join(root, 'outside.txt'), 'outside owned paths\n');
  const receipt = gate.receiptView(root, ID);
  assert.match(receipt.text, /Preserve the exact requested outcome/);
  assert.match(receipt.text, /agy/i);
  assert.match(receipt.text, /unconfirmed|declared/i);
  assert.match(receipt.text, /First review found a defect/);
  assert.match(receipt.text, /Second review accepted the fix/);
  assert.match(receipt.text, /node verify/);
  assert.match(receipt.text, /test output/i);
  assert.doesNotMatch(receipt.text, /sk-test-123456789012345678901234/);
  const gaps = receipt.text.slice(receipt.text.indexOf('Not checked'));
  assert.match(gaps, /changed.*(?:tests|verify|review)|(?:tests|verify|review).*changed/i);
  assert.match(gaps, /outside.*owned/i);
});

test('Tasks screen displays changed rules and offers user-confirmed approval and receipt', async (t) => {
  const root = fixture(t);
  assert.equal(typeof gate.startGate, 'function');
  gate.startGate(root, ID);
  mutate(join(root, 'jackalope.toml'), 'verify_timeout_seconds = 60', 'verify_timeout_seconds = 90');
  const wb = createWorkbench({ root, stateDirectory: join(root, '.jackalope'), homeDir: join(root, 'fake-home') });
  t.after(() => wb.close());
  class Element {
    constructor(tag) { this.tagName = tag.toUpperCase(); this.children = []; this.listeners = {}; this.textContent = ''; this.className = ''; this.open = false; }
    setAttribute() {} append(...nodes) { this.children.push(...nodes); } replaceChildren(...nodes) { this.children = nodes; }
    addEventListener(type, fn) { (this.listeners[type] ??= []).push(fn); } showModal() { this.open = true; } close() { this.open = false; }
    findAll(predicate, out = []) { if (predicate(this)) out.push(this); for (const child of this.children) if (child instanceof Element) child.findAll(predicate, out); return out; }
  }
  const previous = globalThis.document;
  const body = new Element('body');
  globalThis.document = { body, createElement: (tag) => new Element(tag), getElementById: (id) => body.findAll((node) => node.id === id)[0] ?? null };
  const calls = [];
  try {
    const post = async (action, payload) => { calls.push({ action, payload }); return wb.handle(action, payload ?? {}); };
    await showStageViewDialog({ folderName: 'demo', rangeId: undefined, post, tell: () => {}, confirmFn: () => true });
    const text = () => body.findAll(() => true).map((node) => node.textContent).join('\n');
    assert.match(text(), /60/); assert.match(text(), /90/);
    const approve = body.findAll((node) => node.tagName === 'BUTTON' && /approve.*rules/i.test(node.textContent))[0];
    assert.ok(approve, 'approval button is visible');
    await approve.listeners.click[0]();
    assert.ok(calls.some(({ action, payload }) => action === 'tool.gateApproveRules' && payload.id === ID && payload.confirmed === true));
    const receipt = body.findAll((node) => node.tagName === 'BUTTON' && /receipt/i.test(node.textContent))[0];
    assert.ok(receipt || /What was asked/.test(text()), 'receipt is available per task');
    if (receipt) { await receipt.listeners.click[0](); assert.match(text(), /What was asked/); }
  } finally { globalThis.document = previous; }
});

test('an untouched task with orchestration off stays not checked without creating a lock', (t) => {
  const root = fixture(t, { enabled: false });
  const result = gate.checkGate(root, ID, { readOnly: true });
  assert.equal(result.status, 'not checked');
  assert.equal(result.skipped, true);
  assert.equal(existsSync(join(root, '.jackalope', 'locks')), false);
});
