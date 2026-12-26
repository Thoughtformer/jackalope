import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { deflateSync, inflateSync } from 'node:zlib';

export const DEFAULT_THEME = 'default-dark';
export const DEFAULT_CHROMA = '#68b8ff';
export const DEFAULT_WELL = '#0c0e12';
export const CURRENT_LOGO_ASSET_PATH = fileURLToPath(new URL('../public/assets/jackalope-mono-idle.png', import.meta.url));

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

/** @type {{ width: number, height: number, data: Buffer } | null} */
let cachedLogoRgba = null;

/**
 * Decode an RGBA/RGB/Grayscale PNG buffer using Node stdlib zlib.
 * @param {Buffer} buf
 */
export function decodePngRgba(buf) {
  const width = buf.readUInt32BE(16);
  const height = buf.readUInt32BE(20);
  const colorType = buf[25];
  const idats = [];
  let off = 8;
  while (off < buf.length) {
    const len = buf.readUInt32BE(off);
    const type = buf.toString('ascii', off + 4, off + 8);
    if (type === 'IDAT') idats.push(buf.subarray(off + 8, off + 8 + len));
    off += 12 + len;
  }
  const raw = inflateSync(Buffer.concat(idats));
  const bpp = colorType === 6 ? 4 : colorType === 2 ? 3 : colorType === 4 ? 2 : 1;
  const stride = width * bpp;
  const recon = Buffer.alloc(height * stride);
  for (let y = 0; y < height; y += 1) {
    const f = raw[y * (stride + 1)];
    for (let i = 0; i < stride; i += 1) {
      const x = raw[y * (stride + 1) + 1 + i];
      const a = i >= bpp ? recon[y * stride + i - bpp] : 0;
      const b = y > 0 ? recon[(y - 1) * stride + i] : 0;
      const c = (y > 0 && i >= bpp) ? recon[(y - 1) * stride + i - bpp] : 0;
      let v = x;
      if (f === 1) v = (x + a) & 255;
      else if (f === 2) v = (x + b) & 255;
      else if (f === 3) v = (x + ((a + b) >> 1)) & 255;
      else if (f === 4) {
        const p = a + b - c;
        const pa = Math.abs(p - a);
        const pb = Math.abs(p - b);
        const pc = Math.abs(p - c);
        v = (x + (pa <= pb && pa <= pc ? a : pb <= pc ? b : c)) & 255;
      }
      recon[y * stride + i] = v;
    }
  }
  if (bpp === 4) return { width, height, data: recon };
  const rgba = Buffer.alloc(width * height * 4);
  for (let i = 0; i < width * height; i += 1) {
    const r = recon[i * bpp];
    const g = bpp >= 3 ? recon[i * bpp + 1] : r;
    const b = bpp >= 3 ? recon[i * bpp + 2] : r;
    const a = bpp === 2 ? recon[i * bpp + 1] : 255;
    rgba[i * 4] = r;
    rgba[i * 4 + 1] = g;
    rgba[i * 4 + 2] = b;
    rgba[i * 4 + 3] = a;
  }
  return { width, height, data: rgba };
}

function loadCurrentLogoRgba() {
  if (!cachedLogoRgba) {
    cachedLogoRgba = decodePngRgba(readFileSync(CURRENT_LOGO_ASSET_PATH));
  }
  return cachedLogoRgba;
}

/**
 * Sample the current monochrome logo artwork over [x0, x1) x [y0, y1) using area averaging,
 * returning { light, alpha } in [0..255].
 */
function sampleLogoBox(logo, x0, y0, x1, y1) {
  const sx0 = Math.max(0, Math.floor(x0));
  const sy0 = Math.max(0, Math.floor(y0));
  const sx1 = Math.min(logo.width, Math.max(sx0 + 1, Math.ceil(x1)));
  const sy1 = Math.min(logo.height, Math.max(sy0 + 1, Math.ceil(y1)));
  // Subsample stride for large sizes to keep 256px generation fast while preserving smooth anti-aliasing
  const stepX = Math.max(1, Math.floor((sx1 - sx0) / 4));
  const stepY = Math.max(1, Math.floor((sy1 - sy0) / 4));
  let aSum = 0;
  let lSum = 0;
  let n = 0;
  for (let y = sy0; y < sy1; y += stepY) {
    for (let x = sx0; x < sx1; x += stepX) {
      const idx = (y * logo.width + x) * 4;
      const a = logo.data[idx + 3];
      const l = 0.2126 * logo.data[idx] + 0.7152 * logo.data[idx + 1] + 0.0722 * logo.data[idx + 2];
      aSum += a;
      lSum += l * a;
      n += 1;
    }
  }
  if (!n || aSum <= 0) return { light: 0, alpha: 0 };
  return { light: lSum / aSum, alpha: aSum / n };
}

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
 * Deterministically render a square RGBA PNG badge at `size` derived from the current
 * title-bar logo (`public/assets/jackalope-mono-idle.png`), tinted for (theme, chroma, well).
 */
export function renderThemedIconPng({ size = 64, theme = DEFAULT_THEME, chroma = DEFAULT_CHROMA, well = DEFAULT_WELL } = {}) {
  const logo = loadCurrentLogoRgba();
  const accentHex = normalizeHexColor(chroma, DEFAULT_CHROMA);
  const wellHex = normalizeHexColor(well, DEFAULT_WELL);
  const [ar, ag, ab] = parseRgb(accentHex);
  const [wr, wg, wb] = parseRgb(wellHex);
  const targetLum = 0.2126 * ar + 0.7152 * ag + 0.0722 * ab;
  const wellLum = 0.2126 * wr + 0.7152 * wg + 0.0722 * wb;
  const isLightWell = wellLum > 128;
  const themeKey = sanitizeThemeId(theme);
  let themeHash = 0;
  for (let i = 0; i < themeKey.length; i += 1) themeHash = ((themeHash * 31) + themeKey.charCodeAt(i)) & 0xff;

  const scale = size / 64;
  const pad = Math.max(0, Math.round(2.5 * scale));
  const wBox = size - pad * 2;
  const r = Math.max(2, Math.round(wBox * 0.24));
  const border = Math.max(1, Math.round(2.5 * scale));
  // Match ui-tools.mjs updateAppIcon inner = w * 0.82 centered
  const inner = wBox * 0.82;
  const innerLeft = (size - inner) / 2;
  const innerTop = (size - inner) / 2;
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
      // Well background with 1px subtle interior pixel encoding theme identity
      const cornerDot = (x === minC + r && y === minC + border + 1);
      let outR = cornerDot ? ((wr + themeHash) & 0xff) : wr;
      let outG = wg;
      let outB = wb;

      if (x >= innerLeft && x < innerLeft + inner && y >= innerTop && y < innerTop + inner) {
        const sx0 = ((x - innerLeft) / inner) * logo.width;
        const sy0 = ((y - innerTop) / inner) * logo.height;
        const sx1 = ((x + 1 - innerLeft) / inner) * logo.width;
        const sy1 = ((y + 1 - innerTop) / inner) * logo.height;
        const { light, alpha } = sampleLogoBox(logo, sx0, sy0, sx1, sy1);
        if (alpha > 0) {
          const a = alpha / 255;
          const tint = isLightWell
            ? (ch) => ch * (0.35 + 0.65 * (light / 255))
            : (ch) => (light <= targetLum && targetLum > 0
              ? ch * light / targetLum
              : ch + (255 - ch) * (light - targetLum) / (255 - targetLum || 1));
          const fgR = Math.max(0, Math.min(255, tint(ar)));
          const fgG = Math.max(0, Math.min(255, tint(ag)));
          const fgB = Math.max(0, Math.min(255, tint(ab)));
          outR = Math.round(fgR * a + outR * (1 - a));
          outG = Math.round(fgG * a + outG * (1 - a));
          outB = Math.round(fgB * a + outB * (1 - a));
        }
      }

      raw[idx] = outR;
      raw[idx + 1] = outG;
      raw[idx + 2] = outB;
      raw[idx + 3] = 255;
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
