import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import test from 'node:test';
import {
  ALERT_SOUND_MAX_BYTES,
  createAlertSoundStore,
  detectAudioMagic,
  sanitizeSoundDisplayName,
  validateAlertSoundUpload,
} from '../src/alert-sounds.mjs';
import { FLASH_TIMING } from '../public/alerts.mjs';
import { removeTemp } from './remove-temp.mjs';

const VALID_WAV = Buffer.from([
  0x52, 0x49, 0x46, 0x46, 0x24, 0x00, 0x00, 0x00,
  0x57, 0x41, 0x56, 0x45, 0x66, 0x6d, 0x74, 0x20,
]);
const VALID_MP3_ID3 = Buffer.from([0x49, 0x44, 0x33, 0x03, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00]);
const VALID_MP3_SYNC = Buffer.from([0xFF, 0xFB, 0x90, 0x00, 0x00]);

test('alert sound magic bytes and validation accept valid WAV/MP3 and reject bad inputs', () => {
  assert.equal(detectAudioMagic(VALID_WAV), 'wav');
  assert.equal(detectAudioMagic(VALID_MP3_ID3), 'mp3');
  assert.equal(detectAudioMagic(VALID_MP3_SYNC), 'mp3');
  assert.equal(detectAudioMagic(Buffer.from('not audio at all')), null);

  const ok = validateAlertSoundUpload({ type: 'finished', ext: 'wav', data: VALID_WAV.toString('base64'), displayName: 'chime.wav' });
  assert.equal(ok.ext, 'wav');
  assert.equal(ok.displayName, 'chime.wav');

  // Extension mismatch
  assert.throws(() => validateAlertSoundUpload({ type: 'finished', ext: 'wav', data: VALID_MP3_ID3.toString('base64') }), { statusCode: 400 });
  assert.throws(() => validateAlertSoundUpload({ type: 'finished', ext: 'mp3', data: VALID_WAV.toString('base64') }), { statusCode: 400 });
  // Invalid magic bytes
  assert.throws(() => validateAlertSoundUpload({ type: 'finished', ext: 'wav', data: Buffer.from('hello world 1234').toString('base64') }), { statusCode: 400 });
  // Bad / path-traversal alert types
  assert.throws(() => validateAlertSoundUpload({ type: '../evil', ext: 'wav', data: VALID_WAV.toString('base64') }), { statusCode: 400 });
  assert.throws(() => validateAlertSoundUpload({ type: 'unknown', ext: 'wav', data: VALID_WAV.toString('base64') }), { statusCode: 400 });
  // Oversize
  const huge = Buffer.concat([VALID_WAV, Buffer.alloc(ALERT_SOUND_MAX_BYTES)]);
  assert.throws(() => validateAlertSoundUpload({ type: 'attention', ext: 'wav', data: huge.toString('base64') }), { statusCode: 413 });
  // Sanitize display name
  assert.equal(sanitizeSoundDisplayName('..\\..\\evil\x00name.wav'), '.. .. evilname.wav');
});

test('createAlertSoundStore round-trips set, list, get, replace-ext, and delete', async (t) => {
  const temp = resolve(tmpdir());
  const dir = await mkdtemp(join(temp, 'jackalope-sounds-'));
  const stateDir = join(dir, '.jackalope');
  await mkdir(stateDir);
  t.after(async () => {
    if (dirname(dir) === temp && /^jackalope-sounds-[a-z0-9]+$/i.test(basename(dir))) {
      await removeTemp(dir);
    }
  });
  const store = createAlertSoundStore(stateDir);
  assert.deepEqual(store.list(), { sounds: [] });

  store.set({ type: 'attention', ext: 'wav', data: VALID_WAV.toString('base64'), displayName: 'bell.wav' });
  assert.equal(store.list().sounds.length, 1);
  assert.equal(store.list().sounds[0].displayName, 'bell.wav');
  const got = store.get({ type: 'attention' });
  assert.equal(got.mime, 'audio/wav');
  assert.equal(got.data, VALID_WAV.toString('base64'));

  // Replace wav with mp3
  store.set({ type: 'attention', ext: 'mp3', data: VALID_MP3_SYNC.toString('base64'), displayName: 'ping.mp3' });
  const gotMp3 = store.get({ type: 'attention' });
  assert.equal(gotMp3.mime, 'audio/mpeg');
  assert.equal(store.list().sounds.length, 1);

  store.delete({ type: 'attention' });
  assert.equal(store.get({ type: 'attention' }), null);
  assert.deepEqual(store.list(), { sounds: [] });
});

test('FLASH_TIMING enforces photosensitivity safety (<= 3 flashes/sec) and longer total burst than .alert-pulse', () => {
  const flashesPerSec = 1000 / FLASH_TIMING.pulseMs;
  assert.ok(flashesPerSec <= 3, `flash rate ${flashesPerSec} exceeds 3/s photosensitivity cap`);
  assert.ok(FLASH_TIMING.pulseMs * FLASH_TIMING.iterations > 1200, 'burst should be longer than .alert-pulse (1200ms)');
});
