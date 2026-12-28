import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { startWorkspace } from '../src/server.mjs';
import { browserSession } from '../src/test-browser.mjs';

test('live browser: Alt+Z fills the workbench with a tabbed terminal and survives a redraw', { skip: process.platform !== 'win32' }, async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'jackalope-zoom-'));
  await mkdir(join(directory, 'ws'));
  const runtime = await startWorkspace({
    port: 0, workspaceRoot: join(directory, 'ws'), stateDirectory: join(directory, 'state'),
    adapters: { discoverProviders: async () => [], runProvider: async () => ({ ok: true, text: '', exitCode: 0, usage: {} }) },
  });
  const browser = await browserSession(join(directory, 'edge'));
  t.after(async () => {
    await browser.close?.();
    await runtime.close();
    await rm(directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  });
  const { cdp, evaluate, wait, clickElement } = browser;
  await cdp('Emulation.setDeviceMetricsOverride', { width: 1600, height: 900, deviceScaleFactor: 1, mobile: false });
  await cdp('Page.navigate', { url: runtime.bootstrapUrl });
  await wait('Boolean(document.querySelector(".pane-group .workbench-pane[data-kind=terminal]"))', 'tabbed terminal pane');
  await evaluate('document.getElementById("welcome-start")?.click()');
  await clickElement('.workbench-pane[data-kind=terminal]');

  // Undo and redo are ignored while a terminal has the keyboard, so they are sent to the page.
  const press = (init) => evaluate(`(${['KeyZ', 'KeyY'].includes(init.code) && init.ctrlKey ? 'document.body' : 'document.activeElement'}).dispatchEvent(new KeyboardEvent("keydown", { ...${JSON.stringify(init)}, bubbles: true, cancelable: true }))`);
  const filled = `(() => {
    const root = document.getElementById('workbench-panes').getBoundingClientRect();
    return [...document.querySelectorAll('.workbench-pane[data-kind=terminal]')].some((pane) => {
      const box = pane.getBoundingClientRect();
      return getComputedStyle(pane).visibility === 'visible' && box.width > root.width * 0.95 && box.height > root.height * 0.9;
    });
  })()`;

  await press({ key: 'z', code: 'KeyZ', altKey: true });
  await wait(filled, 'zoomed terminal is visible and fills the workbench');
  await press({ key: 't', code: 'KeyT', ctrlKey: true });
  await wait('document.querySelectorAll(".workbench-pane[data-kind=terminal]").length > 1', 'second terminal');
  await wait(filled, 'a terminal still fills the workbench after the redraw');

  const zoomed = 'document.getElementById("workbench-panes").classList.contains("pane-zoomed-active")';
  const empties = 'document.querySelectorAll("#workbench-panes .workbench-pane[data-kind=empty]").length';
  await press({ key: 'z', code: 'KeyZ', altKey: true });
  await press({ key: 'p', code: 'KeyP', ctrlKey: true });
  await wait(`${empties} === 1`, 'empty pane added');
  await press({ key: 'z', code: 'KeyZ', ctrlKey: true });
  await wait(`${empties} === 0`, 'empty pane undone');
  await press({ key: 'z', code: 'KeyZ', altKey: true });
  await wait(zoomed, 'zoomed again');
  await press({ key: 'y', code: 'KeyY', ctrlKey: true });
  await wait(`${empties} === 1 && !${zoomed}`, 'redo leaves the zoom so no terminal is hidden');
});
