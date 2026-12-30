import assert from 'node:assert/strict';
import { mkdir, mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { startWorkspace } from '../src/server.mjs';
import { browserSession } from '../src/test-browser.mjs';
import { removeTemp } from './remove-temp.mjs';

test('live browser: a terminal pane draws a picture sent to it', { skip: process.platform !== 'win32' }, async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'jackalope-picture-'));
  await mkdir(join(directory, 'ws'));
  const runtime = await startWorkspace({
    port: 0, workspaceRoot: join(directory, 'ws'), stateDirectory: join(directory, 'state'),
    adapters: { discoverProviders: async () => [] },
  });
  const browser = await browserSession(join(directory, 'edge'));
  t.after(async () => {
    await browser.close?.();
    await runtime.close();
    await removeTemp(directory);
  });
  const { cdp, evaluate, wait, clickElement, type, key } = browser;
  await cdp('Emulation.setDeviceMetricsOverride', { width: 1600, height: 900, deviceScaleFactor: 1, mobile: false });
  await cdp('Page.navigate', { url: runtime.bootstrapUrl });
  await wait('Boolean(document.querySelector(".workbench-pane[data-kind=terminal] .xterm"))', 'terminal', 30000);
  await wait('document.getElementById("first-run-dialog")?.open === true', 'first run opened');
  await evaluate('document.getElementById("first-run-skip").click()');
  await wait('/PS [A-Z]:/.test(document.querySelector(".workbench-pane[data-kind=terminal] .xterm-rows")?.textContent ?? "")', 'shell prompt', 30000);
  await clickElement('.workbench-pane[data-kind=terminal] .xterm');
  // The shell takes a moment to accept input after its prompt shows.
  await new Promise((resolve) => setTimeout(resolve, 3000));
  // A green sixel block, written by the shell itself.
  await type('Write-Host "$([char]27)Pq#0;2;0;100;0#0!64~-!64~-!64~$([char]27)\\"');
  await key('Enter');
  await wait(`[...document.querySelectorAll('.xterm canvas')].some((canvas) => {
    const context = canvas.getContext('2d');
    if (!context || !canvas.width) return false;
    const pixels = context.getImageData(0, 0, canvas.width, canvas.height).data;
    for (let at = 0; at < pixels.length; at += 4) if (pixels[at + 1] > 200 && pixels[at] < 40 && pixels[at + 3] > 200) return true;
    return false;
  })`, 'picture drawn', 30000);
  assert.deepEqual(browser.errors, []);
});
