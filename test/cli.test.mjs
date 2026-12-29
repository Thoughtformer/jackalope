import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import { removeTempSync } from './remove-temp.mjs';

const cli = resolve('bin/jackalope.mjs');

test('jackalope CLI status, agents, verify, and handoff redaction work headlessly', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'jackalope-cli-'));
  t.after(() => removeTempSync(dir));

  writeFileSync(join(dir, 'ok.mjs'), 'console.log("CLI_VERIFY_OK");\n', 'utf8');
  writeFileSync(join(dir, 'jackalope.toml'), `verify_command = [${JSON.stringify(process.execPath)}, "ok.mjs"]\n`, 'utf8');
  writeFileSync(join(dir, 'draft.txt'), 'token = "xai-1234567890abcdefghij"\nok = true\n', 'utf8');

  const statusJson = JSON.parse(execFileSync(process.execPath, [cli, 'status', '--json', '--cwd', dir], { encoding: 'utf8' }));
  assert.equal(statusJson.profileFound, true);
  assert.ok(statusJson.registeredAgents >= 6);

  const agentsJson = JSON.parse(execFileSync(process.execPath, [cli, 'agents', '--json', '--cwd', dir], { encoding: 'utf8' }));
  assert.ok(agentsJson.some((a) => a.id === 'codex'));
  assert.ok(agentsJson.some((a) => a.id === 'aider'));

  const verifyOut = execFileSync(process.execPath, [cli, 'verify', '--cwd', dir], { encoding: 'utf8' });
  assert.match(verifyOut, /CLI_VERIFY_OK/);
  assert.match(verifyOut, /PASS/);

  const handoffOut = execFileSync(process.execPath, [cli, 'handoff', 'draft.txt', '--cwd', dir], { encoding: 'utf8' });
  assert.ok(!handoffOut.includes('xai-1234567890'));
  assert.match(handoffOut, /\[credential removed\]/);
  assert.match(handoffOut, /ok = true/);

  const guideJson = JSON.parse(execFileSync(process.execPath, [cli, 'guide', '--json'], { encoding: 'utf8' }));
  assert.equal(guideJson.exists, true);
  assert.match(guideJson.path, /docs[\\/]GUIDE\.md$/);
});
