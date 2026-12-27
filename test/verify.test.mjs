import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { runProjectVerify, runVerifyCommand } from '../src/verify.mjs';

test('runProjectVerify executes declared verify_command from jackalope.toml and reports pass/fail', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'jackalope-verify-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));

  const none = await runProjectVerify(dir);
  assert.equal(none.ran, false);

  writeFileSync(join(dir, 'ok.mjs'), 'console.log("VERIFIED_OK");\n', 'utf8');
  writeFileSync(join(dir, 'fail.mjs'), 'console.error("BOOM"); process.exit(2);\n', 'utf8');
  writeFileSync(join(dir, 'jackalope.toml'), `verify_command = [${JSON.stringify(process.execPath)}, "ok.mjs"]\n`, 'utf8');

  const passRes = await runProjectVerify(dir);
  assert.equal(passRes.ran, true);
  assert.equal(passRes.passed, true);
  assert.equal(passRes.exitCode, 0);
  assert.match(passRes.output, /VERIFIED_OK/);

  writeFileSync(join(dir, 'jackalope.toml'), `verify_command = [${JSON.stringify(process.execPath)}, "fail.mjs"]\n`, 'utf8');
  const failRes = await runProjectVerify(dir);
  assert.equal(failRes.ran, true);
  assert.equal(failRes.passed, false);
  assert.equal(failRes.exitCode, 2);
  assert.match(failRes.output, /BOOM/);
});

test('runVerifyCommand kills the full process tree on timeout including grandchild processes', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'jackalope-verify-timeout-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));

  const spawner = [
    'const { spawn } = require("node:child_process");',
    'spawn(process.execPath, ["-e", "setTimeout(() => {}, 15000)"], { stdio: "inherit" });',
    'setTimeout(() => {}, 15000);',
  ].join(' ');
  const res = await runVerifyCommand(dir, [process.execPath, '-e', spawner], { timeoutMs: 300 });
  assert.equal(res.ran, true);
  assert.equal(res.passed, false);
  assert.equal(res.timedOut, true);
  assert.equal(res.exitCode, 124);
  assert.ok(res.durationMs < 5000, `expected timeout to settle promptly, took ${res.durationMs}ms`);
});

test('runVerifyCommand keeps the tail of output when stdout exceeds outputLimit', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'jackalope-verify-tail-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));

  const script = 'process.stdout.write("HEAD_START\\n" + "x".repeat(25000) + "\\nTAIL_END\\n");';
  const res = await runVerifyCommand(dir, [process.execPath, '-e', script], { outputLimit: 16 * 1024 });
  assert.equal(res.passed, true);
  assert.ok(Buffer.byteLength(res.output, 'utf8') <= 16 * 1024);
  assert.match(res.output, /TAIL_END/);
  assert.doesNotMatch(res.output, /HEAD_START/);
});
