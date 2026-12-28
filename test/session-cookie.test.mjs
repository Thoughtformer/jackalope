import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { startWorkspace } from '../src/server.mjs';

function temp(t, prefix) {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  t.after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 100 }));
  return dir;
}

function cookiePair(setCookie) {
  const match = String(setCookie).match(/^(jackalope_session(?:_\d+)?)=([^;]+)/i);
  assert.ok(match, `missing session cookie in ${setCookie}`);
  return { name: match[1], value: match[2] };
}

test('desktop mode uses a per-run session cookie that is not the API token and dies on restart', { timeout: 20000 }, async (t) => {
  const stateDirectory = temp(t, 'jk-desk-cookie-state-');
  const workspaceRoot = temp(t, 'jk-desk-cookie-root-');
  const previous = process.env.JACKALOPE_API_TOKEN;
  process.env.JACKALOPE_API_TOKEN = 'desktop-token-aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
  t.after(() => {
    if (previous === undefined) delete process.env.JACKALOPE_API_TOKEN;
    else process.env.JACKALOPE_API_TOKEN = previous;
  });

  const first = await startWorkspace({ port: 0, stateDirectory, workspaceRoot, quotaPollMs: 3_600_000 });
  const port = Number(new URL(first.origin).port);
  t.after(async () => { await first.close().catch(() => {}); });
  assert.equal(first.token, process.env.JACKALOPE_API_TOKEN);

  const boot = await fetch(first.bootstrapUrl, { redirect: 'manual', headers: { connection: 'close' } });
  assert.equal(boot.status, 302);
  const cookie = cookiePair(boot.headers.get('set-cookie') || '');
  assert.notEqual(cookie.value, first.token, 'desktop session cookie must not be the API token');

  const tokenCookie = await fetch(`${first.origin}/api/status`, {
    headers: { cookie: `${cookie.name}=${first.token}`, 'sec-fetch-site': 'same-origin', connection: 'close' },
  });
  assert.equal(tokenCookie.status, 403, 'API token must not authenticate as the session cookie');

  const sessionOk = await fetch(`${first.origin}/api/status`, {
    headers: { cookie: `${cookie.name}=${cookie.value}`, 'sec-fetch-site': 'same-origin', connection: 'close' },
  });
  assert.equal(sessionOk.status, 200);

  await first.close();
  const second = await startWorkspace({ port, stateDirectory, workspaceRoot, quotaPollMs: 3_600_000 });
  t.after(async () => { await second.close(); });
  const reusedSession = await fetch(`${second.origin}/api/status`, {
    headers: { cookie: `${cookie.name}=${cookie.value}`, 'sec-fetch-site': 'same-origin', connection: 'close' },
  });
  assert.equal(reusedSession.status, 403, 'previous desktop session cookie must die on restart');
  const reusedToken = await fetch(`${second.origin}/api/status`, {
    headers: { cookie: `${cookie.name}=${first.token}`, 'sec-fetch-site': 'same-origin', connection: 'close' },
  });
  assert.equal(reusedToken.status, 403, 'API token cookie must not survive restart');
  await second.close();
});

test('desktop host writes the per-run session id, not the API token, and offers restart when the server exits', () => {
  const host = readFileSync(new URL('../desktop/WorkbenchHost.cs', import.meta.url), 'utf8');
  assert.equal(host.includes('CreateCookie("jackalope_session_" + origin.Port, sessionToken'), false);
  assert.match(host, /jackalope_session_/);
  assert.match(host, /Process\.Exited|EnableRaisingEvents/);
  assert.match(host, /restart/i);
  assert.match(host, /JACKALOPE_BOOTSTRAP_URL/);
  const openPs1 = readFileSync(new URL('../desktop/Open JACKALOPE.ps1', import.meta.url), 'utf8');
  assert.match(openPs1, /JACKALOPE_BOOTSTRAP_URL/);
  assert.match(openPs1, /bootstrapUrl/);
});
