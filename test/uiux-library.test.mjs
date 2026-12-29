import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { run } from '../kit/skill-suite/skills/uiux-improve/uiux.mjs';
import { removeTempSync } from './remove-temp.mjs';

test('decisions accumulate across projects, superseded ones drop out, and private details are removed', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'jk-uiux-'));
  const saved = { home: process.env.JACKALOPE_ALMANAC, terminal: process.env.HC_TERMINAL_ID };
  process.env.JACKALOPE_ALMANAC = dir;
  delete process.env.HC_TERMINAL_ID;
  t.after(() => {
    for (const [key, value] of [['JACKALOPE_ALMANAC', saved.home], ['HC_TERMINAL_ID', saved.terminal]]) {
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
    removeTempSync(dir);
  });
  const add = (...more) => run(['add', '--area', 'layout', '--rule', 'One question per screen', '--why', 'Setup was hard to follow', ...more], dir);

  add('--name', 'one question', '--project', 'alpha', '--evidence', 'commit abc');
  assert.match(add('--name', 'one question', '--project', 'beta', '--evidence', 'mail a@b.com', '--approved', 'yes, that looks good'), /2 project\(s\), approved/);
  run(['recall'], dir);
  const brief = () => readFileSync(join(dir, '.agent', 'design-knowledge.md'), 'utf8');
  assert.match(brief(), /one-question \(approved; alpha, beta\)/);
  assert.doesNotMatch(brief(), /a@b\.com/);

  add('--name', 'full window setup', '--project', 'beta', '--evidence', 'commit def', '--supersedes', 'one-question');
  run(['recall'], dir);
  assert.doesNotMatch(brief(), /### one-question/);

  writeFileSync(join(dir, 'app.css'), ':root {\n  --accent: #68b8ff;\n}\n');
  for (const args of [['init', '-q'], ['add', 'app.css'], ['-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'style: calmer accent']]) execFileSync('git', ['-C', dir, ...args]);
  const found = run(['scan', dir]);
  assert.match(found, /style: calmer accent/);
  assert.match(found, /--accent: #68b8ff;/);
});
