import assert from 'node:assert/strict';
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import test from 'node:test';
import { startWorkspace } from '../src/server.mjs';
import { browserSession } from '../src/test-browser.mjs';
import { removeTemp } from './remove-temp.mjs';

test('live browser: first launch opens the guided wizard with Connect and Dot on the helpers step', { skip: process.platform !== 'win32' }, async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'jackalope-first-run-'));
  await mkdir(join(directory, 'ws'));
  const runtime = await startWorkspace({
    port: 0, workspaceRoot: join(directory, 'ws'), stateDirectory: join(directory, 'state'),
    adapters: { discoverProviders: async () => [], runProvider: async () => ({ ok: true, text: '', exitCode: 0, usage: {} }) },
  });
  const browser = await browserSession(join(directory, 'edge'));
  t.after(async () => {
    await browser.close();
    await runtime.close();
    await removeTemp(directory);
  });
  const { cdp, evaluate, wait, errors } = browser;
  const shots = resolve('.agent/design/first-run-built');
  await mkdir(shots, { recursive: true });
  const shot = async (name) => writeFile(join(shots, `${name}.png`), Buffer.from((await cdp('Page.captureScreenshot', {})).data, 'base64'));

  await cdp('Emulation.setDeviceMetricsOverride', { width: 1280, height: 720, deviceScaleFactor: 1, mobile: false });
  await cdp('Page.navigate', { url: runtime.bootstrapUrl });
  await wait('document.getElementById("guided-setup-dialog")?.open === true', 'guided setup opened');
  await wait('document.getElementById("guided-setup-title")?.textContent === "What are you working on?"', 'project step');
  await wait('Boolean(document.getElementById("guided-setup-history"))', 'history tick');
  await evaluate('document.querySelector("#guided-setup-dialog .guided-setup-foot .primary").click()');
  for (let i = 0; i < 4; i += 1) {
    const title = await evaluate('document.getElementById("guided-setup-title")?.textContent || ""');
    if (title === 'Which AI helpers will you use?') break;
    await evaluate('document.querySelector("#guided-setup-dialog .guided-setup-foot .primary")?.click()');
  }
  await wait('document.getElementById("guided-setup-title")?.textContent === "Which AI helpers will you use?"', 'helpers step');
  await wait('Boolean(document.querySelector("#guided-setup-dialog .guided-setup-desc"))', 'helpers listed');
  const flags = await evaluate(`(() => {
    const dlg = document.getElementById('guided-setup-dialog');
    const text = dlg?.textContent || '';
    const buttons = Array.from(dlg?.querySelectorAll('button') || []).map((b) => b.textContent);
    const museBox = Array.from(dlg?.querySelectorAll('.guided-setup-option') || []).find((r) => /Muse Code|Meta coding/i.test(r.textContent || ''))?.querySelector('input[type=checkbox]');
    return {
      muse: /Muse/i.test(text),
      museCli: /muse\\.ai|Unofficial/i.test(text),
      connect: buttons.includes('Connect'),
      dot: Boolean(document.getElementById('guided-setup-dot')),
      dotNeedsCodex: /Needs Codex installed and signed in/i.test(text),
      musePreTicked: Boolean(museBox?.checked),
      firstRun: Boolean(document.getElementById('first-run-dialog')),
    };
  })()`);
  assert.equal(flags.firstRun, false);
  assert.equal(flags.muse, true);
  assert.equal(flags.museCli, true);
  assert.equal(flags.connect, true);
  assert.equal(flags.dot, true);
  assert.equal(flags.dotNeedsCodex, true);
  assert.equal(flags.musePreTicked, false);
  await shot('1-helpers');
  assert.equal(errors.length, 0, JSON.stringify(errors));
});

test('live browser: skipping setup leaves a next step that reopens the wizard', { skip: process.platform !== 'win32' }, async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'jackalope-skip-'));
  await mkdir(join(directory, 'ws'));
  const runtime = await startWorkspace({
    port: 0, workspaceRoot: join(directory, 'ws'), stateDirectory: join(directory, 'state'),
    adapters: { discoverProviders: async () => [], runProvider: async () => ({ ok: true, text: '', exitCode: 0, usage: {} }) },
  });
  const browser = await browserSession(join(directory, 'edge'));
  t.after(async () => {
    await browser.close();
    await runtime.close();
    await removeTemp(directory);
  });
  const { cdp, evaluate, wait, errors } = browser;
  await cdp('Emulation.setDeviceMetricsOverride', { width: 1280, height: 720, deviceScaleFactor: 1, mobile: false });
  await cdp('Page.navigate', { url: runtime.bootstrapUrl });
  await wait('document.getElementById("guided-setup-dialog")?.open === true', 'setup opened');
  await evaluate('document.querySelector("#guided-setup-dialog .guided-setup-skip").click()');
  await wait('Boolean(document.getElementById("skipped-next-step"))', 'next step shown');
  await wait('Boolean(document.getElementById("skipped-open-agent"))', 'open button').catch(() => {});
  await mkdir(resolve('.agent/design/first-run-built'), { recursive: true });
  await writeFile(resolve('.agent/design/first-run-built/5-skipped.png'), Buffer.from((await cdp('Page.captureScreenshot', {})).data, 'base64'));
  await evaluate('document.getElementById("skipped-finish-setup").click()');
  await wait('document.getElementById("guided-setup-dialog")?.open === true', 'setup reopened');
  assert.equal(errors.length, 0, JSON.stringify(errors));
});

test('setup lists agents only the registry knows, without listing one twice', async () => {
  const { createAppSetup } = await import('../public/app-setup.mjs');
  const { setupActions } = createAppSetup(/** @type {any} */ ({
    $: () => null,
    post: async (action) => (action === 'agents.list'
      ? { agents: [{ id: 'grok', label: 'Grok Build', state: 'installed' }, { id: 'claude', label: 'Claude' }] }
      : { entries: [{ id: 'claude-code', label: 'Claude Code', state: 'installed' }] }),
  }));
  const helpers = await setupActions.loadHelpers();
  assert.deepEqual(helpers.map((entry) => entry.label), ['Grok Build', 'Claude Code']);
});
