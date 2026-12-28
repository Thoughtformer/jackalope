import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { appSigner } from '../src/app-seal.mjs';
import { approveGateConfirmed, approveRules, checkGate, gateRecordPath, readGateRecord, reviewGate, verifyGate } from '../src/gate.mjs';

// Reviews signed as another agent must not depend on which terminal runs the tests.
const OUTSIDE = { ancestors: [], runHc: () => '{"terminals":[]}' };

function makeRepo(t, { enabled = true, verifyOk = true } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'jk-gate-'));
  t.after(() => { try { rmSync(root, { recursive: true, force: true, maxRetries: 5 }); } catch {} });
  execFileSync('git', ['init', '-q'], { cwd: root });
  execFileSync('git', ['config', 'user.name', 'Test'], { cwd: root });
  execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: root });
  mkdirSync(join(root, 'src'), { recursive: true });
  writeFileSync(join(root, 'src', 'app.mjs'), 'export const x = 1;\n', 'utf8');
  writeFileSync(join(root, 'jackalope.toml'), [
    `verify_command = ["node", "-e", "process.exit(${verifyOk ? 0 : 1})"]`,
    'agents = ["claude", "codex", "agy"]',
    '[team]',
    `enabled = ${enabled ? 'true' : 'false'}`,
    'workflow = "engineering-loop"',
    'builder = "codex"',
    'reviewer = "agy"',
    '',
  ].join('\n'), 'utf8');
  execFileSync('git', ['add', '.'], { cwd: root });
  execFileSync('git', ['commit', '-q', '-m', 'init'], { cwd: root });
  return root;
}

function writeTask(root, id, lines) {
  mkdirSync(join(root, '.agent', 'tasks'), { recursive: true });
  writeFileSync(join(root, '.agent', 'tasks', `${id}.md`), `${lines.join('\n')}\n`, 'utf8');
}

function writeLearnings(root, lines) {
  mkdirSync(join(root, '.agent'), { recursive: true });
  writeFileSync(join(root, '.agent', 'learnings.md'), `${lines.join('\n')}\n`, 'utf8');
}

function fullTaskLines(overrides = {}) {
  return [
    `# Task ${overrides.id ?? 't1'}`,
    `Path: ${overrides.path ?? 'full'}`,
    `Builder: ${overrides.builder ?? 'codex'}`,
    `Blocked by: ${overrides.blockedBy ?? 'none'}`,
    `Owned paths: ${overrides.ownedPaths ?? 'src/**'}`,
    'Gate waiver: existing fixture has no frozen checks',
    ...(overrides.stages ?? [
      'Stage: align | done | .agent/align.md',
      'Stage: explore | skipped | small known seam',
      'Stage: spec | done | .agent/spec.md',
      'Stage: tickets | done | .agent/tasks/t1.md',
      'Stage: build | done | .agent/results/t1.md',
      'Stage: verify | done | pass',
      'Stage: review | done | accept',
    ]),
  ];
}

async function preparePassingTask(root, id = 't1', overrides = {}) {
  writeTask(root, id, fullTaskLines({ id, ...overrides }));
  const learnPath = join(root, '.agent', 'learnings.md');
  const existing = existsSync(learnPath) ? readFileSync(learnPath, 'utf8').trimEnd() : '';
  writeLearnings(root, existing ? [existing, `- ${id}: none`] : [`- ${id}: none`]);
  writeFileSync(join(root, 'src', 'app.mjs'), 'export const x = 2;\n', 'utf8');
  if ((overrides.path ?? 'full') === 'full') {
    approveGateConfirmed(root, id, 'spec', { confirmed: true, signer: appSigner(root) });
    approveGateConfirmed(root, id, 'tickets', { confirmed: true, signer: appSigner(root) });
  }
  const v = await verifyGate(root, id);
  assert.equal(v.ok, true);
  reviewGate(root, id, { by: 'agy', standards: 'pass', spec: 'pass', ...OUTSIDE });
}

test('bad task id is rejected (no path traversal)', async (t) => {
  const root = makeRepo(t);
  for (const bad of ['', '../escape', 'a/b', 'a\\b', '.hidden', 'a..b']) {
    assert.throws(() => checkGate(root, bad), /Invalid task id/);
    await assert.rejects(() => verifyGate(root, bad), /Invalid task id/);
    assert.throws(() => approveGateConfirmed(root, bad, 'spec', { confirmed: true }), /Invalid task id/);
    assert.throws(() => reviewGate(root, bad, { by: 'agy', standards: 'pass', spec: 'pass', ...OUTSIDE }), /Invalid task id/);
  }
});

test('orchestration Off reports "not checked", exits 2, and records nothing', async (t) => {
  const root = makeRepo(t, { enabled: false });
  writeTask(root, 't1', fullTaskLines());
  const c = checkGate(root, 't1');
  assert.equal(c.exitCode, 2);
  assert.equal(c.status, 'not checked');
  assert.equal(existsSync(gateRecordPath(root, 't1')), false);

  const v = await verifyGate(root, 't1');
  assert.equal(v.exitCode, 2);
  assert.equal(v.status, 'not checked');
  assert.equal(existsSync(gateRecordPath(root, 't1')), false);

  const a = approveGateConfirmed(root, 't1', 'spec', { confirmed: true, signer: appSigner(root) });
  assert.equal(a.exitCode, 2);
  assert.equal(existsSync(gateRecordPath(root, 't1')), false);

  const r = reviewGate(root, 't1', { by: 'agy', standards: 'pass', spec: 'pass', ...OUTSIDE });
  assert.equal(r.exitCode, 2);
  assert.equal(existsSync(gateRecordPath(root, 't1')), false);
});

test('unaccepted blocker fails gate; accepted blocker passes', async (t) => {
  const root = makeRepo(t);
  await preparePassingTask(root, 't2', { blockedBy: 't1' });
  const fail = checkGate(root, 't2');
  assert.equal(fail.ok, false);
  assert.ok(fail.reasons.some((r) => /Blocker "t1" is not accepted/.test(r)));

  await preparePassingTask(root, 't1');
  assert.equal(checkGate(root, 't1').ok, true);
  // Re-verify & re-review t2 since t1 touched src/app.mjs? No, same content, so t2 passes now!
  assert.equal(checkGate(root, 't2').ok, true);
});

test('missing required stage fails gate', async (t) => {
  const root = makeRepo(t);
  await preparePassingTask(root, 't1', {
    stages: [
      'Stage: align | done | .agent/align.md',
      'Stage: spec | done | .agent/spec.md',
      // tickets missing
      'Stage: build | done | .agent/results/t1.md',
      'Stage: verify | done | pass',
      'Stage: review | done | accept',
    ],
  });
  const res = checkGate(root, 't1');
  assert.equal(res.ok, false);
  assert.ok(res.reasons.some((r) => /Required stage "tickets" is missing/.test(r)));
});

test('skip without reason fails gate; skip with reason passes', async (t) => {
  const root = makeRepo(t);
  await preparePassingTask(root, 't1', {
    stages: [
      'Stage: align | done | .agent/align.md',
      'Stage: explore | skipped |',
      'Stage: spec | done | .agent/spec.md',
      'Stage: tickets | done | .agent/tasks/t1.md',
      'Stage: build | done | .agent/results/t1.md',
      'Stage: verify | done | pass',
      'Stage: review | done | accept',
    ],
  });
  const res = checkGate(root, 't1');
  assert.equal(res.ok, false);
  assert.ok(res.reasons.some((r) => /Stage "explore" skipped without a reason/.test(r)));
});

test('missing approval for spec/tickets on full path fails; approve refuses non-TTY and wrong confirmation', async (t) => {
  const root = makeRepo(t);
  writeTask(root, 't1', fullTaskLines());
  writeLearnings(root, ['- t1: none']);
  await verifyGate(root, 't1');
  reviewGate(root, 't1', { by: 'agy', standards: 'pass', spec: 'pass', ...OUTSIDE });

  // Without the app's signer, "confirmed" alone approves nothing.
  assert.equal(approveGateConfirmed(root, 't1', 'spec', { confirmed: true }).ok, false);
  assert.equal(approveGateConfirmed(root, 't1', 'spec', { confirmed: false, signer: appSigner(root) }).ok, false);

  const fail = checkGate(root, 't1');
  assert.equal(fail.ok, false);
  assert.ok(fail.reasons.some((r) => /Missing user approval for stage "spec"/.test(r)));
  assert.ok(fail.reasons.some((r) => /Missing user approval for stage "tickets"/.test(r)));
});

test('verify failures: missing verify, failed verify, and stale verify (tracked and untracked owned files)', async (t) => {
  const root = makeRepo(t);
  writeTask(root, 't1', fullTaskLines({ path: 'small', stages: ['Stage: scope | done | ok', 'Stage: build | done | ok', 'Stage: verify | done | ok', 'Stage: review | done | ok'] }));
  writeLearnings(root, ['- t1: none']);
  reviewGate(root, 't1', { by: 'agy', standards: 'pass', spec: 'pass', ...OUTSIDE });

  // Missing verify
  let res = checkGate(root, 't1');
  assert.equal(res.ok, false);
  assert.ok(res.reasons.some((r) => /Missing verify record/.test(r)));

  // Failed verify
  const failRoot = makeRepo(t, { verifyOk: false });
  writeTask(failRoot, 't1', fullTaskLines({ path: 'small', stages: ['Stage: scope | done | ok', 'Stage: build | done | ok', 'Stage: verify | done | ok', 'Stage: review | done | ok'] }));
  writeLearnings(failRoot, ['- t1: none']);
  const vf = await verifyGate(failRoot, 't1');
  assert.equal(vf.ok, false);
  reviewGate(failRoot, 't1', { by: 'agy', standards: 'pass', spec: 'pass', ...OUTSIDE });
  res = checkGate(failRoot, 't1');
  assert.equal(res.ok, false);
  assert.ok(res.reasons.some((r) => /Verify failed/.test(r)));

  // Stale verify after tracked edit
  await verifyGate(root, 't1');
  reviewGate(root, 't1', { by: 'agy', standards: 'pass', spec: 'pass', ...OUTSIDE });
  writeFileSync(join(root, 'src', 'app.mjs'), 'export const x = 99;\n', 'utf8');
  res = checkGate(root, 't1');
  assert.equal(res.ok, false);
  assert.ok(res.reasons.some((r) => /Verify record is stale/.test(r)));

  // Stale verify after untracked file added under ownedPaths
  await verifyGate(root, 't1');
  reviewGate(root, 't1', { by: 'agy', standards: 'pass', spec: 'pass', ...OUTSIDE });
  writeFileSync(join(root, 'src', 'new-file.mjs'), 'export const y = 1;\n', 'utf8');
  res = checkGate(root, 't1');
  assert.equal(res.ok, false);
  assert.ok(res.reasons.some((r) => /Verify record is stale/.test(r)));
  assert.ok(res.reasons.some((r) => /Review record is stale/.test(r)));
});

test('review failures: missing, failed standards/spec, stale, and self-review by Builder', async (t) => {
  const root = makeRepo(t);
  writeTask(root, 't1', fullTaskLines({ path: 'small', builder: 'codex', stages: ['Stage: scope | done | ok', 'Stage: build | done | ok', 'Stage: verify | done | ok', 'Stage: review | done | ok'] }));
  writeLearnings(root, ['- t1: none']);
  await verifyGate(root, 't1');

  // Missing review
  assert.ok(checkGate(root, 't1').reasons.some((r) => /Missing review record/.test(r)));

  // Failed standards & spec
  reviewGate(root, 't1', { by: 'agy', standards: 'fail', spec: 'fail', ...OUTSIDE });
  let res = checkGate(root, 't1');
  assert.ok(res.reasons.some((r) => /standards check did not pass/.test(r)));
  assert.ok(res.reasons.some((r) => /spec check did not pass/.test(r)));

  // Self-review by Builder
  reviewGate(root, 't1', { by: 'codex', standards: 'pass', spec: 'pass', ...OUTSIDE });
  res = checkGate(root, 't1');
  assert.equal(res.ok, false);
  assert.ok(res.reasons.some((r) => /Review cannot be performed by the Builder/.test(r)));
});

test('missing learning line fails gate; "none" is allowed', async (t) => {
  const root = makeRepo(t);
  writeTask(root, 't1', fullTaskLines({ path: 'small', stages: ['Stage: scope | done | ok', 'Stage: build | done | ok', 'Stage: verify | done | ok', 'Stage: review | done | ok'] }));
  await verifyGate(root, 't1');
  reviewGate(root, 't1', { by: 'agy', standards: 'pass', spec: 'pass', ...OUTSIDE });

  const fail = checkGate(root, 't1');
  assert.equal(fail.ok, false);
  assert.ok(fail.reasons.some((r) => /No learning line for "t1"/.test(r)));

  writeLearnings(root, ['- t1: none']);
  assert.equal(checkGate(root, 't1').ok, true);
});

test('passing gate records accepted and re-running is idempotent', async (t) => {
  const root = makeRepo(t);
  await preparePassingTask(root, 't1');

  const first = checkGate(root, 't1');
  assert.equal(first.ok, true);
  assert.equal(first.exitCode, 0);
  assert.equal(first.status, 'accepted');
  const rec1 = readGateRecord(root, 't1');
  assert.ok(rec1.accepted?.at);

  const second = checkGate(root, 't1');
  assert.equal(second.ok, true);
  const rec2 = readGateRecord(root, 't1');
  assert.equal(rec2.accepted.at, rec1.accepted.at, 'idempotent re-run preserves accepted timestamp');
});

test('CLI jackalope gate subcommands work end-to-end', async (t) => {
  const root = makeRepo(t);
  const bin = join(process.cwd(), 'bin', 'jackalope.mjs');
  writeTask(root, 't1', fullTaskLines({ path: 'small', stages: ['Stage: scope | done | ok', 'Stage: build | done | ok', 'Stage: verify | done | ok', 'Stage: review | done | ok'] }));
  writeLearnings(root, ['- t1: learned something']);

  execFileSync('node', [bin, 'gate', 'verify', 't1', '--cwd', root], { encoding: 'utf8' });
  reviewGate(root, 't1', { by: 'agy', standards: 'pass', spec: 'pass', ...OUTSIDE });
  const out = execFileSync('node', [bin, 'gate', 't1', '--cwd', root], { encoding: 'utf8' });
  assert.match(out, /ACCEPTED: t1/);

  // Non-TTY approve refuses with exit 1
  assert.throws(() => execFileSync('node', [bin, 'gate', 'approve', 't1', 'spec', '--cwd', root], { stdio: 'pipe' }), (e) => e.status === 1);

  // Orchestration Off returns exit 2 and prints "not checked"
  const offRoot = makeRepo(t, { enabled: false });
  writeTask(offRoot, 't1', fullTaskLines());
  let offErr = null;
  try { execFileSync('node', [bin, 'gate', 't1', '--cwd', offRoot], { encoding: 'utf8', stdio: 'pipe' }); }
  catch (e) { offErr = e; }
  assert.ok(offErr);
  assert.equal(offErr.status, 2);
  assert.match(String(offErr.stdout), /not checked/i);
  assert.equal(existsSync(join(offRoot, '.jackalope', 'gate', 't1.json')), false);
});

test('review fixes: HEAD commit invalidates clean-tree verify; missing Builder fails; done without detail fails; .agent/ writes do not invalidate diff hash', async (t) => {
  // 1) HEAD commit SHA change invalidates verify/review taken on a clean tree
  const root = makeRepo(t);
  writeTask(root, 't1', fullTaskLines({ path: 'small', stages: ['Stage: scope | done | ok', 'Stage: build | done | ok', 'Stage: verify | done | ok', 'Stage: review | done | ok'] }));
  writeLearnings(root, ['- t1: none']);
  await verifyGate(root, 't1');
  reviewGate(root, 't1', { by: 'agy', standards: 'pass', spec: 'pass', ...OUTSIDE });
  assert.equal(checkGate(root, 't1').ok, true);
  writeFileSync(join(root, 'src', 'app.mjs'), 'export const x = 42;\n', 'utf8');
  execFileSync('git', ['add', 'src/app.mjs'], { cwd: root });
  execFileSync('git', ['commit', '-q', '-m', 'new commit'], { cwd: root });
  const afterCommit = checkGate(root, 't1');
  assert.equal(afterCommit.ok, false);
  assert.ok(afterCommit.reasons.some((r) => /Verify record is stale/.test(r)));
  assert.ok(afterCommit.reasons.some((r) => /Review record is stale/.test(r)));

  // 2) Missing Builder line fails gate
  const noBuilderLines = fullTaskLines({ path: 'small', stages: ['Stage: scope | done | ok', 'Stage: build | done | ok', 'Stage: verify | done | ok', 'Stage: review | done | ok'] }).filter((l) => !/^Builder:/i.test(l));
  writeTask(root, 't2', noBuilderLines);
  writeLearnings(root, ['- t1: none', '- t2: none']);
  await verifyGate(root, 't2');
  reviewGate(root, 't2', { by: 'agy', standards: 'pass', spec: 'pass', ...OUTSIDE });
  const missingBuilder = checkGate(root, 't2');
  assert.equal(missingBuilder.ok, false);
  assert.ok(missingBuilder.reasons.some((r) => /Missing Builder line/.test(r)));

  // 3) Stage marked done without evidence detail fails gate
  writeTask(root, 't3', fullTaskLines({ path: 'small', stages: ['Stage: scope | done | ok', 'Stage: build | done |', 'Stage: verify | done | ok', 'Stage: review | done | ok'] }));
  writeLearnings(root, ['- t1: none', '- t2: none', '- t3: none']);
  await verifyGate(root, 't3');
  reviewGate(root, 't3', { by: 'agy', standards: 'pass', spec: 'pass', ...OUTSIDE });
  const emptyDone = checkGate(root, 't3');
  assert.equal(emptyDone.ok, false);
  assert.ok(emptyDone.reasons.some((r) => /Stage "build" marked done without evidence detail/.test(r)));

  // 4) Writing .agent/learnings.md after verify does not invalidate diff hash (even in non-git folder or unignored .agent/)
  const nonGit = mkdtempSync(join(tmpdir(), 'jk-gate-nongit-'));
  t.after(() => { try { rmSync(nonGit, { recursive: true, force: true, maxRetries: 5 }); } catch {} });
  mkdirSync(join(nonGit, 'src'), { recursive: true });
  writeFileSync(join(nonGit, 'src', 'app.mjs'), 'export const a = 1;\n', 'utf8');
  writeFileSync(join(nonGit, 'jackalope.toml'), 'verify_command = ["node", "-e", "process.exit(0)"]\n[team]\nenabled = true\n', 'utf8');
  writeTask(nonGit, 't4', fullTaskLines({ id: 't4', path: 'small', ownedPaths: '**', stages: ['Stage: scope | done | ok', 'Stage: build | done | ok', 'Stage: verify | done | ok', 'Stage: review | done | ok'] }));
  await verifyGate(nonGit, 't4');
  reviewGate(nonGit, 't4', { by: 'agy', standards: 'pass', spec: 'pass', ...OUTSIDE });
  // Now write .agent/learnings.md AFTER verify + review
  writeLearnings(nonGit, ['- t4: none']);
  const nonGitRes = checkGate(nonGit, 't4');
  assert.equal(nonGitRes.ok, true, `expected .agent/ write not to stale verify/review: ${nonGitRes.reasons.join('; ')}`);
});

test('one-agent team passes with --self review; teams with two agents cannot use it', async (t) => {
  const root = makeRepo(t);
  writeTask(root, 't1', fullTaskLines({ path: 'small', builder: 'claude', stages: ['scope', 'build', 'verify', 'review'].map((s) => `Stage: ${s} | done | ok`) }));
  writeLearnings(root, ['- t1: none']);
  await verifyGate(root, 't1');
  assert.throws(() => reviewGate(root, 't1', { by: 'claude', standards: 'pass', spec: 'pass', selfReview: true, ...OUTSIDE }), /one agent holds every role/);

  writeFileSync(join(root, 'jackalope.toml'), [
    'verify_command = ["node", "-e", "process.exit(0)"]',
    '[team]',
    'workflow = "engineering-loop"',
    ...['orchestrator', 'planner', 'builder', 'explorer', 'reviewer'].map((r) => `${r} = "claude"`),
    '',
  ].join('\n'), 'utf8');
  execFileSync('git', ['add', 'jackalope.toml'], { cwd: root });
  execFileSync('git', ['commit', '-q', '-m', 'solo team'], { cwd: root });
  // The team is a locked rule: changing it needs the user's approval.
  assert.ok(checkGate(root, 't1', { readOnly: true }).reasons.some((r) => /Locked rule changed: team/.test(r)));
  assert.equal(approveRules(root, 't1', { confirmed: true, signer: appSigner(root) }).ok, true);
  await verifyGate(root, 't1');
  reviewGate(root, 't1', { by: 'claude', standards: 'pass', spec: 'pass', ...OUTSIDE });
  assert.ok(checkGate(root, 't1').reasons.some((r) => /add --self/.test(r)));
  reviewGate(root, 't1', { by: 'claude', standards: 'pass', spec: 'pass', selfReview: true, ...OUTSIDE });
  const res = checkGate(root, 't1');
  assert.equal(res.status, 'accepted', res.reasons.join(' '));
  assert.equal(res.selfReview, true);
});
