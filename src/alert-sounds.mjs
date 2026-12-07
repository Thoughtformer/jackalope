import { closeSync, existsSync, fsyncSync, mkdirSync, openSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

export const ALERT_SOUND_TYPES = Object.freeze(['finished', 'attention', 'quota']);
export const ALERT_SOUND_MAX_BYTES = 512 * 1024;
const VALID_EXTS = new Set(['wav', 'mp3']);
const MIME_BY_EXT = Object.freeze({ wav: 'audio/wav', mp3: 'audio/mpeg' });

function fault(statusCode, message) {
  return Object.assign(new Error(message), { statusCode });
}

export function sanitizeSoundDisplayName(raw) {
  const cleaned = String(raw ?? '')
    .replace(/[\\/]/g, ' ')
    .replace(/[\x00-\x1f\x7f]/g, '')
    .trim()
    .slice(0, 64);
  return cleaned || 'Custom sound';
}

export function detectAudioMagic(bytes) {
  if (!Buffer.isBuffer(bytes) || bytes.length < 3) return null;
  if (
    bytes.length >= 12 &&
    bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46 &&
    bytes[8] === 0x57 && bytes[9] === 0x41 && bytes[10] === 0x56 && bytes[11] === 0x45
  ) {
    return 'wav';
  }
  const isId3 = bytes[0] === 0x49 && bytes[1] === 0x44 && bytes[2] === 0x33;
  const isMpegSync = bytes[0] === 0xFF && (bytes[1] & 0xE0) === 0xE0;
  if (isId3 || isMpegSync) return 'mp3';
  return null;
}

export function validateAlertSoundType(type) {
  if (typeof type !== 'string' || !ALERT_SOUND_TYPES.includes(type)) {
    throw fault(400, 'Unknown alert sound type.');
  }
  return type;
}

export function validateAlertSoundUpload({ type, ext, data, displayName }) {
  validateAlertSoundType(type);
  const normalizedExt = typeof ext === 'string' ? ext.trim().toLowerCase().replace(/^\./, '') : '';
  if (!VALID_EXTS.has(normalizedExt)) throw fault(400, 'Only .wav and .mp3 alert sounds are supported.');
  if (typeof data !== 'string' || !data || data.length > Math.ceil(ALERT_SOUND_MAX_BYTES / 3) * 4 + 8) {
    throw fault(413, 'Alert sounds are limited to 512 KiB.');
  }
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(data)) throw fault(400, 'Invalid base64 audio data.');
  const bytes = Buffer.from(data, 'base64');
  if (!bytes.length || bytes.length > ALERT_SOUND_MAX_BYTES) {
    throw fault(413, 'Alert sounds are limited to 512 KiB.');
  }
  const detected = detectAudioMagic(bytes);
  if (!detected) throw fault(400, 'File is not a valid WAV or MP3 audio file.');
  if (detected !== normalizedExt) throw fault(400, 'Audio file extension does not match its contents.');
  return {
    type,
    ext: normalizedExt,
    bytes,
    size: bytes.length,
    displayName: sanitizeSoundDisplayName(displayName),
  };
}

function atomicWrite(path, content) {
  const temp = `${path}.tmp`;
  const fd = openSync(temp, 'w');
  try {
    if (Buffer.isBuffer(content)) writeFileSync(fd, content);
    else writeFileSync(fd, content, 'utf8');
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
  renameSync(temp, path);
}

export function createAlertSoundStore(stateDirectory) {
  const dir = join(stateDirectory, 'alert-sounds');
  const metaPath = join(dir, 'meta.json');

  function readMeta() {
    try {
      const parsed = JSON.parse(readFileSync(metaPath, 'utf8'));
      return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
    } catch {
      return {};
    }
  }

  function writeMeta(meta) {
    mkdirSync(dir, { recursive: true });
    atomicWrite(metaPath, JSON.stringify(meta, null, 2));
  }

  return {
    set(input) {
      const { type, ext, bytes, size, displayName } = validateAlertSoundUpload(input);
      mkdirSync(dir, { recursive: true });
      const target = join(dir, `${type}.${ext}`);
      const otherExt = ext === 'wav' ? 'mp3' : 'wav';
      const otherPath = join(dir, `${type}.${otherExt}`);
      atomicWrite(target, bytes);
      if (existsSync(otherPath)) try { rmSync(otherPath, { force: true }); } catch {}
      const meta = readMeta();
      meta[type] = { type, ext, size, displayName };
      writeMeta(meta);
      return meta[type];
    },
    get({ type }) {
      validateAlertSoundType(type);
      const meta = readMeta();
      const entry = meta[type];
      if (!entry || !VALID_EXTS.has(entry.ext)) return null;
      const target = join(dir, `${type}.${entry.ext}`);
      if (!existsSync(target)) return null;
      const bytes = readFileSync(target);
      return {
        type,
        ext: entry.ext,
        mime: MIME_BY_EXT[entry.ext],
        data: bytes.toString('base64'),
        displayName: sanitizeSoundDisplayName(entry.displayName),
      };
    },
    delete({ type }) {
      validateAlertSoundType(type);
      for (const ext of VALID_EXTS) {
        const target = join(dir, `${type}.${ext}`);
        if (existsSync(target)) try { rmSync(target, { force: true }); } catch {}
      }
      const meta = readMeta();
      delete meta[type];
      if (existsSync(dir)) writeMeta(meta);
      return { deleted: true, type };
    },
    list() {
      const meta = readMeta();
      const items = [];
      for (const type of ALERT_SOUND_TYPES) {
        const entry = meta[type];
        if (!entry || !VALID_EXTS.has(entry.ext)) continue;
        const target = join(dir, `${type}.${entry.ext}`);
        if (!existsSync(target)) continue;
        items.push({
          type,
          ext: entry.ext,
          size: Number(entry.size) || 0,
          displayName: sanitizeSoundDisplayName(entry.displayName),
        });
      }
      return { sounds: items };
    },
  };
}
