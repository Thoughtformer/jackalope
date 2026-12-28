import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { loadTrustedRegistry } from '../src/agent-registry.mjs';
import {
  JACKALOPE_SKILL_SOURCE,
  SKILL_ALIASES,
  SKILL_INSTALL_STEPS,
  SKILL_OFFER_VERSION,
  SKILL_PACK_STEPS,
  SKILL_PACK_COMMITS,
  installSkills,
  isSkillOfferDismissed,
  skillStatus,
} from '../src/skill-install.mjs';
import { detectJackalopeSkillVersions } from '../src/skill-status.mjs';
import { createWorkbench } from '../src/workbench.mjs';

test('installs both packs for present agents, ignores optional steps, and isolates failures', async (t) => {
  const homeDir = mkdtempSync(join(tmpdir(), 'jk-skills-'));
  t.after(() => rmSync(homeDir, { recursive: true, force: true }));
  const calls = [];
  const results = await installSkills({
    homeDir,
    resolve: (agent) => ({ command: ['claude', 'codex'].includes(agent) ? agent : null, prefixArgs: [] }),
    run: async (command, args) => {
      calls.push([command, ...args]);
      if (args[1] === 'marketplace') throw new Error('already added');
      if (command === 'codex') throw new Error('no network');
    },
  });
  assert.deepEqual(results.map((r) => [r.agent, r.status]), [['claude', 'installed'], ['codex', 'failed']]);
  assert.match(results[1].detail, /mattpocock: no network/);
  assert.match(results[1].detail, /jackalope: no network/);
  assert.deepEqual(calls, [
    ...SKILL_INSTALL_STEPS.claude.map((s) => ['claude', ...s.args]),
    ...SKILL_INSTALL_STEPS.codex.map((s) => ['codex', ...s.args]),
  ]);
});

test('install commands match spec for every agent (agy, grok, gemini, claude, codex)', () => {
  assert.deepEqual(SKILL_PACK_STEPS.jackalope.claude.map((s) => s.args), [
    ['plugin', 'marketplace', 'add', `${JACKALOPE_SKILL_SOURCE}@${SKILL_PACK_COMMITS.jackalope}`],
    ['plugin', 'install', 'jackalope@jackalope'],
  ]);
  assert.deepEqual(SKILL_PACK_STEPS.jackalope.codex.map((s) => s.args), [
    ['plugin', 'marketplace', 'add', JACKALOPE_SKILL_SOURCE, '--ref', SKILL_PACK_COMMITS.jackalope],
    ['plugin', 'add', 'jackalope@jackalope'],
  ]);
  assert.deepEqual(SKILL_PACK_STEPS.jackalope.agy.map((s) => s.args), [
    ['plugin', 'install', `https://github.com/${JACKALOPE_SKILL_SOURCE}`],
  ]);
  assert.deepEqual(SKILL_PACK_STEPS.jackalope.grok.map((s) => s.args), [
    ['plugin', 'install', `${JACKALOPE_SKILL_SOURCE}@${SKILL_PACK_COMMITS.jackalope}`, '--trust'],
  ]);
  assert.deepEqual(SKILL_PACK_STEPS.jackalope.gemini.map((s) => s.args), [
    ['skills', 'install', `https://github.com/${JACKALOPE_SKILL_SOURCE}.git`, '--path', 'skills', '--consent'],
  ]);
});

test('pstack uses the official repository, skips Gemini and Grok, and only chosen packs install', async (t) => {
  assert.deepEqual(SKILL_PACK_STEPS.pstack.claude.map((s) => s.args), [['plugin', 'marketplace', 'add', `cursor/plugins@${SKILL_PACK_COMMITS.pstack}`], ['plugin', 'install', 'pstack@cursor-plugins']]);
  assert.deepEqual(SKILL_PACK_STEPS.pstack.codex.map((s) => s.args), [['plugin', 'marketplace', 'add', 'cursor/plugins', '--ref', SKILL_PACK_COMMITS.pstack], ['plugin', 'add', 'pstack@cursor-plugins']]);
  assert.deepEqual(SKILL_PACK_STEPS.pstack.agy.map((s) => s.args), [['plugin', 'install', 'https://github.com/cursor/plugins/tree/main/pstack']]);
  assert.deepEqual([SKILL_PACK_STEPS.pstack.gemini, SKILL_PACK_STEPS.pstack.grok], [[], []]);
  const homeDir = mkdtempSync(join(tmpdir(), 'jk-skills-pick-'));
  t.after(() => rmSync(homeDir, { recursive: true, force: true }));
  const resolve = (agent) => ({ command: agent === 'claude' ? agent : null, prefixArgs: [] });
  const calls = [];
  await installSkills({ homeDir, resolve, packs: ['pstack'], run: async (command, args) => { calls.push(args); } });
  assert.deepEqual(calls, SKILL_PACK_STEPS.pstack.claude.map((s) => s.args));
  await assert.rejects(installSkills({ homeDir, resolve, packs: ['nope'] }), /Unknown skill pack/);
  const blocked = await installSkills({ homeDir, resolve, packs: ['pstack'] });
  assert.match(blocked[0].detail, /disabled while tests run/);
});

test('an older Jackalope pack counts as missing and is updated, not reinstalled', async (t) => {
  const homeDir = mkdtempSync(join(tmpdir(), 'jk-skills-old-'));
  t.after(() => rmSync(homeDir, { recursive: true, force: true }));
  mkdirSync(join(homeDir, '.claude', 'plugins'), { recursive: true });
  writeFileSync(join(homeDir, '.claude', 'plugins', 'installed_plugins.json'), JSON.stringify({ plugins: { 'jackalope@jackalope': [{ version: '0.2.0' }] } }));
  const resolve = (agent) => ({ command: agent === 'claude' ? agent : null, prefixArgs: [] });
  assert.equal(skillStatus({ homeDir, resolve }).find((s) => s.agent === 'claude').outdated, true);
  const calls = [];
  await installSkills({ homeDir, resolve, packs: ['jackalope'], run: async (command, args) => { calls.push(args); } });
  assert.deepEqual(calls, [['plugin', 'marketplace', 'update', 'jackalope'], ['plugin', 'update', 'jackalope@jackalope']]);
});

test('partial install runs only missing pack; Grok is covered by Claude plugins for both packs', async (t) => {
  const homeDir = mkdtempSync(join(tmpdir(), 'jk-skills-partial-'));
  t.after(() => rmSync(homeDir, { recursive: true, force: true }));
  const only = (...ids) => (agent) => ({ command: ids.includes(agent) ? agent : null, prefixArgs: [] });

  // Claude already has mattpocock, lacks jackalope
  mkdirSync(join(homeDir, '.claude', 'plugins'), { recursive: true });
  writeFileSync(
    join(homeDir, '.claude', 'plugins', 'installed_plugins.json'),
    JSON.stringify({ plugins: { 'mattpocock-skills@mattpocock': [{ version: '1.3.2' }] } }),
  );

  const calls = [];
  const partial = await installSkills({
    homeDir,
    resolve: only('claude'),
    run: async (command, args) => { calls.push([command, ...args]); },
  });
  assert.deepEqual(partial.map((r) => [r.agent, r.status, r.detail]), [['claude', 'installed', 'jackalope, pstack']]);
  assert.deepEqual(calls, [...SKILL_PACK_STEPS.jackalope.claude, ...SKILL_PACK_STEPS.pstack.claude].map((s) => ['claude', ...s.args]));

  // Once Claude has both packs (via cache for jackalope), Grok is covered for both and runs nothing
  mkdirSync(join(homeDir, '.claude', 'plugins', 'cache', 'jackalope', 'jackalope', '1.0.0'), { recursive: true });
  writeFileSync(
    join(homeDir, '.claude', 'plugins', 'cache', 'jackalope', 'jackalope', '1.0.0', 'plugin.json'),
    JSON.stringify({ name: 'jackalope', version: '1.0.0' }),
  );
  const covered = await installSkills({ homeDir, resolve: only('grok'), run: async () => assert.fail('nothing to run') });
  assert.deepEqual(covered.map((r) => [r.agent, r.status]), [['grok', 'already']]);
});

test('detectJackalopeSkillVersions reads manifests for claude, codex, agy, gemini, and grok', (t) => {
  const homeDir = mkdtempSync(join(tmpdir(), 'jk-skills-detect-'));
  t.after(() => rmSync(homeDir, { recursive: true, force: true }));

  assert.deepEqual(detectJackalopeSkillVersions({ homeDir }), {
    claude: 'not found',
    grok: 'not found',
    gemini: 'not found',
    codex: 'not found',
    agy: 'not found',
  });

  mkdirSync(join(homeDir, '.claude', 'plugins', 'cache', 'jackalope', 'jackalope', '0.2.0', '.claude-plugin'), { recursive: true });
  writeFileSync(join(homeDir, '.claude', 'plugins', 'cache', 'jackalope', 'jackalope', '0.2.0', '.claude-plugin', 'plugin.json'), JSON.stringify({ version: '0.2.0' }));

  mkdirSync(join(homeDir, '.codex', 'plugins', 'cache', 'jackalope', 'jackalope', '0.3.0'), { recursive: true });
  writeFileSync(join(homeDir, '.codex', 'plugins', 'cache', 'jackalope', 'jackalope', '0.3.0', 'plugin.json'), JSON.stringify({ version: '0.3.0' }));

  mkdirSync(join(homeDir, '.gemini', 'config', 'plugins', 'jackalope'), { recursive: true });
  writeFileSync(join(homeDir, '.gemini', 'config', 'plugins', 'jackalope', 'plugin.json'), JSON.stringify({ version: '0.4.0' }));

  // Only trailhead is not enough for Gemini; needs both trailhead and antlers
  mkdirSync(join(homeDir, '.gemini', 'skills', 'trailhead'), { recursive: true });
  writeFileSync(join(homeDir, '.gemini', 'skills', 'trailhead', 'SKILL.md'), '# trailhead\n');
  assert.equal(detectJackalopeSkillVersions({ homeDir }).gemini, 'not found');

  mkdirSync(join(homeDir, '.gemini', 'skills', 'antlers'), { recursive: true });
  writeFileSync(join(homeDir, '.gemini', 'skills', 'antlers', 'SKILL.md'), '# antlers\n');

  assert.deepEqual(detectJackalopeSkillVersions({ homeDir }), {
    claude: '0.2.0',
    grok: '0.2.0',
    gemini: '0.2.0',
    codex: '0.3.0',
    agy: '0.4.0',
  });
});

test('local model agents alias to codex and need both Codex and the model server', () => {
  assert.deepEqual(SKILL_ALIASES, { ollama: 'codex', lmstudio: 'codex' });
  const registry = loadTrustedRegistry();
  for (const [id, server] of [['ollama', 'ollama'], ['lmstudio', 'lms']]) {
    const manifest = registry.byId.get(id);
    assert.equal(manifest.binary, 'codex');
    assert.equal(manifest.requires, server);
    assert.deepEqual(manifest.launchArgs, ['--oss', '--local-provider', id]);
  }
});

test('dismissed earlier offer is offered once more with whatsNew when mattpocock is installed', async (t) => {
  const base = mkdtempSync(join(tmpdir(), 'jk-skills-offer-'));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  const workspace = join(base, 'workspace');
  const stateDir = join(base, 'state');
  const homeDir = join(base, 'home');
  mkdirSync(workspace, { recursive: true });
  mkdirSync(stateDir, { recursive: true });
  mkdirSync(join(homeDir, '.claude', 'plugins'), { recursive: true });

  // User already has mattpocock and dismissed the v1 (unversioned) offer
  writeFileSync(
    join(homeDir, '.claude', 'plugins', 'installed_plugins.json'),
    JSON.stringify({ plugins: { 'mattpocock-skills@mattpocock': [{ version: '1.3.2' }] } }),
  );
  writeFileSync(join(stateDir, 'skills-offer.json'), JSON.stringify({ dismissedAt: '2026-12-01T00:00:00.000Z' }));
  assert.equal(isSkillOfferDismissed(stateDir), false);

  const wb = createWorkbench({
    root: workspace,
    stateDirectory: stateDir,
    homeDir,
    skillTools: {
      resolve: (agent) => ({ command: agent === 'claude' ? 'claude' : null, prefixArgs: [] }),
    },
  });
  t.after(() => wb.close());

  const statusBefore = await wb.handle('tool.skillsStatus', {});
  assert.equal(statusBefore.offer, true);
  assert.equal(statusBefore.whatsNew, true);
  assert.equal(statusBefore.offerVersion, SKILL_OFFER_VERSION);
  assert.deepEqual(
    statusBefore.agents.find((a) => a.agent === 'claude').missing,
    ['jackalope', 'pstack'],
  );

  // Dismissing now records version 2 so it is not offered again
  await wb.handle('tool.skillsDismiss', {});
  const saved = JSON.parse(readFileSync(join(stateDir, 'skills-offer.json'), 'utf8'));
  assert.equal(saved.version, SKILL_OFFER_VERSION);
  assert.equal(isSkillOfferDismissed(stateDir), true);

  const statusAfter = await wb.handle('tool.skillsStatus', {});
  assert.equal(statusAfter.offer, false);
});
