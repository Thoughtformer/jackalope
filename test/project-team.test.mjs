import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { loadProjectProfile } from '../src/project-profile.mjs';
import { buildRolePreamble, doctorProfile, globToRegExp, matchCounts, profileVersion, recommendTeam, resolveTeam, rolesForAgent, saveProjectProfile, upsertTomlKey } from '../src/project-team.mjs';
import { buildStarterProfileToml } from '../src/project-setup.mjs';
import { removeTempSync } from './remove-temp.mjs';

function tmp(t) {
  const dir = mkdtempSync(join(tmpdir(), 'jackalope-team-'));
  t.after(() => removeTempSync(dir));
  return dir;
}

test('globToRegExp and matchCounts flag zero-match owned paths', (t) => {
  const dir = tmp(t);
  mkdirSync(join(dir, 'app', 'public'), { recursive: true });
  writeFileSync(join(dir, 'app', 'public', 'a.js'), 'x');
  const counts = matchCounts(dir, ['app/public/**', 'src/**', 'app/']);
  assert.deepEqual(counts, { 'app/public/**': 1, 'src/**': 0, 'app/': 1 });
  assert.ok(globToRegExp('*.md').test('README.md'));
  assert.ok(!globToRegExp('*.md').test('docs/README.md'));
});

test('upsertTomlKey edits in place, handles multi-line arrays and new sections', () => {
  let t = '# c\nverify_command = ["a",\n  "b"]\nagents = ["x"]\n\n[team]\nbuilder = "codex"\n';
  t = upsertTomlKey(t, '', 'verify_command', '["npm", "test"]');
  t = upsertTomlKey(t, 'team', 'reviewer', '"agy"');
  t = upsertTomlKey(t, 'team.routes', 'frontend', '["agy"]');
  t = upsertTomlKey(t, '', 'layout', '"x"');
  assert.match(t, /^# c\nverify_command = \["npm", "test"\]\nagents/);
  assert.match(t, /layout = "x"\n(\n)?\[team\]/);
  assert.match(t, /builder = "codex"\nreviewer = "agy"/);
  assert.match(t, /\[team\.routes\]\nfrontend = \["agy"\]/);
});

test('saveProjectProfile validates, backs up, logs config.changed; rejects reviewer==builder', (t) => {
  const dir = tmp(t);
  writeFileSync(join(dir, 'jackalope.toml'), 'agents = ["codex", "agy"]\nowned_paths = ["src/**"]\n');
  const res = saveProjectProfile(dir, { team: { builder: 'codex', reviewer: 'gemini' }, ownedPaths: ['public/**'] });
  assert.ok(res.backup && existsSync(res.backup));
  const p = loadProjectProfile(dir);
  assert.equal(p.team.reviewer, 'agy');
  assert.deepEqual(p.ownedPaths, ['public/**']);
  const log = readFileSync(join(dir, '.jackalope', 'activity.jsonl'), 'utf8');
  assert.match(log, /config\.changed/);
  const before = readFileSync(join(dir, 'jackalope.toml'), 'utf8');
  assert.throws(() => saveProjectProfile(dir, { team: { reviewer: 'codex' } }), /reviewer and team\.builder/);
  assert.equal(readFileSync(join(dir, 'jackalope.toml'), 'utf8'), before);
  assert.notEqual(profileVersion(dir), 'none');
});

test('resolveTeam order: pane > [team] > allocation > defaults', (t) => {
  const dir = tmp(t);
  writeFileSync(join(dir, 'jackalope.toml'), 'agents = ["claude-code", "codex", "agy"]\n[team]\nbuilder = "codex"\n');
  const profile = loadProjectProfile(dir);
  const allocation = { explicitRoutes: { review: ['gemini'] } };
  const roles = resolveTeam({ profile, allocation, paneAssignments: { builder: 'agy' } });
  assert.equal(roles.builder.rule, 'pane');
  assert.equal(roles.builder.agent, 'agy');
  const r2 = resolveTeam({ profile, allocation });
  assert.equal(r2.builder.rule, 'team');
  assert.equal(r2.reviewer.rule, 'allocation');
  assert.equal(r2.reviewer.agent, 'agy');
  assert.equal(r2.planner.rule, 'default');
  assert.deepEqual(rolesForAgent(r2, 'codex'), ['builder']);
  assert.match(buildRolePreamble({ roles: ['builder'], project: 'demo', profile }), /^You are the Builder for demo\. Read your charter now and follow it: \.agent\/roles\/builder\.md\./);
});

test('doctor reports ignored keys, empty owned paths, missing verify and kit drift', async (t) => {
  const dir = tmp(t);
  writeFileSync(join(dir, 'jackalope.toml'), 'agents = ["codex"]\nowned_paths = ["src/**"]\nbogus = 1\n');
  const report = await doctorProfile(dir, { runVerify: false, kitLock: { files: { 'GEMINI.md': { block_sha256: 'x' } } } });
  const codes = report.findings.map((f) => f.code);
  for (const c of ['ignored-key', 'owned-path-empty', 'no-verify', 'kit-missing']) assert.ok(codes.includes(c), c);
});

test('starter profile for <name>/public source has no src/**', async (t) => {
  const dir = tmp(t);
  mkdirSync(join(dir, 'synth', 'public'), { recursive: true });
  writeFileSync(join(dir, 'synth', 'public', 'i.html'), 'x');
  const { detectOwnedPaths } = await import('../src/project-setup.mjs');
  const toml = buildStarterProfileToml({ ownedPaths: detectOwnedPaths(dir) });
  assert.match(toml, /synth\/public\/\*\*/);
  assert.doesNotMatch(toml, /src\/\*\*/);
});

test('with three or more agents the recommended reviewer is independent of builder, orchestrator and planner', () => {
  const full = recommendTeam(['codex', 'claude', 'agy']);
  assert.equal(full.team.builder, 'codex');
  assert.equal(full.team.orchestrator, 'claude');
  assert.equal(full.team.planner, 'claude');
  assert.equal(full.team.reviewer, 'agy');
  assert.notEqual(full.backup.reviewer, full.team.reviewer);
  const four = recommendTeam(['codex', 'claude', 'agy', 'grok']);
  assert.equal(four.team.reviewer, 'agy');
  assert.equal(four.backup.reviewer, 'grok');
  const pair = recommendTeam(['codex', 'agy']);
  assert.equal(pair.team.builder, 'codex');
  assert.equal(pair.team.reviewer, 'agy');
  assert.deepEqual([pair.team.orchestrator, pair.team.explorer], ['codex', 'agy']);
  const solo = recommendTeam(['codex']);
  assert.deepEqual(solo.team, { orchestrator: 'codex', planner: 'codex', builder: 'codex', explorer: 'codex', reviewer: 'codex', scout: null, researcher: null });
});

test('backup failover never leaves the reviewer as the builder, and a 3-agent default reviewer is independent', () => {
  const rec = recommendTeam(['codex', 'claude', 'agy']);
  const failed = resolveTeam({
    profile: { agents: ['codex', 'claude', 'agy'], team: { ...rec.team, backup: rec.backup, enabled: true } },
    unavailable: { codex: '5h quota exhausted' },
  });
  assert.equal(failed.builder.agent, 'agy');
  assert.notEqual(failed.reviewer.agent, failed.builder.agent);
  assert.equal(failed.reviewer.agent, 'claude');

  const omitted = resolveTeam({ profile: { agents: ['claude', 'codex', 'agy'], team: { enabled: true } } });
  assert.notEqual(omitted.reviewer.agent, omitted.builder.agent);
  assert.notEqual(omitted.reviewer.agent, omitted.orchestrator.agent);
  assert.notEqual(omitted.reviewer.agent, omitted.planner.agent);
});

test('saved [team] reviewer is left as written', (t) => {
  const dir = tmp(t);
  const text = 'agents = ["claude", "codex", "agy"]\n[team]\norchestrator = "claude"\nplanner = "claude"\nbuilder = "codex"\nreviewer = "claude"\n';
  writeFileSync(join(dir, 'jackalope.toml'), text);
  recommendTeam(['claude', 'codex', 'agy']);
  assert.equal(readFileSync(join(dir, 'jackalope.toml'), 'utf8'), text);
  assert.equal(loadProjectProfile(dir).team.reviewer, 'claude');
  assert.equal(resolveTeam({ profile: loadProjectProfile(dir) }).reviewer.agent, 'claude');
});

test('saveProjectProfile skips unchanged fields: no backup, no default protected_paths written', (t) => {
  const dir = tmp(t);
  writeFileSync(join(dir, 'jackalope.toml'), 'agents = ["codex"]\nowned_paths = ["src/**"]\n[team]\nbuilder = "codex"\n');
  const current = loadProjectProfile(dir);
  const res = saveProjectProfile(dir, { team: { builder: 'codex', reviewer: null }, ownedPaths: ['src/**'], protectedPaths: current.protectedPaths, verifyCommand: null });
  assert.deepEqual(res.changed, []);
  assert.equal(res.backup, null);
  saveProjectProfile(dir, { protectedPaths: [...current.protectedPaths, 'secrets/'] });
  assert.match(readFileSync(join(dir, 'jackalope.toml'), 'utf8'), /protected_paths = \["secrets\/"\]/);
});
