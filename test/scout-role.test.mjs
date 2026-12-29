import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { loadProjectProfile } from '../src/project-profile.mjs';
import { buildMusterRoster, buildRolePreamble, ensureRoleFiles, recommendTeam, resolveTeam, rolesForAgent } from '../src/project-team.mjs';
import { removeTempSync } from './remove-temp.mjs';

test('Scout recommendations prefer Grok and otherwise use a spare fourth or later agent', () => {
  const ready = ['claude', 'codex', 'agy'];
  for (let size = 1; size <= ready.length; size++) {
    const { team, backup } = recommendTeam(ready.slice(0, size));
    assert.equal(team.scout, null);
    assert.equal(backup.scout, null);
  }
  assert.equal(recommendTeam([...ready, 'grok']).team.scout, 'grok');
  assert.equal(recommendTeam([...ready, 'gemini']).team.scout, 'gemini');
  assert.equal(recommendTeam(['local-a', 'local-b', 'local-c', 'local-d']).backup.scout, null);
  assert.equal(recommendTeam(['grok', 'local-a', 'local-b', 'gemini']).backup.scout, 'gemini');
});

test('Scout is only briefed when assigned and its charter can be installed', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'jackalope-scout-'));
  t.after(() => removeTempSync(root));
  const path = join(root, 'jackalope.toml');
  const original = 'agents = ["claude", "grok"]\n[team]\norchestrator = "claude"\n';
  writeFileSync(path, original);
  const profile = loadProjectProfile(root);
  assert.equal(profile.team.orchestrator, 'claude');
  assert.equal(Object.hasOwn(profile.team, 'scout'), false);
  assert.deepEqual(profile.warnings, []);
  assert.equal(readFileSync(path, 'utf8'), original);

  function brief(config) {
    const roles = resolveTeam({ profile: config });
    return {
      roster: buildMusterRoster({ roles, project: 'demo', profile: config }),
      preamble: buildRolePreamble({ roles: rolesForAgent(roles, 'claude'), project: 'demo', profile: config }),
    };
  }
  const withoutScout = brief(profile);
  assert.doesNotMatch(withoutScout.roster, /\| Scout \|/);
  assert.doesNotMatch(withoutScout.preamble, /Scout/);
  writeFileSync(path, original + 'scout = "claude"\n');
  const withScout = brief(loadProjectProfile(root));
  assert.match(withScout.roster, /\| Scout \| claude \|/);
  assert.match(withScout.preamble, /Scout.*\.agent\/roles\/scout\.md/);
  ensureRoleFiles(root, ['scout']);
  assert.match(readFileSync(join(root, '.agent', 'roles', 'scout.md'), 'utf8'), /exact source URL and a verbatim quote/);
});
