import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { copyFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { pathToFileURL } from 'node:url';
import { createCheckpoint } from '../src/checkpoint.mjs';
import { createWorkbench } from '../src/workbench.mjs';
import { startWorkspace } from '../src/server.mjs';

function temp(t, prefix) {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  t.after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 150 }));
  return dir;
}

function repo(dir) {
  const run = (args) => execFileSync('git', args, { cwd: dir, windowsHide: true, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  run(['init', '-q']);
  run(['config', 'user.name', 'Test']);
  run(['config', 'user.email', 'test@example.com']);
  run(['config', 'core.autocrlf', 'false']);
  writeFileSync(join(dir, 'a.txt'), 'one\n');
  run(['add', 'a.txt']);
  run(['commit', '-q', '-m', 'init']);
}

async function api(origin, token, action, input = {}) {
  const response = await fetch(`${origin}/api/control`, {
    method: 'POST',
    headers: { origin, 'content-type': 'application/json', 'x-jackalope-token': token },
    body: JSON.stringify({ action, ...input }),
  });
  return { status: response.status, body: await response.json() };
}

function cookiePair(setCookie) {
  const match = String(setCookie).match(/^(jackalope_session(?:_\d+)?)=([^;]+)/i);
  assert.ok(match, `missing session cookie in ${setCookie}`);
  return { name: match[1], value: match[2] };
}

test('startup ignores a planted git.exe or pwsh.exe even when NoDefaultCurrentDirectoryInExePath is unset', { skip: process.platform !== 'win32', timeout: 30000 }, async (t) => {
  const dir = temp(t, 'jackalope-plant-');
  repo(dir);
  copyFileSync(process.execPath, join(dir, 'git.exe'));
  copyFileSync(process.execPath, join(dir, 'pwsh.exe'));
  const serverUrl = pathToFileURL(join(import.meta.dirname, '..', 'src', 'server.mjs')).href;
  const env = { ...process.env };
  delete env.NoDefaultCurrentDirectoryInExePath;
  const probe = spawnSync(process.execPath, ['--input-type=module', '-e', `
    import { startWorkspace } from ${JSON.stringify(serverUrl)};
    if (process.env.NoDefaultCurrentDirectoryInExePath !== '1') {
      console.error('startup did not set NoDefaultCurrentDirectoryInExePath');
      process.exit(2);
    }
    const workspace = await startWorkspace({ port: 0, stateDirectory: ${JSON.stringify(join(dir, 'state'))}, workspaceRoot: ${JSON.stringify(dir)}, quotaPollMs: 3600000 });
    try {
      const post = async (action, input = {}) => {
        const response = await fetch(workspace.origin + '/api/control', {
          method: 'POST',
          headers: { origin: workspace.origin, 'content-type': 'application/json', 'x-jackalope-token': workspace.token },
          body: JSON.stringify({ action, ...input }),
        });
        return { status: response.status, body: await response.json() };
      };
      const changes = await post('tool.changes');
      if (changes.status !== 200 || changes.body.result?.repository !== true) {
        console.error('changes failed', JSON.stringify(changes));
        process.exit(3);
      }
      const started = await post('tool.terminalStart');
      if (started.status !== 200) {
        console.error('terminal failed', JSON.stringify(started));
        process.exit(4);
      }
      const marker = 'PLANTED-SHELL-OK';
      await post('tool.terminalInput', { id: started.body.result.id, text: "Write-Output 'PLANTED-SHELL-OK'", submit: true });
      const deadline = Date.now() + 12000;
      let output = '';
      while (Date.now() < deadline) {
        const read = await post('tool.terminalRead', { id: started.body.result.id });
        output = read.body.result?.output ?? '';
        if (output.includes(marker)) break;
        await new Promise((resolve) => setTimeout(resolve, 80));
      }
      if (!output.includes(marker)) {
        console.error('shell marker missing', output);
        process.exit(5);
      }
      await post('tool.terminalStop', { id: started.body.result.id });
      console.log('plant-ok');
    } finally {
      await workspace.close();
    }
  `], { cwd: dir, env, encoding: 'utf8', windowsHide: true, timeout: 25000 });
  assert.equal(probe.status, 0, probe.stderr || probe.stdout);
  assert.match(probe.stdout, /plant-ok/);
});

test('checkpoint does not run a git.exe planted in the project folder', { skip: process.platform !== 'win32' }, async (t) => {
  const dir = temp(t, 'jackalope-ckpt-');
  repo(dir);
  copyFileSync(process.execPath, join(dir, 'git.exe'));
  const saved = process.env.NoDefaultCurrentDirectoryInExePath;
  delete process.env.NoDefaultCurrentDirectoryInExePath;
  t.after(() => {
    if (saved === undefined) delete process.env.NoDefaultCurrentDirectoryInExePath;
    else process.env.NoDefaultCurrentDirectoryInExePath = saved;
  });
  const result = await createCheckpoint({
    root: dir,
    snapshot: { notes: [], jobs: [] },
    subject: 'planted git',
    redact: (value) => value,
  });
  const context = readFileSync(result.contextPath, 'utf8');
  assert.doesNotMatch(context, /No version-history summary available/);
  assert.match(context, /init/);
});

test('browser session cookie is not the API token, rejects same-site fetch, and dies on restart', async (t) => {
  const stateDirectory = temp(t, 'jackalope-cookie-state-');
  const workspaceRoot = temp(t, 'jackalope-cookie-root-');
  const first = await startWorkspace({ port: 0, stateDirectory, workspaceRoot, quotaPollMs: 3_600_000 });
  const port = Number(new URL(first.origin).port);
  t.after(async () => { await first.close().catch(() => {}); });
  const boot = await fetch(first.bootstrapUrl, { redirect: 'manual', headers: { connection: 'close' } });
  assert.equal(boot.status, 302);
  const cookie = cookiePair(boot.headers.get('set-cookie') || '');
  assert.notEqual(cookie.value, first.token);

  const sameSite = await fetch(`${first.origin}/api/status`, {
    headers: { cookie: `${cookie.name}=${cookie.value}`, 'sec-fetch-site': 'same-site', connection: 'close' },
  });
  assert.equal(sameSite.status, 403);

  const sameOrigin = await fetch(`${first.origin}/api/status`, {
    headers: { cookie: `${cookie.name}=${cookie.value}`, 'sec-fetch-site': 'same-origin', connection: 'close' },
  });
  assert.equal(sameOrigin.status, 200);

  await first.close();
  const second = await startWorkspace({ port, stateDirectory, workspaceRoot, quotaPollMs: 3_600_000 });
  t.after(async () => { await second.close(); });
  const reused = await fetch(`${second.origin}/api/status`, {
    headers: { cookie: `${cookie.name}=${cookie.value}`, 'sec-fetch-site': 'same-origin', connection: 'close' },
  });
  assert.equal(reused.status, 403);
  await second.close();
});

test('Open in Explorer refuses a UNC path outside a Range', async (t) => {
  const root = temp(t, 'jackalope-unc-');
  const workbench = createWorkbench({ root, stateDirectory: join(root, '.jackalope') });
  t.after(async () => { await workbench.close(); });
  await assert.rejects(
    workbench.handle('tool.openExplorer', { path: '\\\\attacker\\share\\x.txt', fromTerminal: true, allowOutside: true }),
    { statusCode: 403 },
  );
});
