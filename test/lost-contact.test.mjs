import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import { startWorkspace } from '../src/server.mjs';
import { browserSession } from '../src/test-browser.mjs';

test('lost contact banner appears after failed polls and clears when the server recovers', { skip: process.platform !== 'win32', timeout: 45000 }, async (t) => {
  const dir = mkdtempSync(join(resolve(tmpdir()), 'jk-lost-contact-'));
  t.after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 100 }));
  const workspaceRoot = join(dir, 'workspace');
  const stateDirectory = join(dir, 'state');
  mkdirSync(workspaceRoot, { recursive: true });
  mkdirSync(stateDirectory, { recursive: true });
  writeFileSync(join(workspaceRoot, 'jackalope.toml'), '[team]\nenabled = false\n', 'utf8');

  const runtime = await startWorkspace({
    port: 0,
    workspaceRoot,
    stateDirectory,
    muxAccountsFile: join(dir, 'mux', 'accounts.toml'),
    updateCacheFile: join(dir, 'update-check.json'),
    adapters: { discoverProviders: async () => [] },
  });
  const port = Number(new URL(runtime.origin).port);
  let browser;
  try {
    browser = await browserSession(join(dir, 'edge'));
    const { cdp, evaluate, wait } = browser;
    await cdp('Page.addScriptToEvaluateOnNewDocument', {
      source: `
        try {
          localStorage.setItem('jackalope-setup-choice', 'skipped');
          localStorage.setItem('jackalope-skip-splash', 'true');
        } catch {}
      `,
    });
    await cdp('Page.navigate', { url: runtime.bootstrapUrl });
    await wait('document.querySelectorAll(".workbench-pane[data-kind=terminal]").length >= 1', 'terminal pane mounted');
    await evaluate(`fetch('/api/control', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'tool.terminalStart' }),
    }).then(r => r.json())`);
    await wait('Boolean(document.querySelector(".workbench-pane[data-kind=terminal] .xterm, .workbench-pane[data-kind=terminal] textarea"))', 'terminal session started');

    await runtime.close();
    await wait('document.body && document.body.innerText.includes("Lost contact with Jackalope")', 'lost contact banner');
    assert.equal(await evaluate('document.body.innerText.includes("Lost contact with Jackalope")'), true);

    const recovered = await startWorkspace({
      port,
      workspaceRoot,
      stateDirectory,
      muxAccountsFile: join(dir, 'mux', 'accounts.toml'),
      updateCacheFile: join(dir, 'update-check.json'),
      adapters: { discoverProviders: async () => [] },
    });
    t.after(async () => { await recovered.close().catch(() => {}); });
    await evaluate(`fetch(${JSON.stringify(recovered.bootstrapUrl)}, { redirect: 'manual' })`);
    await wait('!document.body.innerText.includes("Lost contact with Jackalope")', 'lost contact banner cleared');
    await recovered.close();
  } finally {
    if (browser) await browser.close();
    await runtime.close().catch(() => {});
  }
});
