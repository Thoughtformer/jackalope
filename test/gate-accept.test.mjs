import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import * as gate from '../src/gate.mjs';
import { appSigner } from '../src/app-seal.mjs';
import { loadProjectProfile, parseProjectProfile } from '../src/project-profile.mjs';

// Reviews signed as another agent must not depend on which terminal runs the tests.
const OUTSIDE = { ancestors: [], runHc: () => '{"terminals":[]}' };

const BIN = join(process.cwd(), 'bin', 'jackalope.mjs');

function makeRepo(t, tomlExtra = '') {
  const root = mkdtempSync(join(tmpdir(), 'jk-p12-gate-'));
  t.after(() => { try { rmSync(root, { recursive: true, force: true, maxRetries: 5 }); } catch {} });
  execFileSync('git', ['init', '-q'], { cwd: root, windowsHide: true });
  execFileSync('git', ['config', 'user.name', 'Test'], { cwd: root, windowsHide: true });
  execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: root, windowsHide: true });
  mkdirSync(join(root, 'src'), { recursive: true });
  mkdirSync(join(root, 'public'), { recursive: true });
  mkdirSync(join(root, 'test'), { recursive: true });
  writeFileSync(join(root, 'src', 'a.mjs'), 'export const a = 1;\n', 'utf8');
  writeFileSync(join(root, 'public', 'b.mjs'), 'export const b = 1;\n', 'utf8');
  writeFileSync(join(root, 'README.md'), '# Demo\n', 'utf8');
  writeFileSync(join(root, 'test', 'acc.test.mjs'), 'export const check = true;\n', 'utf8');
  writeFileSync(join(root, 'jackalope.toml'), [
    `verify_command = [${JSON.stringify(process.execPath)}, "-e", "console.log('VERIFY_OK')"]`,
    'agents = ["claude", "codex", "agy"]',
    tomlExtra,
    '[team]',
    'enabled = true',
    'workflow = "engineering-loop"',
    'orchestrator = "claude"',
    'planner = "claude"',
    'builder = "codex"',
    'reviewer = "agy"',
    '',
  ].filter(Boolean).join('\n'), 'utf8');
  execFileSync('git', ['add', '.'], { cwd: root, windowsHide: true });
  execFileSync('git', ['commit', '-q', '-m', 'init'], { cwd: root, windowsHide: true });
  return root;
}

function writeSmallTask(root, id, extraLines = [], { ownedPaths = 'src/**', builder = 'codex', waiver = true } = {}) {
  mkdirSync(join(root, '.agent', 'tasks'), { recursive: true });
  const lines = [
    `# Task ${id}`,
    'Path: small',
    `Builder: ${builder}`,
    'Blocked by: none',
    ...(ownedPaths !== null ? [`Owned paths: ${ownedPaths}`] : []),
    ...(waiver ? ['Gate waiver: test fixture without frozen checks'] : []),
    ...extraLines,
    'Stage: scope | done | ok',
    'Stage: build | done | ok',
    'Stage: verify | done | ok',
    'Stage: review | done | ok',
  ];
  writeFileSync(join(root, '.agent', 'tasks', `${id}.md`), `${lines.join('\n')}\n`, 'utf8');
}

function addLearning(root, id) {
  mkdirSync(join(root, '.agent'), { recursive: true });
  const file = join(root, '.agent', 'learnings.md');
  const prev = existsSync(file) ? `${readFileSync(file, 'utf8').trimEnd()}\n` : '';
  writeFileSync(file, `${prev}- ${id}: none\n`, 'utf8');
}

test('1 & 8: profile parses verify_timeout_seconds (default 600) and model_suggestions (default true), and gate verify uses verify_timeout_seconds', async (t) => {
  const defaults = parseProjectProfile('');
  assert.equal(defaults.verifyTimeoutSeconds, 600);
  assert.equal(defaults.modelSuggestions, true);
  assert.equal(defaults.warnings.length, 0);

  const custom = parseProjectProfile('verify_timeout_seconds = 120\nmodel_suggestions = false\n');
  assert.equal(custom.verifyTimeoutSeconds, 120);
  assert.equal(custom.modelSuggestions, false);
  assert.equal(custom.warnings.length, 0);

  assert.throws(() => parseProjectProfile('verify_timeout_seconds = 0\n'), /verify_timeout_seconds/);
  assert.throws(() => parseProjectProfile('model_suggestions = "no"\n'), /model_suggestions/);

  const missingDir = mkdtempSync(join(tmpdir(), 'jk-noprofile-'));
  t.after(() => rmSync(missingDir, { recursive: true, force: true }));
  const missing = loadProjectProfile(missingDir);
  assert.equal(missing.verifyTimeoutSeconds, 600);
  assert.equal(missing.modelSuggestions, true);

  // gate verify uses verify_timeout_seconds (default 600s -> 600000ms, custom 1s -> 1000ms)
  const root = makeRepo(t);
  writeSmallTask(root, 't-timeout');
  let seenDefaultTimeout = null;
  await gate.verifyGate(root, 't-timeout', {
    runVerify: async (_cwd, opts) => {
      seenDefaultTimeout = opts?.timeoutMs;
      return { ran: true, passed: true, exitCode: 0, command: 'ok', output: 'ok' };
    },
  });
  assert.equal(seenDefaultTimeout, 600_000);

  writeFileSync(join(root, 'jackalope.toml'), [
    `verify_command = [${JSON.stringify(process.execPath)}, "-e", "setTimeout(() => {}, 25000)"]`,
    'verify_timeout_seconds = 1',
    '[team]',
    'enabled = true',
    '',
  ].join('\n'), 'utf8');
  const started = Date.now();
  const v = await gate.verifyGate(root, 't-timeout');
  assert.equal(v.ok, false);
  assert.equal(v.exitCode, 124);
  assert.ok(Date.now() - started < 18000);
});

test('2: verify record stores a redacted tail of output (<= 16 KB; redacts keys, tokens, passwords)', async (t) => {
  const root = makeRepo(t);
  writeFileSync(join(root, 'noisy.mjs'), [
    'process.stdout.write("EARLY_HEAD\\n" + "a".repeat(20000) + "\\n");',
    'process.stdout.write("api_key=sk-proj-1234567890abcdefghij\\n");',
    'process.stdout.write("Authorization: Bearer secretBearerToken1234567890\\n");',
    'process.stdout.write("password=mySuperSecretPassword99\\n");',
    'process.stdout.write("TAIL_SENTINEL_OK\\n");',
  ].join('\n'), 'utf8');
  writeFileSync(join(root, 'jackalope.toml'), [
    `verify_command = [${JSON.stringify(process.execPath)}, "noisy.mjs"]`,
    '[team]',
    'enabled = true',
    '',
  ].join('\n'), 'utf8');
  execFileSync('git', ['add', '.'], { cwd: root, windowsHide: true });
  execFileSync('git', ['commit', '-q', '-m', 'noisy'], { cwd: root, windowsHide: true });

  writeSmallTask(root, 't-redact');
  const v = await gate.verifyGate(root, 't-redact');
  assert.equal(v.ok, true);
  const rec = gate.readGateRecord(root, 't-redact');
  assert.equal(typeof rec.verify.output, 'string');
  assert.ok(Buffer.byteLength(rec.verify.output, 'utf8') <= 16 * 1024);
  assert.match(rec.verify.output, /TAIL_SENTINEL_OK/);
  assert.doesNotMatch(rec.verify.output, /EARLY_HEAD/);
  assert.doesNotMatch(rec.verify.output, /sk-proj-1234567890abcdefghij/);
  assert.doesNotMatch(rec.verify.output, /secretBearerToken1234567890/);
  assert.doesNotMatch(rec.verify.output, /mySuperSecretPassword99/);
});

test('3: two builders on separate owned_paths do not cancel each other; unowned tracked edits refuse; no owned_paths unchanged', async (t) => {
  const root = makeRepo(t);
  writeSmallTask(root, 't-src', [], { ownedPaths: 'src/**', builder: 'codex' });
  writeSmallTask(root, 't-pub', [], { ownedPaths: 'public/**', builder: 'claude' });
  addLearning(root, 't-src');
  addLearning(root, 't-pub');

  // Builder 1 edits src/a.mjs, verifies and gets reviewed
  writeFileSync(join(root, 'src', 'a.mjs'), 'export const a = 2;\n', 'utf8');
  assert.equal((await gate.verifyGate(root, 't-src')).ok, true);
  gate.reviewGate(root, 't-src', { by: 'agy', standards: 'pass', spec: 'pass', ...OUTSIDE });

  // Builder 2 edits tracked public/b.mjs and untracked public/new.mjs
  writeFileSync(join(root, 'public', 'b.mjs'), 'export const b = 2;\n', 'utf8');
  writeFileSync(join(root, 'public', 'new.mjs'), 'export const c = 3;\n', 'utf8');

  // t-src stays valid because public/** is owned by t-pub and outside t-src's owned_paths!
  const okRes = gate.checkGate(root, 't-src', { readOnly: true });
  assert.equal(okRes.ok, true, `expected t-src to stay valid: ${okRes.reasons.join('; ')}`);

  // An unowned edit after review makes the review stale, and the gate warns with the file name.
  writeFileSync(join(root, 'README.md'), '# Unowned edit\n', 'utf8');
  const unownedRes = gate.checkGate(root, 't-src');
  assert.equal(unownedRes.ok, false);
  assert.ok(unownedRes.reasons.some((r) => /stale/i.test(r)), `got: ${unownedRes.reasons.join('; ')}`);
  assert.ok(unownedRes.warnings.some((w) => /README\.md/.test(w)), `got: ${unownedRes.warnings.join('; ')}`);
  assert.equal((await gate.verifyGate(root, 't-src')).ok, true);
  gate.reviewGate(root, 't-src', { by: 'agy', standards: 'pass', spec: 'pass', ...OUTSIDE });
  const dirtyOk = gate.checkGate(root, 't-src', { readOnly: true });
  assert.equal(dirtyOk.ok, true, `already-dirty unowned file must not block: ${dirtyOk.reasons.join('; ')}`);
  assert.ok(dirtyOk.warnings.some((w) => /README\.md/.test(w)));

  // Revert README.md; a task WITHOUT owned_paths keeps legacy behaviour even if README.md is edited
  execFileSync('git', ['checkout', '--', 'README.md'], { cwd: root, windowsHide: true });
  writeSmallTask(root, 't-no-owned', [], { ownedPaths: 'none', builder: 'codex' });
  addLearning(root, 't-no-owned');
  writeFileSync(join(root, 'README.md'), '# Allowed when task has no owned_paths\n', 'utf8');
  assert.equal((await gate.verifyGate(root, 't-no-owned')).ok, true);
  gate.reviewGate(root, 't-no-owned', { by: 'agy', standards: 'pass', spec: 'pass', ...OUTSIDE });
  const legacyRes = gate.checkGate(root, 't-no-owned');
  assert.equal(legacyRes.ok, true, `expected legacy no-owned-paths task to pass: ${legacyRes.reasons.join('; ')}`);
});

test('4: acceptance_paths and gate freeze enforce untouched frozen acceptance files', async (t) => {
  assert.equal(typeof gate.freezeGate, 'function', 'freezeGate should be exported');
  const root = makeRepo(t);
  writeFileSync(join(root, 'test', 'acc.test.mjs'), 'import test from "node:test";\ntest("acc", () => {});\n', 'utf8');
  writeSmallTask(root, 't-acc', ['acceptance_paths: test/acc.test.mjs']);
  addLearning(root, 't-acc');
  assert.equal((await gate.verifyGate(root, 't-acc')).ok, true);
  gate.reviewGate(root, 't-acc', { by: 'agy', standards: 'pass', spec: 'pass', ...OUTSIDE });

  // Refuses before freeze
  let res = gate.checkGate(root, 't-acc');
  assert.equal(res.ok, false);
  assert.ok(res.reasons.some((r) => /freeze/i.test(r)));

  // Freeze via CLI
  const freezeOut = execFileSync(process.execPath, [BIN, 'gate', 'freeze', 't-acc', '--cwd', root], { encoding: 'utf8', windowsHide: true });
  assert.match(freezeOut, /FROZEN: t-acc/i);
  assert.equal((await gate.verifyGate(root, 't-acc')).ok, true);
  gate.reviewGate(root, 't-acc', { by: 'agy', standards: 'pass', spec: 'pass', ...OUTSIDE });

  // Passes when frozen file is intact
  res = gate.checkGate(root, 't-acc', { readOnly: true });
  assert.equal(res.ok, true, res.reasons.join('; '));

  // Refuses if frozen file changed
  writeFileSync(join(root, 'test', 'acc.test.mjs'), 'export const check = false; // weakened\n', 'utf8');
  res = gate.checkGate(root, 't-acc');
  assert.equal(res.ok, false);
  assert.ok(res.reasons.some((r) => /acc\.test\.mjs/.test(r) && /changed/i.test(r)));

  // Refuses if frozen file vanished
  unlinkSync(join(root, 'test', 'acc.test.mjs'));
  res = gate.checkGate(root, 't-acc');
  assert.equal(res.ok, false);
  assert.ok(res.reasons.some((r) => /acc\.test\.mjs/.test(r) && /vanished/i.test(r)));
});

test('5: exercise_command runs without a shell in gate verify, stores redacted output, and is required by gate check', async (t) => {
  const root = makeRepo(t);
  writeFileSync(join(root, 'exercise.mjs'), [
    'console.log("ARG=" + process.argv[2]);',
    'console.log("password=exerciseSecretPassword123");',
    'if (process.argv[3] === "fail") process.exit(3);',
  ].join('\n'), 'utf8');
  execFileSync('git', ['add', '.'], { cwd: root, windowsHide: true });
  execFileSync('git', ['commit', '-q', '-m', 'add exercise'], { cwd: root, windowsHide: true });

  // Shell metacharacters must arrive literally (no shell)
  const failCmd = JSON.stringify([process.execPath, 'exercise.mjs', 'literal & echo NO_SHELL', 'fail']);
  writeSmallTask(root, 't-ex', [`exercise_command: ${failCmd}`]);
  addLearning(root, 't-ex');
  gate.reviewGate(root, 't-ex', { by: 'agy', standards: 'pass', spec: 'pass', ...OUTSIDE });

  // Before verify: missing exercise record
  let res = gate.checkGate(root, 't-ex');
  assert.equal(res.ok, false);

  // Failing exercise_command causes verifyGate & checkGate to fail
  const vf = await gate.verifyGate(root, 't-ex');
  assert.equal(vf.ok, false);
  const recFail = gate.readGateRecord(root, 't-ex');
  assert.equal(recFail.exercise.passed, false);
  assert.match(recFail.exercise.output, /ARG=literal & echo NO_SHELL/);
  assert.doesNotMatch(recFail.exercise.output, /exerciseSecretPassword123/);
  res = gate.checkGate(root, 't-ex');
  assert.equal(res.ok, false);
  assert.ok(res.reasons.some((r) => /Exercise command failed/i.test(r)));

  // Passing exercise_command passes verifyGate & checkGate, and goes stale on edit
  const passCmd = JSON.stringify([process.execPath, 'exercise.mjs', 'literal & echo NO_SHELL', 'ok']);
  writeSmallTask(root, 't-ex', [`exercise_command: ${passCmd}`]);
  // The command is a locked rule: changing it needs the user's approval.
  assert.ok(gate.checkGate(root, 't-ex', { readOnly: true }).reasons.some((r) => /Locked rule changed: exercise_command/.test(r)));
  assert.equal(gate.approveRules(root, 't-ex', { confirmed: true, signer: appSigner(root) }).ok, true);
  const vp = await gate.verifyGate(root, 't-ex');
  assert.equal(vp.ok, true);
  gate.reviewGate(root, 't-ex', { by: 'agy', standards: 'pass', spec: 'pass', ...OUTSIDE });
  res = gate.checkGate(root, 't-ex', { readOnly: true });
  assert.equal(res.ok, true, res.reasons.join('; '));

  writeFileSync(join(root, 'src', 'a.mjs'), 'export const a = 99;\n', 'utf8');
  res = gate.checkGate(root, 't-ex');
  assert.equal(res.ok, false);
  assert.ok(res.reasons.some((r) => /Exercise record is stale/i.test(r)));
});

test('6: gate review --by matches the calling process to its terminal, maps claude-code/antigravity, and records identity', async (t) => {
  const root = makeRepo(t);
  writeSmallTask(root, 't-rev');

  // Not inside an agent terminal -> declared
  const declared = gate.reviewGate(root, 't-rev', { by: 'agy', standards: 'pass', spec: 'pass', ancestors: [], runHc: () => '{"terminals":[]}' });
  assert.equal(declared.ok, true);
  assert.equal(gate.readGateRecord(root, 't-rev').review.identity, 'declared');

  const fakeHcList = JSON.stringify({
    terminals: [
      { pid: 11, address: 't-claude', agent: 'claude-code' },
      { pid: 22, address: 't-agy', agent: 'antigravity' },
      { pid: 33, address: 't-shell', agent: 'pwsh.exe' },
    ],
  });

  // Agent terminal mismatch -> refused
  writeSmallTask(root, 't-rev2');
  const refused = gate.reviewGate(root, 't-rev2', {
    by: 'agy',
    standards: 'pass',
    spec: 'pass',
    ancestors: [11],
    runHc: () => fakeHcList,
  });
  assert.equal(refused.ok, false);
  assert.equal(gate.readGateRecord(root, 't-rev2').review, undefined);

  // Agent terminal match (claude-code -> claude, antigravity -> agy) -> identity: "terminal"
  const matchedClaude = gate.reviewGate(root, 't-rev2', {
    by: 'claude',
    standards: 'pass',
    spec: 'pass',
    ancestors: [11],
    runHc: () => fakeHcList,
  });
  assert.equal(matchedClaude.ok, true);
  assert.equal(gate.readGateRecord(root, 't-rev2').review.identity, 'terminal');

  const matchedAgy = gate.reviewGate(root, 't-rev2', {
    by: 'agy',
    standards: 'pass',
    spec: 'pass',
    ancestors: [22],
    runHc: () => fakeHcList,
  });
  assert.equal(matchedAgy.ok, true);
  assert.equal(gate.readGateRecord(root, 't-rev2').review.identity, 'terminal');

  // Plain user shell terminal -> identity: "declared"
  const shellRev = gate.reviewGate(root, 't-rev2', {
    by: 'agy',
    standards: 'pass',
    spec: 'pass',
    ancestors: [33],
    runHc: () => fakeHcList,
  });
  assert.equal(shellRev.ok, true);
  assert.equal(gate.readGateRecord(root, 't-rev2').review.identity, 'declared');
});

test('7: on a 3-agent team, planner review blocks a high-risk task without a waiver and only warns otherwise', async (t) => {
  const root = makeRepo(t);
  writeSmallTask(root, 't-warn', ['Risk: high', 'acceptance_paths: test/acc.test.mjs'], { waiver: false });
  addLearning(root, 't-warn');
  assert.equal(gate.freezeGate(root, 't-warn').ok, true);
  assert.equal((await gate.verifyGate(root, 't-warn')).ok, true);

  // claude is orchestrator + planner; builder is codex; team has 3 agents (claude, codex, agy)
  gate.reviewGate(root, 't-warn', { by: 'claude', standards: 'pass', spec: 'pass', ...OUTSIDE });
  const res = gate.checkGate(root, 't-warn');
  assert.equal(res.ok, false);
  assert.ok(res.reasons.some((w) => /claude/i.test(w) && /planner/i.test(w)));

  writeSmallTask(root, 't-warn', ['Risk: high', 'acceptance_paths: test/acc.test.mjs', 'Gate waiver: planner review approved for this task'], { waiver: false });
  const waived = gate.checkGate(root, 't-warn', { readOnly: true });
  assert.equal(waived.reasons.some((w) => /planner/i.test(w)), false, waived.reasons.join('; '));

  // An ordinary task is warned, not blocked.
  writeSmallTask(root, 't-ordinary', ['acceptance_paths: test/acc.test.mjs'], { waiver: false });
  addLearning(root, 't-ordinary');
  assert.equal(gate.freezeGate(root, 't-ordinary').ok, true);
  assert.equal((await gate.verifyGate(root, 't-ordinary')).ok, true);
  gate.reviewGate(root, 't-ordinary', { by: 'claude', standards: 'pass', spec: 'pass', ...OUTSIDE });
  const ordinary = gate.checkGate(root, 't-ordinary', { readOnly: true });
  assert.equal(ordinary.ok, true, ordinary.reasons.join('; '));
  assert.ok(ordinary.warnings.some((w) => /planner/i.test(w)));

  // Independent reviewer (agy) does not get the orchestrator/planner warning
  gate.reviewGate(root, 't-warn', { by: 'agy', standards: 'pass', spec: 'pass', ...OUTSIDE });
  const cleanRes = gate.checkGate(root, 't-warn', { readOnly: true });
  assert.equal(cleanRes.reasons.some((r) => /planner/i.test(r)), false, cleanRes.reasons.join('; '));
  assert.equal(cleanRes.warnings.some((w) => /orchestrator|planner/i.test(w)), false);
});

test('7b: on a 3-agent team, missing frozen checks block a high-risk task without a waiver and only warn otherwise', async (t) => {
  const root = makeRepo(t);
  writeSmallTask(root, 't-no-freeze', ['Risk: high'], { waiver: false });
  addLearning(root, 't-no-freeze');
  assert.equal((await gate.verifyGate(root, 't-no-freeze')).ok, true);
  gate.reviewGate(root, 't-no-freeze', { by: 'agy', standards: 'pass', spec: 'pass', ...OUTSIDE });
  const blocked = gate.checkGate(root, 't-no-freeze', { readOnly: true });
  assert.equal(blocked.ok, false);
  assert.ok(blocked.reasons.some((reason) => /No frozen checks/.test(reason)));
  writeSmallTask(root, 't-no-freeze', ['Risk: high', 'Gate waiver: none'], { waiver: false });
  assert.ok(gate.checkGate(root, 't-no-freeze', { readOnly: true }).reasons.some((reason) => /No frozen checks/.test(reason)));
  writeSmallTask(root, 't-no-freeze', ['Risk: high', 'Gate waiver: no frozen checks for this task'], { waiver: false });
  const waived = gate.checkGate(root, 't-no-freeze', { readOnly: true });
  assert.equal(waived.reasons.some((reason) => /No frozen checks/.test(reason)), false, waived.reasons.join('; '));
  writeSmallTask(root, 't-plain', [], { waiver: false });
  addLearning(root, 't-plain');
  assert.equal((await gate.verifyGate(root, 't-plain')).ok, true);
  gate.reviewGate(root, 't-plain', { by: 'agy', standards: 'pass', spec: 'pass', ...OUTSIDE });
  const ordinary = gate.checkGate(root, 't-plain', { readOnly: true });
  assert.equal(ordinary.ok, true, ordinary.reasons.join('; '));
  assert.ok(ordinary.warnings.some((warning) => /No frozen checks/.test(warning)));
});

test('9: bin/jackalope.mjs supports model check lazily and lists help lines', async (t) => {
  const helpOut = execFileSync(process.execPath, [BIN, '--help'], { encoding: 'utf8', windowsHide: true });
  assert.match(helpOut, /model check/);
  assert.match(helpOut, /gate freeze/);

  const root = makeRepo(t);
  const run = spawnSync(
    process.execPath,
    [BIN, 'model', 'check', '--task', 'build', '--agent', 'codex', '--current', 'gpt-5.2-codex', '--cwd', root],
    { encoding: 'utf8', windowsHide: true },
  );
  assert.equal(run.status, 0, run.stderr);
  assert.match(run.stdout, /Detected model: gpt-5\.2-codex/);
  assert.match(run.stdout, /Verdict:/);

  // When model_suggestions = false, outputs nothing and exits 0
  const quietRoot = makeRepo(t, 'model_suggestions = false');
  const quietRun = spawnSync(
    process.execPath,
    [BIN, 'model', 'check', '--task', 'build', '--agent', 'codex', '--current', 'gpt-5.2-codex', '--cwd', quietRoot],
    { encoding: 'utf8', windowsHide: true },
  );
  assert.equal(quietRun.status, 0);
  assert.equal(quietRun.stdout.trim(), '');
});

test('gate freeze ignores CRLF vs LF differences on text files after git checkout while keeping binary files byte-exact', async (t) => {
  const root = makeRepo(t);
  execFileSync('git', ['config', 'core.autocrlf', 'true'], { cwd: root, windowsHide: true });
  const binBytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x42]);
  writeFileSync(join(root, 'test', 'fixture.bin'), binBytes);
  writeFileSync(join(root, 'test', 'acc.test.mjs'), 'import test from "node:test";\ntest("acc", () => {});\n', 'utf8');
  execFileSync('git', ['add', 'test/acc.test.mjs', 'test/fixture.bin'], { cwd: root, windowsHide: true });
  execFileSync('git', ['commit', '-q', '-m', 'add acceptance fixtures'], { cwd: root, windowsHide: true });
  // Ensure LF on disk at freeze time, then git checkout with autocrlf=true restores CRLF
  writeFileSync(join(root, 'test', 'acc.test.mjs'), 'import test from "node:test";\ntest("acc", () => {});\n', 'utf8');

  writeSmallTask(root, 't-crlf', ['acceptance_paths: test/acc.test.mjs, test/fixture.bin']);
  addLearning(root, 't-crlf');
  assert.equal(gate.freezeGate(root, 't-crlf').ok, true);

  // Edit then restore via git checkout -q (restores CRLF)
  writeFileSync(join(root, 'test', 'acc.test.mjs'), 'export const check = false;\n', 'utf8');
  execFileSync('git', ['checkout', '-q', '--', 'test/acc.test.mjs'], { cwd: root, windowsHide: true });
  assert.ok(readFileSync(join(root, 'test', 'acc.test.mjs'), 'utf8').includes('\r\n'), 'git checkout with autocrlf=true restored CRLF');

  assert.equal((await gate.verifyGate(root, 't-crlf')).ok, true);
  gate.reviewGate(root, 't-crlf', { by: 'agy', standards: 'pass', spec: 'pass', ...OUTSIDE });
  const textRes = gate.checkGate(root, 't-crlf', { readOnly: true });
  assert.equal(textRes.ok, true, `CRLF vs LF should not fail frozen text file: ${textRes.reasons.join('; ')}`);

  // Binary file must remain byte-exact even if only 0x0d 0x0a -> 0x0a changed
  writeFileSync(join(root, 'test', 'fixture.bin'), Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0a, 0x1a, 0x0a, 0x00, 0x42]));
  const binRes = gate.checkGate(root, 't-crlf');
  assert.equal(binRes.ok, false);
  assert.ok(binRes.reasons.some((r) => /fixture\.bin/.test(r) && /changed/i.test(r)));
});

test('dropping acceptance_paths after freeze is refused; a failing frozen test fails verify; missing checks warn', async (t) => {
  const root = makeRepo(t);
  writeFileSync(join(root, 'test', 'acc.test.mjs'), 'import test from "node:test";\ntest("acc", () => { throw new Error("no"); });\n', 'utf8');
  writeSmallTask(root, 't-drop', ['acceptance_paths: test/acc.test.mjs', 'exercise_command: ["' + process.execPath.replaceAll('\\', '\\\\') + '", "-e", "process.exit(0)"]']);
  addLearning(root, 't-drop');
  assert.equal(gate.freezeGate(root, 't-drop').ok, true);
  const failed = await gate.verifyGate(root, 't-drop');
  assert.equal(failed.ok, false);

  writeFileSync(join(root, 'test', 'acc.test.mjs'), 'import test from "node:test";\ntest("acc", () => {});\n', 'utf8');
  gate.freezeGate(root, 't-drop');
  assert.equal((await gate.verifyGate(root, 't-drop')).ok, true);
  gate.reviewGate(root, 't-drop', { by: 'agy', standards: 'pass', spec: 'pass', ...OUTSIDE });
  writeSmallTask(root, 't-drop', ['exercise_command: ["' + process.execPath.replaceAll('\\', '\\\\') + '", "-e", "process.exit(0)"]']);
  const dropped = gate.checkGate(root, 't-drop');
  assert.equal(dropped.ok, false);
  assert.ok(dropped.reasons.some((r) => /acceptance_paths/.test(r) && /dropped|removed|frozen/i.test(r)), dropped.reasons.join('; '));

  writeSmallTask(root, 't-warn');
  addLearning(root, 't-warn');
  assert.equal((await gate.verifyGate(root, 't-warn')).ok, true);
  gate.reviewGate(root, 't-warn', { by: 'agy', standards: 'pass', spec: 'pass', ...OUTSIDE });
  const warned = gate.checkGate(root, 't-warn', { readOnly: true });
  assert.equal(warned.ok, true, warned.reasons.join('; '));
  assert.ok(warned.warnings.some((w) => /frozen checks/i.test(w)));
  assert.ok(warned.warnings.some((w) => /exercise_command/i.test(w)));
  assert.ok(warned.warnings.some((w) => /declared/i.test(w)));
});
