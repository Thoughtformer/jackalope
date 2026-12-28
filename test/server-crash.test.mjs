import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { pathToFileURL } from 'node:url';
const serverUrl = pathToFileURL(join(import.meta.dirname, '..', 'src', 'server.mjs')).href;
const providersUrl = pathToFileURL(join(import.meta.dirname, '..', 'src', 'providers.mjs')).href;

function temp(t, prefix) {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  t.after(() => {
    try { rmSync(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 150 }); }
    catch { /* child may still be releasing the folder on Windows */ }
  });
  return dir;
}

async function stopChild(child) {
  if (child.exitCode !== null) return;
  if (process.platform === 'win32' && child.pid) {
    spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' });
  } else {
    child.kill();
  }
  if (child.exitCode !== null) return;
  await Promise.race([
    new Promise((resolve) => child.once('exit', resolve)),
    new Promise((resolve) => setTimeout(resolve, 3000)),
  ]);
}

function childEnv() {
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  return env;
}

function collect(child) {
  let out = '';
  child.stdout.on('data', (chunk) => { out += chunk; });
  child.stderr.on('data', (chunk) => { out += chunk; });
  return () => out;
}

function waitForText(read, pattern, ms = 12000) {
  return new Promise((resolve, reject) => {
    const started = Date.now();
    const timer = setInterval(() => {
      const out = read();
      if (pattern.test(out)) {
        clearInterval(timer);
        resolve(out);
      } else if (Date.now() - started > ms) {
        clearInterval(timer);
        reject(new Error(`timed out waiting for ${pattern}: ${out}`));
      }
    }, 40);
  });
}

test('a thrown error in a request is logged and the server keeps serving', { timeout: 20000 }, async (t) => {
  const stateDirectory = temp(t, 'jackalope-crash-req-');
  const workspaceRoot = temp(t, 'jackalope-crash-root-');
  const child = spawn(process.execPath, ['--input-type=module', '-e', `
    import * as providerAdapters from ${JSON.stringify(providersUrl)};
    import { startWorkspace } from ${JSON.stringify(serverUrl)};
    const workspace = await startWorkspace({
      port: 0,
      stateDirectory: ${JSON.stringify(stateDirectory)},
      workspaceRoot: ${JSON.stringify(workspaceRoot)},
      quotaPollMs: 3600000,
      adapters: {
        ...providerAdapters,
        discoverProviders: async () => { throw new Error('request-boom'); },
      },
    });
    const failed = await fetch(workspace.origin + '/api/control', {
      method: 'POST',
      headers: { origin: workspace.origin, 'content-type': 'application/json', 'x-jackalope-token': workspace.token, connection: 'close' },
      body: JSON.stringify({ action: 'provider.refresh' }),
    });
    const body = await failed.json();
    const stillUp = await fetch(workspace.origin + '/api/workspace', {
      headers: { 'x-jackalope-token': workspace.token, connection: 'close' },
    });
    console.log('RESULT ' + JSON.stringify({ status: failed.status, error: body.error, still: stillUp.status }));
    await workspace.close();
  `], { env: childEnv(), stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
  const read = collect(child);
  t.after(() => stopChild(child));
  const code = await new Promise((resolve) => child.once('exit', resolve));
  assert.equal(code, 0, read());
  assert.match(read(), /request-boom/);
  const result = JSON.parse(read().match(/RESULT (\{.*\})/)[1]);
  assert.deepEqual(result, { status: 500, error: 'Workspace request failed', still: 200 });
});

test('a rejected promise is logged and the server keeps serving', { timeout: 20000 }, async (t) => {
  const stateDirectory = temp(t, 'jackalope-crash-rej-');
  const workspaceRoot = temp(t, 'jackalope-crash-rej-root-');
  const child = spawn(process.execPath, ['--input-type=module', '-e', `
    import { startWorkspace } from ${JSON.stringify(serverUrl)};
    const workspace = await startWorkspace({
      port: 0,
      stateDirectory: ${JSON.stringify(stateDirectory)},
      workspaceRoot: ${JSON.stringify(workspaceRoot)},
      quotaPollMs: 3600000,
    });
    console.log('READY ' + JSON.stringify({ origin: workspace.origin, token: workspace.token }));
    Promise.reject(new Error('reject-boom'));
    setInterval(() => {}, 1000);
  `], { env: childEnv(), stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
  const read = collect(child);
  t.after(() => stopChild(child));

  const ready = await waitForText(read, /READY /);
  const { origin, token } = JSON.parse(ready.match(/READY (\{.*\})/)[1]);
  await waitForText(read, /reject-boom/);
  assert.match(read(), /Workspace server unhandled rejection/);

  const stillUp = await fetch(`${origin}/api/workspace`, {
    headers: { 'x-jackalope-token': token, connection: 'close' },
    signal: AbortSignal.timeout(5000),
  });
  assert.equal(stillUp.status, 200);
  assert.equal(child.exitCode, null);
  await stopChild(child);
});

test('an uncaught exception is logged and the server exits with a clear message', { timeout: 20000 }, async (t) => {
  const stateDirectory = temp(t, 'jackalope-crash-unc-');
  const workspaceRoot = temp(t, 'jackalope-crash-unc-root-');
  const child = spawn(process.execPath, ['--input-type=module', '-e', `
    import { startWorkspace } from ${JSON.stringify(serverUrl)};
    await startWorkspace({
      port: 0,
      stateDirectory: ${JSON.stringify(stateDirectory)},
      workspaceRoot: ${JSON.stringify(workspaceRoot)},
      quotaPollMs: 3600000,
    });
    console.log('READY');
    setTimeout(() => { throw new Error('uncaught-boom'); }, 20);
  `], { env: childEnv(), stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
  const read = collect(child);
  t.after(() => stopChild(child));

  const code = await new Promise((resolve) => child.once('exit', resolve));
  assert.equal(code, 1);
  assert.match(read(), /uncaught-boom/);
  assert.match(read(), /Workspace server uncaught exception/);
});
