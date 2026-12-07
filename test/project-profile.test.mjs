import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import { DEFAULT_PROTECTED_PATHS, loadProjectProfile, parseProjectProfile } from '../src/project-profile.mjs';

test('loadProjectProfile loads repo jackalope.toml and returns safe defaults when absent', (t) => {
  const repoProfile = loadProjectProfile(resolve('.'));
  assert.equal(repoProfile.found, true);
  assert.ok(Array.isArray(repoProfile.verifyCommand) && repoProfile.verifyCommand[0] === 'node');
  assert.ok(repoProfile.protectedPaths.includes('.github/'));
  assert.equal(repoProfile.requireVerifyBeforeMerge, true);

  const emptyDir = mkdtempSync(join(tmpdir(), 'jackalope-profile-empty-'));
  t.after(() => rmSync(emptyDir, { recursive: true, force: true }));
  const fallback = loadProjectProfile(emptyDir);
  assert.equal(fallback.found, false);
  assert.equal(fallback.verifyCommand, null);
  assert.deepEqual(fallback.protectedPaths, DEFAULT_PROTECTED_PATHS);
});

test('parseProjectProfile validates fields and rejects path traversal', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'jackalope-profile-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  writeFileSync(join(dir, 'jackalope.toml'), [
    'verify_command = ["npm", "test"]',
    'agents = ["codex", "aider"]',
    'owned_paths = ["src/", "test/"]',
    'protected_paths = [".github/", "package-lock.json"]',
    'require_verify_before_merge = true',
    'layout = "default-crt"',
  ].join('\n'), 'utf8');

  const loaded = loadProjectProfile(dir);
  assert.deepEqual(loaded.verifyCommand, ['npm', 'test']);
  assert.deepEqual(loaded.agents, ['codex', 'aider']);
  assert.deepEqual(loaded.ownedPaths, ['src/', 'test/']);
  assert.equal(loaded.layout, 'default-crt');

  const additive = parseProjectProfile('protected_paths = ["docs/"]');
  assert.ok(additive.protectedPaths.includes('docs/'));
  assert.ok(additive.protectedPaths.includes('.github/'), 'default .github/ protection must remain active');
  assert.ok(additive.protectedPaths.includes('jackalope.toml'), 'default jackalope.toml protection must remain active');
  assert.ok(additive.protectedPaths.includes('package-lock.json'), 'default lockfile protection must remain active');

  assert.throws(() => parseProjectProfile('protected_paths = ["../etc/passwd"]'), /Invalid protected_paths/);
  assert.throws(() => parseProjectProfile('owned_paths = ["/abs/path"]'), /Invalid owned_paths/);
  assert.throws(() => parseProjectProfile('verify_command = "npm test"'), /Invalid verify_command/);
});
