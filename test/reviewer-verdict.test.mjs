import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { appSigner } from '../src/app-seal.mjs';
import { askGate, checkGate, checksGate, parseTaskFile, reviewGate, reviewView, settleGate } from '../src/gate.mjs';

// Signing as another agent must not depend on which terminal runs the tests.
const OUTSIDE = { ancestors: [], runHc: () => '{"terminals":[]}' };

test('a later pass does not hide an earlier send-back, and accept cannot contradict a fail', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'jk-history-'));
  t.after(() => rmSync(root, { recursive: true, force: true, maxRetries: 5 }));
  execFileSync('git', ['init', '-q'], { cwd: root });
  mkdirSync(join(root, '.agent'));
  writeFileSync(join(root, 'jackalope.toml'), 'agents = ["claude", "codex"]\n');
  reviewGate(root, 'x', { by: 'agy', standards: 'fail', spec: 'fail', findings: 'broken on empty input', ...OUTSIDE });
  reviewGate(root, 'x', { by: 'codex', standards: 'pass', spec: 'pass', findings: 'token=abc123456789 fine now', ...OUTSIDE });
  const view = reviewView(root, 'x');
  assert.equal(view.verdict, 'accept');
  assert.deepEqual(view.earlier.map((r) => [r.by, r.verdict, r.findings]), [['agy', 'send-back', 'broken on empty input']]);
  assert.doesNotMatch(view.findings, /abc123456789/);
  reviewGate(root, 'y', { by: 'agy', standards: 'pass', spec: 'pass', findings: 'Empty password: refused. The secret: handled.', ...OUTSIDE });
  assert.equal(reviewView(root, 'y').findings, 'Empty password: refused. The secret: handled.');
  assert.throws(() => reviewGate(root, 'x', { by: 'agy', standards: 'fail', spec: 'pass', verdict: 'accept', ...OUTSIDE }), /accept verdict/);
});

test('risky work: nothing settles early, overwrites, slips past a glob or a risk word', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'jk-risk-'));
  t.after(() => rmSync(root, { recursive: true, force: true, maxRetries: 5 }));
  execFileSync('git', ['init', '-q'], { cwd: root });
  mkdirSync(join(root, '.agent', 'tasks'), { recursive: true });
  mkdirSync(join(root, 'checks'));
  writeFileSync(join(root, 'jackalope.toml'), 'agents = ["claude", "codex", "agy"]\n[team]\nenabled = true\norchestrator = "claude"\nbuilder = "codex"\nreviewer = "agy"\n');
  const task = (body) => writeFileSync(join(root, '.agent', 'tasks', 'r.md'), '# r\n' + body);
  task('do the thing\n');
  assert.equal(askGate(root, 'r', { by: 'agy', asked: 'first', ...OUTSIDE }).ok, true);
  assert.equal(askGate(root, 'r', { by: 'codex', asked: 'second', ...OUTSIDE }).ok, false, 'not overwritten');
  assert.equal(settleGate(root, 'r', { confirmed: true, signer: appSigner(root) }).ok, false, 'no plan yet');
  writeFileSync(join(root, 'checks', 'one.acceptance.mjs'), 'export const a = 1;\n');
  task('Risk: yes\nPath: small\nBuilder: codex\nOwned paths: src/**\nacceptance_paths: checks/*.acceptance.mjs\nStage: build | pending\n');
  assert.equal(settleGate(root, 'r', { confirmed: true, signer: appSigner(root) }).ok, true);
  assert.equal(checksGate(root, 'r', { by: 'agy', ...OUTSIDE }).ok, true);
  const risk = () => checkGate(root, 'r', { readOnly: true }).reasons.filter((x) => x.startsWith('Risky task') && !/unconfirmed/.test(x));
  assert.deepEqual(risk(), []);
  writeFileSync(join(root, 'checks', 'one.acceptance.mjs'), 'export const a = 2;\n');
  assert.match(risk().join(' '), /checks changed/);
  task('Risk: yes\nPath: small\nBuilder: codex\nOwned paths: src/**, docs/**\nStage: build | done | ok\n');
  assert.match(risk().join(' '), /plan changed after you settled/);
  for (const word of ['low', 'none', 'no']) assert.equal(parseTaskFile('Risk: ' + word).risky, false, word);
  for (const word of ['yes', 'risky', 'HIGH', 'medium', 'security']) assert.equal(parseTaskFile('Risk: ' + word).risky, true, word);
});

test('the real host lists no process ids, so each agent terminal is asked for its own', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'jk-pid-'));
  t.after(() => rmSync(root, { recursive: true, force: true, maxRetries: 5 }));
  execFileSync('git', ['init', '-q'], { cwd: root });
  writeFileSync(join(root, 'jackalope.toml'), 'agents = ["claude", "codex"]\n');
  const runHc = (args) => JSON.stringify(args[0] === 'get' ? { address: args[1], pid: 77 } : { terminals: [{ address: 't1', agent: 'claude-code' }] });
  const review = (by) => reviewGate(root, 'p', { by, standards: 'pass', spec: 'pass', runHc, ancestors: [5, 77] });
  assert.match(review('codex').reasons[0], /claude/);
  assert.equal(review('claude').review.identity, 'terminal');
});

test('a task named like a subcommand is checked, and no variable skips the terminal lookup', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'jk-named-'));
  t.after(() => rmSync(root, { recursive: true, force: true, maxRetries: 5 }));
  mkdirSync(join(root, '.agent', 'tasks'), { recursive: true });
  for (const id of ['ask', 'checks', 'settle', 'vouch']) {
    writeFileSync(join(root, '.agent', 'tasks', `${id}.md`), `# ${id}\nPath: small\n`);
    const out = spawnSync(process.execPath, [join(process.cwd(), 'bin', 'jackalope.mjs'), 'gate', id, '--cwd', root], { encoding: 'utf8', windowsHide: true });
    assert.doesNotMatch(out.stdout + out.stderr, /Invalid task id/, id);
    assert.match(out.stdout + out.stderr, new RegExp(id), id);
  }
  assert.doesNotMatch(readFileSync(new URL('../src/gate.mjs', import.meta.url), 'utf8'), /NODE_TEST_CONTEXT/);
});
