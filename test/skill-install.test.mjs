import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { SKILL_INSTALL_STEPS, installSkills } from '../src/skill-install.mjs';

test('installs only for present agents, decides on the last step, and isolates failures', async (t) => {
  const homeDir = mkdtempSync(join(tmpdir(), 'jk-skills-'));
  t.after(() => rmSync(homeDir, { recursive: true, force: true }));
  const calls = [];
  const results = await installSkills({
    homeDir,
    resolve: (agent) => ({ command: agent === 'agy' ? null : agent, prefixArgs: [] }),
    run: async (command, args) => {
      calls.push([command, ...args]);
      if (args[1] === 'marketplace') throw new Error('already added');
      if (command === 'codex') throw new Error('no network');
    },
  });
  assert.deepEqual(results.map((r) => [r.agent, r.status]), [['claude', 'installed'], ['codex', 'failed']]);
  assert.match(results[1].detail, /no network/);
  assert.deepEqual(calls, [...SKILL_INSTALL_STEPS.claude.map((a) => ['claude', ...a]), ...SKILL_INSTALL_STEPS.codex.map((a) => ['codex', ...a])]);
});
