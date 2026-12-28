import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, rm, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createControl } from '../src/control.mjs';
import { openStore } from '../src/store.mjs';

async function withSkill(fn) {
  const dir = await mkdtemp(join(tmpdir(), 'jackalope-skill-link-'));
  const root = join(dir, 'project');
  await mkdir(root);
  await mkdir(join(dir, 'state'));
  const base = openStore(':memory:');
  const control = createControl({ root, stateDirectory: join(dir, 'state'), base, adapters: { discoverProviders: async () => [] } });
  try {
    const skill = await control.handle('skills.create', { name: 'Copy', task: 'testing', text: 'Check copy.' });
    await fn({ dir, root, control, skill });
  } finally {
    await control.close();
    base.close();
    await rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
}

for (const [label, parts] of [['the skill file', ['.agents', 'skills', 'copy', 'SKILL.md']], ['the skill folder', ['.agents', 'skills', 'copy']]]) {
  test(`install refuses a link to a missing target in place of ${label}`, (t) => withSkill(async ({ dir, root, control, skill }) => {
    const outside = join(dir, 'outside');
    const link = join(root, ...parts);
    await mkdir(join(link, '..'), { recursive: true });
    // A junction needs no special rights on Windows; other systems ignore the type.
    await symlink(outside, link, 'junction');
    await assert.rejects(control.handle('skills.install', { id: skill.id }), /Linked skill directories|already exists in that folder/);
    assert.equal(existsSync(outside), false);
  }));
}
