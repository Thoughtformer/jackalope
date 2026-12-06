import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { git, initVersionHistory } from '../src/git-workspace.mjs';
import { createRaceManager } from '../src/race.mjs';

test('parallel race runs contenders in isolated worktrees, verifies each, applies winner, and cleans up', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'jackalope-race-'));
  const repo = join(dir, 'repo');
  const stateDir = join(dir, 'state');
  t.after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 5 }));

  const { mkdirSync } = await import('node:fs');
  mkdirSync(repo, { recursive: true });
  mkdirSync(stateDir, { recursive: true });
  writeFileSync(join(repo, 'calc.mjs'), 'export const add = (a, b) => a - b;\n', 'utf8');
  writeFileSync(join(repo, 'verify.mjs'), 'import { add } from "./calc.mjs"; if (add(2, 3) !== 5) process.exit(1); console.log("OK");\n', 'utf8');
  initVersionHistory(repo);

  const seenWorktrees = [];
  const manager = createRaceManager({
    root: repo,
    stateDirectory: stateDir,
    runContender: async ({ contender, worktree }) => {
      seenWorktrees.push(worktree);
      if (contender.id === 'alpha') {
        // Buggy attempt: verify.mjs should FAIL
        writeFileSync(join(worktree, 'calc.mjs'), 'export const add = (a, b) => a * b;\n', 'utf8');
      } else {
        // Correct attempt: verify.mjs should PASS
        writeFileSync(join(worktree, 'calc.mjs'), 'export const add = (a, b) => a + b;\n', 'utf8');
      }
      return { ok: true };
    },
  });

  const race = await manager.start({
    prompt: 'Fix add(a, b) so verify.mjs passes',
    contenders: [
      { id: 'alpha', providerId: 'codex', label: 'Alpha (Codex)' },
      { id: 'beta', providerId: 'gemini', label: 'Beta (Gemini)' },
    ],
    verifyArgs: [process.execPath, 'verify.mjs'],
  });

  assert.equal(race.status, 'ready');
  assert.equal(seenWorktrees.length, 2);
  assert.notEqual(seenWorktrees[0], seenWorktrees[1]);
  const alpha = race.contenders.find((c) => c.id === 'alpha');
  const beta = race.contenders.find((c) => c.id === 'beta');
  assert.equal(alpha.verify.passed, false);
  assert.equal(beta.verify.passed, true);
  assert.match(beta.diff, /\+export const add = \(a, b\) => a \+ b;/);

  // Main repo still untouched before choosing winner
  assert.match(readFileSync(join(repo, 'calc.mjs'), 'utf8'), /a - b/);

  const applied = manager.keep({ raceId: race.id, contenderId: 'beta' });
  assert.equal(applied.status, 'applied');
  assert.equal(applied.winnerId, 'beta');
  assert.match(readFileSync(join(repo, 'calc.mjs'), 'utf8'), /a \+ b/);

  // Both temporary worktrees cleaned up
  for (const wt of seenWorktrees) assert.equal(existsSync(wt), false);
  const branches = git(repo, ['branch', '--list', 'jackalope/race-*']).stdout.trim();
  assert.equal(branches, '');
});

test('parallel race enforces ownership/verify guards on keep and prunes orphaned worktrees after a crash', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'jackalope-race-crash-'));
  const repo = join(dir, 'repo');
  const stateDir = join(dir, 'state');
  t.after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 5 }));

  const { mkdirSync } = await import('node:fs');
  mkdirSync(join(repo, 'src'), { recursive: true });
  mkdirSync(join(repo, '.github'), { recursive: true });
  mkdirSync(stateDir, { recursive: true });
  writeFileSync(join(repo, 'src', 'app.mjs'), 'export const x = 1;\n', 'utf8');
  writeFileSync(join(repo, '.github', 'ci.yml'), 'name: ci\n', 'utf8');
  writeFileSync(join(repo, 'jackalope.toml'), 'owned_paths = ["src/**"]\nprotected_paths = [".github/**"]\n', 'utf8');
  initVersionHistory(repo);

  const manager1 = createRaceManager({
    root: repo,
    stateDirectory: stateDir,
    runContender: async ({ contender, worktree }) => {
      if (contender.id === 'rogue') {
        writeFileSync(join(worktree, '.github', 'ci.yml'), 'name: pwned\n', 'utf8');
      } else {
        writeFileSync(join(worktree, 'src', 'app.mjs'), 'export const x = 2;\n', 'utf8');
      }
      return { ok: true };
    },
  });

  const race = await manager1.start({
    prompt: 'Update app',
    contenders: [
      { id: 'rogue', providerId: 'codex', label: 'Rogue' },
      { id: 'clean', providerId: 'gemini', label: 'Clean' },
    ],
  });

  // Ownership / protected-path guard must block keeping the rogue contender
  assert.throws(
    () => manager1.keep({ raceId: race.id, contenderId: 'rogue' }),
    /Protected path blocked/i,
  );
  assert.match(readFileSync(join(repo, '.github', 'ci.yml'), 'utf8'), /name: ci/);

  // Clean contender under owned_paths = ["src/**"] must be allowed to merge
  const kept = manager1.keep({ raceId: race.id, contenderId: 'clean' });
  assert.equal(kept.status, 'applied');
  assert.match(readFileSync(join(repo, 'src', 'app.mjs'), 'utf8'), /x = 2/);

  // Simulate process crash mid-race (start a second race; manager1 never calls discard/close)
  await manager1.start({
    prompt: 'Crashed run',
    contenders: [
      { id: 'c1', providerId: 'codex', label: 'C1' },
      { id: 'c2', providerId: 'gemini', label: 'C2' },
    ],
  });
  const manager2 = createRaceManager({ root: repo, stateDirectory: stateDir, runContender: async () => ({ ok: true }) });
  const pruned = manager2.pruneOrphans();
  assert.equal(pruned.removedDirs, 2);
  assert.equal(pruned.removedBranches, 2);
  assert.equal(git(repo, ['branch', '--list', 'jackalope/race-*']).stdout.trim(), '');
});
