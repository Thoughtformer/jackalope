import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { reviewGate, reviewView } from '../src/gate.mjs';

test('a later pass does not hide an earlier send-back, and accept cannot contradict a fail', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'jk-history-'));
  t.after(() => rmSync(root, { recursive: true, force: true, maxRetries: 5 }));
  execFileSync('git', ['init', '-q'], { cwd: root });
  mkdirSync(join(root, '.agent'));
  writeFileSync(join(root, 'jackalope.toml'), 'agents = ["claude", "codex"]\n');
  reviewGate(root, 'x', { by: 'agy', standards: 'fail', spec: 'fail', findings: 'broken on empty input' });
  reviewGate(root, 'x', { by: 'codex', standards: 'pass', spec: 'pass', findings: 'token=abc123456789 fine now' });
  const view = reviewView(root, 'x');
  assert.equal(view.verdict, 'accept');
  assert.deepEqual(view.earlier.map((r) => [r.by, r.verdict, r.findings]), [['agy', 'send-back', 'broken on empty input']]);
  assert.doesNotMatch(view.findings, /abc123456789/);
  reviewGate(root, 'y', { by: 'agy', standards: 'pass', spec: 'pass', findings: 'Empty password: refused. The secret: handled.' });
  assert.equal(reviewView(root, 'y').findings, 'Empty password: refused. The secret: handled.');
  assert.throws(() => reviewGate(root, 'x', { by: 'agy', standards: 'fail', spec: 'pass', verdict: 'accept' }), /accept verdict/);
});
