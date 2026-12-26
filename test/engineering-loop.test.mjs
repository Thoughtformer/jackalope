import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { createControl } from '../src/control.mjs';
import { parseRoutingToml } from '../src/mux/router.mjs';
import { loadProjectProfile } from '../src/project-profile.mjs';
import {
  ENGINEERING_LOOP_ID,
  WORKFLOWS,
  WORKFLOW_FILE,
  buildMusterRoster,
  buildRolePreamble,
  prepareProjectTeam,
  resolveTeam,
} from '../src/project-team.mjs';
import { seedStarterTemplates } from '../src/starter-templates.mjs';
import { openStore } from '../src/store.mjs';
import { FULL_REQUIRED_STAGES, SMALL_REQUIRED_STAGES } from '../src/gate.mjs';

const tempDir = (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'jk-eng-loop-'));
  t.after(() => { try { rmSync(dir, { recursive: true, force: true, maxRetries: 5 }); } catch {} });
  return dir;
};

function parsePresetSteps(markdown) {
  const match = markdown.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n([\s\S]*)$/);
  assert.ok(match, 'preset has frontmatter');
  const body = match[2];
  const blocks = [...body.matchAll(/```toml\s*\r?\n([\s\S]*?)\r?\n```/g)];
  assert.ok(blocks.length > 0, 'preset has toml step blocks');
  // Must match workflow.start strict v2 body check (no stray prose outside toml blocks)
  assert.equal(body.replace(/```toml\s*\r?\n[\s\S]*?\r?\n```/g, '').replace(/^## Steps\s*/, '').trim(), '');
  return blocks.map((b) => parseRoutingToml(b[1]).step);
}

test('engineering-loop preset passes real workflow.save validation and meets content requirements', async (t) => {
  assert.ok(WORKFLOWS.includes(ENGINEERING_LOOP_ID));
  const raw = readFileSync(join(process.cwd(), 'kit', 'workflows', 'engineering-loop.md'), 'utf8');
  assert.match(raw, /format:\s*"jackalope-steps-v2"/);
  assert.match(raw, /version:\s*2\b/);
  for (const term of ['grill-with-docs', 'grilling', 'prototype', 'handoff', 'to-spec', 'to-tickets', 'tdd', 'code-review', '.agent/learnings.md', 'never claimed by agent']) {
    assert.ok(raw.includes(term), `preset mentions ${term}`);
  }
  assert.ok(raw.includes(`full path: ${FULL_REQUIRED_STAGES.join(', ')}; small path: ${SMALL_REQUIRED_STAGES.join(', ')}.`), 'preset names the stages the gate requires');
  const steps = parsePresetSteps(raw);
  assert.ok(steps.every((s) => !s.agent), 'preset pins no agent names');

  const dir = tempDir(t);
  const stateDir = join(dir, 'state');
  mkdirSync(stateDir, { recursive: true });
  const base = openStore(':memory:');
  const control = createControl({
    root: dir,
    base,
    stateDirectory: stateDir,
    adapters: {
      discoverProviders: async () => [{ id: 'codex', mode: 'cli', available: true, label: 'Codex', models: ['gpt-sol'], supportsWorkspaceWrite: true }],
      runProvider: async () => ({ ok: true, text: 'ok', exitCode: 0, usage: {} }),
      readClaudeRateLimits: () => null,
      readClaudeLocalUsage: () => null,
      inspectClaudeStatusLine: () => ({ kind: 'none', stale: false, command: null }),
    },
  });
  t.after(async () => { await control.close(); base.close(); });
  await control.refresh();

  const validated = await control.handle('workflow.save', { steps, validateOnly: true });
  assert.equal(validated.length, steps.length);
});

test('fresh Library seeds engineering-loop; edited Library copy is preserved and delivered to .agent/workflow.md', (t) => {
  const dir = tempDir(t);
  const stateDir = join(dir, 'state');
  const projectDir = join(dir, 'project');
  mkdirSync(projectDir, { recursive: true });
  writeFileSync(join(projectDir, 'jackalope.toml'), [
    'agents = ["claude", "codex", "agy"]',
    '[team]',
    'workflow = "engineering-loop"',
    'orchestrator = "claude"',
    'builder = "codex"',
    'reviewer = "agy"',
    '',
  ].join('\n'), 'utf8');

  const seeded = seedStarterTemplates({ stateDirectory: stateDir });
  assert.equal(seeded.results.find((r) => r.key === 'workflows/engineering-loop.md')?.action, 'seeded');
  const libWf = join(stateDir, 'workflows', 'engineering-loop.md');
  assert.ok(existsSync(libWf));

  // Edit Library copy; re-seeding preserves it
  const custom = readFileSync(libWf, 'utf8') + '\n<!-- custom-library-marker -->\n';
  writeFileSync(libWf, custom, 'utf8');
  const reseeded = seedStarterTemplates({ stateDirectory: stateDir });
  assert.equal(reseeded.results.find((r) => r.key === 'workflows/engineering-loop.md')?.action, 'kept');
  assert.ok(readFileSync(libWf, 'utf8').includes('custom-library-marker'));

  // Prepare team delivers from Library copy (via sibling of libraryDir = stateDir/roles)
  const profile = loadProjectProfile(projectDir);
  const roles = resolveTeam({ profile });
  const first = prepareProjectTeam(projectDir, { roles, profile }, { libraryDir: join(stateDir, 'roles') });
  assert.equal(first.prepared, true);
  assert.ok(first.files.includes(WORKFLOW_FILE));
  const target = join(projectDir, WORKFLOW_FILE);
  assert.ok(readFileSync(target, 'utf8').includes('custom-library-marker'));

  // Preparing twice writes nothing the second time
  const mtime1 = statSync(target).mtimeMs;
  const second = prepareProjectTeam(projectDir, { roles, profile }, { libraryDir: join(stateDir, 'roles') });
  assert.deepEqual(second.files, []);
  assert.equal(statSync(target).mtimeMs, mtime1);

  // User-edited .agent/workflow.md is never overwritten even if Library changes
  const userEdited = readFileSync(target, 'utf8') + '\n# user local note\n';
  writeFileSync(target, userEdited, 'utf8');
  writeFileSync(libWf, custom + '\n<!-- library-v2 -->\n', 'utf8');
  const third = prepareProjectTeam(projectDir, { roles, profile }, { libraryDir: join(stateDir, 'roles') });
  assert.ok(!third.files.includes(WORKFLOW_FILE));
  assert.equal(readFileSync(target, 'utf8'), userEdited);

  // Preamble and roster include short pointer line
  const preamble = buildRolePreamble({ roles: ['builder'], project: 'project', profile });
  assert.match(preamble, /\.agent\/workflow\.md/);
  assert.match(preamble, /\.agent\/learnings\.md/);
  const roster = buildMusterRoster({ roles, project: 'project', profile });
  assert.match(roster, /Workflow: engineering-loop \(\`\.agent\/workflow\.md\`; learnings in `\.agent\/learnings\.md`\)/);
});

test('no .agent/workflow.md and no workflow pointer for other workflows or when Off', (t) => {
  const dir = tempDir(t);
  const otherProj = join(dir, 'other');
  const offProj = join(dir, 'off');
  mkdirSync(otherProj, { recursive: true });
  mkdirSync(offProj, { recursive: true });

  writeFileSync(join(otherProj, 'jackalope.toml'), '[team]\nworkflow = "plan-build-verify-review"\nbuilder = "codex"\n', 'utf8');
  const otherProfile = loadProjectProfile(otherProj);
  const otherRoles = resolveTeam({ profile: otherProfile });
  const otherPrep = prepareProjectTeam(otherProj, { roles: otherRoles, profile: otherProfile });
  assert.equal(otherPrep.prepared, true);
  assert.ok(!existsSync(join(otherProj, WORKFLOW_FILE)));
  assert.doesNotMatch(buildRolePreamble({ roles: ['builder'], project: 'other', profile: otherProfile }), /\.agent\/workflow\.md/);
  assert.doesNotMatch(buildMusterRoster({ roles: otherRoles, project: 'other', profile: otherProfile }), /\.agent\/workflow\.md/);

  writeFileSync(join(offProj, 'jackalope.toml'), '[team]\nenabled = false\nworkflow = "engineering-loop"\nbuilder = "codex"\n', 'utf8');
  const offProfile = loadProjectProfile(offProj);
  const offRoles = resolveTeam({ profile: offProfile });
  const offPrep = prepareProjectTeam(offProj, { roles: offRoles, profile: offProfile });
  assert.equal(offPrep.prepared, false);
  assert.deepEqual(offPrep.files, []);
  assert.ok(!existsSync(join(offProj, WORKFLOW_FILE)));
});
