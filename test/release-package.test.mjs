import { test } from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync, createHash, verify } from 'node:crypto';
import { spawnSync, execFileSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve, relative } from 'node:path';

test('release signing skips without a public key and requires a matching private key', () => {
  const root = mkdtempSync(join(tmpdir(), 'jackalope-signing-'));
  mkdirSync(join(root, 'scripts')); mkdirSync(join(root, 'src'));
  cpSync(resolve('scripts/sign-release.mjs'), join(root, 'scripts/sign-release.mjs'));
  const keyFile = join(root, 'src/update-public-key.mjs');
  const sums = join(root, 'SHA256SUMS.txt'), signature = join(root, 'SHA256SUMS.sig');
  const bytes = Buffer.from('abc  release.zip\n'); writeFileSync(sums, bytes);
  const run = (secret) => spawnSync(process.execPath, [join(root, 'scripts/sign-release.mjs'), sums, signature], { encoding: 'utf8', env: { ...process.env, UPDATE_SIGNING_KEY: secret ?? '' } });
  writeFileSync(keyFile, "export const UPDATE_PUBLIC_KEY = '';\n");
  assert.equal(run().status, 0); assert.equal(existsSync(signature), false);
  const keys = generateKeyPairSync('ed25519');
  const publicPem = keys.publicKey.export({ type: 'spki', format: 'pem' });
  const privatePem = keys.privateKey.export({ type: 'pkcs8', format: 'pem' });
  writeFileSync(keyFile, `export const UPDATE_PUBLIC_KEY = ${JSON.stringify(publicPem)};\n`);
  assert.notEqual(run().status, 0);
  assert.notEqual(run(generateKeyPairSync('ed25519').privateKey.export({ type: 'pkcs8', format: 'pem' })).status, 0);
  assert.equal(run(privatePem).status, 0);
  assert.equal(verify(null, bytes, keys.publicKey, Buffer.from(readFileSync(signature, 'utf8').trim(), 'base64')), true);
});

test('packaged release manifest enumerates the ZIP contents', { skip: process.platform !== 'win32', timeout: 180000 }, () => {
  const root = mkdtempSync(join(tmpdir(), 'jackalope-package-'));
  const fixture = join(root, 'fixture', 'node-v24.24.0-win-x64'), archive = join(root, 'node.zip'), config = join(root, 'config.json'), out = join(root, 'out');
  mkdirSync(fixture, { recursive: true });
  for (const name of ['node.exe', 'npm.cmd', 'npx.cmd', 'LICENSE']) writeFileSync(join(fixture, name), 'fixture');
  const zipCommand = 'Compress-Archive -Path (Join-Path $env:TEST_FIXTURE "*") -DestinationPath $env:TEST_ARCHIVE';
  execFileSync('pwsh', ['-NoProfile', '-Command', zipCommand], { env: { ...process.env, TEST_FIXTURE: join(root, 'fixture'), TEST_ARCHIVE: archive } });
  writeFileSync(config, JSON.stringify({ version: '24.24.0', platform: 'win-x64', url: 'https://nodejs.org/dist/v24.24.0/node-v24.24.0-win-x64.zip', sha256: createHash('sha256').update(readFileSync(archive)).digest('hex') }));
  execFileSync('pwsh', ['-NoProfile', '-File', resolve('desktop/package-release.ps1'), '-OutputDir', out, '-NodeRuntimeConfig', config, '-NodeArchivePath', archive], { timeout: 170000, stdio: 'pipe' });
  const stage = join(out, 'jackalope-win-x64');
  const manifest = JSON.parse(readFileSync(join(stage, 'release-manifest.json'), 'utf8'));
  const walk = (dir) => readdirSync(dir, { withFileTypes: true }).flatMap((item) => item.isDirectory() ? walk(join(dir, item.name)) : [relative(stage, join(dir, item.name)).replaceAll('\\', '/')]);
  assert.deepEqual(manifest.files.slice().sort(), walk(stage).filter((name) => name !== 'release-manifest.json').sort());
  assert.equal(manifest.version, JSON.parse(readFileSync('package.json', 'utf8')).version);
});
