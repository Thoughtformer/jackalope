import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { pathToFileURL } from 'node:url';
import * as gate from '../src/gate.mjs';
import { appSigner } from '../src/app-seal.mjs';
import { createWorkbench } from '../src/workbench.mjs';
import { showStageViewDialog } from '../public/stage-view.mjs';

const ID = 'seal-fix';
const CLI = join(process.cwd(), 'bin', 'jackalope.mjs');
const GATE = pathToFileURL(join(process.cwd(), 'src', 'gate.mjs')).href;
const CONFIG = 'verify_command = ["node", "-e", "process.exit(0)"]\nagents = ["claude", "codex", "agy"]\n[team]\nenabled = true\norchestrator = "claude"\nbuilder = "codex"\nreviewer = "agy"\n';
const PLAN = '# Task seal-fix\nPath: small\nBuilder: codex\nRisk: low\nOwned paths: src/**\nacceptance_paths: test/check.test.mjs\nexercise_command: ["node", "-e", "process.exit(0)"]\nStage: scope | done | scoped\nStage: build | done | built\nStage: verify | done | verified\nStage: review | done | reviewed\n';
const pass = async () => ({ ran: true, passed: true, exitCode: 0, command: 'verify', output: 'ok' });
const reviewer = { by: 'agy', ancestors: [], runHc: () => '{"terminals":[]}' };
const keyFile = (root) => join(root, '.jackalope', 'seal.key');

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'jk-seal-fix-'));
  for (const dir of ['.agent/tasks', 'src', 'test']) mkdirSync(join(root, dir), { recursive: true });
  writeFileSync(join(root, 'jackalope.toml'), CONFIG);
  writeFileSync(join(root, '.agent/tasks', `${ID}.md`), PLAN);
  writeFileSync(join(root, '.agent/learnings.md'), `- ${ID}: none\n`);
  writeFileSync(join(root, 'src/app.mjs'), 'export const value = 1;\n');
  writeFileSync(join(root, 'test/check.test.mjs'), 'import { test } from "node:test"; test("ok", () => {});\n');
  t.after(() => rmSync(root, { recursive: true, force: true, maxRetries: 5 }));
  return root;
}

async function accepted(root) {
  assert.equal(gate.freezeGate(root, ID).ok, true);
  assert.equal((await gate.verifyGate(root, ID, { runVerify: pass, runCommand: pass })).ok, true);
  assert.equal(gate.reviewGate(root, ID, { ...reviewer, standards: 'pass', spec: 'pass', verdict: 'accept', findings: 'Accepted.' }).ok, true);
  const checked = gate.checkGate(root, ID);
  assert.equal(checked.ok, true, (checked.reasons ?? []).join('\n'));
}

function quiet(label, fn) {
  try { return fn(); }
  catch (error) { assert.fail(`${label} threw: ${error.message}`); }
}

function fresh(root) {
  const code = `import { checkGate, listGateTasks, receiptView } from ${JSON.stringify(GATE)};
    const root = ${JSON.stringify(root)}, id = ${JSON.stringify(ID)};
    try {
      const checked = checkGate(root, id, { readOnly: true });
      console.log(JSON.stringify({ ok: checked.ok, reasons: checked.reasons ?? [], list: listGateTasks(root).length, receipt: receiptView(root, id).text }));
    } catch (error) { console.log(JSON.stringify({ threw: error.message })); }`;
  const result = spawnSync(process.execPath, ['--input-type=module', '-e', code], { encoding: 'utf8', windowsHide: true });
  assert.equal(result.status, 0, result.stdout + result.stderr);
  return JSON.parse(result.stdout.trim().split('\n').at(-1));
}

function reasonsOf(view) {
  return [...(view.reasons ?? []), view.receipt ?? ''].join('\n');
}

async function stageButtons(root) {
  class FakeEl {
    constructor(tag) { this.tagName = tag.toUpperCase(); this.children = []; this.listeners = {}; this.textContent = ''; this.open = false; }
    append(...nodes) { this.children.push(...nodes); }
    replaceChildren(...nodes) { this.children = [...nodes]; }
    addEventListener(type, fn) { (this.listeners[type] ??= []).push(fn); }
    showModal() { this.open = true; }
    close() { this.open = false; }
    findAll(pred, out = []) {
      if (pred(this)) out.push(this);
      for (const child of this.children) if (child instanceof FakeEl) child.findAll(pred, out);
      return out;
    }
  }
  const previous = globalThis.document;
  const body = new FakeEl('body');
  globalThis.document = { body, createElement: (tag) => new FakeEl(tag), getElementById: (id) => body.findAll((node) => node.id === id)[0] ?? null };
  const wb = createWorkbench({ root, stateDirectory: join(root, '.jackalope'), homeDir: join(root, 'fake-home') });
  const calls = [];
  try {
    const post = async (action, payload) => { calls.push({ action, payload }); return wb.handle(action, payload ?? {}); };
    await showStageViewDialog({ folderName: 'demo', rangeId: undefined, post, tell: () => {}, confirmFn: () => true });
    return { buttons: body.findAll((node) => node.tagName === 'BUTTON'), calls, wb, previous };
  } catch (error) {
    await wb.close();
    globalThis.document = previous;
    throw error;
  }
}

test('a damaged seal key never crashes the gate and is reported as damaged', async (t) => {
  for (const damaged of ['', 'not-a-key\n', 'dpapi:AAAA\n']) {
    const root = fixture(t);
    await accepted(root);
    writeFileSync(keyFile(root), damaged);
    const view = fresh(root);
    assert.equal(view.threw, undefined, `damaged key crashed: ${view.threw}`);
    assert.equal(view.ok, false);
    assert.match(reasonsOf(view), /unsealed/i);
    assert.match(reasonsOf(view), /seal key is damaged/i);
    assert.equal(view.list, 1);
  }
});

test('a lock file that is not JSON never crashes the gate and names the file', async (t) => {
  const root = fixture(t);
  await accepted(root);
  const file = gate.lockPath(root, ID);
  writeFileSync(file, '{');
  const checked = quiet('checkGate', () => gate.checkGate(root, ID, { readOnly: true }));
  const listed = quiet('listGateTasks', () => gate.listGateTasks(root));
  const receipt = quiet('receiptView', () => gate.receiptView(root, ID));
  const text = [...(checked.reasons ?? []), receipt.text].join('\n');
  assert.equal(checked.ok, false);
  assert.equal(listed.length, 1);
  assert.match(text, /rule lock was edited or written by hand/i);
  assert.ok(text.includes(file) || text.includes(`${ID}.json`), 'the reason names the lock file');
});

test('a moved project is reported as moved and can be re-sealed from the Tasks screen', async (t) => {
  const root = fixture(t);
  await accepted(root);
  const copy = `${root}-copy`;
  cpSync(root, copy, { recursive: true });
  t.after(() => rmSync(copy, { recursive: true, force: true, maxRetries: 5 }));
  assert.equal(typeof gate.confirmMoved, 'function', 'confirmMoved must be provided');
  assert.equal(gate.confirmMoved(copy, { confirmed: true, signer: appSigner(copy) }).ok, false, 'a copy is not a move');
  const copied = await stageButtons(copy);
  try {
    assert.equal(copied.buttons.some((node) => node.textContent === 'This project moved'), false, 'copy must not offer the move button');
  } finally { await copied.wb.close(); globalThis.document = copied.previous; }
  rmSync(copy, { recursive: true, force: true, maxRetries: 5 });

  const moved = `${root}-moved`;
  renameSync(root, moved);
  t.after(() => rmSync(moved, { recursive: true, force: true, maxRetries: 5 }));
  const checked = gate.checkGate(moved, ID, { readOnly: true });
  const report = [...(checked.reasons ?? []), gate.receiptView(moved, ID).text].join('\n');
  assert.match(report, /moved/i);
  assert.ok(report.toLowerCase().includes(root.toLowerCase()), 'the old path is named');
  assert.doesNotMatch(report, /edited or written by hand/i);

  assert.equal(gate.confirmMoved(moved, { confirmed: true }).ok, false, 'confirmMoved refuses without the app signer');
  const shell = spawnSync(process.execPath, [CLI, 'gate', 'moved', ID, '--cwd', moved], { encoding: 'utf8', windowsHide: true });
  assert.notEqual(shell.status, 0);
  assert.match(`${shell.stdout}${shell.stderr}`, /Tasks screen|confirm/i);
  assert.equal(gate.checkGate(moved, ID, { readOnly: true }).ok, false);

  const recordFile = gate.gateRecordPath(moved, ID);
  const saved = readFileSync(recordFile);
  const record = JSON.parse(saved);
  record.frozenAcceptance.tampered = 'changed by hand';
  writeFileSync(recordFile, JSON.stringify(record));
  assert.equal(gate.confirmMoved(moved, { confirmed: true, signer: appSigner(moved) }).ok, false, 'a broken old seal is refused');
  writeFileSync(recordFile, saved);

  const screen = await stageButtons(moved);
  try {
    const button = screen.buttons.find((node) => node.textContent === 'This project moved');
    assert.ok(button, 'Tasks screen shows This project moved');
    await button.listeners.click[0]();
    assert.ok(screen.calls.some(({ action, payload }) => action === 'tool.gateProjectMoved' && payload.confirmed === true));
  } finally { await screen.wb.close(); globalThis.document = screen.previous; }

  const again = gate.checkGate(moved, ID, { readOnly: true });
  assert.equal(again.ok, true, (again.reasons ?? []).join('\n'));
  assert.equal(again.status, 'accepted');
  writeFileSync(join(moved, 'jackalope.toml'), CONFIG.replace('process.exit(0)', 'process.exit(1)'));
  gate.startGate(moved, ID);
  const locked = gate.checkGate(moved, ID, { readOnly: true });
  assert.equal(locked.ok, false);
  assert.match((locked.reasons ?? []).join('\n'), /verify.command|Locked rule/i);
});

test('a missing or replaced key is reported as a key problem, not a hand edit', async (t) => {
  const missing = fixture(t);
  await accepted(missing);
  rmSync(keyFile(missing), { force: true });
  const gone = fresh(missing);
  assert.equal(gone.threw, undefined, gone.threw);
  assert.equal(gone.ok, false);
  assert.match(reasonsOf(gone), /seal key is missing/i);
  assert.doesNotMatch(reasonsOf(gone), /edited or written by hand/i);

  const replaced = fixture(t);
  await accepted(replaced);
  writeFileSync(keyFile(replaced), `plain:${randomBytes(32).toString('base64')}\n`);
  const other = fresh(replaced);
  assert.equal(other.threw, undefined, other.threw);
  assert.equal(other.ok, false);
  assert.match(reasonsOf(other), /different key/i);
  assert.doesNotMatch(reasonsOf(other), /edited or written by hand/i);
});

test('a running process notices a deleted or replaced key without restarting', async (t) => {
  const deleted = fixture(t);
  await accepted(deleted);
  rmSync(keyFile(deleted), { force: true });
  const gone = gate.checkGate(deleted, ID, { readOnly: true });
  assert.equal(gone.ok, false);
  assert.match((gone.reasons ?? []).join('\n'), /seal key is missing|unsealed/i);

  const replaced = fixture(t);
  await accepted(replaced);
  writeFileSync(keyFile(replaced), `plain:${randomBytes(32).toString('base64')}\n`);
  const other = gate.checkGate(replaced, ID, { readOnly: true });
  assert.equal(other.ok, false);
  assert.match((other.reasons ?? []).join('\n'), /different key|unsealed/i);
});
