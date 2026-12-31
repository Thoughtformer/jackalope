import assert from 'node:assert/strict';
import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { startWorkspace } from '../src/server.mjs';
import { browserSession } from '../src/test-browser.mjs';
import { releaseAssetUrls } from '../src/update-download.mjs';
import { removeTempSync } from './remove-temp.mjs';

async function withTempDir(prefix, fn) {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  try {
    return await fn(dir);
  } finally {
    removeTempSync(dir);
  }
}

function makeSignedRelease(version = '0.5.1') {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  const publicKeyPem = publicKey.export({ type: 'spki', format: 'pem' }).toString('utf8');
  const zipContent = Buffer.from('PK\x03\x04verified-zip');
  const assets = releaseAssetUrls(version);
  const sha256 = createHash('sha256').update(zipContent).digest('hex');
  const sumsBytes = Buffer.from(`${sha256}  ${assets.zipName}\n`, 'utf8');
  const sigBase64 = sign(null, sumsBytes, privateKey).toString('base64');
  const makeRes = (body, status = 200) => {
    const buf = Buffer.isBuffer(body) ? body : Buffer.from(body, 'utf8');
    return {
      ok: status >= 200 && status < 300,
      status,
      headers: { get: (k) => (k.toLowerCase() === 'content-length' ? String(buf.length) : null) },
      arrayBuffer: async () => buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength),
    };
  };
  const fetchFn = async (url) => {
    if (url === assets.sumsUrl) return makeRes(sumsBytes);
    if (url === assets.sigUrl) return makeRes(sigBase64);
    if (url === assets.zipUrl) return makeRes(zipContent);
    return makeRes('', 404);
  };
  return { publicKeyPem, fetchFn, sha256 };
}

async function waitForReady(origin, token, ceilingMs = 60000) {
  const start = Date.now();
  while (Date.now() - start < ceilingMs) {
    const res = await fetch(`${origin}/api/update/status`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: origin, 'X-Jackalope-Token': token },
      body: '{}',
    });
    const data = await res.json();
    if (data.state === 'ready' || data.state === 'error') return data;
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error('Timed out waiting for update download');
}

async function waitForDom(evaluate, expression, description, ceilingMs = 60000) {
  const start = Date.now();
  while (Date.now() - start < ceilingMs) {
    try {
      if (await evaluate(expression)) return;
    } catch (err) {
      if (!/-32000|Execution context was destroyed|navigated/i.test(String(err?.message || err))) throw err;
    }
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error(`Timed out: ${description}`);
}

function makeStartOpts(dir, name, appRoot, rel, extra = {}) {
  const stateDirectory = join(dir, `state-${name}`);
  const muxAccountsFile = join(dir, `mux-${name}`, 'accounts.toml');
  const updateCacheFile = join(dir, `appdata-${name}`, 'update-check.json');
  const updateUserDataDir = join(dir, `userdata-${name}`);
  mkdirSync(stateDirectory, { recursive: true });
  mkdirSync(join(dir, `mux-${name}`), { recursive: true });
  mkdirSync(updateUserDataDir, { recursive: true });
  return {
    port: 0,
    workspaceRoot: appRoot,
    appRoot,
    stateDirectory,
    muxAccountsFile,
    updateCacheFile,
    updateUserDataDir,
    updatePublicKey: rel.publicKeyPem,
    updateDownloadFetch: rel.fetchFn,
    currentVersion: '0.5.0',
    hostPid: process.pid,
    adapters: { discoverProviders: async () => [] },
    ...extra,
  };
}

test('POST /api/update/download refuses requests without session token', async () => {
  await withTempDir('jk-upd-auth-', async (dir) => {
    const appDir = join(dir, 'zip-app');
    mkdirSync(appDir, { recursive: true });
    const rel = makeSignedRelease('0.5.1');
    const runtime = await startWorkspace(makeStartOpts(dir, 'auth', appDir, rel));
    try {
      const res = await fetch(`${runtime.origin}/api/update/download`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: runtime.origin },
        body: JSON.stringify({ version: '0.5.1' }),
      });
      assert.equal(res.status, 403);
    } finally {
      await runtime.close();
    }
  });
});

test('POST /api/update/download refuses git-clone installs and non-desktop launches', async () => {
  await withTempDir('jk-upd-ineligible-', async (dir) => {
    const gitApp = join(dir, 'git-app');
    mkdirSync(join(gitApp, '.git'), { recursive: true });
    const rel = makeSignedRelease('0.5.1');

    const gitRuntime = await startWorkspace(makeStartOpts(dir, 'git', gitApp, rel));
    try {
      const aboutGit = await (await fetch(`${gitRuntime.origin}/api/about`, {
        headers: { 'X-Jackalope-Token': gitRuntime.token },
      })).json();
      assert.equal(aboutGit.selfUpdateAvailable, false);

      const refusedGit = await fetch(`${gitRuntime.origin}/api/update/download`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: gitRuntime.origin, 'X-Jackalope-Token': gitRuntime.token },
        body: JSON.stringify({ version: '0.5.1' }),
      });
      assert.equal(refusedGit.status, 403);
      assert.match((await refusedGit.json()).error, /zip installs/i);
    } finally {
      await gitRuntime.close();
    }

    const zipApp = join(dir, 'zip-app');
    mkdirSync(zipApp, { recursive: true });
    const noHostRuntime = await startWorkspace(makeStartOpts(dir, 'nohost', zipApp, rel, { hostPid: NaN }));
    try {
      const refusedNoHost = await fetch(`${noHostRuntime.origin}/api/update/download`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: noHostRuntime.origin, 'X-Jackalope-Token': noHostRuntime.token },
        body: JSON.stringify({ version: '0.5.1' }),
      });
      assert.equal(refusedNoHost.status, 403);
      assert.match((await refusedNoHost.json()).error, /desktop app/i);
    } finally {
      await noHostRuntime.close();
    }
  });
});

test('POST /api/update/download stages verified ZIP and writes pending.json for eligible ZIP desktop install', async () => {
  await withTempDir('jk-upd-ready-', async (dir) => {
    const zipApp = join(dir, 'zip-app');
    mkdirSync(zipApp, { recursive: true });
    const rel = makeSignedRelease('0.5.1');
    const opts = makeStartOpts(dir, 'ready', zipApp, rel);
    const runtime = await startWorkspace(opts);
    try {
      const about = await (await fetch(`${runtime.origin}/api/about`, {
        headers: { 'X-Jackalope-Token': runtime.token },
      })).json();
      assert.equal(about.selfUpdateAvailable, true);

      const startRes = await fetch(`${runtime.origin}/api/update/download`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: runtime.origin, 'X-Jackalope-Token': runtime.token },
        body: JSON.stringify({ version: '0.5.1' }),
      });
      assert.equal(startRes.status, 202);

      const finalStatus = await waitForReady(runtime.origin, runtime.token);
      assert.equal(finalStatus.state, 'ready');
      assert.equal(finalStatus.pending.version, '0.5.1');
      assert.equal(finalStatus.pending.sha256, rel.sha256);

      const pendingPath = join(opts.updateUserDataDir, 'updates', 'pending.json');
      assert.equal(existsSync(pendingPath), true);
      assert.equal(JSON.parse(readFileSync(pendingPath, 'utf8')).sha256, rel.sha256);
    } finally {
      await runtime.close();
    }
  });
});

test('headless Edge: Update now -> progress -> Restart to update posts { action: "update.apply" }', { skip: process.platform !== 'win32', timeout: 120000 }, async (t) => {
  const prevHc = process.env.HC_TERMINAL_ID;
  const prevClaude = process.env.CLAUDECODE;
  t.after(() => {
    if (prevHc === undefined) delete process.env.HC_TERMINAL_ID;
    else process.env.HC_TERMINAL_ID = prevHc;
    if (prevClaude === undefined) delete process.env.CLAUDECODE;
    else process.env.CLAUDECODE = prevClaude;
  });
  delete process.env.HC_TERMINAL_ID;
  delete process.env.CLAUDECODE;
  await withTempDir('jk-upd-edge-', async (dir) => {
    const zipApp = join(dir, 'zip-app');
    mkdirSync(zipApp, { recursive: true });
    const rel = makeSignedRelease('0.5.1');
    const opts = makeStartOpts(dir, 'edge', zipApp, rel, {
      currentVersion: '0.0.1',
      hostPid: process.pid,
      updateFetch: async () => ({
        ok: true,
        status: 200,
        async json() {
          return {
            tag_name: 'v0.5.1',
            draft: false,
            prerelease: false,
            html_url: 'https://github.com/Thoughtformer/jackalope/releases/tag/v0.5.1',
            body: 'Test release notes',
          };
        },
      }),
    });
    const runtime = await startWorkspace(opts);
    let browser;
    try {
      browser = await browserSession(join(dir, 'edge-profile'));
      const { cdp, evaluate } = browser;
      await cdp('Page.addScriptToEvaluateOnNewDocument', {
        source: `
          window.__postedUpdateMessages = [];
          window.chrome = window.chrome || {};
          window.chrome.webview = {
            postMessage(msg) { window.__postedUpdateMessages.push(msg); },
            addEventListener() {},
            removeEventListener() {},
          };
        `,
      });
      await cdp('Emulation.setDeviceMetricsOverride', { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false });
      await cdp('Page.navigate', { url: runtime.bootstrapUrl });

      await waitForDom(evaluate, 'Boolean(document.querySelector("#workbench-panes .workbench-pane"))', 'workbench mounted');
      await waitForDom(evaluate, 'document.getElementById("guided-setup-dialog")?.open === true', 'welcome opened');
      await evaluate('document.querySelector("#guided-setup-dialog .guided-setup-skip")?.click()');
      await waitForDom(evaluate, '!document.getElementById("guided-setup-dialog")?.open', 'welcome closed');

      // Wait for update notice pill to appear and open update dialog
      await waitForDom(evaluate, 'document.getElementById("jackalope-update-pill")?.hidden === false', 'update pill visible');
      await evaluate('document.getElementById("jackalope-update-open").click()');
      await waitForDom(evaluate, 'document.getElementById("jackalope-update-dialog")?.open === true', 'update dialog open');
      await waitForDom(evaluate, 'Boolean(document.getElementById("jackalope-update-now-btn"))', 'Update now button shown');

      // Click Update now, wait for Restart to update confirmation (verifies showRestartConfirm does not throw)
      await evaluate('document.getElementById("jackalope-update-now-btn").click()');
      await waitForDom(evaluate, 'Boolean(document.getElementById("jackalope-update-restart-btn"))', 'Restart to update button shown');
      assert.equal(Boolean(await evaluate('Boolean(document.getElementById("jackalope-update-cancel-btn"))')), true);

      // Click Restart to update and assert exact contract postMessage
      await evaluate('document.getElementById("jackalope-update-restart-btn").click()');
      const posted = await evaluate('window.__postedUpdateMessages');
      const applyMsgs = posted.filter((m) => m && m.action === 'update.apply');
      assert.deepEqual(applyMsgs, [{ action: 'update.apply' }]);
      assert.deepEqual(browser.errors, [], 'no runtime errors in browser');
    } finally {
      if (browser) await browser.close();
      await runtime.close();
    }
  });
});
