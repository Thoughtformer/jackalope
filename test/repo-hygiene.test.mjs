import assert from 'node:assert/strict';
import test from 'node:test';
import { checkHygiene, forbiddenFiles, scanTrackedFile } from '../scripts/check-repo-hygiene.mjs';

test('build artifacts, keys and environment files are rejected, examples are allowed', () => {
  assert.deepEqual(
    forbiddenFiles(['src/a.mjs', 'output/Jackalope.Desktop.exe', 'x/WebView2Loader.dll', 'release.zip', 'certs/app.pfx', 'a/.env', '.env.local', '.env.example', 'docs/key.pem']),
    ['output/Jackalope.Desktop.exe', 'x/WebView2Loader.dll', 'release.zip', 'certs/app.pfx', 'a/.env', '.env.local', 'docs/key.pem'],
  );
});

test('a provider key in source is caught without echoing the whole key', () => {
  const key = `sk-ant-${'a1b2c3d4'.repeat(4)}`;
  const findings = scanTrackedFile('src/config.mjs', Buffer.from(`const k = '${key}';\n`));
  assert.equal(findings.length >= 1, true);
  assert.ok(findings.every((finding) => !JSON.stringify(finding).includes(key)));
});

test('fixtures, vendored files, binaries and ordinary token variables are not flagged', () => {
  const key = `sk-ant-${'a1b2c3d4'.repeat(4)}`;
  assert.deepEqual(scanTrackedFile('test/guards.test.mjs', Buffer.from(key)), []);
  assert.deepEqual(scanTrackedFile('public/vendor/x.js', Buffer.from(key)), []);
  assert.deepEqual(scanTrackedFile('assets/blob.bin', Buffer.from([0, 1, 2, ...Buffer.from(key)])), []);
  assert.deepEqual(scanTrackedFile('src/a.mjs', Buffer.from('const token = readToken();\n')), []);
});

test('the repository itself is clean', () => {
  assert.deepEqual(checkHygiene(['package.json', 'src/guards.mjs']), []);
});
