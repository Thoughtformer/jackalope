import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { exportStarterLayout, sanitizeLayoutForExport } from '../scripts/export-layout.mjs';
import { listShippedStarterLayouts } from '../src/starter-templates.mjs';
import { validatePaneLayout } from '../src/workbench.mjs';
import { cloneCleanLayout } from '../public/pane-tree.mjs';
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

test('export-layout sanitizes personal data, validates with real validator, updates index.json, and refuses unknown names or overwrite without --force', async () => {
  await withTempDir('jk-export-layout-', async (dir) => {
    const ws = path.join(dir, 'workspace');
    const layoutsDir = path.join(dir, 'kit-layouts');
    await fs.mkdir(path.join(ws, '.jackalope'), { recursive: true });

    const dirtyLayout = {
      direction: 'right',
      ratio: 58.12345,
      children: [
        {
          id: 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee',
          tabs: [
            { id: '11111111-2222-4333-8444-555555555555', kind: 'terminal', label: 'Planner', resume: 'codex resume abc' },
            { id: '22222222-3333-4444-8555-666666666666', kind: 'terminal', label: 'C:\\Users\\Alice\\SecretProject' },
          ],
          active: '11111111-2222-4333-8444-555555555555',
        },
        {
          direction: 'below',
          ratio: 45,
          children: [
            {
              id: '33333333-4444-4555-8666-777777777777',
              kind: 'files',
              openFolders: ['C:\\Users\\Alice\\SecretProject\\src'],
            },
            {
              id: '44444444-5555-4666-8777-888888888888',
              kind: 'chat',
              account: 'claude-secret-account-id',
              accounts: ['claude-secret-account-id', 'chatgpt-secret-id'],
              browser_profile: 'mux-managed-claude-secret',
            },
          ],
        },
      ],
    };

    await fs.writeFile(
      path.join(ws, '.jackalope', 'saved-layouts.json'),
      JSON.stringify({ schemaVersion: 1, layouts: [{ name: 'my-deck', layout: dirtyLayout, savedAt: new Date().toISOString() }] }),
      'utf8',
    );

    // Unknown name refused
    assert.throws(
      () => exportStarterLayout({ name: 'does-not-exist', description: 'Test', workspace: ws, layoutsDir }),
      /not found/i,
    );

    // Export succeeds
    const exported = exportStarterLayout({
      name: 'my-deck',
      description: 'Best for testing export sanitization',
      workspace: ws,
      layoutsDir,
    });

    const writtenRaw = await fs.readFile(exported.targetFile, 'utf8');
    assert.equal(/[A-Za-z]:\\/.test(writtenRaw), false, 'No drive letters in exported layout');
    assert.equal(/C:\\/i.test(writtenRaw), false, 'No C:\\ in exported layout');
    assert.equal(/\bUsers\b/i.test(writtenRaw), false, 'No Users in exported layout');
    assert.equal(/SecretProject/i.test(writtenRaw), false, 'No project name in exported layout');
    assert.equal(/claude-secret|chatgpt-secret|mux-managed|browser_profile/i.test(writtenRaw), false, 'No account ids or profiles');

    const writtenDoc = JSON.parse(writtenRaw);
    assert.doesNotThrow(() => validatePaneLayout(writtenDoc.layout));
    assert.equal(writtenDoc.layout.ratio, 58.12);
    assert.equal(writtenDoc.layout.children[0].tabs[0].label, 'Planner');
    assert.equal(writtenDoc.layout.children[0].tabs[1].label, 'Terminal');
    assert.equal(writtenDoc.layout.children[1].children[1].slotCount, 2);
    assert.equal(writtenDoc.layout.children[1].children[1].account, undefined);
    assert.equal(writtenDoc.layout.children[1].children[1].accounts, undefined);

    const index = JSON.parse(await fs.readFile(exported.indexFile, 'utf8'));
    assert.deepEqual(index, [{ name: 'my-deck', description: 'Best for testing export sanitization' }]);

    // Refuses overwrite without --force
    assert.throws(
      () => exportStarterLayout({ name: 'my-deck', description: 'Updated', workspace: ws, layoutsDir }),
      /--force/i,
    );

    // Overwrites with --force and updates index.json
    exportStarterLayout({ name: 'my-deck', description: 'Updated description', workspace: ws, layoutsDir, force: true });
    const indexAfter = JSON.parse(await fs.readFile(exported.indexFile, 'utf8'));
    assert.deepEqual(indexAfter, [{ name: 'my-deck', description: 'Updated description' }]);

    // CLI invocation refuses unknown name with non-zero exit code
    assert.throws(() => {
      execFileSync(process.execPath, [
        path.resolve('scripts/export-layout.mjs'),
        'missing-layout',
        'Nope',
        '--workspace',
        ws,
      ], { stdio: 'pipe' });
    });
  });
});

test('kit/layouts/index.json drives starter layout list and handles empty or partial directories cleanly', async () => {
  // Real kit/layouts/index.json matches shipped layouts
  const realIndex = JSON.parse(await fs.readFile(new URL('../kit/layouts/index.json', import.meta.url), 'utf8'));
  const loaded = listShippedStarterLayouts();
  assert.deepEqual(loaded.map((l) => l.name), realIndex.map((i) => i.name));

  // Empty directory returns []
  await withTempDir('jk-empty-layouts-', async (dir) => {
    assert.deepEqual(listShippedStarterLayouts(dir), []);
  });

  // Partial directory returns only layouts that exist on disk
  await withTempDir('jk-partial-layouts-', async (dir) => {
    await fs.writeFile(
      path.join(dir, 'index.json'),
      JSON.stringify([
        { name: 'exists-one', description: 'Present layout' },
        { name: 'missing-two', description: 'Not yet exported' },
      ]),
      'utf8',
    );
    await fs.writeFile(
      path.join(dir, 'exists-one.json'),
      JSON.stringify({
        name: 'exists-one',
        description: 'Present layout',
        version: 1,
        layout: { id: '00000000-0000-4000-8000-000000000001', kind: 'empty' },
      }),
      'utf8',
    );
    const partial = listShippedStarterLayouts(dir);
    assert.equal(partial.length, 1);
    assert.equal(partial[0].name, 'exists-one');
  });
});

test('cloneCleanLayout strips chat account ids while preserving slotCount and terminal labels, and legacy layouts still validate', () => {
  const legacy = {
    direction: 'right',
    ratio: 50,
    children: [
      { id: '00000000-0000-4000-8000-000000000001', kind: 'terminal' },
      { id: '00000000-0000-4000-8000-000000000002', kind: 'chat', account: 'claude-123', accounts: ['claude-123'] },
    ],
  };
  assert.doesNotThrow(() => validatePaneLayout(legacy));

  const cleaned = cloneCleanLayout(legacy);
  assert.equal(cleaned.children[1].account, undefined, 'Saved layouts must never store account ids');
  assert.equal(cleaned.children[1].accounts, undefined, 'Saved layouts must never store account list');
  assert.equal(cleaned.children[1].slotCount, 1);

  assert.doesNotThrow(() => sanitizeLayoutForExport(legacy));
});

test('UI supports Rename tab on placeholder terminal tabs and remove controls on chat panes at 900px', { skip: process.platform !== 'win32' }, async () => {
  await withTempDir('jk-slot-rename-ui-', async (dir) => {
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
      await cdp('Emulation.setDeviceMetricsOverride', { width: 900, height: 700, deviceScaleFactor: 1, mobile: false });
      await cdp('Page.navigate', { url: runtime.bootstrapUrl });
      await wait('document.getElementById("guided-setup-dialog")?.open === true', 'welcome opened');
      await evaluate('document.querySelector("#guided-setup-dialog .guided-setup-skip")?.click()');
      await wait('!document.getElementById("guided-setup-dialog")?.open', 'welcome closed');
      await wait('Boolean(document.querySelector(".workbench-pane[data-kind=chat]"))', 'flow-state chat pane mounted');

      // Chat pane starts with 4 empty slots; remove (x) drops one to 3
      const initialSlots = await evaluate(`document.querySelectorAll('.workbench-pane[data-kind=chat] .pane-chat-slot').length`);
      assert.equal(initialSlots, 4);
      assert.equal(await evaluate(`document.querySelectorAll('.pane-chat-add-slot').length`), 0);
      await evaluate(`document.querySelector('.workbench-pane[data-kind=chat] .pane-chat-slot-remove').click()`);
      const afterRemove = await evaluate(`document.querySelectorAll('.workbench-pane[data-kind=chat] .pane-chat-slot').length`);
      assert.equal(afterRemove, 3);

      // Right-click a terminal tab -> Rename tab updates its label without running a shell
      await evaluate(`(() => {
        const tab = document.querySelector('.group-tab-title');
        tab.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: 2, clientX: 100, clientY: 100 }));
      })()`);
      await wait('!document.querySelector(".pane-menu")?.hidden', 'tab menu opened');
      await evaluate(`Array.from(document.querySelectorAll('.pane-menu button')).find((b) => b.textContent === 'Rename tab').click()`);
      await wait('Boolean(document.querySelector(".group-tab-rename"))', 'inline rename field opened');
      await wait('document.activeElement?.classList.contains("group-tab-rename")', 'rename field focused');
      // A mouseup/click elsewhere (as when a drag-select overshoots the tab) must not close the editor
      await evaluate(`document.body.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }))`);
      assert.equal(await evaluate('Boolean(document.querySelector(".group-tab-rename"))'), true);
      await evaluate(`(() => { const f = document.querySelector('.group-tab-rename'); f.value = 'Architect'; f.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); })()`);
      await wait(`Array.from(document.querySelectorAll('.group-tab-title')).some((t) => t.textContent === 'Architect')`, 'tab renamed to Architect');

      assert.equal(browser.errors.length, 0);
    } finally {
      await browser?.close?.().catch(() => {});
      await runtime.close().catch(() => {});
      if (prevMuxHome === undefined) delete process.env.MUX_HOME;
      else process.env.MUX_HOME = prevMuxHome;
    }
  });
});
