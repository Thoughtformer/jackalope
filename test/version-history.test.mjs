import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { initVersionHistory } from '../src/git-workspace.mjs';

test('initial history excludes sensitive files without modifying project files', () => {
  const root = mkdtempSync(join(tmpdir(), 'jackalope-history-'));
  try {
    mkdirSync(join(root, 'nested'));
    mkdirSync(join(root, 'node_modules'));
    const files = { '.env': 'private', '.env.example': 'EXAMPLE=yes', 'nested/cert.pem': 'private', 'nested/secrets.txt': 'password=abcdefghijklmnop123456', 'node_modules/file': 'dependency', 'readme.txt': 'safe', '.gitignore': '' };
    for (const [path, content] of Object.entries(files)) writeFileSync(join(root, path), content);
    const result = initVersionHistory(root);
    const tracked = spawnSync('git', ['ls-tree', '-r', '--name-only', 'HEAD'], { cwd: root, encoding: 'utf8' }).stdout.trim().split('\n');
    assert.deepEqual(tracked.sort(), ['.env.example', '.gitignore', 'readme.txt'].sort());
    for (const path of ['.env', 'nested/cert.pem', 'nested/secrets.txt', 'node_modules/']) assert.ok(result.excluded.includes(path));
    for (const [path, content] of Object.entries(files)) assert.equal(readFileSync(join(root, path), 'utf8'), content);
    assert.deepEqual(initVersionHistory(root), { initialized: true, excluded: [] });
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('excludes uppercase sensitive names and files over 10 MB', () => {
  const root = mkdtempSync(join(tmpdir(), 'jackalope-history-'));
  try {
    for (const path of ['.ENV', 'Server.PEM', 'Credentials.json']) writeFileSync(join(root, path), 'private');
    writeFileSync(join(root, 'large.txt'), Buffer.alloc(10 * 1024 * 1024 + 1, 65));
    writeFileSync(join(root, 'app.js'), 'safe');
    const result = initVersionHistory(root);
    const tracked = spawnSync('git', ['ls-tree', '-r', '--name-only', 'HEAD'], { cwd: root, encoding: 'utf8' }).stdout.trim();
    assert.equal(tracked, 'app.js');
    for (const path of ['.ENV', 'Server.PEM', 'Credentials.json', 'large.txt']) {
      assert.ok(result.excluded.includes(path));
      assert.ok(readFileSync(join(root, path)).length);
    }
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('creates an initial commit in an empty folder', () => {
  const root = mkdtempSync(join(tmpdir(), 'jackalope-history-'));
  try {
    assert.deepEqual(initVersionHistory(root), { initialized: true, excluded: [] });
    assert.equal(spawnSync('git', ['rev-parse', '--verify', 'HEAD'], { cwd: root }).status, 0);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
