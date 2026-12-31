import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startWorkspace } from '../src/server.mjs';
import { browserSession } from '../src/test-browser.mjs';
import { spawnSync } from 'node:child_process';
import { herdrExecutable } from '../src/terminal-backends.mjs';
import { removeTemp } from './remove-temp.mjs';

// The shell prompt these tests wait for comes from the hc terminal engine; CI runners do not have it.
const needsTerminalEngine = process.platform !== 'win32' ? 'Windows only'
  : spawnSync(herdrExecutable(), ['--version'], { windowsHide: true }).status !== 0 && 'hc is not installed';

const stubNode = () => ({
  style: { setProperty() {} },
  dataset: {},
  hidden: true,
  addEventListener() {},
  getBoundingClientRect: () => ({ left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0 }),
  querySelectorAll: () => [],
  querySelector: () => null,
});

globalThis.document ??= {
  documentElement: stubNode(),
  body: stubNode(),
  getElementById: () => stubNode(),
  querySelector: () => null,
  querySelectorAll: () => [],
  addEventListener() {},
};
globalThis.localStorage ??= {
  getItem: () => null,
  setItem() {},
};
globalThis.Image ??= class {
  set src(_v) {}
  decode() { return new Promise(() => {}); }
};
globalThis.window ??= {};

const { buildAgentHoursDisplay, buildDogiesRenderState } = await import('../public/ui-tools.mjs');

test('showDogieRunTime toggle shows run time for every running agent regardless of startedAt history and hides when off', () => {
  const now = 1_700_000_060_000;
  const paneA = { id: 'pane-a' };
  const paneB = { id: 'pane-b' };
  const entries = [
    { pane: paneA, agent: 'claude', name: 'Claude Code', startedAt: now - 45_000, activity: now - 1000, working: true },
    { pane: paneB, agent: 'codex', name: 'Codex', startedAt: 0, activity: 0, working: false },
  ];

  const on = buildDogiesRenderState({
    groupId: 'r1',
    folder: 'demo',
    entries,
    showYolo: false,
    showRuntime: true,
    showAgentHours: false,
    focusedPane: paneA,
    now,
  });
  assert.equal(on.display[0].runtimeLabel, 'running 45s');
  assert.equal(on.display[1].runtimeLabel, 'running 0s');
  assert.ok(on.display[1].startedAt > 0);

  const off = buildDogiesRenderState({
    groupId: 'r1',
    folder: 'demo',
    entries,
    showYolo: false,
    showRuntime: false,
    showAgentHours: false,
    focusedPane: paneA,
    now,
  });
  assert.equal(off.display[0].runtimeLabel, '');
  assert.equal(off.display[0].startedAt, 0);
  assert.equal(off.display[1].runtimeLabel, '');
  assert.equal(off.display[1].startedAt, 0);
  assert.notEqual(on.signature, off.signature);
});

test('showAgentHoursCounter toggle renders immediately at 0s when ticked on and is absent when off', () => {
  const now = 1_700_000_060_000;
  const on = buildAgentHoursDisplay({ enabled: true, daysMap: {}, now });
  assert.ok(on);
  assert.equal(on.text, 'Agent time today 0s');
  assert.equal(on.todayMs, 0);

  const off = buildAgentHoursDisplay({ enabled: false, daysMap: {}, now });
  assert.equal(off, null);
});

test('renderDogies signature changes whenever either toggle flips even with no entries', () => {
  const base = {
    groupId: 'r1',
    folder: 'demo',
    entries: [],
    showYolo: false,
    focusedPane: null,
    now: 1_700_000_000_000,
  };
  const bothOff = buildDogiesRenderState({ ...base, showRuntime: false, showAgentHours: false });
  const runtimeOn = buildDogiesRenderState({ ...base, showRuntime: true, showAgentHours: false });
  const hoursOn = buildDogiesRenderState({ ...base, showRuntime: false, showAgentHours: true });
  const bothOn = buildDogiesRenderState({ ...base, showRuntime: true, showAgentHours: true });

  const unique = new Set([bothOff.signature, runtimeOn.signature, hoursOn.signature, bothOn.signature]);
  assert.equal(unique.size, 4);
});

test('preferences toggles show Dogie run time and agent-hours immediately on input', { skip: needsTerminalEngine }, async () => {
  const dir = await mkdtemp(join(tmpdir(), 'jackalope-dogies-toggles-'));
  const workspaceRoot = join(dir, 'workspace');
  const stateDirectory = join(dir, 'state');
  await mkdir(workspaceRoot, { recursive: true });
  await mkdir(stateDirectory, { recursive: true });
  const runtime = await startWorkspace({
    port: 0,
    workspaceRoot,
    stateDirectory,
    adapters: { discoverProviders: async () => [] },
  });
  let browser;
  try {
    browser = await browserSession(join(dir, 'edge'));
    const { cdp, evaluate, wait } = browser;
    await cdp('Emulation.setDeviceMetricsOverride', { width: 960, height: 720, deviceScaleFactor: 1, mobile: false });
    await cdp('Page.navigate', { url: runtime.bootstrapUrl });
    await wait('Boolean(document.querySelector("#workbench-panes .workbench-pane"))', 'workbench');
    await wait('document.getElementById("guided-setup-dialog")?.open === true', 'welcome');
    await evaluate('document.querySelector("#guided-setup-dialog .guided-setup-skip")?.click()');
    await wait('!document.getElementById("guided-setup-dialog")?.open', 'welcome closed');

    const visibleTerminal = '#workbench-panes .workbench-pane[data-kind=terminal]:not([hidden])';
    const waitFor = async (expression, description, timeoutMs = 30_000) => {
      const start = Date.now();
      while (Date.now() - start < timeoutMs) {
        try { if (await evaluate(expression)) return; } catch {}
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
      throw new Error(`Timed out: ${description}`);
    };
    await waitFor(`Boolean(document.querySelector("${visibleTerminal} .xterm-rows")?.textContent?.match(/PS .+>/))`, 'shell prompt');
    await browser.clickElement(`${visibleTerminal} .xterm`);
    await browser.type('claude');
    await browser.key('Enter', 'Enter', 13);
    await waitFor('Boolean(document.querySelector("#dogie-list .dogie-row[data-agent-id=claude]"))', 'claude dogie row');

    await evaluate('document.querySelector(\'[data-view="activity"]\').click()');
    await wait('document.getElementById("view-activity")?.hidden === false', 'settings view');

    await evaluate(`(() => {
      const box = document.querySelector('#preferences-form [name="showAgentHoursCounter"]');
      box.checked = true;
      box.dispatchEvent(new Event('input', { bubbles: true }));
    })()`);
    await wait('document.getElementById("agent-hours-counter")?.textContent?.startsWith("Agent time today")', 'agent hours shown');

    await evaluate(`(() => {
      const box = document.querySelector('#preferences-form [name="showDogieRunTime"]');
      box.checked = true;
      box.dispatchEvent(new Event('input', { bubbles: true }));
    })()`);
    await wait('Boolean(document.querySelector("#dogie-list .dogie-runtime"))', 'dogie runtime shown');

    await evaluate(`(() => {
      const hours = document.querySelector('#preferences-form [name="showAgentHoursCounter"]');
      hours.checked = false;
      hours.dispatchEvent(new Event('input', { bubbles: true }));
      const runtime = document.querySelector('#preferences-form [name="showDogieRunTime"]');
      runtime.checked = false;
      runtime.dispatchEvent(new Event('input', { bubbles: true }));
    })()`);
    await wait('!document.getElementById("agent-hours-counter")', 'agent hours hidden');
    await wait('!document.querySelector("#dogie-list .dogie-runtime")', 'dogie runtime hidden');
  } finally {
    if (browser) await browser.close();
    await runtime.close();
    await removeTemp(dir);
  }
});
