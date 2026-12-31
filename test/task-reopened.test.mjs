import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { listPlainTasks } from '../src/gate.mjs';
import { rowState } from '../public/stage-view.mjs';
import { removeTempSync } from './remove-temp.mjs';

test('a task reopened after its result shows in progress until a newer result', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'jk-reopened-'));
  t.after(() => removeTempSync(root));
  const minutesAgo = (n) => new Date(Date.now() - n * 60_000);
  const put = (folder, minutes) => {
    mkdirSync(join(root, '.agent', folder), { recursive: true });
    const path = join(root, '.agent', folder, 'demo.md');
    writeFileSync(path, `# Task: demo ${minutes}\nDid it.\n`);
    utimesSync(path, minutesAgo(minutes), minutesAgo(minutes));
  };
  const state = () => rowState(listPlainTasks(root).find((task) => task.id === 'demo'), true).kind;
  put('tasks', 60);
  assert.equal(state(), 'running');
  put('results', 30);
  assert.equal(state(), 'done');
  put('tasks', 10);
  assert.equal(state(), 'running');
  put('results', 5);
  assert.equal(state(), 'done');
  put('results', 400);
  put('tasks', 300);
  assert.equal(state(), 'done', 'an old edit to a finished task does not reopen it');
});
