import assert from 'node:assert/strict';
import { createHash, createPublicKey, generateKeyPairSync, sign } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import {
  downloadAndStageUpdate,
  isSelfUpdateEligible,
  releaseAssetUrls,
} from '../src/update-download.mjs';
import { UPDATE_PUBLIC_KEY } from '../src/update-public-key.mjs';
import { removeTempSync } from './remove-temp.mjs';

function makeTempDir(t, prefix = 'jk-upd-dl-') {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  t.after(() => removeTempSync(dir));
  return dir;
}

function makeSignedRelease({ version = '0.5.1', zipContent = Buffer.from('PK\x03\x04fake-zip-payload') } = {}) {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  const publicKeyPem = publicKey.export({ type: 'spki', format: 'pem' }).toString('utf8');
  const assets = releaseAssetUrls(version);
  const sha256 = createHash('sha256').update(zipContent).digest('hex');
  const sumsText = `${sha256}  ${assets.zipName}\n`;
  const sumsBytes = Buffer.from(sumsText, 'utf8');
  const sigBase64 = sign(null, sumsBytes, privateKey).toString('base64');
  return { publicKeyPem, privateKey, assets, zipContent, sha256, sumsBytes, sigBase64 };
}

function makeResponse({ status = 200, body = Buffer.alloc(0), headers = {} } = {}) {
  const buf = Buffer.isBuffer(body) ? body : Buffer.from(body, 'utf8');
  const headerMap = new Map(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), String(v)]));
  if (!headerMap.has('content-length') && status === 200) {
    headerMap.set('content-length', String(buf.length));
  }
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: { get: (k) => headerMap.get(String(k).toLowerCase()) ?? null },
    body: new ReadableStream({
      start(controller) {
        if (buf.length) controller.enqueue(new Uint8Array(buf));
        controller.close();
      },
    }),
    arrayBuffer: async () => buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength),
  };
}

test('committed UPDATE_PUBLIC_KEY is a valid Ed25519 key; an empty key disables self-update', () => {
  assert.equal(createPublicKey(UPDATE_PUBLIC_KEY).asymmetricKeyType, 'ed25519');
  assert.equal(isSelfUpdateEligible({ installType: 'zip', publicKey: '', hostPid: 1234 }), false);
  assert.equal(isSelfUpdateEligible({ installType: 'git', publicKey: 'PEM', hostPid: 1234 }), false);
  assert.equal(isSelfUpdateEligible({ installType: 'zip', publicKey: 'PEM', hostPid: 0 }), false);
  assert.equal(isSelfUpdateEligible({ installType: 'zip', publicKey: 'PEM', hostPid: 1234 }), true);
});

test('downloads via allowed redirect, verifies Ed25519 signature and SHA-256, and writes pending.json', async (t) => {
  const dir = makeTempDir(t);
  const appDir = join(dir, 'app');
  const userDataDirectory = join(dir, 'userdata');
  const rel = makeSignedRelease({ version: '0.5.1' });
  const redirectTarget = 'https://objects.githubusercontent.com/github-production-release-asset/jackalope-v0.5.1-win-x64.zip';
  const seenUrls = [];
  const progressEvents = [];

  const fetchFn = async (url) => {
    seenUrls.push(url);
    if (url === rel.assets.sumsUrl) return makeResponse({ body: rel.sumsBytes });
    if (url === rel.assets.sigUrl) return makeResponse({ body: rel.sigBase64 });
    if (url === rel.assets.zipUrl) {
      return makeResponse({ status: 302, headers: { location: redirectTarget } });
    }
    if (url === redirectTarget) return makeResponse({ body: rel.zipContent });
    return makeResponse({ status: 404 });
  };

  const pending = await downloadAndStageUpdate({
    version: '0.5.1',
    currentVersion: '0.5.0',
    appDir,
    userDataDirectory,
    publicKey: rel.publicKeyPem,
    fetchFn,
    onProgress: (ev) => progressEvents.push(ev),
  });

  assert.equal(pending.version, '0.5.1');
  assert.equal(pending.sha256, rel.sha256);
  assert.equal(pending.appDir, resolve(appDir));
  assert.equal(existsSync(pending.zip), true);
  assert.deepEqual(readFileSync(pending.zip), rel.zipContent);
  const saved = JSON.parse(readFileSync(join(userDataDirectory, 'updates', 'pending.json'), 'utf8'));
  assert.deepEqual(saved, pending);
  assert.ok(seenUrls.includes(redirectTarget));
  assert.ok(progressEvents.some((e) => e.stage === 'downloading' && e.percent === 100));
});

test('rejects tampered ZIP and deletes partial/failed files', async (t) => {
  const dir = makeTempDir(t);
  const rel = makeSignedRelease({ version: '0.5.1' });
  const tampered = Buffer.from('PK\x03\x04TAMPERED-PAYLOAD');

  const fetchFn = async (url) => {
    if (url === rel.assets.sumsUrl) return makeResponse({ body: rel.sumsBytes });
    if (url === rel.assets.sigUrl) return makeResponse({ body: rel.sigBase64 });
    if (url === rel.assets.zipUrl) return makeResponse({ body: tampered });
    return makeResponse({ status: 404 });
  };

  await assert.rejects(
    () => downloadAndStageUpdate({
      version: '0.5.1',
      currentVersion: '0.5.0',
      appDir: join(dir, 'app'),
      userDataDirectory: join(dir, 'userdata'),
      publicKey: rel.publicKeyPem,
      fetchFn,
    }),
    /checksum check failed/i,
  );
  assert.equal(existsSync(join(dir, 'userdata', 'updates', '0.5.1')), false);
  assert.equal(existsSync(join(dir, 'userdata', 'updates', 'pending.json')), false);
});

test('rejects wrong signature and does not download the ZIP', async (t) => {
  const dir = makeTempDir(t);
  const rel = makeSignedRelease({ version: '0.5.1' });
  const otherKey = generateKeyPairSync('ed25519').publicKey.export({ type: 'spki', format: 'pem' }).toString('utf8');
  let zipRequested = false;

  const fetchFn = async (url) => {
    if (url === rel.assets.sumsUrl) return makeResponse({ body: rel.sumsBytes });
    if (url === rel.assets.sigUrl) return makeResponse({ body: rel.sigBase64 });
    if (url === rel.assets.zipUrl) { zipRequested = true; return makeResponse({ body: rel.zipContent }); }
    return makeResponse({ status: 404 });
  };

  await assert.rejects(
    () => downloadAndStageUpdate({
      version: '0.5.1',
      currentVersion: '0.5.0',
      appDir: join(dir, 'app'),
      userDataDirectory: join(dir, 'userdata'),
      publicKey: otherKey,
      fetchFn,
    }),
    /signature check failed/i,
  );
  assert.equal(zipRequested, false);
  assert.equal(existsSync(join(dir, 'userdata', 'updates', 'pending.json')), false);
});

test('rejects missing signature (404)', async (t) => {
  const dir = makeTempDir(t);
  const rel = makeSignedRelease({ version: '0.5.1' });

  const fetchFn = async (url) => {
    if (url === rel.assets.sumsUrl) return makeResponse({ body: rel.sumsBytes });
    return makeResponse({ status: 404 });
  };

  await assert.rejects(
    () => downloadAndStageUpdate({
      version: '0.5.1',
      currentVersion: '0.5.0',
      appDir: join(dir, 'app'),
      userDataDirectory: join(dir, 'userdata'),
      publicKey: rel.publicKeyPem,
      fetchFn,
    }),
    /missing its signature file/i,
  );
});

test('rejects empty public key', async (t) => {
  const dir = makeTempDir(t);
  await assert.rejects(
    () => downloadAndStageUpdate({
      version: '0.5.1',
      currentVersion: '0.5.0',
      appDir: join(dir, 'app'),
      userDataDirectory: join(dir, 'userdata'),
      publicKey: '',
      fetchFn: async () => assert.fail('fetch must not run without public key'),
    }),
    /not enabled/i,
  );
});

test('rejects redirect to an untrusted host', async (t) => {
  const dir = makeTempDir(t);
  const rel = makeSignedRelease({ version: '0.5.1' });

  const fetchFn = async (url) => {
    if (url === rel.assets.sumsUrl) return makeResponse({ body: rel.sumsBytes });
    if (url === rel.assets.sigUrl) return makeResponse({ body: rel.sigBase64 });
    if (url === rel.assets.zipUrl) {
      return makeResponse({ status: 302, headers: { location: 'https://evil.example.com/jackalope.zip' } });
    }
    return makeResponse({ status: 404 });
  };

  await assert.rejects(
    () => downloadAndStageUpdate({
      version: '0.5.1',
      currentVersion: '0.5.0',
      appDir: join(dir, 'app'),
      userDataDirectory: join(dir, 'userdata'),
      publicKey: rel.publicKeyPem,
      fetchFn,
    }),
    /untrusted host/i,
  );
});

test('handles no network with plain-language error and cleans up', async (t) => {
  const dir = makeTempDir(t);
  const rel = makeSignedRelease({ version: '0.5.1' });

  await assert.rejects(
    () => downloadAndStageUpdate({
      version: '0.5.1',
      currentVersion: '0.5.0',
      appDir: join(dir, 'app'),
      userDataDirectory: join(dir, 'userdata'),
      publicKey: rel.publicKeyPem,
      fetchFn: async () => { throw new TypeError('fetch failed'); },
    }),
    /could not reach github/i,
  );
  assert.equal(existsSync(join(dir, 'userdata', 'updates', '0.5.1')), false);
});

test('enforces size cap and deletes partial file', async (t) => {
  const dir = makeTempDir(t);
  const big = Buffer.alloc(2048, 0x41);
  const rel = makeSignedRelease({ version: '0.5.1', zipContent: big });

  const fetchFn = async (url) => {
    if (url === rel.assets.sumsUrl) return makeResponse({ body: rel.sumsBytes });
    if (url === rel.assets.sigUrl) return makeResponse({ body: rel.sigBase64 });
    if (url === rel.assets.zipUrl) return makeResponse({ body: big });
    return makeResponse({ status: 404 });
  };

  await assert.rejects(
    () => downloadAndStageUpdate({
      version: '0.5.1',
      currentVersion: '0.5.0',
      appDir: join(dir, 'app'),
      userDataDirectory: join(dir, 'userdata'),
      publicKey: rel.publicKeyPem,
      fetchFn,
      maxZipBytes: 1024,
    }),
    /safety limit/i,
  );
  assert.equal(existsSync(join(dir, 'userdata', 'updates', '0.5.1')), false);
});
