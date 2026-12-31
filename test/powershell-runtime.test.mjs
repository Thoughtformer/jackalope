import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, realpathSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { powerShellExecutable } from '../src/terminal-backends.mjs';
import { MAX_ZIP_BYTES } from '../src/update-download.mjs';
import { removeTempSync } from './remove-temp.mjs';

test('PowerShell resolution prefers the system PATH, then the bundled runtime', { skip: process.platform !== 'win32' }, (t) => {
  const root = mkdtempSync(join(tmpdir(), 'jackalope-pwsh-resolution-'));
  t.after(() => removeTempSync(root));
  const system = join(root, 'system');
  const app = join(root, 'app');
  const bundled = join(app, 'runtime', 'pwsh');
  mkdirSync(system, { recursive: true });
  mkdirSync(bundled, { recursive: true });
  writeFileSync(join(system, 'pwsh.exe'), '');
  writeFileSync(join(bundled, 'pwsh.exe'), '');
  assert.equal(powerShellExecutable({ env: { Path: system }, appRoot: app }), join(system, 'pwsh.exe'));
  assert.equal(powerShellExecutable({ env: { PATH: join(root, 'missing') }, appRoot: app }), join(bundled, 'pwsh.exe'));
  assert.equal(powerShellExecutable({ env: { PATH: '' }, appRoot: join(root, 'missing') }), 'pwsh.exe');
});

test('PowerShell local archive passes its hash check and a changed archive fails closed', { skip: process.platform !== 'win32' }, (t) => {
  const root = mkdtempSync(join(tmpdir(), 'jackalope-pwsh-hash-'));
  t.after(() => removeTempSync(root));
  const archive = join(root, 'archive.zip');
  const config = join(root, 'config.json');
  const original = Buffer.from('verified fixture');
  writeFileSync(archive, original);
  writeFileSync(config, JSON.stringify({ version: '7.6.11', sha256: createHash('sha256').update(original).digest('hex') }));
  const script = '. $env:NODE_VERIFY; . $env:PWSH_VERIFY; Get-PowerShellRuntimeArchive -ConfigPath $env:FIXTURE_CONFIG -LocalArchivePath $env:FIXTURE_ARCHIVE';
  const options = { encoding: 'utf8', windowsHide: true, env: { ...process.env,
    NODE_VERIFY: resolve('desktop/node-runtime-verify.ps1'), PWSH_VERIFY: resolve('desktop/powershell-runtime-verify.ps1'),
    FIXTURE_CONFIG: config, FIXTURE_ARCHIVE: archive } };
  assert.equal(execFileSync('pwsh', ['-NoProfile', '-Command', script], options).trim(), realpathSync.native(archive));
  writeFileSync(archive, 'tampered fixture');
  assert.throws(() => execFileSync('pwsh', ['-NoProfile', '-Command', script], options), /SHA-256 mismatch/);
});

test('PowerShell archive is pinned to the official Windows release and updater limit accommodates it', () => {
  const cfg = JSON.parse(readFileSync(resolve('desktop/powershell-runtime.json'), 'utf8'));
  assert.equal(cfg.version, '7.6.11');
  assert.equal(cfg.platform, 'win-x64');
  assert.equal(cfg.url, `https://github.com/PowerShell/PowerShell/releases/download/v${cfg.version}/PowerShell-${cfg.version}-win-x64.zip`);
  assert.equal(cfg.sha256, '6be9b24d7675e053209e4c7a388f01524d95c8eb083523b45ee40523d91a463a');
  assert.ok(58551884 + 109631526 < MAX_ZIP_BYTES, 'previous release and official archive fit within the updater download limit');
});
