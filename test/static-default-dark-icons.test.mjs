import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import zlib from 'node:zlib';
import { MULTI_ICON_SIZES } from '../src/themed-icon.mjs';

const PNG_SIG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

/**
 * Pure Node stdlib PNG decoder returning dimensions and average RGB of non-background opaque pixels.
 * @param {Buffer} buf
 */
function analyzePngForeground(buf) {
  assert.ok(buf.subarray(0, 8).equals(PNG_SIG), 'Must be a valid PNG');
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
  const raw = zlib.inflateSync(Buffer.concat(idats));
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
  let rSum = 0;
  let gSum = 0;
  let bSum = 0;
  let count = 0;
  for (let i = 0; i < width * height; i += 1) {
    const r = recon[i * bpp];
    const g = bpp >= 3 ? recon[i * bpp + 1] : r;
    const b = bpp >= 3 ? recon[i * bpp + 2] : r;
    const a = bpp === 4 ? recon[i * bpp + 3] : bpp === 2 ? recon[i * bpp + 1] : 255;
    // Exclude transparent pixels and dark well background (#0c0e12 => r+g+b = 44)
    if (a > 40 && (r + g + b) > 90) {
      rSum += r;
      gSum += g;
      bSum += b;
      count += 1;
    }
  }
  assert.ok(count > 0, `Expected visible foreground pixels in ${width}x${height} PNG`);
  return {
    width,
    height,
    count,
    avgR: rSum / count,
    avgG: gSum / count,
    avgB: bSum / count,
  };
}

/** @param {{ avgR: number, avgG: number, avgB: number }} stats @param {string} label */
function assertDefaultDarkBlue(stats, label) {
  assert.ok(
    stats.avgB > stats.avgG && stats.avgG > stats.avgR && (stats.avgB - stats.avgG) > 30,
    `${label}: expected default-dark blue (#68b8ff) foreground (B > G > R), got RGB(${stats.avgR.toFixed(1)}, ${stats.avgG.toFixed(1)}, ${stats.avgB.toFixed(1)})`,
  );
}

test('desktop/jackalope.ico contains all required sizes (16..256) in default-dark blue, not green', async () => {
  const ico = await fs.readFile(path.resolve('desktop/jackalope.ico'));
  assert.equal(ico.readUInt16LE(0), 0, 'ICO reserved word');
  assert.equal(ico.readUInt16LE(2), 1, 'ICO type');
  const count = ico.readUInt16LE(4);
  assert.equal(count, MULTI_ICON_SIZES.length, `ICO must contain ${MULTI_ICON_SIZES.length} sizes`);

  const foundSizes = [];
  for (let i = 0; i < count; i += 1) {
    const off = 6 + i * 16;
    const w = ico[off] || 256;
    const h = ico[off + 1] || 256;
    const size = ico.readUInt32LE(off + 8);
    const imgOff = ico.readUInt32LE(off + 12);
    assert.equal(w, h, `Entry ${i} must be square`);
    foundSizes.push(w);
    const stats = analyzePngForeground(ico.subarray(imgOff, imgOff + size));
    assert.equal(stats.width, w);
    assert.equal(stats.height, h);
    assertDefaultDarkBlue(stats, `desktop/jackalope.ico ${w}x${h}`);
  }
  assert.deepEqual(foundSizes, [...MULTI_ICON_SIZES], 'ICO must include 16, 24, 32, 48, 64, 128, 256');
});

test('public/jackalope.png and public/assets/jackalope-leap.png are default-dark blue, not green', async () => {
  for (const rel of ['public/jackalope.png', 'public/assets/jackalope-leap.png']) {
    const buf = await fs.readFile(path.resolve(rel));
    const stats = analyzePngForeground(buf);
    assertDefaultDarkBlue(stats, rel);
  }
});

test('build.ps1 and package-release.ps1 reference only desktop/jackalope.ico and no source file references removed green assets', async () => {
  const buildPs1 = await fs.readFile(path.resolve('desktop/build.ps1'), 'utf8');
  const pkgPs1 = await fs.readFile(path.resolve('desktop/package-release.ps1'), 'utf8');
  assert.ok(buildPs1.includes("Join-Path $PSScriptRoot 'jackalope.ico'"));
  assert.ok(buildPs1.includes('/win32icon:$icon'));
  assert.ok(buildPs1.includes('Resolve-ThemedIconLocation -ProjectRoot $project -FallbackIcon $icon'));
  assert.ok(pkgPs1.includes("Join-Path $PSScriptRoot 'jackalope.ico'"));

  const removed = ['jackalope.webp', 'jackalope-idle.png', 'ui-brand.png'];
  for (const file of removed) {
    const exists = await fs.access(path.resolve(file === 'jackalope-idle.png' ? `public/assets/${file}` : `public/${file}`))
      .then(() => true, () => false);
    assert.equal(exists, false, `Removed old green asset must not exist: ${file}`);
  }

  const walk = async (dir) => {
    const out = [];
    for (const entry of await fs.readdir(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (entry.name === 'vendor') continue;
        out.push(...await walk(full));
      } else if (/\.(mjs|js|html|css|ps1|cs|json)$/i.test(entry.name)) {
        out.push(full);
      }
    }
    return out;
  };

  for (const rootDir of ['src', 'public', 'desktop']) {
    for (const file of await walk(path.resolve(rootDir))) {
      const text = await fs.readFile(file, 'utf8');
      for (const oldAsset of removed) {
        assert.ok(!text.includes(oldAsset), `${path.relative(process.cwd(), file)} must not reference removed asset ${oldAsset}`);
      }
    }
  }
});
