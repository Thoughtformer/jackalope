import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { loadTrustedRegistry } from '../src/agent-registry.mjs';
import { SKILL_INSTALL_STEPS, installSkills } from '../src/skill-install.mjs';

test('installs only for present agents, ignores optional steps, and isolates failures', async (t) => {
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
  assert.match(results[1].detail, /no network/);
  assert.deepEqual(calls, [...SKILL_INSTALL_STEPS.claude.map((s) => ['claude', ...s.args]), ...SKILL_INSTALL_STEPS.codex.map((s) => ['codex', ...s.args])]);
});

test('a failed required step fails the agent; Grok is covered by Claude plugins', async (t) => {
  const homeDir = mkdtempSync(join(tmpdir(), 'jk-skills-'));
  t.after(() => rmSync(homeDir, { recursive: true, force: true }));
  const only = (...ids) => (agent) => ({ command: ids.includes(agent) ? agent : null, prefixArgs: [] });
  const failed = await installSkills({ homeDir, resolve: only('gemini'), run: async () => { throw new Error('offline'); } });
  assert.deepEqual(failed.map((r) => [r.agent, r.status]), [['gemini', 'failed']]);
  mkdirSync(join(homeDir, '.claude', 'plugins'), { recursive: true });
  writeFileSync(join(homeDir, '.claude', 'plugins', 'installed_plugins.json'), JSON.stringify({ plugins: { 'mattpocock-skills@mattpocock': [{ version: '1.3.2' }] } }));
  const covered = await installSkills({ homeDir, resolve: only('grok'), run: async () => assert.fail('nothing to run') });
  assert.deepEqual(covered.map((r) => [r.agent, r.status]), [['grok', 'already']]);
});

test('local model agents need both Codex and the model server', () => {
  const registry = loadTrustedRegistry();
  for (const [id, server] of [['ollama', 'ollama'], ['lmstudio', 'lms']]) {
    const manifest = registry.byId.get(id);
    assert.equal(manifest.binary, 'codex');
    assert.equal(manifest.requires, server);
    assert.deepEqual(manifest.launchArgs, ['--oss', '--local-provider', id]);
  }
});
