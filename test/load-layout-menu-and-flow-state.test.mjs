import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { seedStarterLayouts } from '../src/starter-templates.mjs';
import { validatePaneLayout } from '../src/workbench.mjs';
import { startWorkspace } from '../src/server.mjs';
import { browserSession } from '../src/test-browser.mjs';
import { removeTemp } from './remove-temp.mjs';

async function withTempDir(prefix, fn) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
  try {
    return await fn(dir);
  } finally {
    await removeTemp(dir);
  }
}

test('shipped flow-state is first in index.json, sanitized, valid, and used for first-launch default without changing existing users', async () => {
  const index = JSON.parse(await fs.readFile(new URL('../kit/layouts/index.json', import.meta.url), 'utf8'));
  assert.equal(index[0].name, 'flow-state');
  assert.equal(index[0].description, 'Best for: everyone. The balanced starting layout.');

  const raw = await fs.readFile(new URL('../kit/layouts/flow-state.json', import.meta.url), 'utf8');
  assert.equal(/[A-Za-z]:\\/.test(raw), false, 'No drive letters');
  assert.equal(/C:\\/i.test(raw), false, 'No C:\\');
  assert.equal(/\bUsers\b/i.test(raw), false, 'No Users path');
  assert.equal(/J\.A\.C\.K\.A\.L\.O\.P\.E|jackalope/i.test(raw), false, 'No project name');
  assert.equal(/mux-managed-|browser_profile|account|openFolders/i.test(raw), false, 'No account ids, profiles, or folder paths');

  const doc = JSON.parse(raw);
  assert.doesNotThrow(() => validatePaneLayout(doc.layout));
  assert.equal(doc.description, 'Best for: everyone. The balanced starting layout.');

  await withTempDir('jk-flow-first-', async (dir) => {
    const first = seedStarterLayouts({ stateDirectory: dir });
    assert.equal(first.applyOnFirstLaunch, true);
    assert.deepEqual(first.layout, doc.layout);

    const second = seedStarterLayouts({ stateDirectory: dir });
    assert.equal(second.applyOnFirstLaunch, false);
  });

  await withTempDir('jk-flow-existing-', async (dir) => {
    await fs.writeFile(path.join(dir, 'layout.json'), JSON.stringify({ activeRange: 'r1', ranges: [] }), 'utf8');
    const existing = seedStarterLayouts({ stateDirectory: dir });
    assert.equal(existing.applyOnFirstLaunch, false);
  });
});

test('Load Layout submenu shows names only, dark tooltip on hover & focus (not covering list), delete only on saved layouts, and same-name user layout wins', { skip: process.platform !== 'win32' }, async () => {
  await withTempDir('jk-load-menu-ui-', async (dir) => {
    const workspaceRoot = path.join(dir, 'workspace');
    const stateDirectory = path.join(dir, 'state');
    await fs.mkdir(workspaceRoot, { recursive: true });
    await fs.mkdir(stateDirectory, { recursive: true });
    const prevMuxHome = process.env.MUX_HOME;
    process.env.MUX_HOME = stateDirectory;

    const runtime = await startWorkspace({
      port: 0,
      workspaceRoot,
      stateDirectory,
      adapters: { discoverProviders: async () => [] },
    });
    let browser;
    try {
      browser = await browserSession(path.join(dir, 'edge'));
      const { cdp, evaluate, wait } = browser;
      await cdp('Emulation.setDeviceMetricsOverride', { width: 960, height: 720, deviceScaleFactor: 1, mobile: false });
      await cdp('Emulation.setFocusEmulationEnabled', { enabled: true });
      await cdp('Page.navigate', { url: runtime.bootstrapUrl });
      await wait('document.getElementById("guided-setup-dialog")?.open === true', 'welcome opened');
      await evaluate('document.querySelector("#guided-setup-dialog .guided-setup-skip")?.click()');
      await wait('!document.getElementById("guided-setup-dialog")?.open', 'welcome closed');
      await wait('Boolean(document.querySelector(".workbench-pane[data-kind=chat]"))', 'flow-state mounted');

      // Save one custom user layout ("custom-one") via API
      await evaluate(`(async () => {
        await fetch('/api/control', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ action: 'tool.savedLayoutSave', name: 'custom-one', layout: { id: '00000000-0000-4000-8000-000000000999', kind: 'empty' } }),
        });
      })()`);

      const openSubmenu = async () => {
        await evaluate(`(() => {
          const pane = document.querySelector('#workbench-panes .workbench-pane');
          pane.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: 2, clientX: 200, clientY: 200 }));
        })()`);
        await wait('!document.querySelector(".pane-menu")?.hidden', 'pane menu');
        await evaluate(`Array.from(document.querySelectorAll('.pane-menu-group-trigger')).find((b) => b.textContent.startsWith('Layouts')).click()`);
      await evaluate(`Array.from(document.querySelectorAll('.pane-menu button')).find((b) => b.textContent.includes('Load Layout')).click()`);
        await wait('!document.querySelector(".pane-submenu")?.hidden', 'submenu');
      };

      await openSubmenu();

      // 1. Names only (no inline description text), divider present, aria-description set on starters
      const rows = await evaluate(`(() => {
        const sub = document.querySelector('.pane-submenu');
        const starters = Array.from(sub.querySelectorAll('[data-starter-layout]')).map((b) => ({
          name: b.dataset.starterLayout,
          text: b.textContent,
          ariaDesc: b.getAttribute('aria-description') || '',
        }));
        const saved = Array.from(sub.querySelectorAll('[data-saved-layout]')).map((b) => ({
          name: b.dataset.savedLayout,
          text: b.textContent,
          ariaDesc: b.getAttribute('aria-description') || '',
        }));
        return {
          starters,
          saved,
          hasDivider: Boolean(sub.querySelector('.pane-menu-divider')),
        };
      })()`);

      assert.equal(rows.hasDivider, true);
      assert.equal(rows.starters[0].name, 'flow-state');
      assert.equal(rows.starters.find((item) => item.name === 'quad')?.ariaDesc, 'Best for watching four agents at once');
      for (const s of rows.starters) {
        assert.equal(s.text, s.name, `Starter row "${s.name}" must display name only, got "${s.text}"`);
        assert.ok(s.ariaDesc.length > 0, `Starter row "${s.name}" must expose aria-description`);
      }
      assert.equal(rows.saved.length, 1);
      assert.equal(rows.saved[0].text, 'custom-one');
      assert.equal(rows.saved[0].ariaDesc, '');

      // 2. Hover on "solo" shows tooltip after ~300ms positioned beside submenu (not covering it)
      await evaluate(`document.querySelector('.pane-submenu [data-starter-layout="solo"]').dispatchEvent(new PointerEvent('pointerenter'))`);
      await wait('!document.getElementById("tooltip").hidden', 'hover tooltip shown');
      const hoverTip = await evaluate(`(() => {
        const tip = document.getElementById('tooltip');
        const sub = document.querySelector('.pane-submenu');
        const t = tip.getBoundingClientRect();
        const s = sub.getBoundingClientRect();
        const overlapsList = !(t.right <= s.left || t.left >= s.right || t.bottom <= s.top || t.top >= s.bottom);
        const insideWindow = t.left >= 0 && t.right <= window.innerWidth && t.top >= 0 && t.bottom <= window.innerHeight;
        return { text: tip.textContent, overlapsList, insideWindow };
      })()`);
      assert.equal(hoverTip.text, 'Best for one agent, or a first project');
      assert.equal(hoverTip.overlapsList, false, 'Tooltip must not cover the layout list');
      assert.equal(hoverTip.insideWindow, true, 'Tooltip must stay inside the window');

      // 3. Focus on "flow-state" updates tooltip to its description
      await evaluate(`document.querySelector('.pane-submenu [data-starter-layout="flow-state"]').focus()`);
      await wait('document.getElementById("tooltip").textContent === "Best for: everyone. The balanced starting layout."', 'focus tooltip shown');

      // 4. Saved layout shows NO tooltip on hover/focus
      await evaluate(`document.querySelector('.pane-submenu [data-saved-layout="custom-one"]').focus()`);
      await new Promise((r) => setTimeout(r, 400));
      const savedTipHidden = await evaluate('document.getElementById("tooltip").hidden');
      assert.equal(savedTipHidden, true, 'User saved layouts must not show a tooltip');

      // 5. Right-click Delete works ONLY on saved layout, NOT on built-in starter
      await evaluate(`(() => {
        const b = document.querySelector('.pane-submenu [data-starter-layout="solo"]');
        b.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 250, clientY: 250 }));
      })()`);
      const deleteOnStarter = await evaluate(`Array.from(document.querySelectorAll('.pane-menu')).some((m) => !m.hidden && m.textContent === 'Delete')`);
      assert.equal(deleteOnStarter, false, 'Built-in starters must not have a Delete menu');

      await evaluate(`(() => {
        const b = document.querySelector('.pane-submenu [data-saved-layout="custom-one"]');
        b.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 250, clientY: 250 }));
      })()`);
      const deleteOnSaved = await evaluate(`Array.from(document.querySelectorAll('.pane-menu')).some((m) => !m.hidden && m.textContent === 'Delete')`);
      assert.equal(deleteOnSaved, true, 'User saved layouts must have right-click Delete');

      // 6. Same-name user layout ("flow-state") wins and is shown ONCE under Saved layouts
      await evaluate(`(async () => {
        await fetch('/api/control', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ action: 'tool.savedLayoutSave', name: 'flow-state', layout: { id: '00000000-0000-4000-8000-000000000998', kind: 'empty' } }),
        });
      })()`);
      await evaluate(`document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))`);
      await wait('document.querySelector(".pane-submenu")?.hidden === true', 'submenu closed');
      await openSubmenu();
      await wait('Boolean(document.querySelector(\'.pane-submenu [data-saved-layout="flow-state"]\'))', 'user flow-state loaded');
      const overrideCounts = await evaluate(`(() => ({
        starterCount: document.querySelectorAll('.pane-submenu [data-starter-layout="flow-state"]').length,
        savedCount: document.querySelectorAll('.pane-submenu [data-saved-layout="flow-state"]').length,
      }))()`);
      assert.equal(overrideCounts.starterCount, 0, 'Starter flow-state hidden when user saved flow-state');
      assert.equal(overrideCounts.savedCount, 1, 'User flow-state shown once under Saved layouts');
      assert.equal(browser.errors.length, 0);
    } finally {
      await browser?.close?.().catch(() => {});
      await runtime.close().catch(() => {});
      if (prevMuxHome === undefined) delete process.env.MUX_HOME;
      else process.env.MUX_HOME = prevMuxHome;
    }
  });
});
