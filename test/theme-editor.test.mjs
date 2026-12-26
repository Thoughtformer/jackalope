import test from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_LOGO_CHROMA, isLightColor, normalizeTheme, parsePalette, presets, tokenNames } from '../public/theme-editor.mjs';

test('theme presets cover all tokens with lowercase 6-digit hex colors', () => {
  assert.ok(Object.keys(presets).length >= 15);
  assert.equal(isLightColor(presets.daylight.colors.background), true);
  assert.equal(isLightColor(presets['default-dark'].colors.background), false);
  for (const [id, preset] of Object.entries(presets)) {
    assert.equal(typeof preset.name, 'string', `${id} name`);
    assert.match(preset.logo, /^#[0-9a-f]{6}$/, `${id} logo`);
    for (const token of tokenNames) {
      assert.match(preset.colors[token], /^#[0-9a-f]{6}$/, `${id}.${token}`);
    }
  }
});

test('normalizeTheme merges defaults, lowercases hex, and rejects malformed inputs', () => {
  const normalized = normalizeTheme({ colors: { well: '#ABCDEF', phosphor: '#123456' }, logo: '#FF00AA' });
  assert.equal(normalized.colors.well, '#abcdef');
  assert.equal(normalized.colors.phosphor, '#123456');
  assert.equal(normalized.colors.background, presets['default-dark'].colors.background);
  assert.equal(normalized.logo, '#ff00aa');

  const withDefaultLogo = normalizeTheme({ colors: {} });
  assert.equal(withDefaultLogo.logo, DEFAULT_LOGO_CHROMA);

  assert.throws(() => normalizeTheme(null), /Invalid theme structure/);
  assert.throws(() => normalizeTheme({ colors: [] }), /Invalid theme structure/);
  assert.throws(() => normalizeTheme({ colors: { well: '#123' } }), /Invalid color for well/);
  assert.throws(() => normalizeTheme({ colors: {}, logo: 'green' }), /Invalid logo color/);
});

test('parsePalette supports txt/hex, json, and gpl with 3-digit expansion and deduping', () => {
  assert.deepEqual(parsePalette('#fff, 000\n#FFFFFF\n#0a1b2c', 'txt'), ['#ffffff', '#000000', '#0a1b2c']);
  assert.deepEqual(parsePalette(JSON.stringify(['#abc', '#AABBCC']), 'json'), ['#aabbcc']);
  assert.deepEqual(parsePalette(JSON.stringify({ colors: ['#112233', '#445566'] }), 'json'), ['#112233', '#445566']);
  const gpl = '\uFEFFGIMP Palette\nName: Test\nColumns: 2\n# comment\n255 0 15 Redish\n0 16 255 Blue\n';
  assert.deepEqual(parsePalette(gpl, 'gpl'), ['#ff000f', '#0010ff']);

  assert.throws(() => parsePalette('', 'txt'), /Invalid palette/);
  assert.throws(() => parsePalette('not-a-color', 'txt'), /Invalid palette/);
  assert.throws(() => parsePalette('GIMP Palette\n300 0 0 Bad', 'gpl'), /Invalid palette/);
  assert.throws(() => parsePalette('No header\n0 0 0', 'gpl'), /Invalid palette/);
  assert.throws(() => parsePalette('{}', 'json'), /Invalid palette/);
});
