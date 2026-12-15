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

export function buildPngIco(pngBytes, size = 64) {
  const buf = Buffer.alloc(22 + pngBytes.length);
  buf[2] = 1; // ICO type
  buf[4] = 1; // 1 image
  buf[6] = size >= 256 ? 0 : size;
  buf[7] = size >= 256 ? 0 : size;
  buf[10] = 1; // color planes
  buf[12] = 32; // bpp
  buf.writeUInt32LE(pngBytes.length, 14);
  buf.writeUInt32LE(22, 18);
  pngBytes.copy(buf, 22);
  return buf;
}

/**
 * Deterministically generate a 64x64 RGBA PNG-in-ICO badge for (theme, chroma, well).
 */
export function generateThemedIcoBytes({ theme = DEFAULT_THEME, chroma = DEFAULT_CHROMA, well = DEFAULT_WELL } = {}) {
  const size = 64;
  const accentHex = normalizeHexColor(chroma, DEFAULT_CHROMA);
  const wellHex = normalizeHexColor(well, DEFAULT_WELL);
  const [ar, ag, ab] = parseRgb(accentHex);
  const [wr, wg, wb] = parseRgb(wellHex);
  // Subtle theme tint hash so distinct themes with identical chroma remain distinct
  const themeKey = sanitizeThemeId(theme);
  let themeHash = 0;
  for (let i = 0; i < themeKey.length; i += 1) themeHash = ((themeHash * 31) + themeKey.charCodeAt(i)) & 0xff;
  const hiR = Math.min(255, Math.round(ar + (255 - ar) * 0.45));
  const hiG = Math.min(255, Math.round(ag + (255 - ag) * 0.45));
  const hiB = Math.min(255, Math.round(ab + (255 - ab) * 0.45));

  const pad = 2;
  const r = 13;
  const border = 3;
  const raw = Buffer.alloc(size * (1 + size * 4));

  for (let y = 0; y < size; y += 1) {
    const rowStart = y * (1 + size * 4);
    raw[rowStart] = 0; // filter: None
    for (let x = 0; x < size; x += 1) {
      const idx = rowStart + 1 + x * 4;
      // Signed distance to rounded rectangle [pad, size - 1 - pad]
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
      // Glyph area: 48x48 centered (3x3 pixels per cell)
      const gx = Math.floor((x - 8) / 3);
      const gy = Math.floor((y - 8) / 3);
      const cell = (gx >= 0 && gx < 16 && gy >= 0 && gy < 16) ? GLYPH_16[gy][gx] : '.';
      if (cell === '1') {
        raw[idx] = ar; raw[idx + 1] = ag; raw[idx + 2] = ab; raw[idx + 3] = 255;
      } else if (cell === '2') {
        raw[idx] = hiR; raw[idx + 1] = hiG; raw[idx + 2] = hiB; raw[idx + 3] = 255;
      } else {
        // Well fill with 1px subtle interior pixel encoding theme identity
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
  const png = Buffer.concat([
    pngSig,
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', compressed),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
  return buildPngIco(png, size);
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
