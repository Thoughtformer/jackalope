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
  // The first-run screen can open after the panes do; skipping too early left it to swallow Alt+Z.
  await wait('document.getElementById("first-run-dialog")?.open === true', 'first run opened');
  await evaluate('document.getElementById("first-run-skip").click()');
  await wait('document.getElementById("first-run-dialog").open === false', 'first run closed');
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

  const zoomed = 'document.getElementById("workbench-panes").classList.contains("pane-zoomed-active")';
  const terminals = 'document.querySelectorAll(".workbench-pane[data-kind=terminal]").length';

  await press({ key: 'z', code: 'KeyZ', altKey: true });
  await wait(filled, 'zoomed terminal is visible and fills the workbench');
  const before = await evaluate(terminals);
  await press({ key: 't', code: 'KeyT', ctrlKey: true });
  await wait(`${terminals} > ${before}`, 'second terminal');
  await wait(filled, 'a terminal still fills the workbench after the redraw');

  // A loaded layout leaves the zoom, and its focus rests on the split rather than a pane.
  await evaluate(`fetch('/api/control', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({
    action: 'tool.savedLayoutSave', name: 'Zoom proof', layout: { direction: 'right', ratio: 50, children: [{ id: 'z1', kind: 'terminal' }, { id: 'z2', kind: 'files' }] },
  }) })`);
  await evaluate('document.querySelector(".workbench-pane[data-kind=terminal]").dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, button: 2, clientX: 300, clientY: 200 }))');
  await wait('!document.querySelector(".pane-menu")?.hidden', 'pane menu');
  await evaluate('[...document.querySelectorAll(".pane-menu button")].find((b) => b.textContent.startsWith("Load Layout")).click()');
  await wait('[...document.querySelectorAll(".pane-submenu button")].some((b) => b.textContent.includes("Zoom proof"))', 'saved layout listed');
  await evaluate('[...document.querySelectorAll(".pane-submenu button")].find((b) => b.textContent.includes("Zoom proof")).click()');
  await evaluate('[...document.querySelectorAll("dialog[open] button")].find((b) => /load|yes|replace|continue/i.test(b.textContent))?.click()');
  await wait(`!${zoomed}`, 'loading a layout leaves the zoom so no terminal is hidden');
  await press({ key: 'z', code: 'KeyZ', altKey: true });
  await wait(filled, 'Alt+Z still zooms a terminal after a layout was loaded');
});
