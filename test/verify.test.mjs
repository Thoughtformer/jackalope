import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { runProjectVerify } from '../src/verify.mjs';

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
