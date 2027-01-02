import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { startWorkspace } from '../src/server.mjs';
import { herdrExecutable } from '../src/terminal-backends.mjs';
import { browserSession, sleep } from '../src/test-browser.mjs';
import { removeTemp } from './remove-temp.mjs';

test('live browser: files named in a terminal open with a click and have their own right-click menu', { skip: (process.platform !== 'win32' || spawnSync(herdrExecutable(), ['ls', '--json'], { windowsHide: true }).status !== 0) && 'needs Windows and herdr-core' }, async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'jackalope-links-'));
  await mkdir(join(directory, 'ws'));
  await writeFile(join(directory, 'ws', 'chat.ps1'), `cls
$clip = [char]::ConvertFromUtf32(0x1F4CE); $bar = [char]0x2502
Write-Host "  17:44 dot $bar Please review both."
Write-Host "            $bar $clip Ann_Lee_Resume(2027-1).pdf"
Write-Host "Saved C:\\Users\\Ann Lee\\plan v2.pdf and notes.md"
`);
  const runtime = await startWorkspace({ port: 0, workspaceRoot: join(directory, 'ws'), stateDirectory: join(directory, 'state'), adapters: { discoverProviders: async () => [] } });
  const browser = await browserSession(join(directory, 'edge'));
  t.after(async () => { await browser.close?.(); await runtime.close(); await removeTemp(directory); });
  const { cdp, evaluate, wait, clickElement, type, key } = browser;
  await cdp('Emulation.setDeviceMetricsOverride', { width: 1800, height: 900, deviceScaleFactor: 1, mobile: false });
  // Opening is recorded instead of done, so the test opens no windows.
  await cdp('Page.addScriptToEvaluateOnNewDocument', { source: `window.opened=[];const real=window.fetch;window.fetch=async(url,options)=>{const body=typeof options?.body==='string'?options.body:'';if(/tool\\.(openDocument|openChatGptApp|openExternal)/.test(String(url)+body)){window.opened.push(String(url)+body);const missing=/Resume/.test(body)&&window.missing;return new Response(JSON.stringify(missing?{error:'still on Dot'}:{fullPath:'C:/x.pdf',opened:true,direct:true}),{status:missing?404:200,headers:{'content-type':'application/json'}})}return real(url,options)}` });
  await cdp('Page.navigate', { url: runtime.bootstrapUrl });
  const pane = '.workbench-pane[data-kind=terminal]';
  await wait(`Boolean(document.querySelector("${pane} .xterm"))`, 'terminal', 30000);
  await wait('document.getElementById("guided-setup-dialog")?.open === true', 'first run opened');
  await evaluate('document.querySelector("#guided-setup-dialog .guided-setup-skip")?.click()');
  await wait(`/PS [A-Z]:/.test(document.querySelector("${pane} .xterm-rows")?.textContent ?? "")`, 'shell prompt', 30000);
  await clickElement(`${pane} .xterm`);
  await sleep(3000);
  await type('powershell -NoProfile -ExecutionPolicy Bypass -File chat.ps1');
  await key('Enter');
  await wait(`/plan v2\\.pdf/.test(document.querySelector("${pane} .xterm-rows")?.textContent ?? "")`, 'chat drawn');
  await sleep(500);
  const place = (text) => evaluate(`(()=>{for(const row of document.querySelectorAll('${pane} .xterm-rows > div')){const w=document.createTreeWalker(row,4);for(let n;n=w.nextNode();){const i=n.data.indexOf(${JSON.stringify(text)});if(i>=0){const r=document.createRange();r.setStart(n,i);r.setEnd(n,i+1);const b=r.getBoundingClientRect();return [b.x+b.width/2,b.y+b.height/2]}}}return null})()`);
  const press = async ([x, y], button = 'left') => {
    await cdp('Input.dispatchMouseEvent', { type: 'mouseMoved', x: x - 3, y }); await cdp('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y }); await sleep(300);
    for (const kind of ['mousePressed', 'mouseReleased']) await cdp('Input.dispatchMouseEvent', { type: kind, x, y, button, clickCount: 1 });
    await sleep(300);
  };
  const last = () => evaluate('window.opened.at(-1) ?? ""');

  await press(await place('Resume'));
  assert.match(await last(), /"path":"Ann_Lee_Resume\(2027-1\)\.pdf"/, 'a sent file opens by its clean name');
  assert.match(await last(), /"sent":true/);
  await press(await place('v2.pdf'));
  assert.match(await last(), /plan v2\.pdf/, 'a path with spaces opens whole');
  await press(await place('notes.md'));
  assert.match(await last(), /"path":"notes\.md"/);
  const count = await evaluate('window.opened.length');
  await press(await place('review'));
  assert.equal(await evaluate('window.opened.length'), count, 'ordinary words do nothing');

  // Selecting the whole line first, as in the report, must not put the chat frame into the name.
  const [x, y] = await place('Resume');
  await cdp('Input.dispatchMouseEvent', { type: 'mousePressed', x: x - 120, y, button: 'left', buttons: 1, clickCount: 1 });
  await cdp('Input.dispatchMouseEvent', { type: 'mouseMoved', x: x + 60, y, button: 'left', buttons: 1 });
  await cdp('Input.dispatchMouseEvent', { type: 'mouseReleased', x: x + 60, y, button: 'left', clickCount: 1 });
  assert.equal(await evaluate('window.opened.length'), count, 'dragging selects and opens nothing');
  await press([x, y], 'right');
  const menu = await evaluate('[...document.querySelectorAll(".pane-menu button")].map((b) => b.textContent)');
  assert.deepEqual(menu.slice(0, 3), ['Open file', 'Show file in Explorer', 'Copy file name']);
  await evaluate('[...document.querySelectorAll(".pane-menu button")].find((b) => b.textContent === "Show file in Explorer").click()');
  await sleep(300);
  assert.match(await last(), /"folder":true/);

  // A file that is not on this PC says where it is and offers the app.
  await evaluate('window.missing = true'); await key('Escape', 'Escape', 27); await sleep(1600);
  await evaluate('getSelection()?.removeAllRanges()');
  await press(await place('review'));
  await press(await place('Resume'));
  await wait('/still on Dot/.test(document.querySelector("dialog[open]")?.textContent ?? "")', 'explanation shown');
  if (process.env.LINKS_SHOT) await writeFile(process.env.LINKS_SHOT, Buffer.from((await cdp('Page.captureScreenshot', { format: 'png' })).data, 'base64'));
  await evaluate('document.querySelector("dialog[open] .primary").click()');
  await sleep(300);
  assert.match(await last(), /openChatGptApp/);
  assert.deepEqual(browser.errors, []);
});
