import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { startWorkspace } from '../src/server.mjs';
import { browserSession, sleep } from '../src/test-browser.mjs';
import { removeTemp } from './remove-temp.mjs';

async function withTempDir(prefix, fn) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
  try {
    return await fn(dir);
  } finally {
    await removeTemp(dir);
  }
}

test('startup with installed agents has no uncaught errors, registers Alt+Space (DOM + host), and opens docked chat tabs when modal closes', { skip: process.platform !== 'win32' }, async () => {
  await withTempDir('jk-startup-reg-', async (dir) => {
    const workspaceRoot = path.join(dir, 'workspace');
    const stateDirectory = path.join(dir, 'state');
    const muxAccountsFile = path.join(dir, 'accounts.toml');
    await fs.mkdir(workspaceRoot, { recursive: true });
    await fs.mkdir(stateDirectory, { recursive: true });

    const providers = [
      { id: 'claude', label: 'Claude Code', available: true, mode: 'cli', models: ['claude-sonnet'] },
      { id: 'codex', label: 'Codex', available: true, mode: 'cli', models: ['codex-1'] },
      { id: 'gemini', label: 'Gemini', available: true, mode: 'cli', models: ['gemini-1'] },
    ];
    const runtime = await startWorkspace({
      port: 0,
      workspaceRoot,
      stateDirectory,
      muxAccountsFile,
      adapters: { discoverProviders: async () => providers },
    });

    let browser;
    try {
      browser = await browserSession(path.join(dir, 'edge'));
      const { cdp, evaluate, wait, key } = browser;
      await cdp('Network.enable');
      await cdp('Page.addScriptToEvaluateOnNewDocument', {
        source: `
          window.__wvMessages = [];
          window.__wvListeners = [];
          window.__pageErrors = [];
          window.addEventListener('error', (e) => window.__pageErrors.push(e.message));
          window.addEventListener('unhandledrejection', (e) => window.__pageErrors.push(String(e.reason)));
          window.chrome = window.chrome || {};
          window.chrome.webview = {
            postMessage(msg) { window.__wvMessages.push(msg); },
            addEventListener(type, fn) { if (type === 'message') window.__wvListeners.push(fn); },
            removeEventListener(type, fn) { window.__wvListeners = window.__wvListeners.filter((f) => f !== fn); },
          };
          window.__emitWebViewMessage = (data) => {
            for (const fn of [...window.__wvListeners]) fn({ data });
          };
        `,
      });
      await cdp('Emulation.setDeviceMetricsOverride', { width: 1200, height: 820, deviceScaleFactor: 1, mobile: false });
      await cdp('Page.navigate', { url: runtime.bootstrapUrl });
      await wait('document.getElementById("guided-setup-dialog")?.open === true', 'welcome opened');
      await wait('Boolean(document.querySelector(".workbench-pane[data-kind=chat]"))', 'chat pane rendered');

      // 1. One chat added normally, a second one behind the open setup screen
      const openedChat = (provider) => `window.__wvMessages.some((m) => m.action === "chat.open" && m.account.startsWith("${provider}-"))`;
      const leaveSetup = async () => {
        await evaluate('document.querySelector("#guided-setup-dialog .guided-setup-skip").click()');
        await wait('!document.getElementById("guided-setup-dialog")?.open', 'setup closed');
      };
      const addChat = async (provider) => {
        await evaluate('[...document.querySelectorAll(".workbench-pane[data-kind=chat] button")].find((b) => b.textContent === "Add a chat").click()');
        await wait('document.querySelector(".account-popover select")', 'add chat form');
        await evaluate(`(() => {
          const form = document.querySelector('.account-popover');
          form.querySelector('[aria-label=Provider]').value = '${provider}';
          form.requestSubmit();
        })()`);
        await wait(`[...document.querySelectorAll('.workbench-pane[data-kind=chat] [role=tab]')].some((t) => t.textContent.startsWith('${provider}'))`, `${provider} tab`);
      };
      await leaveSetup();
      await addChat('claude');
      await wait(openedChat('claude'), 'the first chat opened');
      await evaluate('document.getElementById("run-setup-again-btn").click()');
      await wait('document.getElementById("guided-setup-dialog")?.open === true', 'setup opened again');
      await addChat('chatgpt');
      await sleep(300);
      assert.equal(await evaluate(openedChat('chatgpt')), false, 'chat.open should not fire behind an open modal dialog');

      // Closing setup opens the selected chat tab by itself
      await leaveSetup();
      await wait(openedChat('chatgpt'), 'active chat tab opened after setup closed');
      const openedAccounts = await evaluate('window.__wvMessages.filter((m) => m.action === "chat.open").map((m) => m.account)');
      assert.ok(openedAccounts.some((id) => id.startsWith('claude-')), `Expected claude chat.open, got ${JSON.stringify(openedAccounts)}`);
      assert.ok(openedAccounts.some((id) => id.startsWith('chatgpt-')), `Expected chatgpt chat.open, got ${JSON.stringify(openedAccounts)}`);

      // 2. Alt+Space via DOM keydown returns from Settings to Project workbench
      await evaluate('document.querySelector("[data-view=activity]").click()');
      await wait('document.getElementById("view-activity").hidden === false', 'settings view open');
      await key(' ', 'Space', 32, 1);
      await wait('document.getElementById("view-workbench").hidden === false && document.getElementById("view-activity").hidden === true', 'Alt+Space DOM shortcut returned to project');

      // 3. Alt+Space forwarded from native desktop host (window.accelerator) also returns to Project workbench
      await evaluate('document.querySelector("[data-view=activity]").click()');
      await wait('document.getElementById("view-activity").hidden === false', 'settings view open again');
      await sleep(100);
      await evaluate('window.__emitWebViewMessage({ type: "window.accelerator", key: " ", altKey: true })');
      await wait('document.getElementById("view-workbench").hidden === false && document.getElementById("view-activity").hidden === true', 'Alt+Space host accelerator returned to project');

      const pageErrors = await evaluate('window.__pageErrors');
      assert.deepEqual(pageErrors, []);
      assert.deepEqual(browser.errors, []);
    } finally {
      await browser?.close?.().catch(() => {});
      await runtime.close().catch(() => {});
    }
  });
});

test('WorkbenchHost.IsAltSpaceSysCommand matches WM_SYSCOMMAND SC_KEYMENU+Space and ignores other keys/commands', { skip: process.platform !== 'win32' }, async () => {
  const src = await fs.readFile(path.resolve('desktop/WorkbenchHost.cs'), 'utf8');
  assert.match(src, /static bool IsAltSpaceSysCommand\(/, 'WorkbenchHost must define IsAltSpaceSysCommand');
  assert.match(src, /protected override bool ProcessCmdKey\(/, 'WorkbenchHost must override ProcessCmdKey for Alt+Space');

  // Compile and run the exact IsAltSpaceSysCommand logic via csc.exe
  const csc = path.join(process.env.WINDIR || 'C:\\Windows', 'Microsoft.NET', 'Framework64', 'v4.0.30319', 'csc.exe');
  const match = src.match(/static bool IsAltSpaceSysCommand[\s\S]*?\n {4}\}/);
  assert.ok(match, 'Could not extract IsAltSpaceSysCommand method');
  await withTempDir('jk-altspace-cs-', async (dir) => {
    const csFile = path.join(dir, 'Check.cs');
    const exeFile = path.join(dir, 'Check.exe');
    await fs.writeFile(csFile, `
using System;
static class Check {
    ${match[0]}
    static void AssertEq(bool actual, bool expected, string name) {
        if (actual != expected) throw new Exception(name + ": expected " + expected + ", got " + actual);
    }
    static int Main() {
        AssertEq(IsAltSpaceSysCommand(0x0112, (IntPtr)0xF100, (IntPtr)0x20), true, "Alt+Space");
        AssertEq(IsAltSpaceSysCommand(0x0112, (IntPtr)0xF101, (IntPtr)0x20), true, "Alt+Space low bits masked");
        AssertEq(IsAltSpaceSysCommand(0x0112, (IntPtr)0xF100, (IntPtr)0x66), false, "Alt+F");
        AssertEq(IsAltSpaceSysCommand(0x0112, (IntPtr)0xF030, (IntPtr)0x20), false, "SC_MAXIMIZE");
        AssertEq(IsAltSpaceSysCommand(0x0104, (IntPtr)0xF100, (IntPtr)0x20), false, "wrong msg");
        return 0;
    }
}
`, 'utf8');
    execFileSync(csc, ['/nologo', '/target:exe', '/platform:x64', `/out:${exeFile}`, csFile], { stdio: 'pipe', windowsHide: true });
    execFileSync(exeFile, [], { stdio: 'pipe', windowsHide: true });
  });
});
