import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { commitWorkspaceFiles, initVersionHistory } from '../src/git-workspace.mjs';
import { checkMergeGuards, matchesPathPattern, redactSecrets, scanSecrets } from '../src/guards.mjs';
import { createRaceManager } from '../src/race.mjs';

test('scanSecrets and redactSecrets detect and scrub major provider keys, AWS, JWT, Bearer, and assignments', () => {
  const sample = [
    'key1 = "xai-1234567890abcdefghij"',
    'key2 = "AKIAIOSFODNN7EXAMPLE"',
    'key3 = "github_pat_11ABCDEFGH1234567890"',
    'Authorization: Bearer eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.abcdefghijklmnop',
    'password = "superSecretPassword1234"',
  ].join('\n');

  const hits = scanSecrets(sample);
  assert.ok(hits.length >= 5, `expected >= 5 secret hits, got ${hits.length}`);
  const scrubbed = redactSecrets(sample);
  assert.ok(!scrubbed.includes('xai-1234567890'));
  assert.ok(!scrubbed.includes('AKIAIOSFODNN7EXAMPLE'));
  assert.ok(!scrubbed.includes('github_pat_'));
  assert.ok(!scrubbed.includes('superSecretPassword1234'));
});

test('checkMergeGuards blocks protected paths, out-of-scope paths, added secrets, and failed verify', () => {
  const profile = {
    protectedPaths: ['.github/', 'package-lock.json'],
    ownedPaths: ['src/', 'test/'],
    requireVerifyBeforeMerge: true,
  };

  const blocked = checkMergeGuards({
    changedPaths: ['.github/workflows/ci.yml', 'README.md'],
    diffText: '+const token = "sk-proj-1234567890abcdefghijklmnop";\n-const old = "AKIAIOSFODNN7EXAMPLE";\n',
    profile,
    verifyResult: { passed: false },
  });
  assert.equal(blocked.ok, false);
  assert.ok(blocked.violations.some((v) => v.includes('Protected path blocked: .github/workflows/ci.yml')));
  assert.ok(blocked.violations.some((v) => v.includes('Path outside owned_paths: README.md')));
  assert.ok(blocked.violations.some((v) => v.includes('Potential secret detected')));
  assert.ok(blocked.violations.some((v) => v.includes('Verification check must pass')));

  // Removing a secret (- line) on an owned path with passing verify is allowed
  const clean = checkMergeGuards({
    changedPaths: ['src/app.mjs'],
    diffText: '-const old = "AKIAIOSFODNN7EXAMPLE";\n+const ok = true;\n',
    profile,
    verifyResult: { passed: true },
  });
  assert.equal(clean.ok, true);
  assert.deepEqual(clean.violations, []);
});

test('race.keep enforces jackalope.toml protected_paths, secret scanning, and require_verify_before_merge', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'jackalope-guard-race-'));
  const repo = join(dir, 'repo');
  const stateDir = join(dir, 'state');
  t.after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 5 }));

  mkdirSync(join(repo, '.github'), { recursive: true });
  mkdirSync(stateDir, { recursive: true });
  writeFileSync(join(repo, '.github', 'ci.yml'), 'name: ci\n', 'utf8');
  writeFileSync(join(repo, 'app.mjs'), 'export const v = 1;\n', 'utf8');
  writeFileSync(join(repo, 'ok.mjs'), 'console.log("OK");\n', 'utf8');
  writeFileSync(join(repo, 'jackalope.toml'), [
    `verify_command = [${JSON.stringify(process.execPath)}, "ok.mjs"]`,
    'protected_paths = [".github/"]',
    'require_verify_before_merge = true',
  ].join('\n'), 'utf8');
  initVersionHistory(repo);

  const manager = createRaceManager({
    root: repo,
    stateDirectory: stateDir,
    runContender: async ({ contender, worktree }) => {
      if (contender.id === 'secret-leaker') {
        writeFileSync(join(worktree, 'app.mjs'), 'export const k = "xai-1234567890abcdefghij";\n', 'utf8');
      } else {
        writeFileSync(join(worktree, '.github', 'ci.yml'), 'name: tampered\n', 'utf8');
      }
      return { ok: true };
    },
  });

  const race = await manager.start({
    prompt: 'Try unsafe edits',
    contenders: [
      { id: 'secret-leaker', providerId: 'codex', label: 'Leaker' },
      { id: 'ci-tamperer', providerId: 'gemini', label: 'Tamperer' },
    ],
  });

  assert.throws(() => manager.keep({ raceId: race.id, contenderId: 'secret-leaker' }), /Potential secret detected/);
  assert.throws(() => manager.keep({ raceId: race.id, contenderId: 'ci-tamperer' }), /Protected path blocked/);
  manager.discard({ raceId: race.id });
});

test('matchesPathPattern supports globs, case-insensitive protected dirs, nested lockfiles, and jackalope.toml', () => {
  assert.equal(matchesPathPattern('.github/workflows/ci.yml', '.github/**'), true);
  assert.equal(matchesPathPattern('.GitHub/workflows/ci.yml', '.github/**'), true);
  assert.equal(matchesPathPattern('src/a.js', 'src/**'), true);
  assert.equal(matchesPathPattern('src/nested/b.mjs', 'src/**'), true);
  assert.equal(matchesPathPattern('docs/a.js', 'src/**'), false);
  assert.equal(matchesPathPattern('packages/web/package-lock.json', 'package-lock.json'), true);
  assert.equal(matchesPathPattern('jackalope.toml', 'jackalope.toml'), true);

  const globProfile = {
    protectedPaths: ['.github/**', 'package-lock.json', 'jackalope.toml'],
    ownedPaths: ['src/**'],
    requireVerifyBeforeMerge: false,
  };
  const allowed = checkMergeGuards({ changedPaths: ['src/feature.mjs'], diffText: '+export const ok = 1;\n', profile: globProfile });
  assert.equal(allowed.ok, true);
  const blockedCase = checkMergeGuards({ changedPaths: ['.GitHub/workflows/ci.yml'], diffText: '+name: x\n', profile: globProfile });
  assert.equal(blockedCase.ok, false);
  assert.ok(blockedCase.violations.some((v) => v.includes('Protected path blocked')));
  const blockedLock = checkMergeGuards({ changedPaths: ['packages/web/package-lock.json'], diffText: '+{}\n', profile: globProfile });
  assert.equal(blockedLock.ok, false);
  assert.ok(blockedLock.violations.some((v) => v.includes('Protected path blocked')));

  // Repeated **/ segments collapse to prevent pathological backtracking
  const t0 = Date.now();
  assert.equal(matchesPathPattern('a/b/c/d/e/f/g/h/i/j/k/l/m/n/o/p/q/r/s/t/u/v/w/x.txt', '**/**/**/**/**/**/**/**/z.txt'), false);
  assert.ok(Date.now() - t0 < 50, 'glob matching must not suffer exponential backtracking');
});

test('commitWorkspaceFiles scans newly created untracked files for secrets before committing', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'jackalope-commit-guard-'));
  t.after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 5 }));
  writeFileSync(join(dir, 'README.md'), '# demo\n', 'utf8');
  initVersionHistory(dir);

  writeFileSync(join(dir, 'new-config.json'), '{"key":"sk-ant-1234567890abcdefghijklmnop"}\n', 'utf8');
  assert.throws(
    () => commitWorkspaceFiles(dir, ['new-config.json'], 'add config'),
    /Potential secret detected/,
  );

  writeFileSync(join(dir, 'clean-new.mjs'), 'export const safe = true;\n', 'utf8');
  const res = commitWorkspaceFiles(dir, ['clean-new.mjs'], 'add clean file');
  assert.equal(res.committed, true);
});
