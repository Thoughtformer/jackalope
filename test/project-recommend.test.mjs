import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { initVersionHistory } from '../src/git-workspace.mjs';
import { recommendNextStep, validateProjectName } from '../src/project-recommend.mjs';
import { createWorkbench } from '../src/workbench.mjs';
import { removeTempSync } from './remove-temp.mjs';

function makeTempDir(t, prefix = 'jackalope-rec-') {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  t.after(() => removeTempSync(dir));
  return dir;
}

test('recommendNextStep: 1. journey (.agent/journey.md) -> trailhead takes precedence over empty, no-git, disorder, and uncommitted', (t) => {
  const root = makeTempDir(t);
  mkdirSync(join(root, '.agent'), { recursive: true });
  writeFileSync(join(root, '.agent', 'journey.md'), '# Journey\n', 'utf8');
  writeFileSync(join(root, 'app_old.js'), 'console.log(1);\n', 'utf8');

  const rec = recommendNextStep(root);
  assert.equal(rec.state, 'journey');
  assert.equal(rec.skill, 'trailhead');
  assert.ok(rec.title.length > 0);
  assert.ok(rec.why.length > 0);
});

test('recommendNextStep: 2. empty folder (only scaffold files) -> kindling, read-only', (t) => {
  const root = makeTempDir(t);
  mkdirSync(join(root, '.agent'), { recursive: true });
  mkdirSync(join(root, '.jackalope'), { recursive: true });
  writeFileSync(join(root, 'AGENTS.md'), '# Agents\n', 'utf8');
  writeFileSync(join(root, 'CLAUDE.md'), '# Claude\n', 'utf8');
  writeFileSync(join(root, 'GEMINI.md'), '# Gemini\n', 'utf8');
  writeFileSync(join(root, 'jackalope.toml'), '[project]\n', 'utf8');

  const before = readdirSync(root).sort();
  const rec = recommendNextStep(root);
  const after = readdirSync(root).sort();

  assert.equal(rec.state, 'empty');
  assert.equal(rec.skill, 'kindling');
  assert.deepEqual(after, before);
});

test('recommendNextStep: 3. no git and disorder (copy, _old, .bak, > 8 loose source files) -> corral', (t) => {
  for (const disorderlyFile of ['index copy.js', 'Copy of app.txt', 'app_old.mjs', 'notes.bak']) {
    const root = makeTempDir(t);
    writeFileSync(join(root, disorderlyFile), 'x\n', 'utf8');
    const rec = recommendNextStep(root);
    assert.equal(rec.state, 'disorder', `expected disorder for ${disorderlyFile}`);
    assert.equal(rec.skill, 'corral', `expected corral for ${disorderlyFile}`);
  }

  // > 8 loose source files at top level triggers corral
  const many = makeTempDir(t);
  for (let i = 1; i <= 9; i += 1) {
    writeFileSync(join(many, `mod${i}.js`), `export const n = ${i};\n`, 'utf8');
  }
  const manyRec = recommendNextStep(many);
  assert.equal(manyRec.state, 'disorder');
  assert.equal(manyRec.skill, 'corral');

  // Exactly 8 loose source files without disorderly names falls through to backtrail
  const eight = makeTempDir(t);
  for (let i = 1; i <= 8; i += 1) {
    writeFileSync(join(eight, `mod${i}.js`), `export const n = ${i};\n`, 'utf8');
  }
  const eightRec = recommendNextStep(eight);
  assert.equal(eightRec.state, 'no-git');
  assert.equal(eightRec.skill, 'backtrail');
});

test('recommendNextStep: 4. no git (clean layout) or uncommitted changes -> backtrail', (t) => {
  const noGit = makeTempDir(t);
  mkdirSync(join(noGit, 'src'), { recursive: true });
  writeFileSync(join(noGit, 'src', 'index.js'), 'export default 1;\n', 'utf8');
  const noGitRec = recommendNextStep(noGit);
  assert.equal(noGitRec.state, 'no-git');
  assert.equal(noGitRec.skill, 'backtrail');

  const dirty = makeTempDir(t);
  writeFileSync(join(dirty, 'index.js'), 'export const a = 1;\n', 'utf8');
  initVersionHistory(dirty);
  writeFileSync(join(dirty, 'app_old.js'), 'export const b = 2;\n', 'utf8');
  const dirtyRec = recommendNextStep(dirty);
  assert.equal(dirtyRec.state, 'uncommitted');
  assert.equal(dirtyRec.skill, 'backtrail');
});

test('recommendNextStep: 5. clean git repo with files -> tuneup (ignores onboarding scaffold files)', (t) => {
  const clean = makeTempDir(t);
  writeFileSync(join(clean, 'index.js'), 'export const ok = true;\n', 'utf8');
  initVersionHistory(clean);

  assert.equal(recommendNextStep(clean).skill, 'tuneup');

  // Untracked onboarding scaffold files do not flip a clean repo to backtrail
  writeFileSync(join(clean, 'AGENTS.md'), '# Agents\n', 'utf8');
  writeFileSync(join(clean, 'jackalope.toml'), '[project]\n', 'utf8');
  mkdirSync(join(clean, '.agent', 'roles'), { recursive: true });
  writeFileSync(join(clean, '.agent', 'roles', 'builder.md'), '# Builder\n', 'utf8');

  const afterScaffold = recommendNextStep(clean);
  assert.equal(afterScaffold.state, 'clean');
  assert.equal(afterScaffold.skill, 'tuneup');

  // One real modified project file flips it to backtrail
  writeFileSync(join(clean, 'index.js'), 'export const ok = false;\n', 'utf8');
  const afterEdit = recommendNextStep(clean);
  assert.equal(afterEdit.state, 'uncommitted');
  assert.equal(afterEdit.skill, 'backtrail');
});

test('validateProjectName rejects invalid names and accepts valid names', () => {
  const rejected = [
    '',
    '   ',
    'a/b',
    'a\\b',
    '..',
    '.',
    'foo..bar',
    'CON',
    'prn',
    'AUX',
    'NUL',
    'COM1',
    'com9',
    'LPT1',
    'lpt9',
    'con.txt',
    'nul.js',
    'app.',
    'app ',
    'app\t',
    'bad:name',
    'bad*name',
  ];
  for (const bad of rejected) {
    const res = validateProjectName(bad);
    assert.equal(res.ok, false, `expected rejection for ${JSON.stringify(bad)}`);
  }

  for (const good of ['my-project', 'demo_1', 'app.v2', 'ConsoleApp', 'nullish']) {
    const res = validateProjectName(good);
    assert.equal(res.ok, true, `expected acceptance for ${JSON.stringify(good)}`);
  }
});

test('tool.projectCreate creates folder, registers Range, initializes git, rejects bad names and non-empty folders', async (t) => {
  const base = makeTempDir(t, 'jackalope-create-');
  const workspace = join(base, 'workspace');
  const stateDir = join(base, 'state');
  const parent = join(base, 'projects');
  mkdirSync(workspace, { recursive: true });
  mkdirSync(stateDir, { recursive: true });
  mkdirSync(parent, { recursive: true });

  const wb = createWorkbench({ root: workspace, stateDirectory: stateDir });
  t.after(() => wb.close());

  // Reject invalid names
  for (const badName of ['a/b', 'a\\b', '..', 'foo..bar', 'CON', 'nul.txt', 'trail.', 'trail ']) {
    await assert.rejects(
      () => wb.handle('tool.projectCreate', { name: badName, parent }),
      (err) => err.statusCode === 400,
      `expected 400 for ${JSON.stringify(badName)}`,
    );
  }

  // Never reuse a non-empty existing folder
  const existingNonEmpty = join(parent, 'occupied');
  mkdirSync(existingNonEmpty, { recursive: true });
  writeFileSync(join(existingNonEmpty, 'keep.txt'), 'do not touch\n', 'utf8');
  await assert.rejects(
    () => wb.handle('tool.projectCreate', { name: 'occupied', parent }),
    (err) => err.statusCode === 409 && /not empty/i.test(err.message),
  );
  assert.equal(existsSync(join(existingNonEmpty, 'keep.txt')), true);

  // Happy path: creates folder, registers Range, initializes git, recommends kindling
  const rangeId = randomUUID();
  const created = await wb.handle('tool.projectCreate', { id: rangeId, name: 'fresh-app', parent });
  assert.equal(created.id, rangeId);
  assert.equal(created.name, 'fresh-app');
  assert.equal(existsSync(created.root), true);
  assert.equal(existsSync(join(created.root, '.git')), true);
  assert.equal(created.gitInitialized, true);

  const rec = await wb.handle('tool.projectRecommend', { rangeId });
  assert.equal(rec.state, 'empty');
  assert.equal(rec.skill, 'kindling');

  // Existing "Open existing" (tool.rangeSave) still works unchanged
  const existingId = randomUUID();
  const opened = await wb.handle('tool.rangeSave', { id: existingId, root: existingNonEmpty });
  assert.equal(opened.id, existingId);
  assert.equal(opened.name, 'occupied');
});
