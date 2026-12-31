import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdir, mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { startWorkspace } from '../src/server.mjs';
import { herdrExecutable } from '../src/terminal-backends.mjs';
import { browserSession } from '../src/test-browser.mjs';
import { removeTemp } from './remove-temp.mjs';

test('live browser: a terminal pane draws a picture sent to it', { skip: (process.platform !== 'win32' || spawnSync(herdrExecutable(), ['ls', '--json'], { windowsHide: true }).status !== 0) && 'needs Windows and herdr-core' }, async (t) => {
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
  await wait('document.getElementById("guided-setup-dialog")?.open === true', 'first run opened');
  await evaluate('document.querySelector("#guided-setup-dialog .guided-setup-skip")?.click()');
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
  // 24-bit color reaches the screen, and dragging selects even while a program is using the mouse.
  await type('cls; Write-Host "$([char]27)[?1000h$([char]27)[?1006h$([char]27)[38;2;255;100;0mTRUECOLOR$([char]27)[0m"');
  await key('Enter');
  const span = '[...document.querySelectorAll(".xterm-rows span")].find((s) => s.textContent.startsWith("TRUECOLOR") && getComputedStyle(s).color === "rgb(255, 100, 0)")';
  await wait(`Boolean(${span})`, '24-bit color', 30000);
  const [x, y] = await evaluate(`(() => { const box = ${span}.getBoundingClientRect(); return [box.left + 2, box.top + box.height / 2]; })()`);
  await cdp('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', buttons: 1, clickCount: 1 });
  await cdp('Input.dispatchMouseEvent', { type: 'mouseMoved', x: x + 60, y, button: 'left', buttons: 1 });
  await cdp('Input.dispatchMouseEvent', { type: 'mouseReleased', x: x + 60, y, button: 'left', clickCount: 1 });
  await wait('[...document.querySelectorAll(".xterm-selection div")].some((part) => part.getBoundingClientRect().width > 20)', 'selection drawn');
  assert.deepEqual(browser.errors, []);
});
