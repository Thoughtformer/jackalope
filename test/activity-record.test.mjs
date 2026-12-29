import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import {
  activityFilePath,
  appendActivity,
  attributeOwnedFileChanges,
  readActivity,
  scanAgentCommits,
  snapshotGitStatus,
} from '../src/activity-record.mjs';
import { removeTempSync } from './remove-temp.mjs';

function withTempDir(fn) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jk-activity-'));
  try {
    return fn(dir);
  } finally {
    removeTempSync(dir);
  }
}

test('appendActivity writes append-only JSONL, reads newest-first, filters by agent, and never records prompt text', () => {
  withTempDir((dir) => {
    appendActivity(dir, {
      timestamp: '2026-12-13T10:00:00.000Z',
      agentId: 'claude',
      paneName: 'demo-claude',
      eventType: 'terminal.opened',
      detail: 'Opened in Ask me mode',
    });
    appendActivity(dir, {
      timestamp: '2026-12-13T10:01:00.000Z',
      agentId: 'codex',
      paneName: 'demo-codex',
      eventType: 'needs_you.shown',
      detail: 'SECRET PROMPT TEXT THAT MUST NEVER BE STORED',
    });
    appendActivity(dir, {
      timestamp: '2026-12-13T10:02:00.000Z',
      agentId: 'codex',
      paneName: 'demo-codex',
      eventType: 'needs_you.answered',
      detail: 'MY TYPED SECRET ANSWER',
    });

    const raw = fs.readFileSync(activityFilePath(dir), 'utf8');
    assert.ok(!raw.includes('SECRET PROMPT TEXT'), 'prompt text must never be written');
    assert.ok(!raw.includes('MY TYPED SECRET ANSWER'), 'typed answer must never be written');

    const all = readActivity(dir);
    assert.equal(all.length, 3);
    assert.equal(all[0].eventType, 'needs_you.answered');
    assert.equal(all[2].eventType, 'terminal.opened');

    const codexOnly = readActivity(dir, { agentId: 'codex' });
    assert.equal(codexOnly.length, 2);
    assert.ok(codexOnly.every((e) => e.agentId === 'codex'));
  });
});

test('git status snapshots attribute owned-path file changes and scanAgentCommits finds Agent trailer', () => {
  withTempDir((dir) => {
    execFileSync('git', ['init'], { cwd: dir, stdio: 'ignore' });
    execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: dir, stdio: 'ignore' });
    execFileSync('git', ['config', 'user.name', 'Test User'], { cwd: dir, stdio: 'ignore' });

    fs.mkdirSync(path.join(dir, 'src'), { recursive: true });
    fs.mkdirSync(path.join(dir, 'other'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'src', 'a.mjs'), 'export const a = 1;\n', 'utf8');
    execFileSync('git', ['add', '.'], { cwd: dir, stdio: 'ignore' });
    execFileSync('git', ['commit', '-m', 'Initial commit\n\nAgent: codex'], { cwd: dir, stdio: 'ignore' });

    const before = snapshotGitStatus(dir);
    fs.writeFileSync(path.join(dir, 'src', 'b.mjs'), 'export const b = 2;\n', 'utf8');
    fs.writeFileSync(path.join(dir, 'other', 'c.mjs'), 'export const c = 3;\n', 'utf8');
    const after = snapshotGitStatus(dir);

    const owned = attributeOwnedFileChanges(before, after, ['src/**']);
    assert.deepEqual(owned, ['src/b.mjs']);

    const commits = scanAgentCommits(dir);
    assert.equal(commits.length, 1);
    assert.equal(commits[0].agentId, 'codex');
    assert.equal(commits[0].subject, 'Initial commit');
  });
});
