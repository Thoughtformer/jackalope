import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { ROLE_FILES, buildRolePreamble, ensureRoleFiles } from '../src/project-team.mjs';
import { createWorkbench } from '../src/workbench.mjs';

const temp = () => mkdtempSync(join(tmpdir(), 'jk-roles-'));

test('every role checks the model before a task, and review and planning stay independent of the builder', () => {
  const common = readFileSync(new URL('../kit/ROLE_COMMON.md', import.meta.url), 'utf8');
  assert.match(common, /model check --task/);
  assert.match(common, /\.agent\/muster\.md/);
  assert.match(common, /cannot run, continue and say so/);
  assert.match(common, /Tell the user any suggestion before you work/);
  assert.match(common, /MODEL CHANGE: <current> -> <suggested>\? <short reason> \(yes\/no\)/);
  assert.match(common, /Never write that line at the start of a row except when really asking/);
  const orchestrator = readFileSync(new URL('../kit/roles/orchestrator.md', import.meta.url), 'utf8');
  assert.match(orchestrator, /model check command in `\.agent\/muster\.md`/);
  assert.match(orchestrator, /--task <kind> --terminal <name>/);
  assert.match(orchestrator, /MODEL CHANGE: <agent> <current> -> <suggested>\? <short reason> \(yes\/no\)/);
  const reviewer = readFileSync(new URL('../kit/roles/reviewer.md', import.meta.url), 'utf8');
  assert.match(reviewer, /user's words in the task file/);
  assert.match(reviewer, /Does not read the builder's result file until its findings are written/);
  assert.match(reviewer, /second strong reviewer of another maker/);
  assert.match(reviewer, /combined, not voted on/);
  const planner = readFileSync(new URL('../kit/roles/planner-checker.md', import.meta.url), 'utf8');
  assert.match(planner, /acceptance_paths:/);
  assert.match(planner, /jackalope gate freeze <id>/);
  assert.match(planner, /exercise_command:/);
  assert.match(planner, /stand-in in the result file/);
  const loop = readFileSync(new URL('../kit/workflows/engineering-loop.md', import.meta.url), 'utf8');
  assert.match(loop, /acceptance_paths/);
  assert.match(loop, /jackalope gate freeze/);
  assert.match(loop, /exercise_command/);
  assert.match(loop, /stand-in/);
});

test('the orchestrator charter carries the operating rules every new orchestrator needs', () => {
  const charter = readFileSync(new URL('../kit/roles/orchestrator.md', import.meta.url), 'utf8');
  for (const rule of [/Read the project's own guides first/, /Delegate by cost/, /mux task --dry-run/, /3 or more independent paths/, /Never for Fix, Explore/,
    /Stop all runs/, /one per tier/, /stronger one|stronger model|lighter one/, /Never read or write another project/, /never call work done|never call work done on the strength/i]) {
    assert.match(charter, rule);
  }
  assert.match(charter, /version: 3/);
});

test('assigning a role puts its charter inside that project only, and the preamble points at it', () => {
  const one = temp(); const two = temp();
  try {
    assert.deepEqual(ensureRoleFiles(one, ['planner', 'builder']), ['.agent/roles/planner-checker.md', '.agent/roles/builder.md', '.agent/skills.md']);
    assert.equal(existsSync(join(two, '.agent')), false);
    const copy = readFileSync(join(one, ROLE_FILES.planner), 'utf8');
    assert.match(copy, /^<!-- jackalope:role [0-9a-f]{12} -->\n---\nname: "Planner \/ Checker"/);
    assert.match(copy, /## Workflow/);
    assert.match(copy, /## Lean operating mode \(every role\)/);
    const text = buildRolePreamble({ roles: ['planner'], project: 'demo', profile: null });
    assert.match(text, /Read your charter now and follow it: \.agent\/roles\/planner-checker\.md\./);
    assert.equal(ensureRoleFiles(one, ['planner']).length, 0, 'an up-to-date copy is left alone');
  } finally { rmSync(one, { recursive: true, force: true }); rmSync(two, { recursive: true, force: true }); }
});

test('the library copy wins, a refreshed source updates an untouched copy, and a user edit is never overwritten', () => {
  const project = temp(); const library = temp();
  try {
    mkdirSync(library, { recursive: true });
    writeFileSync(join(library, 'builder.md'), 'my custom builder charter v1');
    ensureRoleFiles(project, ['builder'], { libraryDir: library });
    assert.match(readFileSync(join(project, ROLE_FILES.builder), 'utf8'), /my custom builder charter v1/);
    writeFileSync(join(library, 'builder.md'), 'my custom builder charter v2');
    assert.deepEqual(ensureRoleFiles(project, ['builder'], { libraryDir: library }), [ROLE_FILES.builder]);
    assert.match(readFileSync(join(project, ROLE_FILES.builder), 'utf8'), /charter v2/);
    // The user edits the project's copy: later refreshes leave it alone.
    const file = join(project, ROLE_FILES.builder);
    writeFileSync(file, readFileSync(file, 'utf8') + '\nproject-specific rule');
    writeFileSync(join(library, 'builder.md'), 'my custom builder charter v3');
    assert.deepEqual(ensureRoleFiles(project, ['builder'], { libraryDir: library }), []);
    assert.match(readFileSync(file, 'utf8'), /project-specific rule/);
    // A file the user wrote themselves (no marker) is also never touched.
    writeFileSync(join(project, ROLE_FILES.explorer), 'hand written');
    assert.deepEqual(ensureRoleFiles(project, ['explorer']), []);
    assert.equal(readFileSync(join(project, ROLE_FILES.explorer), 'utf8'), 'hand written');
  } finally { rmSync(project, { recursive: true, force: true }); rmSync(library, { recursive: true, force: true }); }
});

test('tool.roleSend refuses a session that is not a running agent', async (t) => {
  const directory = temp();
  const root = join(directory, 'workspace');
  mkdirSync(root);
  const workbench = createWorkbench({ root, stateDirectory: join(root, '.jackalope') });
  t.after(async () => { await workbench.close(); rmSync(directory, { recursive: true, force: true, maxRetries: 4 }); });
  await assert.rejects(workbench.handle('tool.roleSend', { sessionId: 'nope', role: 'planner-checker' }), { statusCode: 404 });
  const shell = await workbench.handle('tool.terminalStart');
  await assert.rejects(workbench.handle('tool.roleSend', { sessionId: shell.id, role: 'planner-checker' }), { statusCode: 404 });
  assert.equal(existsSync(join(root, '.agent')), false, 'nothing is written for a refused send');
});
