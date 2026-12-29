import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { deflateSync } from 'node:zlib';
import * as gate from '../src/gate.mjs';
import { createWorkbench } from '../src/workbench.mjs';
import { removeTempSync } from './remove-temp.mjs';

const ID = 'seal-test';
const CLI = join(process.cwd(), 'bin', 'jackalope.mjs');
const CONFIG = 'verify_command = ["node", "-e", "process.exit(0)"]\nagents = ["claude", "codex", "agy"]\n[team]\nenabled = true\norchestrator = "claude"\nbuilder = "codex"\nreviewer = "agy"\n';
const PLAN = '# Task seal-test\nPath: small\nBuilder: codex\nRisk: low\nOwned paths: src/**\nacceptance_paths: test/check.test.mjs\nexercise_command: ["node", "-e", "process.exit(0)"]\nStage: scope | done | scoped\nStage: build | done | built\nStage: verify | done | verified\nStage: review | done | reviewed\n';
const pass = async () => ({ ran: true, passed: true, exitCode: 0, command: 'verify', output: 'ok' });
const reviewer = { by: 'agy', ancestors: [], runHc: () => '{"terminals":[]}' };

function fixture(t, { planned = true } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'jk-seal-'));
  for (const dir of ['.agent/tasks', 'src', 'test']) mkdirSync(join(root, dir), { recursive: true });
  writeFileSync(join(root, 'jackalope.toml'), CONFIG);
  writeFileSync(join(root, '.agent/tasks', `${ID}.md`), planned ? PLAN : '# Task seal-test\nUser request.\n');
  writeFileSync(join(root, '.agent/learnings.md'), `- ${ID}: none\n`);
  writeFileSync(join(root, 'src/app.mjs'), 'export const value = 1;\n');
  writeFileSync(join(root, 'test/check.test.mjs'), 'import { test } from "node:test"; test("ok", () => {});\n');
  t.after(() => removeTempSync(root));
  return root;
}

async function prepared(root) {
  assert.equal(gate.freezeGate(root, ID).ok, true);
  assert.equal((await gate.verifyGate(root, ID, { runVerify: pass, runCommand: pass })).ok, true);
  assert.equal(gate.reviewGate(root, ID, { ...reviewer, standards: 'fail', spec: 'fail', verdict: 'send-back', findings: 'First review.' }).ok, true);
  assert.equal(gate.reviewGate(root, ID, { ...reviewer, standards: 'pass', spec: 'pass', verdict: 'accept', findings: 'Second review.' }).ok, true);
  const accepted = gate.checkGate(root, ID);
  assert.equal(accepted.ok, true, (accepted.reasons ?? []).join('\n'));
}

function edited(root, id = ID) {
  const checked = gate.checkGate(root, id, { readOnly: true });
  assert.equal(checked.ok, false);
  assert.match((checked.reasons ?? []).join('\n'), /edited|written by hand|unsealed/i);
  const receipt = gate.receiptView(root, id).text;
  assert.match(receipt.slice(receipt.indexOf('Not checked')), /edited|written by hand|unsealed/i);
}

test('each generated evidence record rejects edits and later writes do not reseal it', async (t) => {
  for (const field of ['verify', 'exercise', 'frozenAcceptance', 'acceptance', 'review', 'reviews', 'accepted']) {
    const root = fixture(t);
    await prepared(root);
    assert.ok(existsSync(join(root, '.jackalope/seal.key')), 'temporary project has its own key');
    const file = gate.gateRecordPath(root, ID), record = JSON.parse(readFileSync(file, 'utf8'));
    const item = field === 'reviews' ? record.reviews[0] : record[field];
    assert.ok(item, `${field} must exist`);
    item.tampered = 'changed by hand';
    writeFileSync(file, JSON.stringify(record));
    edited(root);
    try {
      gate.reviewGate(root, ID, { ...reviewer, standards: 'pass', spec: 'pass', findings: 'A later review.' });
    } catch (error) {
      assert.match(error.message, /edited|written by hand|unsealed/i);
    }
    edited(root);
  }
});

test('tampered second reading, checks, locks, copied records and legacy records are unsealed', (t) => {
  for (const target of ['ask', 'checks', 'lock', 'copied', 'legacy']) {
    const root = fixture(t, { planned: false });
    assert.equal(gate.askGate(root, ID, { ...reviewer, asked: 'The original user request.' }).ok, true);
    writeFileSync(join(root, '.agent/tasks', `${ID}.md`), PLAN);
    assert.equal(gate.checksGate(root, ID, reviewer).ok, true);
    if (target === 'lock') {
      const file = gate.lockPath(root, ID), lock = JSON.parse(readFileSync(file, 'utf8'));
      lock.rules.risk = 'forged'; writeFileSync(file, JSON.stringify(lock));
    } else if (target === 'copied') {
      const other = 'copied-task';
      writeFileSync(join(root, '.agent/tasks', `${other}.md`), PLAN.replace('seal-test', other));
      gate.startGate(root, other);
      copyFileSync(gate.gateRecordPath(root, ID), gate.gateRecordPath(root, other));
      edited(root, other);
      continue;
    } else {
      const file = gate.gateRecordPath(root, ID), record = JSON.parse(readFileSync(file, 'utf8'));
      if (target === 'legacy') record.verify = { passed: true, exitCode: 0, command: 'forged', diffHash: gate.computeDiffHash(root, ['src/**']) };
      else record[target].tampered = 'changed by hand';
      writeFileSync(file, JSON.stringify(record));
    }
    edited(root);
  }
});

test('a CLI gate write seals its record when the app is not open', (t) => {
  const root = fixture(t);
  const result = spawnSync(process.execPath, [CLI, 'gate', 'freeze', ID, '--cwd', root], { encoding: 'utf8', windowsHide: true });
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.ok(existsSync(join(root, '.jackalope/seal.key')), 'CLI creates the project key');
  const file = gate.gateRecordPath(root, ID), record = JSON.parse(readFileSync(file, 'utf8'));
  record.frozenAcceptance.tampered = 'changed by hand';
  writeFileSync(file, JSON.stringify(record));
  edited(root);
});

test('decisions require an app signer even when confirmed, and shell commands refuse', (t) => {
  const root = fixture(t, { planned: false });
  gate.askGate(root, ID, { ...reviewer, asked: 'User request.' });
  writeFileSync(join(root, '.agent/tasks', `${ID}.md`), PLAN);
  gate.startGate(root, ID);
  writeFileSync(join(root, 'jackalope.toml'), CONFIG.replace('process.exit(0)', 'process.exit(1)'));
  for (const result of [gate.settleGate(root, ID, { confirmed: true }), gate.vouchGate(root, ID, { confirmed: true }), gate.approveGateConfirmed(root, ID, 'spec', { confirmed: true }), gate.approveRules(root, ID, { confirmed: true })]) {
    assert.equal(result.ok, false, 'confirmed alone cannot make an app decision');
  }
  for (const args of [['approve', ID, 'spec'], ['settle', ID], ['vouch', ID], ['approve-rules', ID]]) {
    const result = spawnSync(process.execPath, [CLI, 'gate', ...args, '--cwd', root], { input: 'approve\n', encoding: 'utf8', windowsHide: true });
    assert.notEqual(result.status, 0, `shell decision must be refused: ${args[0]}`);
  }
});

test('app buttons make confirmed decisions using the project signer', async (t) => {
  const root = fixture(t, { planned: false });
  const module = await import('../src/app-seal.mjs');
  assert.equal(typeof module.appSigner, 'function');
  gate.askGate(root, ID, { ...reviewer, asked: 'User request.' });
  writeFileSync(join(root, '.agent/tasks', `${ID}.md`), PLAN);
  const wb = createWorkbench({ root, stateDirectory: join(root, '.jackalope'), homeDir: join(root, 'fake-home') });
  t.after(() => wb.close());
  for (const [action, payload] of [
    ['tool.gateSettle', { id: ID }], ['tool.gateVouch', { id: ID }], ['tool.gateApprove', { id: ID, stage: 'spec' }],
  ]) {
    await assert.rejects(async () => wb.handle(action, { ...payload, confirmed: false }), /confirm/i);
    assert.equal((await wb.handle(action, { ...payload, confirmed: true })).ok, true);
  }
  writeFileSync(join(root, 'jackalope.toml'), CONFIG.replace('process.exit(0)', 'process.exit(1)'));
  assert.equal((await wb.handle('tool.gateApproveRules', { id: ID, confirmed: true })).ok, true);
  assert.ok(existsSync(join(root, '.jackalope/seal.key')));
});

// Build a minimal tracked repository with file writes, without Git write commands.
function trackedFile(root) {
  const dir = join(root, '.git');
  for (const child of ['objects', 'refs/heads']) mkdirSync(join(dir, child), { recursive: true });
  mkdirSync(join(root, 'docs'));
  const bytes = Buffer.from('before\n');
  function object(type, data) {
    const body = Buffer.concat([Buffer.from(`${type} ${data.length}\0`), data]);
    const hash = createHash('sha1').update(body).digest('hex');
    mkdirSync(join(dir, 'objects', hash.slice(0, 2)), { recursive: true });
    writeFileSync(join(dir, 'objects', hash.slice(0, 2), hash.slice(2)), deflateSync(body));
    return hash;
  }
  const blob = object('blob', bytes);
  const sub = object('tree', Buffer.concat([Buffer.from('100644 shared.md\0'), Buffer.from(blob, 'hex')]));
  const tree = object('tree', Buffer.concat([Buffer.from('40000 docs\0'), Buffer.from(sub, 'hex')]));
  const commit = object('commit', Buffer.from(`tree ${tree}\nauthor Test <test@example.com> 1700000000 +0000\ncommitter Test <test@example.com> 1700000000 +0000\n\nfixture\n`));
  writeFileSync(join(dir, 'HEAD'), `${commit}\n`);
  writeFileSync(join(dir, 'config'), '[core]\nrepositoryformatversion = 0\nbare = false\n');
  const name = Buffer.from('docs/shared.md'), entry = Buffer.alloc(Math.ceil((62 + name.length + 1) / 8) * 8);
  entry.writeUInt32BE(0o100644, 24); entry.writeUInt32BE(bytes.length, 36); Buffer.from(blob, 'hex').copy(entry, 40); entry.writeUInt16BE(name.length, 60); name.copy(entry, 62);
  const header = Buffer.alloc(12); header.write('DIRC'); header.writeUInt32BE(2, 4); header.writeUInt32BE(1, 8);
  const index = Buffer.concat([header, entry]); writeFileSync(join(dir, 'index'), Buffer.concat([index, createHash('sha1').update(index).digest()]));
  writeFileSync(join(root, 'docs/shared.md'), bytes);
}

test('receipt reports code changed after tests or review even when another task owns the file', async (t) => {
  const root = fixture(t);
  trackedFile(root);
  writeFileSync(join(root, '.agent/tasks/other.md'), '# Other\nOwned paths: docs/**\nStage: scope | done | scoped\n');
  await prepared(root);
  writeFileSync(join(root, 'docs/shared.md'), 'after\n');
  const diff = spawnSync('git', ['diff', '--name-only', 'HEAD'], { cwd: root, encoding: 'utf8', windowsHide: true });
  assert.match(diff.stdout, /docs\/shared\.md/);
  assert.match(gate.receiptView(root, ID).text, /The code changed after the tests or review ran/i);
});
