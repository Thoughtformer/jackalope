import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import {
  buildStarterProfileToml,
  detectVerifyCommand,
  inspectProjectSetup,
  runProjectSetup,
} from '../src/project-setup.mjs';
import { parseProjectProfile } from '../src/project-profile.mjs';
import { readActivity, scanAgentCommits } from '../src/activity-record.mjs';

async function withTempDir(prefix, fn) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  try {
    return await fn(dir);
  } finally {
    await fs.promises.rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }).catch(() => {});
  }
}

test('team rules and role charters enforce planner-owned git, confirm-every-send, and local scratch docs', () => {
  const agentsMd = fs.readFileSync(new URL('../kit/AGENTS.md', import.meta.url), 'utf8');
  const plannerMd = fs.readFileSync(new URL('../kit/roles/planner-checker.md', import.meta.url), 'utf8');
  const builderMd = fs.readFileSync(new URL('../kit/roles/builder.md', import.meta.url), 'utf8');
  const explorerMd = fs.readFileSync(new URL('../kit/roles/explorer.md', import.meta.url), 'utf8');
  const teamMd = fs.readFileSync(new URL('../docs/TEAM.md', import.meta.url), 'utf8');

  for (const text of [agentsMd, builderMd, explorerMd, teamMd]) {
    assert.match(text, /NEVER run git write commands|never\*\* run git write commands|Run any git write command/i);
  }
  for (const text of [agentsMd, plannerMd, teamMd]) {
    assert.ok(text.includes('Agent: <builder agent id>'));
    assert.ok(text.includes('Committed-by: <planner agent id>'));
    assert.ok(text.includes('Reviewed-by-agent: <reviewer id>'));
    assert.ok(text.includes('hc keys <target> enter') || text.includes('hc keys myproj-codex enter'));
    assert.match(text, /two attempts/i);
  }
  for (const text of [agentsMd, teamMd]) {
    assert.match(text, /\.agent\/.*\.jackalope\/.*local/is);
  }
});

test('planner commit staging only owned paths and Activity view parses Agent, Committed-by, Reviewed-by-agent trailers', async () => {
  await withTempDir('jk-trailers-', async (dir) => {
    execFileSync('git', ['init'], { cwd: dir, stdio: 'ignore' });
    execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: dir, stdio: 'ignore' });
    execFileSync('git', ['config', 'user.name', 'Test User'], { cwd: dir, stdio: 'ignore' });

    fs.mkdirSync(path.join(dir, 'src'), { recursive: true });
    fs.mkdirSync(path.join(dir, 'outside'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'src', 'feature.mjs'), 'export const x = 1;\n', 'utf8');
    fs.writeFileSync(path.join(dir, 'outside', 'unowned.txt'), 'do not stage\n', 'utf8');

    // Planner stages ONLY owned paths
    execFileSync('git', ['add', 'src/feature.mjs'], { cwd: dir, stdio: 'ignore' });
    execFileSync('git', [
      'commit',
      '-m',
      'feat: add feature\n\nAgent: codex\nCommitted-by: claude\nReviewed-by-agent: agy',
    ], { cwd: dir, stdio: 'ignore' });

    const committedFiles = execFileSync('git', ['show', '--name-only', '--format=', 'HEAD'], { cwd: dir, encoding: 'utf8' })
      .trim().split(/\r?\n/).filter(Boolean);
    assert.deepEqual(committedFiles, ['src/feature.mjs']);

    // Also add a legacy single-trailer commit to verify backwards compatibility
    fs.writeFileSync(path.join(dir, 'src', 'legacy.mjs'), 'export const y = 2;\n', 'utf8');
    execFileSync('git', ['add', 'src/legacy.mjs'], { cwd: dir, stdio: 'ignore' });
    execFileSync('git', ['commit', '-m', 'chore: legacy\n\nAgent: agy'], { cwd: dir, stdio: 'ignore' });

    const commits = scanAgentCommits(dir);
    assert.equal(commits.length, 2);
    assert.equal(commits[0].agentId, 'agy');
    assert.equal(commits[0].committedBy, undefined);

    assert.equal(commits[1].agentId, 'codex');
    assert.equal(commits[1].committedBy, 'claude');
    assert.equal(commits[1].reviewedBy, 'agy');
  });
});

test('empty starting commit: creates on 0-commit repo, skips on repo with commits, skips safely without git identity', async () => {
  // Case 1: repo with 0 commits and configured git identity
  await withTempDir('jk-init-commit-', async (dir) => {
    execFileSync('git', ['init'], { cwd: dir, stdio: 'ignore' });
    execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: dir, stdio: 'ignore' });
    execFileSync('git', ['config', 'user.name', 'Test User'], { cwd: dir, stdio: 'ignore' });

    const before = await inspectProjectSetup(dir);
    assert.equal(before.needsInitialCommit, true);
    assert.equal(before.gitIdentityConfigured, true);

    // Refuses without consent and writes nothing
    await assert.rejects(() => runProjectSetup(dir, { consent: false, createInitialCommit: true }), /consent/i);
    assert.equal((await inspectProjectSetup(dir)).hasCommits, false);

    // With consent: creates empty commit + logs project.setup activity
    const first = await runProjectSetup(dir, { consent: true, createInitialCommit: true });
    assert.equal(first.initialCommit.action, 'created');
    assert.equal((await inspectProjectSetup(dir)).hasCommits, true);

    const events = readActivity(dir);
    assert.ok(events.some((e) => e.eventType === 'project.setup' && /starting commit/i.test(e.detail)));

    // Repeat run is idempotent and does not add a second commit
    const countBefore = execFileSync('git', ['rev-list', '--count', 'HEAD'], { cwd: dir, encoding: 'utf8' }).trim();
    const second = await runProjectSetup(dir, { consent: true, createInitialCommit: true });
    assert.equal(second.initialCommit.action, 'skipped-has-commits');
    const countAfter = execFileSync('git', ['rev-list', '--count', 'HEAD'], { cwd: dir, encoding: 'utf8' }).trim();
    assert.equal(countAfter, countBefore);
  });

  // Case 2: repo with 0 commits and NO git identity (never sets git config!)
  await withTempDir('jk-no-id-', async (dir) => {
    const emptyGlobal = path.join(dir, 'empty-gitconfig');
    fs.writeFileSync(emptyGlobal, '', 'utf8');
    const prevGlobal = process.env.GIT_CONFIG_GLOBAL;
    const prevSystem = process.env.GIT_CONFIG_NOSYSTEM;
    process.env.GIT_CONFIG_GLOBAL = emptyGlobal;
    process.env.GIT_CONFIG_NOSYSTEM = '1';
    try {
      execFileSync('git', ['init'], { cwd: dir, stdio: 'ignore' });
      const info = await inspectProjectSetup(dir);
      assert.equal(info.needsInitialCommit, true);
      assert.equal(info.gitIdentityConfigured, false);

      const res = await runProjectSetup(dir, { consent: true, createInitialCommit: true });
      assert.equal(res.initialCommit.action, 'skipped-no-git-identity');
      assert.match(res.initialCommit.reason, /user\.name|user\.email/i);
      assert.equal((await inspectProjectSetup(dir)).hasCommits, false);
    } finally {
      if (prevGlobal === undefined) delete process.env.GIT_CONFIG_GLOBAL;
      else process.env.GIT_CONFIG_GLOBAL = prevGlobal;
      if (prevSystem === undefined) delete process.env.GIT_CONFIG_NOSYSTEM;
      else process.env.GIT_CONFIG_NOSYSTEM = prevSystem;
    }
  });
});

test('starter jackalope.toml detects stack verify_command, preserves existing file, validates schema, and logs setup', async () => {
  // Stack detection checks
  await withTempDir('jk-stack-node-', (dir) => {
    fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ scripts: { test: 'node --test' } }), 'utf8');
    assert.deepEqual(detectVerifyCommand(dir), ['npm', 'test']);
  });
  await withTempDir('jk-stack-py-', (dir) => {
    fs.writeFileSync(path.join(dir, 'pyproject.toml'), '[tool.pytest.ini_options]\n', 'utf8');
    assert.deepEqual(detectVerifyCommand(dir), ['pytest']);
  });
  await withTempDir('jk-stack-go-', (dir) => {
    fs.writeFileSync(path.join(dir, 'go.mod'), 'module example.com/app\n', 'utf8');
    assert.deepEqual(detectVerifyCommand(dir), ['go', 'test', './...']);
  });
  await withTempDir('jk-stack-rust-', (dir) => {
    fs.writeFileSync(path.join(dir, 'Cargo.toml'), '[package]\nname = "app"\n', 'utf8');
    assert.deepEqual(detectVerifyCommand(dir), ['cargo', 'test']);
  });
  await withTempDir('jk-stack-empty-', (dir) => {
    assert.equal(detectVerifyCommand(dir), null);
    const toml = buildStarterProfileToml({ verifyCommand: null, agents: ['claude', 'codex'] });
    const parsed = parseProjectProfile(toml);
    assert.equal(parsed.verifyCommand, null);
    assert.deepEqual(parsed.agents, ['claude', 'codex']);
    assert.equal(parsed.requireVerifyBeforeMerge, true);
    assert.ok(parsed.ownedPaths.includes('src/**'));
  });

  // Creation + never overwriting existing jackalope.toml + Activity log
  await withTempDir('jk-profile-write-', async (dir) => {
    fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ scripts: { test: 'node --test' } }), 'utf8');
    const res1 = await runProjectSetup(dir, {
      consent: true,
      createStarterProfile: true,
      readyAgents: ['claude', 'codex', 'agy'],
    });
    assert.equal(res1.starterProfile.action, 'written');
    const written = fs.readFileSync(path.join(dir, 'jackalope.toml'), 'utf8');
    const parsed = parseProjectProfile(written);
    assert.deepEqual(parsed.verifyCommand, ['npm', 'test']);
    assert.deepEqual(parsed.agents, ['claude', 'codex', 'agy']);
    assert.equal(parsed.requireVerifyBeforeMerge, true);

    // Custom edit is never overwritten on repeat run
    const custom = `${written}\n# custom comment\n`;
    fs.writeFileSync(path.join(dir, 'jackalope.toml'), custom, 'utf8');
    const res2 = await runProjectSetup(dir, {
      consent: true,
      createStarterProfile: true,
      readyAgents: ['claude'],
    });
    assert.equal(res2.starterProfile.action, 'skipped-exists');
    assert.equal(fs.readFileSync(path.join(dir, 'jackalope.toml'), 'utf8'), custom);

    const events = readActivity(dir);
    assert.ok(events.some((e) => e.eventType === 'project.setup' && /jackalope\.toml/i.test(e.detail)));
  });
});
