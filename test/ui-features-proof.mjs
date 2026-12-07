import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startWorkspace } from '../src/server.mjs';
import { browserSession } from '../src/test-browser.mjs';

if (process.platform !== 'win32') {
  console.log('SKIP: headless Edge UI proof runs on Windows.');
  process.exit(0);
}

const directory = await mkdtemp(join(tmpdir(), 'jackalope-ui-proof-'));
const workspaceRoot = join(directory, 'workspace');
const stateDirectory = join(directory, 'state');
await mkdir(join(workspaceRoot, 'nested'), { recursive: true });
await writeFile(join(workspaceRoot, 'nested', 'needle-target.txt'), 'hello jackalope finder\n', 'utf8');

const runtime = await startWorkspace({
  port: 0,
  workspaceRoot,
  stateDirectory,
  adapters: {
    discoverProviders: async () => [],
    runProvider: async () => ({ ok: true, text: 'ok', exitCode: 0, usage: {} }),
  },
});

let browser;
try {
  browser = await browserSession(join(directory, 'edge'));
  const { cdp, evaluate, wait, clickElement, type } = browser;
  await cdp('Emulation.setDeviceMetricsOverride', { width: 1280, height: 860, deviceScaleFactor: 1, mobile: false });
  await cdp('Page.navigate', { url: runtime.bootstrapUrl });

  // 1. Clean startup + HttpOnly session (no token leaked in DOM) + empty-pane leap logo
  await wait('Boolean(document.querySelector("#workbench-panes .workbench-pane"))', 'workbench mounted');
  const htmlHasToken = await evaluate(`document.documentElement.outerHTML.includes(${JSON.stringify(runtime.token)})`);
  assert.equal(htmlHasToken, false, 'rendered HTML must not expose session token');
  const leapPose = await evaluate('document.querySelector(".pane-empty img")?.dataset.logoPose');
  assert.equal(leapPose, 'leap', 'empty pane uses jackalope-mono-leap');

  // 1b. First-run Welcome modal appears with backronym, dismisses cleanly, and F1 opens Guide
  await wait('document.getElementById("welcome-dialog")?.open === true', 'first-run Welcome modal opened');
  const welcomeText = await evaluate('document.getElementById("welcome-dialog-body")?.textContent || ""');
  assert.match(welcomeText, /Joint/, 'Welcome modal renders J.A.C.K.A.L.O.P.E. backronym');
  await evaluate('document.getElementById("welcome-start").click()');
  await wait('document.getElementById("welcome-dialog")?.open === false', 'Welcome modal dismissed');
  await evaluate('document.dispatchEvent(new KeyboardEvent("keydown", { key: "F1", bubbles: true, cancelable: true }))');
  await wait('document.getElementById("guide-dialog")?.open === true', 'F1 opened Guide modal');
  await evaluate('document.getElementById("guide-close").click()');
  await wait('document.getElementById("guide-dialog")?.open === false', 'Guide modal closed');

  // 2. Switch empty pane to Files via context menu, verify non-empty mount + Alt+F deep finder
  await evaluate(`(() => {
    const pane = document.querySelector("#workbench-panes .workbench-pane");
    pane.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, button: 2, clientX: 200, clientY: 200 }));
  })()`);
  await wait('!document.querySelector(".pane-menu")?.hidden', 'pane context menu opened');
  await evaluate(`(() => {
    const btn = [...document.querySelectorAll(".pane-menu button")].find((b) => b.textContent === "Files");
    btn.click();
  })()`);
  await wait('Boolean(document.querySelector(".workbench-pane[data-kind=files] .explorer"))', 'Files explorer mounted');
  await wait('document.querySelectorAll("#file-list .file-tree-row").length > 0', 'Files list populated');

  // Trigger Alt+F inside Files pane
  await evaluate(`(() => {
    const pane = document.querySelector(".workbench-pane[data-kind=files]");
    pane.dispatchEvent(new KeyboardEvent("keydown", { key: "f", altKey: true, bubbles: true, cancelable: true }));
  })()`);
  await wait('Boolean(document.querySelector(".pane-finder-input"))', 'Alt+F finder opened');
  await clickElement('.pane-finder-input');
  await type('needle-target');
  await clickElement('.pane-finder-go');
  await wait('document.querySelector(".pane-finder-count")?.textContent === "1 / 1"', 'recursive file match found');
  await wait('Boolean(document.querySelector("#file-list .pane-find-current"))', 'finder expanded nested folder and highlighted target');
  const matchedPath = await evaluate('document.querySelector("#file-list .pane-find-current")?.dataset.filePath');
  assert.equal(matchedPath, 'nested/needle-target.txt', 'finder expanded nested folder and highlighted target');

  // 3. Alt+S opens Settings -> verify Keybindings table & live Theme switching
  await evaluate('document.dispatchEvent(new KeyboardEvent("keydown", { key: "s", altKey: true, bubbles: true, cancelable: true }))');
  await wait('!document.getElementById("view-activity").hidden', 'Alt+S opened Settings');
  const keybindCount = await evaluate('document.querySelectorAll("#keybindings-panel .keybindings-table tbody tr").length');
  assert.equal(keybindCount, 12, 'Keybindings table lists all 12 bindings');

  await evaluate(`(() => {
    const sel = document.querySelector(".theme-select-label select");
    sel.value = "dracula";
    sel.dispatchEvent(new Event("change", { bubbles: true }));
  })()`);
  await wait('document.documentElement.dataset.theme === "dracula"', 'Dracula theme applied');
  const wellColor = await evaluate('getComputedStyle(document.documentElement).getPropertyValue("--well").trim()');
  assert.equal(wellColor.toLowerCase(), '#1e1f29', 'Dracula --well CSS token applied');

  // 4. Alt+Space returns to active Project workbench & Files pane is still mounted
  await evaluate('document.dispatchEvent(new KeyboardEvent("keydown", { key: " ", altKey: true, bubbles: true, cancelable: true }))');
  await wait('!document.getElementById("view-workbench").hidden', 'Alt+Space returned to workbench');
  const filesStillMounted = await evaluate('Boolean(document.querySelector(".workbench-pane[data-kind=files] .explorer"))');
  assert.equal(filesStillMounted, true, 'Files pane remains mounted after returning from Settings');

  // 5. Open Editor beside Files and verify Files <-> Editor linking works
  await evaluate(`(() => {
    const pane = document.querySelector(".workbench-pane[data-kind=files]");
    pane.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, button: 2, clientX: 200, clientY: 200 }));
  })()`);
  await wait('!document.querySelector(".pane-menu")?.hidden', 'Files context menu opened');
  await evaluate(`(() => {
    const btn = [...document.querySelectorAll(".pane-menu button")].find((b) => b.textContent === "Open editor");
    btn.click();
  })()`);
  await wait('Boolean(document.querySelector(".workbench-pane[data-kind=editor] .editor-panel"))', 'Editor mounted beside Files');
  await clickElement('.workbench-pane[data-kind=files] .pane-link');
  await wait('document.querySelector(".workbench-pane[data-kind=files] .pane-link")?.dataset.linkState === "selecting"', 'Files link selection active');
  await clickElement('.workbench-pane[data-kind=editor] .pane-header');
  await wait('Boolean(document.querySelector(".pane-split[data-linked]"))', 'Files and Editor linked');

  // 6. Save a named layout via API (using HttpOnly session cookie) and verify Load Layout nested submenu lists it
  await evaluate(`(async () => {
    await fetch("/api/control", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "tool.savedLayoutSave", name: "Proof Layout", layout: { id: "p1", kind: "empty" } }),
    });
  })()`);
  await evaluate(`(() => {
    const pane = document.querySelector(".workbench-pane[data-kind=files]");
    pane.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, button: 2, clientX: 220, clientY: 220 }));
  })()`);
  await wait('!document.querySelector(".pane-menu")?.hidden', 'Context menu opened for Load Layout');
  await clickElement('.pane-menu-submenu-trigger');
  await wait('!document.querySelector(".pane-submenu")?.hidden && document.querySelector(".pane-submenu")?.textContent.includes("Proof Layout")', 'Load Layout submenu shows saved layout');
  await evaluate('document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }))');

  // 7. Switch Editor to Changes and verify header sort + refresh icons
  await evaluate(`(() => {
    const pane = document.querySelector(".workbench-pane[data-kind=editor]");
    pane.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, button: 2, clientX: 600, clientY: 220 }));
  })()`);
  await wait('!document.querySelector(".pane-menu")?.hidden', 'Editor context menu opened');
  await evaluate(`(() => {
    const btn = [...document.querySelectorAll(".pane-menu button")].find((b) => b.textContent === "Changes");
    btn.click();
  })()`);
  await wait('Boolean(document.querySelector(".workbench-pane[data-kind=changes] .pane-header use[href=\\"#icon-sort\\"]"))', 'Changes header sort icon mounted');
  const sortBefore = await evaluate('document.querySelector(".workbench-pane[data-kind=changes] .pane-header button[data-tip^=\\"Sort:\\"]")?.dataset.tip');
  assert.equal(sortBefore, 'Sort: oldest to newest', 'Changes defaults to oldest-to-newest');
  await clickElement('.workbench-pane[data-kind=changes] .pane-header button[data-tip^="Sort:"]');
  const sortAfter = await evaluate('document.querySelector(".workbench-pane[data-kind=changes] .pane-header button[data-tip^=\\"Sort:\\"]")?.dataset.tip');
  assert.equal(sortAfter, 'Sort: newest to oldest', 'Changes sort toggles to newest-to-oldest');

  // 8. Verify Ctrl+Z undo restores Editor pane and Ctrl+Y redo restores Changes pane
  await evaluate('document.dispatchEvent(new KeyboardEvent("keydown", { key: "z", ctrlKey: true, bubbles: true }))');
  await wait('Boolean(document.querySelector(".workbench-pane[data-kind=editor]"))', 'Ctrl+Z undo restores Editor pane');
  await evaluate('document.dispatchEvent(new KeyboardEvent("keydown", { key: "y", ctrlKey: true, bubbles: true }))');
  await wait('Boolean(document.querySelector(".workbench-pane[data-kind=changes]"))', 'Ctrl+Y redo restores Changes pane');

  assert.equal(browser.errors.length, 0, `Unexpected browser runtime errors: ${JSON.stringify(browser.errors)}`);
  console.log('PASS: ui-features-proof (startup, token, leap pose, Files mount, Alt+F recursive finder, Alt+S Settings, 10 keybindings, Dracula theme, Alt+Space return, Files/Editor linking, Load Layout submenu, Changes sort toggle, Ctrl+Z/Ctrl+Y undo/redo, 0 runtime errors)');
} finally {
  if (browser) await browser.close();
  await runtime.close();
  await rm(directory, { recursive: true, force: true, maxRetries: 5 });
}
