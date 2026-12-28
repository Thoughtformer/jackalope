import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { execFileSync } from 'node:child_process';
import { checkGate, gateRecordPath, verifyGate, readGateRecord } from '../src/gate.mjs';
import { summarizeTask } from '../public/stage-view.mjs';

test('edits during verify cannot be certified as tested', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'jk-honesty-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  execFileSync('git', ['init', '-q'], { cwd: root });
  execFileSync('git', ['config', 'user.name', 'Test'], { cwd: root });
  execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: root });
  mkdirSync(join(root, '.agent', 'tasks'), { recursive: true });
  mkdirSync(join(root, 'src'));
  writeFileSync(join(root, 'src', 'a.js'), 'before');
  writeFileSync(join(root, '.gitignore'), 'coverage/\n');
  writeFileSync(join(root, 'jackalope.toml'), 'verify_command = ["node", "--version"]\n');
  execFileSync('git', ['add', '.'], { cwd: root });
  execFileSync('git', ['commit', '-qm', 'base'], { cwd: root });
  writeFileSync(join(root, '.agent', 'tasks', 't.md'), 'Path: small\nOwned paths: src/**\n');
  const ignored = await verifyGate(root, 't', { runVerify: async () => {
    mkdirSync(join(root, 'coverage'));
    writeFileSync(join(root, 'coverage', 'report.txt'), 'generated output');
    await new Promise((resolve) => setTimeout(resolve, 50));
    return { ran: true, passed: true, exitCode: 0, output: '' };
  } });
  assert.equal(ignored.ok, true);
  const result = await verifyGate(root, 't', { runVerify: async () => {
    writeFileSync(join(root, 'src', 'a.js'), 'edited while checking');
    return { ran: true, passed: true, exitCode: 0, output: '' };
  } });
  assert.equal(result.ok, false);
  assert.equal(readGateRecord(root, 't').verify.passed, false);
});

test('one- and two-agent teams do not require frozen checks', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'jk-small-team-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, '.agent', 'tasks'), { recursive: true });
  writeFileSync(join(root, '.agent', 'tasks', 't.md'), 'Path: small\nBuilder: codex\n');
  for (const agents of ['["codex"]', '["codex", "claude"]']) {
    writeFileSync(join(root, 'jackalope.toml'), `agents = ${agents}\n[team]\nenabled = true\n`);
    const result = checkGate(root, 't', { readOnly: true });
    assert.equal(result.reasons.some((reason) => /No frozen checks/.test(reason)), false);
    assert.ok(result.warnings.some((warning) => /No frozen checks/.test(warning)));
  }
});

test('unsealed older records are explained; edited sealed records remain rejected', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'jk-old-record-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, '.agent', 'tasks'), { recursive: true });
  writeFileSync(join(root, 'jackalope.toml'), 'verify_command = ["node", "--version"]\n');
  writeFileSync(join(root, '.agent', 'tasks', 't.md'), 'Path: small\nBuilder: codex\n');
  await verifyGate(root, 't', { runVerify: async () => ({ ran: true, passed: true, exitCode: 0, output: '' }) });
  const path = gateRecordPath(root, 't');
  const original = JSON.parse(readFileSync(path, 'utf8'));
  const old = structuredClone(original);
  delete old.verify.seal;
  writeFileSync(path, JSON.stringify(old));
  const legacy = checkGate(root, 't', { readOnly: true });
  assert.equal(legacy.ok, false);
  assert.ok(legacy.reasons.some((reason) => /may be older records created before sealing/.test(reason)));
  assert.match(summarizeTask({ gate: legacy }).line, /before sealing/);
  const changed = structuredClone(original);
  changed.verify.output = 'changed';
  writeFileSync(path, JSON.stringify(changed));
  const tampered = checkGate(root, 't', { readOnly: true });
  assert.equal(tampered.ok, false);
  assert.ok(tampered.reasons.some((reason) => /^Unsealed:/.test(reason)));
  assert.doesNotMatch(tampered.reasons.join(' '), /older records created before sealing/);
});
