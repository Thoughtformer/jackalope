import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { mkdir, mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startWorkspace } from '../src/server.mjs';
import { browserSession } from '../src/test-browser.mjs';
import { removeTemp } from './remove-temp.mjs';

test('Library screen uses the shared .btn button system at original 28px/22px sizes with no primary fill', () => {
  const html = readFileSync(new URL('../public/index.html', import.meta.url), 'utf8');
  const css = readFileSync(new URL('../public/style.css', import.meta.url), 'utf8');

  for (const id of [
    'workflow-new',
    'workflow-add-step',
    'role-new',
    'role-upload',
    'skill-new',
    'skill-import',
    'skill-export',
    'skill-sort',
    'skill-cancel',
    'workflow-folder-choose',
  ]) {
    const tagMatch = html.match(new RegExp(`<button[^>]*id="${id}"[^>]*>`));
    assert.ok(tagMatch, `Missing button #${id} in public/index.html`);
    assert.match(tagMatch[0], /\bclass="[^"]*\bbtn\b/, `Button #${id} must use shared .btn class`);
  }

  for (const iconId of ['skill-import', 'skill-export', 'skill-sort']) {
    const tagMatch = html.match(new RegExp(`<button[^>]*id="${iconId}"[^>]*>`));
    assert.match(tagMatch[0], /\bbtn-icon\b/, `Icon button #${iconId} must use .btn-icon`);
  }

  assert.match(css, /\.btn\s*\{[^}]*height:\s*28px;/s);
  assert.match(css, /\.btn\.btn-compact\s*\{[^}]*height:\s*22px;/s);
  assert.match(css, /\.btn\.btn-icon\s*\{[^}]*width:\s*28px;/s);
  assert.equal(/\.btn-primary\b/.test(css), false, 'No .btn-primary accent fill on Library buttons');
  assert.equal(/\bbtn-primary\b/.test(html), false, 'No .btn-primary class in Library markup');
});

test('Library buttons and inline inputs/selects have equal computed 28px heights, aligned right edges, and no horizontal scroll at 900px', { skip: process.platform !== 'win32' }, async () => {
  const dir = await mkdtemp(join(tmpdir(), 'jackalope-lib-btns-'));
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
    await cdp('Emulation.setDeviceMetricsOverride', { width: 1280, height: 900, deviceScaleFactor: 1, mobile: false });
    await cdp('Page.navigate', { url: runtime.bootstrapUrl });
    await wait('Boolean(document.querySelector("#workbench-panes .workbench-pane"))', 'workbench');
    await wait('document.getElementById("guided-setup-dialog")?.open === true', 'welcome');
    await evaluate('document.querySelector("#guided-setup-dialog .guided-setup-skip")?.click()');
    await wait('!document.getElementById("guided-setup-dialog")?.open', 'welcome closed');
    await evaluate('document.querySelector("button[data-view=library]").click()');
    await wait('!document.getElementById("view-library").hidden', 'library visible');

    const metrics1280 = await evaluate(`(() => {
      const read = (el, id) => {
        const r = el.getBoundingClientRect();
        return { id, hasBtn: el.classList.contains('btn'), height: Math.round(r.height), width: Math.round(r.width), left: Math.round(r.left), right: Math.round(r.right) };
      };
      const createBtns = ['workflow-new', 'role-new', 'skill-new'].map((id) => read(document.getElementById(id), id));
      const headerIcons = ['skill-import', 'skill-export'].map((id) => read(document.getElementById(id), id));
      const rowBtns = [
        read(document.getElementById('workflow-start'), 'workflow-start'),
        read(document.getElementById('workflow-folder-choose'), 'workflow-folder-choose'),
        read(document.querySelector('#workflow-folder-form button[type="submit"]'), 'workflow-folder-save'),
        read(document.getElementById('skill-sort'), 'skill-sort'),
      ];
      const controlSelectors = ['#workflows', '#workflow-folder-form input[name="folder"]', '#skill-search', '#skill-source', '#skill-filter', '#skill-agent-filter'];
      const controls = controlSelectors.map((sel) => {
        const el = document.querySelector(sel);
        return { sel, height: Math.round(el.getBoundingClientRect().height) };
      });
      return { createBtns, headerIcons, rowBtns, controls, overflowX: document.documentElement.scrollWidth > window.innerWidth };
    })()`);

    // "+ Create" buttons sit left beside titles, aligned to one x column, at compact 22px height
    for (const b of metrics1280.createBtns) {
      assert.equal(b.hasBtn, true, `${b.id} must have .btn class`);
      assert.equal(b.height, 22, `${b.id} height should be compact 22px, got ${b.height}px`);
    }
    const createLefts = metrics1280.createBtns.map((b) => b.left);
    assert.ok(Math.max(...createLefts) - Math.min(...createLefts) <= 1, `Expected all "+ Create" buttons at same x, got ${JSON.stringify(createLefts)}`);

    // Skills header import/export icon buttons match 22x22 square on the right edge
    for (const b of metrics1280.headerIcons) {
      assert.equal(b.hasBtn, true, `${b.id} must have .btn class`);
      assert.equal(b.height, 22, `${b.id} height should be 22px, got ${b.height}px`);
      assert.equal(b.width, 22, `${b.id} width should be 22px square, got ${b.width}px`);
    }

    // Row buttons and inline inputs/selects stay at original 28px height
    for (const b of metrics1280.rowBtns) {
      assert.equal(b.hasBtn, true, `${b.id} must have .btn class`);
      assert.equal(b.height, 28, `${b.id} height should be 28px, got ${b.height}px`);
    }
    assert.equal(metrics1280.rowBtns.find((b) => b.id === 'skill-sort').width, 28);
    for (const c of metrics1280.controls) {
      assert.equal(c.height, 28, `Control ${c.sel} height should match 28px buttons, got ${c.height}px`);
    }
    const rightEdges = [
      metrics1280.headerIcons.find((b) => b.id === 'skill-export').right,
      metrics1280.rowBtns.find((b) => b.id === 'workflow-start').right,
      metrics1280.rowBtns.find((b) => b.id === 'workflow-folder-save').right,
    ];
    assert.ok(Math.max(...rightEdges) - Math.min(...rightEdges) <= 2, `Expected aligned right edges, got ${JSON.stringify(rightEdges)}`);
    assert.equal(metrics1280.overflowX, false);

    // Check 900px width: no horizontal overflow
    await cdp('Emulation.setDeviceMetricsOverride', { width: 900, height: 900, deviceScaleFactor: 1, mobile: false });
    await new Promise((r) => setTimeout(r, 150));
    const overflow900 = await evaluate('document.documentElement.scrollWidth > window.innerWidth');
    assert.equal(overflow900, false, 'Library must not horizontally scroll at 900px');
    assert.equal(browser.errors.length, 0);
  } finally {
    if (browser) await browser.close();
    await runtime.close();
    await removeTemp(dir);
  }
});
