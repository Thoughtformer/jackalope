import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { deflateSync } from 'node:zlib';

export const DEFAULT_THEME = 'default-dark';
export const DEFAULT_CHROMA = '#68b8ff';
export const DEFAULT_WELL = '#0c0e12';

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) {
      c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    }
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i += 1) {
    c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const typeBuf = Buffer.from(type, 'ascii');
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([len, typeBuf, data, crcBuf]);
}

export function normalizeHexColor(value, fallback) {
  const s = String(value || '').trim();
  if (/^#[0-9a-fA-F]{6}$/.test(s)) return s.toLowerCase();
  if (/^#[0-9a-fA-F]{3}$/.test(s)) {
    return `#${s[1]}${s[1]}${s[2]}${s[2]}${s[3]}${s[3]}`.toLowerCase();
  }
  return fallback;
}

export function sanitizeThemeId(theme) {
  const clean = String(theme || DEFAULT_THEME)
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48);
  return clean || DEFAULT_THEME;
}

export function themedIconFilename(theme, chroma) {
  const safeTheme = sanitizeThemeId(theme);
  const hex = normalizeHexColor(chroma, DEFAULT_CHROMA).slice(1);
  return `${safeTheme}-${hex}.ico`;
}

export function userIconDataDir(env = process.env) {
  if (env.JACKALOPE_USER_DATA_DIR && String(env.JACKALOPE_USER_DATA_DIR).trim()) {
    return String(env.JACKALOPE_USER_DATA_DIR).trim();
  }
  if (process.platform === 'win32') {
    const local = env.LOCALAPPDATA || join(homedir(), 'AppData', 'Local');
    return join(local, 'Jackalope');
  }
  const base = env.XDG_DATA_HOME || join(homedir(), '.local', 'share');
  return join(base, 'jackalope');
}

export function themedIconPath(theme, chroma, baseDir = userIconDataDir()) {
  return join(baseDir, 'icons', themedIconFilename(theme, chroma));
}

function parseRgb(hex) {
  return [
    parseInt(hex.slice(1, 3), 16),
    parseInt(hex.slice(3, 5), 16),
    parseInt(hex.slice(5, 7), 16),
  ];
}

// 16x16 pixel-art jackalope silhouette (1 = primary chroma, 2 = highlight)
const GLYPH_16 = [
  '....1....1......',
  '...11...11......',
  '...1.1..1.1.....',
  '....11..11......',
  '.....1111.......',
  '....112211......',
  '...11111111.....',
  '..1111211111....',
  '..11111111111...',
  '...1111111111...',
  '....11111111....',
  '.....1111111....',
  '....111..111....',
  '...111....111...',
  '...11......11...',
  '................',
];

export const MULTI_ICON_SIZES = Object.freeze([16, 24, 32, 48, 64, 128, 256]);

export function buildPngIco(pngBytes, size = 64) {
  return buildMultiPngIco([{ size, pngBytes }]);
}

export function buildMultiPngIco(entries) {
  const count = entries.length;
  const headerSize = 6 + count * 16;
  const totalBytes = headerSize + entries.reduce((sum, e) => sum + e.pngBytes.length, 0);
  const buf = Buffer.alloc(totalBytes);
  buf.writeUInt16LE(0, 0); // reserved
  buf.writeUInt16LE(1, 2); // ICO type
  buf.writeUInt16LE(count, 4);
  let dataOffset = headerSize;
  for (let i = 0; i < count; i += 1) {
    const { size, pngBytes } = entries[i];
    const dirOff = 6 + i * 16;
    buf[dirOff] = size >= 256 ? 0 : size;
    buf[dirOff + 1] = size >= 256 ? 0 : size;
    buf.writeUInt16LE(1, dirOff + 4); // color planes
    buf.writeUInt16LE(32, dirOff + 6); // bpp
    buf.writeUInt32LE(pngBytes.length, dirOff + 8);
    buf.writeUInt32LE(dataOffset, dirOff + 12);
    pngBytes.copy(buf, dataOffset);
    dataOffset += pngBytes.length;
  }
  return buf;
}

/**
 * Deterministically render a square RGBA PNG badge at `size` for (theme, chroma, well).
 */
export function renderThemedIconPng({ size = 64, theme = DEFAULT_THEME, chroma = DEFAULT_CHROMA, well = DEFAULT_WELL } = {}) {
  const accentHex = normalizeHexColor(chroma, DEFAULT_CHROMA);
  const wellHex = normalizeHexColor(well, DEFAULT_WELL);
  const [ar, ag, ab] = parseRgb(accentHex);
  const [wr, wg, wb] = parseRgb(wellHex);
  const themeKey = sanitizeThemeId(theme);
  let themeHash = 0;
  for (let i = 0; i < themeKey.length; i += 1) themeHash = ((themeHash * 31) + themeKey.charCodeAt(i)) & 0xff;
  const hiR = Math.min(255, Math.round(ar + (255 - ar) * 0.45));
  const hiG = Math.min(255, Math.round(ag + (255 - ag) * 0.45));
  const hiB = Math.min(255, Math.round(ab + (255 - ab) * 0.45));

  const scale = size / 64;
  const pad = Math.max(0, Math.round(2 * scale));
  const r = Math.max(2, Math.round(13 * scale));
  const border = Math.max(1, Math.round(3 * scale));
  const glyphMargin = Math.round(8 * scale);
  const glyphSpan = Math.max(16, size - glyphMargin * 2);
  const raw = Buffer.alloc(size * (1 + size * 4));

  for (let y = 0; y < size; y += 1) {
    const rowStart = y * (1 + size * 4);
    raw[rowStart] = 0; // filter: None
    for (let x = 0; x < size; x += 1) {
      const idx = rowStart + 1 + x * 4;
      const minC = pad;
      const maxC = size - 1 - pad;
      const dx = Math.max(minC + r - x, 0, x - (maxC - r));
      const dy = Math.max(minC + r - y, 0, y - (maxC - r));
      const dist = Math.hypot(dx, dy);
      if (x < minC || x > maxC || y < minC || y > maxC || dist > r) {
        raw[idx] = 0; raw[idx + 1] = 0; raw[idx + 2] = 0; raw[idx + 3] = 0;
        continue;
      }
      const inBorder = (x < minC + border || x > maxC - border || y < minC + border || y > maxC - border || dist > r - border);
      if (inBorder) {
        raw[idx] = ar; raw[idx + 1] = ag; raw[idx + 2] = ab; raw[idx + 3] = 255;
        continue;
      }
      const gx = Math.floor(((x - glyphMargin) * 16) / glyphSpan);
      const gy = Math.floor(((y - glyphMargin) * 16) / glyphSpan);
      const cell = (gx >= 0 && gx < 16 && gy >= 0 && gy < 16) ? GLYPH_16[gy][gx] : '.';
      if (cell === '1') {
        raw[idx] = ar; raw[idx + 1] = ag; raw[idx + 2] = ab; raw[idx + 3] = 255;
      } else if (cell === '2') {
        raw[idx] = hiR; raw[idx + 1] = hiG; raw[idx + 2] = hiB; raw[idx + 3] = 255;
      } else {
        const cornerDot = (x === minC + r && y === minC + border + 1);
        raw[idx] = cornerDot ? ((wr + themeHash) & 0xff) : wr;
        raw[idx + 1] = wg;
        raw[idx + 2] = wb;
        raw[idx + 3] = 255;
      }
    }
  }

  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  const pngSig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const compressed = deflateSync(raw, { level: 9 });
  return Buffer.concat([
    pngSig,
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', compressed),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

/**
 * Deterministically generate a 64x64 RGBA PNG-in-ICO badge for (theme, chroma, well).
 */
export function generateThemedIcoBytes({ theme = DEFAULT_THEME, chroma = DEFAULT_CHROMA, well = DEFAULT_WELL } = {}) {
  return buildPngIco(renderThemedIconPng({ size: 64, theme, chroma, well }), 64);
}

/**
 * Deterministically generate a multi-size PNG-in-ICO (16..256) for embedded exe/shortcut icons.
 */
export function generateMultiSizeIcoBytes({
  sizes = MULTI_ICON_SIZES,
  theme = DEFAULT_THEME,
  chroma = DEFAULT_CHROMA,
  well = DEFAULT_WELL,
} = {}) {
  return buildMultiPngIco(sizes.map((size) => ({
    size,
    pngBytes: renderThemedIconPng({ size, theme, chroma, well }),
  })));
}

function writeAtomic(filePath, content) {
  mkdirSync(dirname(filePath), { recursive: true });
  const tmp = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  writeFileSync(tmp, content);
  renameSync(tmp, filePath);
}

export function writeThemedIcon({
  theme = DEFAULT_THEME,
  chroma = DEFAULT_CHROMA,
  well = DEFAULT_WELL,
  baseDir = userIconDataDir(),
} = {}) {
  const safeTheme = sanitizeThemeId(theme);
  const safeChroma = normalizeHexColor(chroma, DEFAULT_CHROMA);
  const safeWell = normalizeHexColor(well, DEFAULT_WELL);
  const icoPath = themedIconPath(safeTheme, safeChroma, baseDir);
  const settingsPath = join(baseDir, 'icon-settings.json');
  const icoBytes = generateThemedIcoBytes({ theme: safeTheme, chroma: safeChroma, well: safeWell });
  writeAtomic(icoPath, icoBytes);
  const payload = JSON.stringify({
    theme: safeTheme,
    chroma: safeChroma,
    well: safeWell,
    iconPath: icoPath,
  }, null, 2) + '\n';
  writeAtomic(settingsPath, Buffer.from(payload, 'utf8'));
  return { icoPath, settingsPath, theme: safeTheme, chroma: safeChroma, well: safeWell };
}

export function readIconSettings(baseDir = userIconDataDir()) {
  const settingsPath = join(baseDir, 'icon-settings.json');
  try {
    const parsed = JSON.parse(readFileSync(settingsPath, 'utf8'));
    if (!parsed || typeof parsed !== 'object') return null;
    return {
      theme: sanitizeThemeId(parsed.theme),
      chroma: normalizeHexColor(parsed.chroma, DEFAULT_CHROMA),
      well: normalizeHexColor(parsed.well, DEFAULT_WELL),
      iconPath: typeof parsed.iconPath === 'string' ? parsed.iconPath : themedIconPath(parsed.theme, parsed.chroma, baseDir),
    };
  } catch {
    return null;
  }
}
