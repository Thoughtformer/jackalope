import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { loadProjectProfile, parseProjectProfile } from '../src/project-profile.mjs';
import {
  applyWorkflowUpgrade,
  buildStarterProfileToml,
  inspectWorkflowUpgrade,
  runProjectSetup,
} from '../src/project-setup.mjs';
import { ENGINEERING_LOOP_ID, WORKFLOW_FILE, doctorProfile, saveProjectProfile } from '../src/project-team.mjs';
import { createWorkbench } from '../src/workbench.mjs';
import { inspectManagedFile, readLock, sha256, writeLock, defaultRepoKitDir } from '../src/mux/kit.mjs';
import { removeTempSync } from './remove-temp.mjs';

function makeTemp(t) {
  const dir = mkdtempSync(join(tmpdir(), 'jk-enrol-'));
  t.after(() => { try { removeTempSync(dir); } catch {} });
  return dir;
}

const EXISTING_TOML = [
  '# Custom project comment',
  'agents = ["claude", "codex", "agy"]',
  'custom_note = "keep-me"',
  '',
  '[team]',
  'orchestrator = "claude"',
  'builder = "codex"',
  'reviewer = "agy"',
  '',
].join('\n');

test('1. new starter jackalope.toml defaults to [team] workflow = "engineering-loop"', async (t) => {
  const toml = buildStarterProfileToml({ agents: ['claude', 'codex', 'agy'], ownedPaths: ['src/**'] });
  const parsed = parseProjectProfile(toml);
  assert.equal(parsed.team.workflow, ENGINEERING_LOOP_ID);

  const dir = makeTemp(t);
  await runProjectSetup(dir, { consent: true, createStarterProfile: true, readyAgents: ['claude', 'codex', 'agy'], excludeFromGit: false });
  const profile = loadProjectProfile(dir);
  assert.equal(profile.team.workflow, ENGINEERING_LOOP_ID);
});

test('2. eligible existing project: inspect is read-only (repeat open writes nothing); accept upgrades, updates unmodified managed block with backup, preserves edited block, and leaves second project untouched', async (t) => {
  const root = makeTemp(t);
  const projA = join(root, 'proj-a');
  const projB = join(root, 'proj-b');
  mkdirSync(projA, { recursive: true });
  mkdirSync(projB, { recursive: true });
  writeFileSync(join(projA, 'jackalope.toml'), EXISTING_TOML, 'utf8');
  writeFileSync(join(projB, 'jackalope.toml'), EXISTING_TOML, 'utf8');

  // Set up an outdated unmodified AGENTS.md and an edited (drifted) GEMINI.md in projA
  const oldAgentsBlock = '<!-- mux:managed v1 -->\nOld unmodified managed rules.\n<!-- /mux:managed -->';
  const oldGeminiBlock = '<!-- mux:managed v1 -->\nOriginal managed gemini rules.\n<!-- /mux:managed -->';
  const editedGeminiBlock = '<!-- mux:managed v1 -->\nUser edited gemini rules.\n<!-- /mux:managed -->';
  writeFileSync(join(projA, 'AGENTS.md'), `# Project A\n\n${oldAgentsBlock}\n`, 'utf8');
  writeFileSync(join(projA, 'GEMINI.md'), `# Gemini A\n\n${editedGeminiBlock}\n`, 'utf8');
  await writeLock(projA, {
    kit_version: '0.1.0',
    files: {
      'AGENTS.md': { block_sha256: sha256(oldAgentsBlock) },
      'GEMINI.md': { block_sha256: sha256(oldGeminiBlock) },
    },
  });

  const tomlMtimeBefore = statSync(join(projA, 'jackalope.toml')).mtimeMs;
  const status1 = await inspectWorkflowUpgrade(projA);
  const status2 = await inspectWorkflowUpgrade(projA);
  assert.equal(status1.eligible, true);
  assert.equal(status2.eligible, true);
  assert.deepEqual(status1.outdatedManagedFiles, ['AGENTS.md']);
  assert.deepEqual(status1.editedManagedFiles, ['GEMINI.md']);
  assert.equal(statSync(join(projA, 'jackalope.toml')).mtimeMs, tomlMtimeBefore, 'inspect writes nothing');
  assert.equal(existsSync(join(projA, WORKFLOW_FILE)), false);

  // Dismissal / missing choice writes nothing
  await assert.rejects(() => applyWorkflowUpgrade(projA, { choice: 'dismiss' }), /Explicit choice/);
  assert.equal(readFileSync(join(projA, 'jackalope.toml'), 'utf8'), EXISTING_TOML);

  // Accept
  const res = await applyWorkflowUpgrade(projA, { choice: 'accept' });
  assert.equal(res.applied, true);
  assert.equal(res.workflow, ENGINEERING_LOOP_ID);
  assert.deepEqual(res.updatedManagedFiles, ['AGENTS.md']);
  assert.deepEqual(res.editedManagedFiles, ['GEMINI.md']);

  // jackalope.toml updated with backup, comments & roles & custom keys preserved
  const updatedToml = readFileSync(join(projA, 'jackalope.toml'), 'utf8');
  assert.match(updatedToml, /# Custom project comment/);
  assert.match(updatedToml, /custom_note = "keep-me"/);
  assert.equal(loadProjectProfile(projA).team.workflow, ENGINEERING_LOOP_ID);
  assert.equal(loadProjectProfile(projA).team.builder, 'codex');
  assert.ok(existsSync(join(projA, WORKFLOW_FILE)), '.agent/workflow.md created');

  // Unmodified AGENTS.md updated with backup; edited GEMINI.md untouched
  assert.ok(!readFileSync(join(projA, 'AGENTS.md'), 'utf8').includes('Old unmodified managed rules.'));
  assert.ok(readFileSync(join(projA, 'GEMINI.md'), 'utf8').includes('User edited gemini rules.'));
  const backups = readdirSync(projA).filter((f) => f.includes('.bak'));
  assert.ok(backups.some((f) => f.startsWith('jackalope.toml.')), 'jackalope.toml backup created');
  assert.ok(backups.some((f) => f.startsWith('AGENTS.md.')), 'AGENTS.md backup created');

  // Repeat open is no longer eligible and writes nothing
  const afterStatus = await inspectWorkflowUpgrade(projA);
  assert.equal(afterStatus.eligible, false);

  // Second project completely untouched
  assert.equal(readFileSync(join(projB, 'jackalope.toml'), 'utf8'), EXISTING_TOML);
  assert.equal(existsSync(join(projB, WORKFLOW_FILE)), false);
});

test('3. decline writes plan-build-verify-review so it is not asked again; rollback leaves task files untouched', async (t) => {
  const dir = makeTemp(t);
  writeFileSync(join(dir, 'jackalope.toml'), EXISTING_TOML, 'utf8');
  mkdirSync(join(dir, '.agent', 'tasks'), { recursive: true });
  writeFileSync(join(dir, '.agent', 'tasks', 't1.md'), '# Task t1\nPath: small\n', 'utf8');

  const dec = await applyWorkflowUpgrade(dir, { choice: 'decline' });
  assert.equal(dec.applied, true);
  assert.equal(dec.workflow, 'plan-build-verify-review');
  assert.equal(loadProjectProfile(dir).team.workflow, 'plan-build-verify-review');
  assert.equal(existsSync(join(dir, WORKFLOW_FILE)), false);
  assert.equal((await inspectWorkflowUpgrade(dir)).eligible, false, 'not asked again after decline');

  // Switch to engineering-loop then roll back to lean workflow via Project team save
  saveProjectProfile(dir, { team: { workflow: ENGINEERING_LOOP_ID } });
  saveProjectProfile(dir, { team: { workflow: 'plan-build-verify-review' } });
  assert.equal(loadProjectProfile(dir).team.workflow, 'plan-build-verify-review');
  assert.equal(readFileSync(join(dir, '.agent', 'tasks', 't1.md'), 'utf8'), '# Task t1\nPath: small\n');
});

test('4. never asked or changed: Off projects, projects with any workflow, projects without a jackalope.toml', async (t) => {
  const root = makeTemp(t);
  const offDir = join(root, 'off');
  const setDir = join(root, 'has-wf');
  const noTomlDir = join(root, 'no-toml');
  for (const d of [offDir, setDir, noTomlDir]) mkdirSync(d, { recursive: true });

  const offToml = '[team]\nenabled = false\nbuilder = "codex"\n';
  const setToml = '[team]\nworkflow = "build-only"\nbuilder = "codex"\n';
  writeFileSync(join(offDir, 'jackalope.toml'), offToml, 'utf8');
  writeFileSync(join(setDir, 'jackalope.toml'), setToml, 'utf8');

  for (const [d, raw] of [[offDir, offToml], [setDir, setToml]]) {
    assert.equal((await inspectWorkflowUpgrade(d)).eligible, false);
    const res = await applyWorkflowUpgrade(d, { choice: 'accept' });
    assert.equal(res.applied, false);
    assert.equal(readFileSync(join(d, 'jackalope.toml'), 'utf8'), raw);
    assert.equal(existsSync(join(d, WORKFLOW_FILE)), false);
  }
  assert.equal((await inspectWorkflowUpgrade(noTomlDir)).eligible, false);
});

test('5. teamDoctor reports selected workflow and whether .agent/workflow.md is present (plus workbench handlers)', async (t) => {
  const root = makeTemp(t);
  const stateDir = join(root, 'state');
  const proj = join(root, 'proj');
  mkdirSync(stateDir, { recursive: true });
  mkdirSync(proj, { recursive: true });
  writeFileSync(join(proj, 'jackalope.toml'), EXISTING_TOML, 'utf8');

  const docBefore = await doctorProfile(proj, { runVerify: false });
  assert.equal(docBefore.workflow, null);
  assert.equal(docBefore.workflowFilePresent, false);
  assert.ok(docBefore.findings.some((f) => f.code === 'workflow' && /absent/.test(f.message)));

  const wb = createWorkbench({ root: proj, stateDirectory: stateDir });
  t.after(() => wb.close());
  const st = await wb.handle('tool.workflowUpgradeStatus', {});
  assert.equal(st.eligible, true);
  const applied = await wb.handle('tool.workflowUpgradeApply', { choice: 'accept' });
  assert.equal(applied.applied, true);

  const docAfter = await wb.handle('tool.teamDoctor', { runVerify: false });
  assert.equal(docAfter.workflow, ENGINEERING_LOOP_ID);
  assert.equal(docAfter.workflowFilePresent, true);
  assert.ok(docAfter.findings.some((f) => f.code === 'workflow' && /engineering-loop/.test(f.message) && /present/.test(f.message)));
});

test('6. existing project with owned_paths set: accepting upgrade with outdated AGENTS.md leaves inspectManagedFile clean, not drifted', async (t) => {
  const dir = makeTemp(t);
  writeFileSync(join(dir, 'jackalope.toml'), [
    'agents = ["claude", "codex", "agy"]',
    'owned_paths = ["src/**", "test/**"]',
    '[team]',
    'orchestrator = "claude"',
    'builder = "codex"',
    'reviewer = "agy"',
    '',
  ].join('\n'), 'utf8');
  const oldAgentsBlock = '<!-- mux:managed v1 -->\nOld unmodified managed rules.\n<!-- /mux:managed -->';
  writeFileSync(join(dir, 'AGENTS.md'), `# Owned Project\n\n${oldAgentsBlock}\n`, 'utf8');
  await writeLock(dir, {
    kit_version: '0.1.0',
    files: { 'AGENTS.md': { block_sha256: sha256(oldAgentsBlock) } },
  });

  const res = await applyWorkflowUpgrade(dir, { choice: 'accept' });
  assert.equal(res.applied, true);
  assert.deepEqual(res.updatedManagedFiles, ['AGENTS.md']);

  const lock = await readLock(dir);
  const info = await inspectManagedFile(dir, 'AGENTS.md', { lock, kitDir: defaultRepoKitDir() });
  assert.equal(info.state, 'clean', 'AGENTS.md with owned_paths must report clean, not drifted');
});

test('7. a project without [team] is offered one; accept writes a one-agent team and the workflow', async (t) => {
  const dir = makeTemp(t);
  writeFileSync(join(dir, 'jackalope.toml'), 'agents = ["claude"]\n', 'utf8');
  const status = await inspectWorkflowUpgrade(dir);
  assert.equal(status.eligible, true);
  assert.equal(status.hasTeam, false);
  assert.match(status.changes[0], /Add a team/);
  await applyWorkflowUpgrade(dir, { choice: 'accept', readyAgents: ['claude', 'codex'] });
  const { team } = loadProjectProfile(dir);
  assert.equal(team.workflow, ENGINEERING_LOOP_ID);
  assert.equal(team.builder, 'claude');
  assert.equal(team.reviewer, 'claude');
});
