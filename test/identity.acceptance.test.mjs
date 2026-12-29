import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { appSigner } from '../src/app-seal.mjs';
import { askGate, checkGate, checksGate, readGateRecord, reviewGate, verifyGate } from '../src/gate.mjs';
import { removeTempSync } from './remove-temp.mjs';

const BIN = join(process.cwd(), 'bin', 'jackalope.mjs');
const AGY_PID = 4242;
const CLAUDE_PID = 4343;

function makeRepo(t) {
  const dir = mkdtempSync(join(tmpdir(), 'jk-ident-'));
  const root = join(dir, 'project');
  mkdirSync(join(root, 'src'), { recursive: true });
  mkdirSync(join(root, 'test'), { recursive: true });
  mkdirSync(join(root, '.agent', 'tasks'), { recursive: true });
  t.after(() => { try { removeTempSync(dir); } catch {} });
  execFileSync('git', ['init', '-q'], { cwd: root, windowsHide: true });
  execFileSync('git', ['config', 'user.name', 'Test'], { cwd: root, windowsHide: true });
  execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: root, windowsHide: true });
  writeFileSync(join(root, 'src', 'app.mjs'), 'export const v = 1;\n');
  writeFileSync(join(root, 'jackalope.toml'), [
    'verify_command = ["node", "-e", "process.exit(0)"]',
    'agents = ["claude", "codex", "agy"]',
    '[team]',
    'enabled = true',
    'workflow = "engineering-loop"',
    'orchestrator = "claude"',
    'planner = "claude"',
    'builder = "codex"',
    'reviewer = "agy"',
    '',
  ].join('\n'));
  execFileSync('git', ['add', '.'], { cwd: root, windowsHide: true });
  execFileSync('git', ['commit', '-q', '-m', 'init'], { cwd: root, windowsHide: true });
  return root;
}

function writeAskOnly(root, id) {
  writeFileSync(join(root, '.agent', 'tasks', `${id}.md`), [`# Task ${id}`, 'Show each reviewer verdict.', ''].join('\n'));
}

function writePlan(root, id, { risk = null, acceptance = null } = {}) {
  writeFileSync(join(root, '.agent', 'tasks', `${id}.md`), [
    `# Task ${id}`,
    ...(risk ? [`Risk: ${risk}`] : []),
    'Path: small',
    'Builder: codex',
    'Owned paths: src/**',
    ...(acceptance ? [`acceptance_paths: ${acceptance}`] : []),
    'Stage: scope | done | ok',
    'Stage: build | done | ok',
    'Stage: verify | done | ok',
    'Stage: review | done | ok',
    '',
  ].join('\n'));
  writeFileSync(join(root, '.agent', 'learnings.md'), `- ${id}: none\n`);
}

function terminals() {
  return JSON.stringify({
    terminals: [
      { pid: AGY_PID, agent: 'agy', address: 't-agy', name: 'agy-pane' },
      { pid: CLAUDE_PID, agent: 'claude-code', address: 't-claude', name: 'claude-pane' },
    ],
  });
}

function hc() {
  return () => terminals();
}

function cli(root, args, env = process.env) {
  const res = spawnSync(process.execPath, [BIN, ...args, '--cwd', root], {
    encoding: 'utf8',
    windowsHide: true,
    env,
  });
  return { status: res.status, out: `${res.stdout ?? ''}${res.stderr ?? ''}` };
}

test('a matching parent pid confirms the terminal, and another name is refused', (t) => {
  const root = makeRepo(t);
  writeAskOnly(root, 't-pid');
  const asked = askGate(root, 't-pid', { by: 'agy', asked: 'Show the verdict.', ancestors: [AGY_PID, 7], runHc: hc() });
  assert.equal(asked.ok, true, (asked.reasons ?? []).join(' '));
  assert.equal(readGateRecord(root, 't-pid').ask.identity, 'terminal');

  writeAskOnly(root, 't-wrong-name');
  const spoof = askGate(root, 't-wrong-name', { by: 'codex', asked: 'Show the verdict.', ancestors: [AGY_PID], runHc: hc() });
  assert.equal(spoof.ok, false);
  assert.match((spoof.reasons ?? []).join(' '), /agy|terminal|refus/i);

  const checksFile = 'test/t-pid.acceptance.test.mjs';
  writeFileSync(join(root, checksFile), 'import test from "node:test";\ntest("ok", () => {});\n');
  writePlan(root, 't-pid', { risk: 'risky', acceptance: checksFile });
  const checks = checksGate(root, 't-pid', { by: 'agy', ancestors: [9, AGY_PID], runHc: hc() });
  assert.equal(checks.ok, true, (checks.reasons ?? []).join(' '));
  assert.equal(readGateRecord(root, 't-pid').checks.identity, 'terminal');
  const review = reviewGate(root, 't-pid', { by: 'agy', standards: 'pass', spec: 'pass', ancestors: [AGY_PID], runHc: hc() });
  assert.equal(review.ok, true, (review.reasons ?? []).join(' '));
  assert.equal(readGateRecord(root, 't-pid').review.identity, 'terminal');
});

test('a wrong pid chain stays declared, and environment variables cannot confirm a terminal', (t) => {
  const root = makeRepo(t);
  writeAskOnly(root, 't-chain');
  const wrong = askGate(root, 't-chain', {
    by: 'agy',
    asked: 'Show the verdict.',
    ancestors: [9999],
    runHc: hc(),
    env: { HC_TERMINAL_ID: 't-agy' },
  });
  assert.equal(wrong.ok, true, (wrong.reasons ?? []).join(' '));
  assert.equal(readGateRecord(root, 't-chain').ask.identity, 'declared');

  writePlan(root, 't-env');
  const unset = reviewGate(root, 't-env', {
    by: 'agy',
    standards: 'pass',
    spec: 'pass',
    ancestors: [],
    runHc: hc(),
    env: {},
  });
  assert.equal(unset.ok, true, (unset.reasons ?? []).join(' '));
  assert.equal(readGateRecord(root, 't-env').review.identity, 'declared');

  const forged = reviewGate(root, 't-env', {
    by: 'agy',
    standards: 'pass',
    spec: 'pass',
    ancestors: [9999],
    runHc: hc(),
    env: { HC_TERMINAL_ID: 't-agy', NODE_TEST_CONTEXT: '' },
  });
  assert.equal(forged.ok, true, (forged.reasons ?? []).join(' '));
  assert.equal(readGateRecord(root, 't-env').review.identity, 'declared');
});

test('a forged shell environment cannot record a terminal identity through the CLI', (t) => {
  const root = makeRepo(t);
  writePlan(root, 't-cli');
  const env = { ...process.env, HC_TERMINAL_ID: 't2z2' };
  delete env.NODE_TEST_CONTEXT;
  const reviewed = cli(root, ['gate', 'review', 't-cli', '--by', 'agy', '--standards', 'pass', '--spec', 'pass'], env);
  const record = readGateRecord(root, 't-cli');
  if (reviewed.status === 0) assert.equal(record.review?.identity, 'declared', reviewed.out);
  else assert.equal(record.review, undefined);
});

test('a risky declared record blocks acceptance until the user vouches, and a later record needs a new vouch', async (t) => {
  const root = makeRepo(t);
  writeAskOnly(root, 't-vouch');
  assert.equal(askGate(root, 't-vouch', { by: 'agy', asked: 'Show the verdict.', ancestors: [], runHc: hc() }).ok, true);
  const checksFile = 'test/t-vouch.acceptance.test.mjs';
  writeFileSync(join(root, checksFile), 'import test from "node:test";\ntest("ok", () => {});\n');
  writePlan(root, 't-vouch', { risk: 'risky', acceptance: checksFile });
  const { settleGate, freezeGate } = await import('../src/gate.mjs');
  assert.equal(settleGate(root, 't-vouch', { confirmed: true, signer: appSigner(root) }).ok, true);
  assert.equal(checksGate(root, 't-vouch', { by: 'agy', ancestors: [], runHc: hc() }).ok, true);
  assert.equal(freezeGate(root, 't-vouch').ok, true);
  assert.equal((await verifyGate(root, 't-vouch')).ok, true);
  assert.equal(reviewGate(root, 't-vouch', { by: 'agy', standards: 'pass', spec: 'pass', ancestors: [], runHc: hc() }).ok, true);

  const blocked = checkGate(root, 't-vouch', { readOnly: true });
  assert.equal(blocked.ok, false, (blocked.reasons ?? []).join(' '));
  assert.match((blocked.reasons ?? []).join(' '), /declared|unconfirmed|vouch/i);

  const noTty = cli(root, ['gate', 'vouch', 't-vouch']);
  assert.notEqual(noTty.status, 0, noTty.out);
  assert.match(noTty.out, /interactive|typed confirmation|explicit user confirmation/i);
  assert.doesNotMatch(noTty.out, /tasks\/vouch\.md/);

  const { vouchGate } = await import('../src/gate.mjs');
  assert.equal(vouchGate(root, 't-vouch', { confirmed: true, signer: appSigner(root) }).ok, true);
  assert.equal(checkGate(root, 't-vouch', { readOnly: true }).ok, true);

  assert.equal(reviewGate(root, 't-vouch', { by: 'agy', standards: 'pass', spec: 'pass', findings: 'Later declared review.', ancestors: [], runHc: hc() }).ok, true);
  const again = checkGate(root, 't-vouch', { readOnly: true });
  assert.equal(again.ok, false, (again.reasons ?? []).join(' '));
  assert.match((again.reasons ?? []).join(' '), /declared|unconfirmed|vouch/i);
});

test('an ordinary task still accepts a declared review', async (t) => {
  const root = makeRepo(t);
  writePlan(root, 't-plain');
  assert.equal((await verifyGate(root, 't-plain')).ok, true);
  assert.equal(reviewGate(root, 't-plain', { by: 'agy', standards: 'pass', spec: 'pass', ancestors: [], runHc: hc() }).ok, true);
  const shown = checkGate(root, 't-plain');
  assert.equal(shown.ok, true, (shown.reasons ?? []).join(' '));
  assert.equal(shown.status, 'accepted');
});
