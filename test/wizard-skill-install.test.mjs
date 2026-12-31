import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { createControl } from '../src/control.mjs';
import { openStore } from '../src/store.mjs';
import { removeTempSync } from './remove-temp.mjs';

test('control skills.libraryInstall accepts catalog aliases (claude-code, antigravity) alongside codex in temp dir', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'jackalope-wizard-skills-'));
  const priorProfile = process.env.USERPROFILE;
  process.env.USERPROFILE = root;
  const base = openStore(':memory:');
  const control = createControl({ root, stateDirectory: root, base, adapters: {} });
  t.after(async () => {
    await control.close();
    base.close();
    if (priorProfile === undefined) delete process.env.USERPROFILE;
    else process.env.USERPROFILE = priorProfile;
    removeTempSync(root);
  });

  writeFileSync(join(root, 'layout.json'), JSON.stringify({ ranges: [{ id: 'r1', root }] }));
  mkdirSync(join(root, '.claude', 'skills'), { recursive: true });
  mkdirSync(join(root, '.codex', 'skills'), { recursive: true });
  mkdirSync(join(root, '.gemini', 'antigravity-cli', 'skills'), { recursive: true });
  mkdirSync(join(root, 'skills', 'caveman'), { recursive: true });
  writeFileSync(join(root, 'skills', 'caveman', 'SKILL.md'), '# Caveman skill\n');

  const lib = await control.handle('skills.library', {
    rangeId: 'r1',
    running: ['claude-code', 'codex', 'antigravity'],
  });
  assert.ok(lib.detected.includes('claude'));
  assert.ok(lib.detected.includes('codex'));
  assert.ok(lib.detected.includes('agy'));

  await control.handle('skills.libraryInstall', {
    rangeId: 'r1',
    running: ['claude-code', 'codex', 'antigravity'],
    name: 'caveman',
    agents: ['claude-code', 'codex', 'antigravity'],
  });

  assert.equal(readFileSync(join(root, '.claude', 'skills', 'caveman', 'SKILL.md'), 'utf8'), '# Caveman skill\n');
  assert.equal(readFileSync(join(root, '.codex', 'skills', 'caveman', 'SKILL.md'), 'utf8'), '# Caveman skill\n');
  assert.equal(readFileSync(join(root, '.agents', 'skills', 'caveman', 'SKILL.md'), 'utf8'), '# Caveman skill\n');
});
