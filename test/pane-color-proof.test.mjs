import assert from 'node:assert/strict';
import { mkdir, mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { startWorkspace } from '../src/server.mjs';
import { browserSession } from '../src/test-browser.mjs';
import { validatePaneLayout } from '../src/pane-layout.mjs';
import { removeTemp } from './remove-temp.mjs';

test('pane color: only a real color is saved with the layout', () => {
  assert.equal(validatePaneLayout({ id: '11111111-2222-3333-4444-555555555555', kind: 'files', bg: '#10233f' }).bg, '#10233f');
  assert.equal(validatePaneLayout({ id: '11111111-2222-3333-4444-555555555555', kind: 'files', bg: 'url(x)' }).bg, undefined);
});

test('pane color: right-click, Pane options, pick a color', { skip: process.platform !== 'win32' }, async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'jk-pane-color-'));
  await mkdir(join(dir, 'workspace'));
  const runtime = await startWorkspace({ port: 0, workspaceRoot: join(dir, 'workspace'), stateDirectory: join(dir, 'state'), adapters: { discoverProviders: async () => [] } });
  const browser = await browserSession(join(dir, 'edge'));
  t.after(async () => { await browser.close(); await runtime.close(); await removeTemp(dir); });
  const { cdp, evaluate, wait } = browser;
  await cdp('Page.navigate', { url: runtime.bootstrapUrl });
  await wait('Boolean(document.querySelector(".workbench-pane[data-kind=files]"))', 'files pane');
  await evaluate('document.querySelector(".guided-setup-skip")?.click()');
  const pane = 'document.querySelector(".workbench-pane[data-kind=files]")';
  const click = (label) => evaluate(`[...document.querySelectorAll(".pane-menu button")].find((b) => b.textContent.replace("›", "") === ${JSON.stringify(label)} && b.offsetParent).click()`);
  const choose = async (label) => {
    await evaluate(`${pane}.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, button: 2, clientX: 80, clientY: 120 }))`);
    await click('Pane options');
    await click('Change Pane BG Color');
    await click(label);
  };
  await choose('Cream');
  assert.equal(await evaluate(`getComputedStyle(${pane}).backgroundColor`), 'rgb(245, 240, 225)');
  assert.equal(await evaluate(`getComputedStyle(${pane}).getPropertyValue("--ink").trim()`), '#14171c');
  await choose('Theme default');
  assert.deepEqual(browser.errors, []);
  assert.equal(await evaluate(`${pane}.style.getPropertyValue("--well")`), '');
});
