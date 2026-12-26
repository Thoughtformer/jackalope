import assert from 'node:assert/strict';
import test from 'node:test';
import { isLightColor, presets, relativeLuminance } from '../public/theme-editor.mjs';
import { buildTerminalThemeFromTokens } from '../public/terminal-theme.mjs';
import { decodePngRgba, renderThemedIconPng } from '../src/themed-icon.mjs';

function contrastRatio(hexA, hexB) {
  const la = relativeLuminance(hexA);
  const lb = relativeLuminance(hexB);
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}

function rgbDistance(hexA, hexB) {
  const a = [1, 3, 5].map((i) => parseInt(hexA.slice(i, i + 2), 16));
  const b = [1, 3, 5].map((i) => parseInt(hexB.slice(i, i + 2), 16));
  return Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
}

const SURFACES = ['background', 'surface', 'surface-raised', 'well'];

test('all 15 presets (10 existing + 5 new) exist with expected ids and names', () => {
  const expected = {
    'green-crt': 'Green CRT Theme',
    'default-dark': 'Default Dark',
    'high-contrast': 'High Contrast',
    midnight: 'Midnight',
    'herdr-inspired': 'Herdr-inspired',
    synthwave: 'Synthwave',
    'cyberpunk-neon': 'Cyberpunk Neon',
    nord: 'Nord',
    dracula: 'Dracula',
    'tokyo-night': 'Tokyo Night',
    'field-notebook': 'Field Notebook',
    daylight: 'Daylight',
    'high-desert': 'High Desert',
    observatory: 'Observatory',
    risograph: 'Risograph',
  };
  for (const [id, name] of Object.entries(expected)) {
    assert.ok(presets[id], `missing preset ${id}`);
    assert.equal(presets[id].name, name);
  }
  assert.ok(Object.values(presets).some((p) => isLightColor(p.colors.background)), 'at least one light theme');
});

test('every preset meets WCAG contrast and role-separation acceptance criteria', () => {
  for (const [id, preset] of Object.entries(presets)) {
    const c = preset.colors;

    for (const surf of SURFACES) {
      const inkCr = contrastRatio(c.ink, c[surf]);
      assert.ok(inkCr >= 7, `${id}: ink (${c.ink}) on ${surf} (${c[surf]}) = ${inkCr.toFixed(2)} < 7`);

      const mutedCr = contrastRatio(c.muted, c[surf]);
      assert.ok(mutedCr >= 4.5, `${id}: muted (${c.muted}) on ${surf} (${c[surf]}) = ${mutedCr.toFixed(2)} < 4.5`);

      const phosphorCr = contrastRatio(c.phosphor, c[surf]);
      assert.ok(phosphorCr >= 4.5, `${id}: phosphor (${c.phosphor}) on ${surf} (${c[surf]}) = ${phosphorCr.toFixed(2)} < 4.5`);
    }

    const pInkCr = contrastRatio(c['phosphor-ink'], c.phosphor);
    assert.ok(pInkCr >= 4.5, `${id}: phosphor-ink on phosphor = ${pInkCr.toFixed(2)} < 4.5`);

    const inkDimCr = contrastRatio(c.ink, c['phosphor-dim']);
    assert.ok(inkDimCr >= 4.5, `${id}: ink on phosphor-dim = ${inkDimCr.toFixed(2)} < 4.5`);

    const attnCr = contrastRatio(c.attention, c.background);
    assert.ok(attnCr >= 4.5, `${id}: attention on background = ${attnCr.toFixed(2)} < 4.5`);

    const probCr = contrastRatio(c.problem, c.background);
    assert.ok(probCr >= 4.5, `${id}: problem on background = ${probCr.toFixed(2)} < 4.5`);

    const lineStrongCr = contrastRatio(c['line-strong'], c.background);
    assert.ok(lineStrongCr >= 3, `${id}: line-strong on background = ${lineStrongCr.toFixed(2)} < 3`);

    const distAttnProb = rgbDistance(c.attention, c.problem);
    assert.ok(distAttnProb >= 70, `${id}: attention (${c.attention}) too close to problem (${c.problem}), dist=${Math.round(distAttnProb)}`);

    const distAttnPhos = rgbDistance(c.attention, c.phosphor);
    assert.ok(distAttnPhos >= 70, `${id}: attention (${c.attention}) too close to phosphor (${c.phosphor}), dist=${Math.round(distAttnPhos)}`);
  }
});

test('light themes produce legible terminal palettes and high-contrast themed icons', () => {
  for (const id of ['field-notebook', 'daylight', 'risograph']) {
    const preset = presets[id];
    assert.equal(isLightColor(preset.colors.background), true, `${id} should be light`);

    const term = buildTerminalThemeFromTokens(preset.colors, id);
    assert.ok(contrastRatio(term.foreground, term.background) >= 7, `${id} terminal fg/bg`);
    assert.ok(contrastRatio(term.cursor, term.background) >= 4.5, `${id} terminal cursor/bg`);
    assert.ok(contrastRatio(term.black, term.background) >= 7, `${id} terminal black/bg`);
    assert.ok(contrastRatio(term.white, term.background) >= 3, `${id} terminal white/bg`);

    // Themed icon on a light well must not wash out to white
    const png = renderThemedIconPng({ size: 64, theme: id, chroma: preset.logo, well: preset.colors.well });
    const rgba = decodePngRgba(png);
    const centerIdx = (32 * rgba.width + 32) * 4;
    const hexAt = (i) => '#' + [rgba.data[i], rgba.data[i + 1], rgba.data[i + 2]].map((n) => n.toString(16).padStart(2, '0')).join('');
    let darkest = 1;
    for (let y = 12; y < 52; y += 1) {
      for (let x = 12; x < 52; x += 1) {
        const l = relativeLuminance(hexAt((y * rgba.width + x) * 4));
        if (l < darkest) darkest = l;
      }
    }
    const wellLum = relativeLuminance(preset.colors.well);
    const iconContrast = (wellLum + 0.05) / (darkest + 0.05);
    assert.ok(iconContrast >= 4.5, `${id} icon silhouette contrast on light well = ${iconContrast.toFixed(2)} < 4.5 (center=${hexAt(centerIdx)})`);
  }
});
