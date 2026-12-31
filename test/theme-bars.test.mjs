import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { createUsageHelpers } from '../public/app-helpers.mjs';
import { presets, usageRoles } from '../public/theme-editor.mjs';
import { startWorkspace } from '../src/server.mjs';
import { browserSession } from '../src/test-browser.mjs';
import { decodePngRgba } from '../src/themed-icon.mjs';
import { removeTemp } from './remove-temp.mjs';

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');

function makeFakeItem(tag, text = '', className = '') {
  return {
    tag,
    textContent: text ?? '',
    className: className ?? '',
    dataset: {},
    title: '',
    attrs: {},
    children: [],
    style: {
      props: {},
      setProperty(k, v) { this.props[k] = v; },
    },
    setAttribute(k, v) { this.attrs[k] = v; },
    append(...nodes) { this.children.push(...nodes); },
  };
}

function sampleDominantChromaticPixel(rgba, { x0, y0, x1, y1 }) {
  let best = null;
  let bestScore = -1;
  const minX = Math.max(0, Math.floor(x0));
  const maxX = Math.min(rgba.width - 1, Math.ceil(x1));
  const minY = Math.max(0, Math.floor(y0));
  const maxY = Math.min(rgba.height - 1, Math.ceil(y1));
  for (let y = minY; y <= maxY; y += 1) {
    for (let x = minX; x <= maxX; x += 1) {
      const idx = (y * rgba.width + x) * 4;
      const r = rgba.data[idx];
      const g = rgba.data[idx + 1];
      const b = rgba.data[idx + 2];
      const spread = Math.max(r, g, b) - Math.min(r, g, b);
      if (spread > bestScore) {
        bestScore = spread;
        best = [r, g, b];
      }
    }
  }
  return best;
}

function rgbDist(a, b) {
  return Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
}

test('usageBar, range sliders, and meter CSS use only theme tokens with no hard-coded hues, and low vs full differ', async () => {
  const appHelpersSrc = await readFile(join(REPO_ROOT, 'public', 'app-helpers.mjs'), 'utf8');
  const styleSrc = await readFile(join(REPO_ROOT, 'public', 'style.css'), 'utf8');

  const usageBarBlock = appHelpersSrc.slice(
    appHelpersSrc.indexOf('function usageBar('),
    appHelpersSrc.indexOf('function updateDogieUsage('),
  );
  assert.ok(usageBarBlock.length > 50);
  assert.doesNotMatch(usageBarBlock, /\bhsl\(|\bhsla\(|\brgb\(|\brgba\(|#[0-9a-f]{3,8}\b/i, 'no hard-coded color in usageBar');

  const sliderBlock = styleSrc.slice(
    styleSrc.indexOf('input[type="range"] {'),
    styleSrc.indexOf('h1, h2, h3, p {'),
  );
  const meterBlock = styleSrc.slice(
    styleSrc.indexOf('meter {'),
    styleSrc.indexOf('.usage-quota {'),
  );
  const usageCssLine = styleSrc.split(/\r?\n/).find((line) => line.startsWith('.usage-bar '));
  assert.ok(sliderBlock.includes('::-webkit-slider-runnable-track') && sliderBlock.includes('::-webkit-slider-thumb'));
  assert.ok(meterBlock.includes('::-webkit-meter-optimum-value') && meterBlock.includes('::-webkit-meter-even-less-good-value'));
  assert.ok(usageCssLine);
  for (const [label, block] of [['slider CSS', sliderBlock], ['meter CSS', meterBlock], ['usage-bar CSS', usageCssLine]]) {
    assert.doesNotMatch(block, /\bhsl\(|\bhsla\(|\brgb\(|\brgba\(|#[0-9a-f]{3,8}\b/i, `no hard-coded hue in ${label}`);
    assert.match(block, /var\(--/, `${label} must reference theme tokens`);
  }

  const helpers = createUsageHelpers({
    list: (v) => (Array.isArray(v) ? v : []),
    item: makeFakeItem,
    state: { usage: [] },
    usageSettings: () => ({}),
    when: (v) => String(v),
    $: () => null,
  });

  const full = helpers.usageBar(95);
  const mid = helpers.usageBar(45);
  const low = helpers.usageBar(8);

  // One solid colour per bar, walking through the theme's own colours as the usage runs out.
  const color = (percent) => helpers.usageBar(percent).style.props['--usage-color'];
  assert.equal(full.style.props['--usage-color'], 'color-mix(in oklch var(--usage-turn), var(--usage-full) 100%, var(--usage-mid))');
  assert.equal(color(55), 'color-mix(in oklch var(--usage-turn), var(--usage-full) 50%, var(--usage-mid))');
  assert.equal(mid.style.props['--usage-color'], 'color-mix(in oklch var(--usage-turn), var(--usage-full) 17%, var(--usage-mid))');
  assert.equal(color(25), 'color-mix(in oklch, var(--usage-mid) 50%, var(--usage-low))');
  assert.equal(low.style.props['--usage-color'], 'color-mix(in oklch, var(--usage-mid) 0%, var(--usage-low))');

  // In every theme the two ends are clearly different colours.
  for (const [id, { colors }] of Object.entries(presets)) {
    const roles = usageRoles(colors);
    assert.equal(roles.low, 'problem');
    assert.notEqual(colors[roles.full], colors[roles.mid], `${id} full and mid differ`);
    assert.notEqual(colors[roles.full], colors.problem, `${id} full and low differ`);
  }
  assert.equal(usageRoles(presets.dracula.colors).full, 'olive', 'a purple accent is too near pink, so green is used');
  assert.equal(usageRoles(presets.daylight.colors).turn, 'decreasing hue', 'blue to amber goes through green');
});

test('live browser: range sliders, usage bars, and <meter> bars update across preset and custom themes without reload + save design screenshots', { skip: process.platform !== 'win32', timeout: 60000 }, async () => {
  const dir = await mkdtemp(join(tmpdir(), 'jackalope-theme-bars-'));
  const workspaceRoot = join(dir, 'workspace');
  const stateDirectory = join(dir, 'state');
  const designDir = join(REPO_ROOT, '.agent', 'design', 'theme-bars');
  await mkdir(workspaceRoot, { recursive: true });
  await mkdir(stateDirectory, { recursive: true });
  await mkdir(designDir, { recursive: true });

  const futureDay = new Date(Date.now() + 4 * 3600_000).toISOString();
  const futureWeek = new Date(Date.now() + 4 * 86400_000).toISOString();
  const quotaByProvider = {
    codex: { day: 94, week: 82 },
    grok: { day: 46, week: 60 },
    gemini: { day: 8, week: 16 },
  };

  const runtime = await startWorkspace({
    port: 0,
    workspaceRoot,
    stateDirectory,
    quotaPollMs: 3600_000,
    adapters: {
      discoverProviders: async () => [
        { id: 'codex', label: 'OpenAI Codex', mode: 'cli', installed: true, available: true, version: '0.1.0', usagePoll: true },
        { id: 'grok', label: 'Grok Build', mode: 'cli', installed: true, available: true, version: '1.0.0', usagePoll: true },
        { id: 'gemini', label: 'Google Antigravity', mode: 'cli', installed: true, available: true, version: '1.5.25', usagePoll: true },
      ],
      readProviderQuota: async (providerId) => {
        const q = quotaByProvider[providerId] ?? { day: 50, week: 50 };
        return {
          providerId,
          status: 'known',
          remainingPercent: q.day,
          checkedAt: new Date().toISOString(),
          limitReached: false,
          windows: [
            { label: 'Daily', durationMinutes: 1440, remainingPercent: q.day, resetAt: futureDay },
            { label: 'Weekly', durationMinutes: 10080, remainingPercent: q.week, resetAt: futureWeek },
          ],
        };
      },
    },
  });

  let browser;
  try {
    // Refresh provider quota so Usage table and Dogie bars show realistic full (94%), mid (46%), and low (8%) bars.
    await fetch(`${runtime.origin}/api/control`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: runtime.origin, 'x-jackalope-token': runtime.token },
      body: JSON.stringify({ action: 'provider.refresh' }),
    });
    for (const id of ['codex', 'grok', 'gemini']) {
      await fetch(`${runtime.origin}/api/control`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', origin: runtime.origin, 'x-jackalope-token': runtime.token },
        body: JSON.stringify({ action: 'preference.save', preferences: { usageSettings: { [id]: { showUnderAgent: true } } } }),
      });
    }

    browser = await browserSession(join(dir, 'edge'));
    const { cdp, evaluate, wait } = browser;
    await cdp('Page.addScriptToEvaluateOnNewDocument', {
      source: `
        try {
          localStorage.setItem('jackalope-setup-choice', 'skipped');
          localStorage.setItem('jackalope-skip-splash', 'true');
        } catch {}
      `,
    });
    await cdp('Emulation.setDeviceMetricsOverride', { width: 1360, height: 900, deviceScaleFactor: 1, mobile: false });
    await cdp('Page.navigate', { url: runtime.bootstrapUrl });

    await wait('Boolean(document.querySelector("#workbench-panes .workbench-pane"))', 'workbench mounted');
    await evaluate('if (document.getElementById("guided-setup-dialog")?.open) document.querySelector(".guided-setup-skip")?.click()');

    // Mount a <meter> diagnostic row inside the Usage panel so <meter> full/mid/low states are also rendered & pixel-verified live.
    await evaluate(`(() => {
      const panel = document.querySelector('#usage')?.parentElement;
      if (!panel) return;
      const box = document.createElement('div');
      box.id = 'meter-proof';
      box.style.marginTop = '12px';
      box.innerHTML = [
        ['Full', 92],
        ['Mid', 46],
        ['Low', 10],
      ].map(([label, val]) =>
        '<div class="meter-row"><span>' + label + '</span>' +
        '<meter min="0" max="100" low="25" high="65" optimum="100" value="' + val + '"></meter>' +
        '<span>' + val + '% left</span></div>'
      ).join('');
      panel.append(box);
    })()`);

    const capturePng = async (outPath) => {
      const { data } = await cdp('Page.captureScreenshot', { format: 'png' });
      const buf = Buffer.from(data, 'base64');
      if (outPath) await writeFile(outPath, buf);
      return decodePngRgba(buf);
    };

    const setThemeLive = async (themeId) => {
      await evaluate(`(() => {
        document.querySelector('button[data-view="activity"]').click();
      })()`);
      await wait('!document.getElementById("view-activity").hidden', 'Settings visible');
      await evaluate(`(() => {
        const sel = document.querySelector('.theme-select-label select');
        sel.value = ${JSON.stringify(themeId)};
        sel.dispatchEvent(new Event('change', { bubbles: true }));
      })()`);
      await wait(`document.documentElement.dataset.theme === ${JSON.stringify(themeId)}`, `theme ${themeId} active`);
    };

    const inspectTheme = async (themeId) => {
      await setThemeLive(themeId);
      // Scroll alerts sliders into view in Settings and capture Settings screenshot.
      const sliderBox = await evaluate(`(() => {
        const slider = document.querySelector('.alert-type-row input[type="range"]');
        slider.scrollIntoView({ block: 'center' });
        const r = slider.getBoundingClientRect();
        return { x0: r.left, y0: r.top, x1: r.right, y1: r.bottom };
      })()`);
      const settingsPng = await capturePng(join(designDir, `settings-${themeId}.png`));
      const sliderColor = sampleDominantChromaticPixel(settingsPng, sliderBox);

      // Switch to Accounts -> Usage without reloading and capture Usage + <meter> screenshot.
      await evaluate('document.querySelector(\'button[data-view="providers"]\').click()');
      await wait('!document.getElementById("view-providers").hidden && document.querySelectorAll("#usage .usage-bar").length >= 6', 'Usage bars rendered');
      const barInfo = await evaluate(`(() => {
        const bars = [...document.querySelectorAll('#usage .usage-bar')];
        const fullBar = bars[0]; // Codex Daily 94%
        const lowBar = bars[4];  // Antigravity Daily 8%
        const meters = [...document.querySelectorAll('#meter-proof meter')];
        const rect = (el) => { const r = el.getBoundingClientRect(); return { x0: r.left + 2, y0: r.top + 2, x1: r.right - 2, y1: r.bottom - 2 }; };
        return {
          fullBg: getComputedStyle(fullBar).backgroundImage,
          lowBg: getComputedStyle(lowBar).backgroundImage,
          fullRect: rect(fullBar),
          lowRect: rect(lowBar),
          meterFullRect: rect(meters[0]),
          meterLowRect: rect(meters[2]),
        };
      })()`);
      const usagePng = await capturePng(join(designDir, `usage-${themeId}.png`));
      return {
        sliderColor,
        fullBg: barInfo.fullBg,
        lowBg: barInfo.lowBg,
        fullBarPixel: sampleDominantChromaticPixel(usagePng, barInfo.fullRect),
        lowBarPixel: sampleDominantChromaticPixel(usagePng, barInfo.lowRect),
        meterFullPixel: sampleDominantChromaticPixel(usagePng, barInfo.meterFullRect),
        meterLowPixel: sampleDominantChromaticPixel(usagePng, barInfo.meterLowRect),
      };
    };

    const greenCrt = await inspectTheme('green-crt');
    const daylight = await inspectTheme('daylight');

    // Verify all 4 screenshots exist under .agent/design/theme-bars/.
    for (const file of ['settings-green-crt.png', 'usage-green-crt.png', 'settings-daylight.png', 'usage-daylight.png']) {
      assert.equal(existsSync(join(designDir, file)), true, `saved ${file}`);
    }

    // Full vs low differ in both computed gradient and painted pixels within each theme.
    assert.notEqual(greenCrt.fullBg, greenCrt.lowBg, 'green-crt full vs low usage-bar computed gradient differs');
    assert.notEqual(daylight.fullBg, daylight.lowBg, 'daylight full vs low usage-bar computed gradient differs');
    assert.ok(rgbDist(greenCrt.fullBarPixel, greenCrt.lowBarPixel) > 60, `green-crt full vs low usage-bar pixel diff (${greenCrt.fullBarPixel} vs ${greenCrt.lowBarPixel})`);
    assert.ok(rgbDist(daylight.fullBarPixel, daylight.lowBarPixel) > 60, `daylight full vs low usage-bar pixel diff (${daylight.fullBarPixel} vs ${daylight.lowBarPixel})`);
    assert.ok(rgbDist(greenCrt.meterFullPixel, greenCrt.meterLowPixel) > 60, `green-crt full vs low <meter> pixel diff (${greenCrt.meterFullPixel} vs ${greenCrt.meterLowPixel})`);
    assert.ok(rgbDist(daylight.meterFullPixel, daylight.meterLowPixel) > 60, `daylight full vs low <meter> pixel diff (${daylight.meterFullPixel} vs ${daylight.meterLowPixel})`);

    // Switching themes without reload updates range sliders, usage bars, and <meter> bars.
    assert.ok(rgbDist(greenCrt.sliderColor, daylight.sliderColor) > 60, `slider colors changed across themes (${greenCrt.sliderColor} vs ${daylight.sliderColor})`);
    assert.notEqual(greenCrt.fullBg, daylight.fullBg, 'usage-bar computed gradient updated across themes without reload');
    assert.ok(rgbDist(greenCrt.fullBarPixel, daylight.fullBarPixel) > 60, 'usage-bar pixels updated across themes');
    assert.ok(rgbDist(greenCrt.meterFullPixel, daylight.meterFullPixel) > 60, '<meter> pixels updated across themes');

    // Custom theme token edit (live color input in Settings, no reload) updates existing usage bars & sliders immediately.
    await evaluate(`(() => {
      document.querySelector('button[data-view="activity"]').click();
      const phosphorInput = document.querySelector('.theme-token input[aria-label="phosphor"]');
      const brightInput = document.querySelector('.theme-token input[aria-label="phosphor-bright"]');
      phosphorInput.value = '#ff6600';
      phosphorInput.dispatchEvent(new Event('input', { bubbles: true }));
      brightInput.value = '#ffaa00';
      brightInput.dispatchEvent(new Event('input', { bubbles: true }));
      document.querySelector('button[data-view="providers"]').click();
    })()`);
    const customFullBg = await evaluate('getComputedStyle(document.querySelector("#usage .usage-bar")).backgroundImage');
    assert.notEqual(customFullBg, daylight.fullBg, 'custom theme token change immediately updates existing usage bars without reload');
    assert.equal(browser.errors.length, 0, `browser runtime errors: ${JSON.stringify(browser.errors)}`);
  } finally {
    if (browser) await browser.close();
    await runtime.close();
    await removeTemp(dir);
  }
});
