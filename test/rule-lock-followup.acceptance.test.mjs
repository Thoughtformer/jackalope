import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import * as gate from '../src/gate.mjs';
import { removeTempSync } from './remove-temp.mjs';

const ID = 'followup';
const config = 'verify_command = ["node", "-e", "process.exit(0)"]\nagents = ["claude", "codex", "agy"]\n[team]\nenabled = true\norchestrator = "claude"\nbuilder = "codex"\nreviewer = "agy"\n';
const plan = '# Task followup\nPlanner introduction.\nPath: small\nBuilder: codex\nRisk: low\nOwned paths: src/**\nacceptance_paths: test/acceptance.test.mjs\nStage: scope | done | scoped\nStage: build | done | built\nStage: verify | done | verified\nStage: review | done | reviewed\n';
const pass = async () => ({ ran: true, passed: true, exitCode: 0, command: 'verify', output: 'passed' });
const identity = { by: 'agy', ancestors: [], runHc: () => '{"terminals":[]}' };

function fixture(t, content = plan) {
  const root = mkdtempSync(join(tmpdir(), 'jk-lock-followup-'));
  for (const directory of ['.agent/tasks', 'src', 'test']) mkdirSync(join(root, directory), { recursive: true });
  writeFileSync(join(root, 'jackalope.toml'), config);
  writeFileSync(join(root, '.agent', 'tasks', `${ID}.md`), content);
  writeFileSync(join(root, '.agent', 'learnings.md'), `- ${ID}: none\n`);
  writeFileSync(join(root, 'src', 'app.mjs'), 'export const value = 1;\n');
  writeFileSync(join(root, 'test', 'acceptance.test.mjs'), 'import { test } from "node:test"; test("ok", () => {});\n');
  t.after(() => removeTempSync(root));
  return root;
}

function replace(path, before, after) {
  const content = readFileSync(path, 'utf8');
  assert.ok(content.includes(before));
  writeFileSync(path, content.replace(before, after));
}

async function accept(root) {
  assert.equal(gate.startGate(root, ID).ok, true);
  assert.equal(gate.freezeGate(root, ID).ok, true);
  assert.equal((await gate.verifyGate(root, ID, { runVerify: pass, runCommand: pass })).ok, true);
  assert.equal(gate.reviewGate(root, ID, { ...identity, standards: 'pass', spec: 'pass' }).ok, true);
  const accepted = gate.checkGate(root, ID);
  assert.equal(accepted.ok, true, (accepted.reasons ?? []).join('\n'));
  assert.equal(accepted.status, 'accepted');
}

test('acceptance releases the lock for reads, and every later gate write restores it', async (t) => {
  for (const action of ['start', 'ask', 'checks', 'freeze', 'verify', 'review']) {
    const root = fixture(t);
    await accept(root);
    const project = join(root, 'jackalope.toml');
    replace(project, 'process.exit(0)', 'process.exit(1)');
    replace(project, 'orchestrator = "claude"', 'orchestrator = "codex"');
    const readOnly = gate.checkGate(root, ID, { readOnly: true });
    assert.equal(readOnly.ok, true, `${action}: ${(readOnly.reasons ?? []).join('\n')}`);
    const listed = gate.listGateTasks(root).find((item) => item.id === ID);
    assert.deepEqual(listed.ruleChanges, [], action);
    const receipt = gate.receiptView(root, ID);
    assert.match(receipt.text, /process\.exit\(0\)/);
    assert.match(receipt.text, /claude/);

    if (action === 'start') gate.startGate(root, ID);
    if (action === 'ask') {
      const task = join(root, '.agent', 'tasks', `${ID}.md`);
      writeFileSync(task, readFileSync(task, 'utf8').replace(/^Stage:.*\n/gm, '').replace(/^Owned paths:.*\n/gm, ''));
      assert.equal(gate.askGate(root, ID, { ...identity, asked: 'Preserve the original request.' }).ok, true);
    }
    if (action === 'checks') assert.equal(gate.checksGate(root, ID, identity).ok, true);
    if (action === 'freeze') assert.equal(gate.freezeGate(root, ID).ok, true);
    if (action === 'verify') await gate.verifyGate(root, ID, { runVerify: pass, runCommand: pass });
    if (action === 'review') assert.equal(gate.reviewGate(root, ID, { ...identity, standards: 'pass', spec: 'pass' }).ok, true);
    const changed = gate.checkGate(root, ID, { readOnly: true });
    assert.equal(changed.ok, false, action);
    assert.match(changed.reasons.join('\n'), /verify.*(?:changed|locked)|(?:changed|locked).*verify/i, action);
    assert.match(changed.reasons.join('\n'), /team.*(?:changed|locked)|(?:changed|locked).*team/i, action);
  }
});

test('Path and Builder are locked, including implicit full Path when stages exist', (t) => {
  for (const missingPath of [false, true]) {
    const root = fixture(t, missingPath ? plan.replace('Path: small\n', '') : plan);
    assert.equal(gate.startGate(root, ID).ok, true);
    const task = join(root, '.agent', 'tasks', `${ID}.md`);
    if (missingPath) replace(task, 'Builder: codex', 'Path: small\nBuilder: codex');
    else replace(task, 'Path: small', 'Path: full');
    replace(task, 'Builder: codex', 'Builder: agy');
    const reasons = gate.checkGate(root, ID, { readOnly: true }).reasons.join('\n');
    assert.match(reasons, /path.*(?:changed|locked)|(?:changed|locked).*path/i);
    assert.match(reasons, /builder.*(?:changed|locked)|(?:changed|locked).*builder/i);
  }
});

test('receipt uses the user words section when there is no second reading', (t) => {
  const root = fixture(t, plan + '\n## The user\'s words\nMake the red indicator visible.\nKeep the existing controls.\n\n## Acceptance\nPlanner interpretation only.\n');
  const receipt = gate.receiptView(root, ID);
  assert.equal(receipt.ok, true);
  const asked = receipt.text.split('What was asked')[1].split('Who did what')[0];
  assert.match(asked, /Make the red indicator visible\./);
  assert.match(asked, /Keep the existing controls\./);
  assert.doesNotMatch(asked, /Planner introduction|Planner interpretation/);
});
