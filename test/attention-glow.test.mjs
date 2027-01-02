import { test } from 'node:test';
import { paneNeedsAttentionGlow } from '../public/pane-terminal-detect.mjs';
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
globalThis.localStorage ??= { getItem: () => null, setItem() {} };
globalThis.Image ??= class {
  set src(_v) {}
  decode() { return new Promise(() => {}); }
};
globalThis.window ??= {};

const { buildDogiesRenderState } = await import('../public/ui-tools.mjs');

async function withApp(fn, early = '') {
  const dir = await mkdtemp(join(tmpdir(), 'jackalope-attention-glow-'));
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
    const { cdp, evaluate, wait, clickElement, type, key } = browser;
    // CI runners have animations turned off, which makes Edge report reduced motion.
    await cdp('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'no-preference' }] });
    await cdp('Emulation.setDeviceMetricsOverride', { width: 960, height: 720, deviceScaleFactor: 1, mobile: false });
    if (early) await cdp('Page.addScriptToEvaluateOnNewDocument', { source: early });
    await cdp('Page.navigate', { url: runtime.bootstrapUrl });
    await wait('Boolean(document.querySelector("#workbench-panes .workbench-pane"))', 'workbench');
    await wait('document.getElementById("guided-setup-dialog")?.open === true', 'welcome');
    await evaluate('document.querySelector("#guided-setup-dialog .guided-setup-skip")?.click()');
    await wait('!document.getElementById("guided-setup-dialog")?.open', 'welcome closed');
    return await fn({ evaluate, wait, cdp, clickElement, type, key });
  } finally {
    if (browser) await browser.close();
    await runtime.close();
    await removeTemp(dir);
  }
}

const visibleTerminal = '#workbench-panes .workbench-pane[data-kind=terminal]:not([hidden])';

async function waitFor(evaluate, expression, description, timeoutMs = 30_000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try { if (await evaluate(expression)) return; } catch {}
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error(`Timed out: ${description}`);
}

async function typeLine({ clickElement, type, key }, text) {
  await clickElement(`${visibleTerminal} .xterm`);
  await type(text);
  await key('Enter', 'Enter', 13);
}

test('attention glow CSS paints pane, grouped pane, Dogie, and hidden tab with the attention color', { skip: process.platform !== 'win32' }, async () => {
  await withApp(async ({ evaluate, cdp }) => {
    const painted = await evaluate(`(() => {
      const host = document.createElement('div');
      host.innerHTML = '';
      const pane = document.createElement('div');
      pane.className = 'workbench-pane';
      pane.setAttribute('data-attention', '');
      const group = document.createElement('div');
      group.className = 'pane-group';
      group.dataset.multiple = '';
      const grouped = document.createElement('div');
      grouped.className = 'workbench-pane';
      grouped.setAttribute('data-attention', '');
      group.append(grouped);
      const dogie = document.createElement('div');
      dogie.className = 'dogie-row';
      dogie.setAttribute('data-attention', '');
      const tab = document.createElement('div');
      tab.className = 'group-tab';
      tab.setAttribute('data-attention', '');
      const tabButton = document.createElement('button');
      tab.append(tabButton);
      const probe = document.createElement('div');
      probe.style.color = 'var(--phosphor)';
      document.body.append(host, pane, group, dogie, tab, probe);
      const attention = getComputedStyle(probe).color;
      const read = (el) => {
        const cs = getComputedStyle(el);
        return { border: cs.borderTopColor, shadow: cs.boxShadow, animation: cs.animationName };
      };
      const flashBurst = document.createElement('div');
      flashBurst.className = 'alert-flash-burst';
      const flashStatic = document.createElement('div');
      flashStatic.className = 'alert-flash-static';
      document.body.append(flashBurst, flashStatic);
      return {
        attention,
        pane: read(pane),
        grouped: read(group),
        dogie: read(dogie),
        tab: read(tabButton),
        flashBurst: getComputedStyle(flashBurst).animationName,
        flashStatic: getComputedStyle(flashStatic).boxShadow,
      };
    })()`);
    for (const part of [painted.pane, painted.grouped, painted.dogie, painted.tab]) {
      assert.equal(part.border, painted.attention);
      assert.match(part.shadow, /rgb|oklab|color\(/);
      assert.equal(part.animation, 'attention-glow');
    }
    assert.equal(painted.flashBurst, 'alert-flash-burst');
    assert.notEqual(painted.flashStatic, 'none');

    await cdp('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
    const reduced = await evaluate(`(() => {
      const pane = document.querySelector('body > .workbench-pane[data-attention]');
      return getComputedStyle(pane).animationName;
    })()`);
    assert.equal(reduced, 'none');
  });
});

test('ui-tools toggles data-attention on pane, Dogie row, and grouped tab and clears it', { skip: needsTerminalEngine }, async () => {
  await withApp(async ({ evaluate, clickElement, type, key }) => {
    await waitFor(evaluate, `Boolean(document.querySelector("${visibleTerminal} .xterm-rows")?.textContent?.match(/PS .+>/))`, 'shell prompt');
    await typeLine({ clickElement, type, key }, 'claude');
    await waitFor(evaluate, 'Boolean(document.querySelector("#dogie-list .dogie-row[data-agent-id=claude]"))', 'claude detected');
    await waitFor(evaluate, 'Boolean(document.querySelector("#workbench-panes .workbench-pane[data-kind=terminal][data-attention]"))', 'pane attention');
    await waitFor(evaluate, 'Boolean(document.querySelector("#dogie-list .dogie-row[data-attention]"))', 'dogie attention');
    await waitFor(evaluate, 'Boolean(document.querySelector(".group-tab[data-attention]"))', 'tab attention');

    await typeLine({ clickElement, type, key }, 'n');
    await waitFor(evaluate, '!document.querySelector("#workbench-panes .workbench-pane[data-kind=terminal][data-attention]")', 'pane attention cleared');
    await waitFor(evaluate, '!document.querySelector("#dogie-list .dogie-row[data-attention]")', 'dogie attention cleared');
    await waitFor(evaluate, '!document.querySelector(".group-tab[data-attention]")', 'tab attention cleared');
  });
});

test('Dogie state marks needs=true when attention is set and clears it when attention clears', () => {
  const pane = { id: 'p1', kind: 'terminal', session: 's1', startedAgent: 'claude', label: 'Claude' };
  const now = 1_700_000_060_000;
  const withAttention = buildDogiesRenderState({
    groupId: 'r1',
    folder: 'demo',
    entries: [{ pane, agent: 'claude', name: 'Claude', attention: true, activity: now, working: false }],
    showYolo: false,
    showRuntime: false,
    showAgentHours: false,
    focusedPane: null,
    now,
  });
  assert.equal(withAttention.display.length, 1);
  assert.equal(withAttention.display[0].needs, true);

  const cleared = buildDogiesRenderState({
    groupId: 'r1',
    folder: 'demo',
    entries: [{ pane, agent: 'claude', name: 'Claude', attention: false, activity: now, working: false }],
    showYolo: false,
    showRuntime: false,
    showAgentHours: false,
    focusedPane: null,
    now,
  });
  assert.equal(cleared.display.length, 1);
  assert.equal(cleared.display[0].needs, false);
  assert.notEqual(withAttention.signature, cleared.signature);
});

test('a blocked pane glows even when its agent was not recognized', () => {
  assert.equal(paneNeedsAttentionGlow({ attention: true, hostStatus: { state: 'blocked' } }), true);
  assert.equal(paneNeedsAttentionGlow({ attention: true, hostStatus: null }), false);
});

// The host status is set by the test; everything else is the real app and a real terminal.
const fakeHostStatus = `(() => {
  window.hostState = 'idle';
  const real = window.fetch;
  window.fetch = async (...args) => {
    const response = await real(...args);
    const text = await response.clone().text();
    if (!text.includes('"hostStatus"')) return response;
    const swap = (value) => { if (value && typeof value === 'object') { if ('hostStatus' in value) value.hostStatus = { state: window.hostState, kind: null }; Object.values(value).forEach(swap); } return value; };
    return new Response(JSON.stringify(swap(JSON.parse(text))), { status: response.status, headers: response.headers });
  };
})()`;

test('answering a question puts the light out for good, even while the host still says blocked', { skip: needsTerminalEngine }, async () => {
  await withApp(async ({ evaluate, cdp, clickElement, type, key }) => {
    await waitFor(evaluate, `Boolean(document.querySelector("${visibleTerminal} .xterm-rows")?.textContent?.match(/PS .+>/))`, 'shell prompt');
    await clickElement(`${visibleTerminal} .xterm`);
    await new Promise((resolve) => setTimeout(resolve, 2500));
    const show = async (text) => { await type(text); await key('Enter', 'Enter', 13); };
    await show("cls; 'Proceed? 1. Yes 2. No'; $k = [Console]::ReadKey($true); cls; 'Running the command'; Start-Sleep 1; 'still going'; Start-Sleep 30");
    await waitFor(evaluate, `/Proceed/.test(document.querySelector("${visibleTerminal} .xterm-rows").textContent) && !/cls/.test(document.querySelector("${visibleTerminal} .xterm-rows").textContent)`, 'question shown');
    await evaluate("window.hostState = 'blocked'");
    const lit = `Boolean(document.querySelector("${visibleTerminal}[data-attention]:not([data-seen])"))`;
    await waitFor(evaluate, lit, 'light on');
    await evaluate(`(() => { window.lights = []; let was = ${lit}; new MutationObserver(() => { const now = ${lit}; if (now && !was) window.lights.push(Math.round(performance.now())); was = now; }).observe(document.querySelector("#workbench-panes"), { subtree: true, attributes: true, attributeFilter: ['data-attention', 'data-seen'] }); })()`);
    await cdp('Input.dispatchKeyEvent', { type: 'keyDown', key: '1', code: 'Digit1', text: '1', windowsVirtualKeyCode: 49 });
    await cdp('Input.dispatchKeyEvent', { type: 'keyUp', key: '1', code: 'Digit1', windowsVirtualKeyCode: 49 });
    await key('Enter', 'Enter', 13);
    await waitFor(evaluate, `/still going/.test(document.querySelector("${visibleTerminal} .xterm-rows").textContent)`, 'answer taken');
    await new Promise((resolve) => setTimeout(resolve, 2500)); // a slow host: still blocked some 4 seconds after the answer
    await evaluate("window.hostState = 'working'");
    await new Promise((resolve) => setTimeout(resolve, 2500));
    assert.deepEqual(await evaluate('window.lights'), [], 'the light never comes back');
    assert.equal(await evaluate(`Boolean(document.querySelector("${visibleTerminal}[data-attention]"))`), false);
    // The next real question lights up as usual.
    await evaluate("window.hostState = 'blocked'");
    await waitFor(evaluate, lit, 'the next question lights up', 5000);
  }, fakeHostStatus);
});
