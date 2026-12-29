import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startWorkspace } from '../src/server.mjs';
import { browserSession } from '../src/test-browser.mjs';
import { removeTemp } from './remove-temp.mjs';

async function withPane(fn) {
  const dir = await mkdtemp(join(tmpdir(), 'glow-test-'));
  const root = join(dir, 'workspace');
  await mkdir(root);
  await mkdir(join(dir, 'state'));
  const runtime = await startWorkspace({ port: 0, workspaceRoot: root, stateDirectory: join(dir, 'state'), adapters: { discoverProviders: async () => [] } });
  let browser;
  try {
    browser = await browserSession(join(dir, 'edge'));
    const { cdp, evaluate } = browser;
    await cdp('Page.navigate', { url: runtime.bootstrapUrl });
    await browser.wait('document.readyState === "complete"', 'page ready');
    await evaluate(`(async () => {
      const { mountTerminalPane } = await import('/pane-terminal.mjs');
      const section = document.createElement('section');
      section.style.cssText = 'position:fixed;z-index:99999;left:0;top:0;width:900px;height:500px;background:black';
      document.body.append(section);
      const pane = { id: 'test', kind: 'terminal', startedAgent: 'claude' };
      const leaf = { pane, section, updateRole() {} };
      const agents = new Map();
      const leaves = new Map([[pane.id, leaf]]);
      let receiver;
      const element = (tag, text = '', className = '') => { const e = document.createElement(tag); e.textContent = text; e.className = className; return e; };
      const button = (label, handler) => { const e = element('button', label); e.addEventListener('click', handler); return e; };
      mountTerminalPane({ section, pane, leaf, rangeId: 'r', element, button, safe: f => (...a) => Promise.resolve(f(...a)),
        post: async () => ({}), tell() {}, bindDrop() {}, assignedRole: () => null, copyRole() {}, onAgentChange() {},
        getLayout: () => null, isResizingDivider: () => false, leaves, terminalAgents: agents,
        agentLabels: { claude: 'Claude' }, agentBanners: {}, processingPattern: /never-matches-processing/,
        focusTab() {}, startShell: async () => ({ id: 's', agent: 'claude', transport: 'herdr' }),
        shellPlaceholder: () => element('div'), renderAgent() {}, renderDogies() {}, notifyDesktop() {}, store() {},
        feed: { register(_token, opts) { receiver = opts.onResult; }, unregister() {}, nudge() {} } });
      await leaf.start();
      window.glowTest = { section, leaf, state: agents.get('s'),
        output(text, hostStatus) { receiver({ output: '\\x1b[2J\\x1b[H' + text, nextOffset: 1, active: true, hostStatus, lastOutputAt: 0 }); },
        detect() { leaf.detectAgent(); return { attention: this.state.attention, seen: this.state.seen }; },
        click() { section.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, cancelable: true })); },
        enter() { section.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', bubbles: true, cancelable: true })); } };
    })()`);
    await fn(browser);
  } finally {
    if (browser) await browser.close();
    await runtime.close();
    await removeTemp(dir);
  }
}

async function show(browser, text, hostStatus) {
  await browser.evaluate(`window.glowTest.output(${JSON.stringify(text)}, ${JSON.stringify(hostStatus)})`);
  await new Promise(resolve => setTimeout(resolve, 100));
  return browser.evaluate('window.glowTest.detect()');
}

test('Enter acknowledges the same blocked question until it changes', { skip: process.platform !== 'win32' }, async () => withPane(async (browser) => {
  assert.equal((await show(browser, 'Do you want to proceed?', { state: 'blocked' })).attention, true);
  await browser.evaluate('window.glowTest.enter()');
  const after = await browser.evaluate('window.glowTest.detect()');
  assert.ok(!after.attention || after.seen, 'same blocked question must remain quiet');
}));

test('a new question glows after the previous one was clicked away', { skip: process.platform !== 'win32' }, async () => withPane(async (browser) => {
  assert.equal((await show(browser, 'Do you want to proceed?', null)).attention, true);
  await browser.evaluate('window.glowTest.click()');
  assert.equal((await browser.evaluate('window.glowTest.detect()')).seen, true);
  const next = await show(browser, 'Do you want to make this edit?', null);
  assert.equal(next.attention && !next.seen, true, 'new question needs attention');
}));

test('six-row MODEL CHANGE question survives pane row truncation', { skip: process.platform !== 'win32' }, async () => withPane(async (browser) => {
  const next = await show(browser, 'MODEL CHANGE: model A to B?\r\none\r\ntwo\r\nthree\r\nfour\r\n(yes/no)', { state: 'done' });
  assert.equal(next.attention && !next.seen, true);
}));
