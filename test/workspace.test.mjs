import assert from 'node:assert/strict';
import { link, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { test } from 'node:test';
import { startWorkspace } from '../src/server.mjs';
import { removeTemp } from './remove-temp.mjs';

async function workspaceFor(t) {
  const stateDirectory = await mkdtemp(join(tmpdir(), 'jackalope-http-'));
  const instances = [];
  t.after(async () => {
    for (const instance of instances) await instance.close();
    await removeTemp(stateDirectory);
  });
  return async () => {
    const workspace = await startWorkspace({ port: 0, stateDirectory });
    instances.push(workspace);
    return workspace;
  };
}

function post(origin, route, payload, token, requestOrigin = origin) {
  const headers = { origin: requestOrigin, 'content-type': 'application/json' };
  if (token) headers['x-jackalope-token'] = token;
  return fetch(origin + route, {
    method: 'POST',
    headers,
    body: JSON.stringify(payload),
  });
}

function get(origin, route, token) {
  return fetch(origin + route, token ? { headers: { 'x-jackalope-token': token } } : {});
}

test('a project note can become a job with real CLI evidence and survive a restart', { timeout: 10000 }, async (t) => {
  const start = await workspaceFor(t);
  const workspace = await start();
  const { origin, token } = workspace;
  let response = await post(origin, '/api/notes', { text: 'Confirm the original requirements are present.' }, token);
  assert.equal(response.status, 201);
  const note = await response.json();
  response = await post(origin, '/api/jobs', { noteId: note.id }, token);
  assert.equal(response.status, 201);
  const queued = await response.json();
  assert.equal(queued.status, 'queued');

  const checkRoute = `/api/jobs/${queued.id}/baseline-check`;
  response = await post(origin, checkRoute, { command: 'this field has no execution authority' }, token);
  assert.equal(response.status, 202);
  await response.json();
  let snapshot;
  for (let attempt = 0; attempt < 100; attempt += 1) {
    snapshot = await (await get(origin, '/api/workspace', token)).json();
    if (snapshot.jobs[0].status !== 'running') break;
    await delay(25);
  }
  assert.equal(snapshot.jobs[0].status, 'verified');
  assert.equal(snapshot.jobs[0].exitCode, 0);
  assert.match(snapshot.jobs[0].output, /PASS {2}Core runtime integrity verified/);
  assert.equal((await post(origin, checkRoute, {}, token)).status, 409);

  await workspace.close();
  const restarted = await start();
  assert.deepEqual(await (await get(restarted.origin, '/api/workspace', restarted.token)).json(), snapshot);
});

test('the workspace rejects cross-origin writes and missing tokens', async (t) => {
  const start = await workspaceFor(t);
  const { origin, token } = await start();
  const missingTokenGet = await get(origin, '/api/workspace');
  assert.equal(missingTokenGet.status, 403);
  const missingTokenPost = await post(origin, '/api/notes', { text: 'No token' });
  assert.equal(missingTokenPost.status, 403);
  const response = await post(origin, '/api/notes', { text: 'A cross-origin write' }, token, 'https://example.com');
  assert.equal(response.status, 403);
  assert.deepEqual(await (await get(origin, '/api/workspace', token)).json(), { notes: [], jobs: [] });
});

test('the workspace enforces payload limits and JSON object validation', async (t) => {
  const start = await workspaceFor(t);
  const { origin, token } = await start();
  const oversized = await post(origin, '/api/notes', { text: 'x'.repeat(35000) }, token);
  assert.equal(oversized.status, 413);
  const arrayBody = await fetch(origin + '/api/notes', {
    method: 'POST',
    headers: { origin, 'content-type': 'application/json', 'x-jackalope-token': token },
    body: '[]',
  });
  assert.equal(arrayBody.status, 400);
});

test('/api/terminal-image resolves only the selected Range and its ordinary image files', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'jk-image-root-'));
  const project = await mkdtemp(join(tmpdir(), 'jk-image-project-'));
  const workspace = await startWorkspace({ port: 0, workspaceRoot: root, stateDirectory: join(root, 'state'), quotaPollMs: 0 });
  t.after(async () => { await workspace.close(); await removeTemp(project); await removeTemp(root); });
  const { origin, token } = workspace;
  const id = crypto.randomUUID();
  assert.equal((await post(origin, '/api/control', { action: 'tool.rangeSave', id, root: project }, token)).status, 200);
  await writeFile(join(root, 'same.png'), 'workspace');
  await writeFile(join(project, 'same.png'), 'project');
  await writeFile(join(project, '猫.svg'), '<svg/>');
  await link(join(root, 'same.png'), join(project, 'linked.png'));
  const image = (path, rangeId = id) => get(origin, '/api/terminal-image?' + new URLSearchParams({ path, rangeId }), token);
  assert.equal(await (await image('same.png')).text(), 'project');
  assert.equal((await image('same.png', crypto.randomUUID())).status, 404);
  assert.equal((await image(join(root, 'same.png'))).status, 404);
  assert.equal((await image('linked.png')).status, 404);
  const svg = await image('猫.svg');
  assert.equal(svg.status, 200);
  assert.match(svg.headers.get('content-disposition'), /UTF-8''%E7%8C%AB.svg/);
});

test('/api/terminal-image enforces token, nosniff+CSP headers, SVG attachment, and blocks tmpdir escapes', async (t) => {
  const stateDirectory = await mkdtemp(join(tmpdir(), 'jackalope-img-state-'));
  const workspaceRoot = await mkdtemp(join(tmpdir(), 'jackalope-img-ws-'));
  const outsideFile = join(tmpdir(), `jackalope-outside-${Date.now()}.png`);
  const pngPath = join(workspaceRoot, 'sample.png');
  const svgPath = join(workspaceRoot, 'vector.svg');
  await writeFile(pngPath, Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
  await writeFile(svgPath, '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>', 'utf8');
  await writeFile(outsideFile, Buffer.from([0x89, 0x50, 0x4e, 0x47]));
  const workspace = await startWorkspace({ port: 0, stateDirectory, workspaceRoot });
  t.after(async () => {
    await workspace.close();
    await removeTemp(stateDirectory);
    await removeTemp(workspaceRoot);
    await rm(outsideFile, { force: true, maxRetries: 4 });
  });

  const { origin, token, bootstrapUrl } = workspace;
  const rootResponse = await fetch(`${origin}/`);
  assert.equal(rootResponse.headers.get('set-cookie'), null, 'GET / must not set session cookies');
  const rootHtml = await rootResponse.text();
  assert.ok(!rootHtml.includes(token), 'GET / must never expose the API token in unauthenticated HTML');
  const statusPageResponse = await fetch(`${origin}/status`);
  assert.equal(statusPageResponse.headers.get('set-cookie'), null, 'GET /status must not set session cookies');
  const statusPageHtml = await statusPageResponse.text();
  assert.ok(!statusPageHtml.includes(token), 'GET /status must never expose the API token in unauthenticated HTML');

  const boot = await fetch(bootstrapUrl, { redirect: 'manual' });
  assert.equal(boot.status, 302);
  const setCookie = boot.headers.get('set-cookie') || '';
  assert.match(setCookie, /jackalope_session_\d+=.*HttpOnly.*SameSite=Strict/i);
  const secondBoot = await fetch(bootstrapUrl, { redirect: 'manual' });
  assert.equal(secondBoot.status, 403, 'bootstrap nonce must be single-use');

  const noToken = await fetch(`${origin}/api/terminal-image?path=${encodeURIComponent(pngPath)}`);
  assert.equal(noToken.status, 403);

  const okPng = await fetch(`${origin}/api/terminal-image?path=${encodeURIComponent(pngPath)}`, {
    headers: { 'x-jackalope-token': token },
  });
  assert.equal(okPng.status, 200);
  assert.equal(okPng.headers.get('x-content-type-options'), 'nosniff');
  assert.match(okPng.headers.get('content-security-policy') || '', /default-src 'none'.*sandbox/);
  assert.equal(okPng.headers.get('content-disposition'), null);

  const okSvg = await fetch(`${origin}/api/terminal-image?path=${encodeURIComponent(svgPath)}`, {
    headers: { 'x-jackalope-token': token },
  });
  assert.equal(okSvg.status, 200);
  assert.equal(okSvg.headers.get('x-content-type-options'), 'nosniff');
  assert.match(okSvg.headers.get('content-security-policy') || '', /default-src 'none'.*sandbox/);
  assert.match(okSvg.headers.get('content-disposition') || '', /^attachment;/i);

  const escaped = await fetch(`${origin}/api/terminal-image?path=${encodeURIComponent(outsideFile)}`, {
    headers: { 'x-jackalope-token': token },
  });
  assert.ok(escaped.status === 403 || escaped.status === 404, `Expected 403 or 404 for tmpdir escape, got ${escaped.status}`);

  const unauthStatus = await fetch(`${origin}/api/status`);
  assert.equal(unauthStatus.status, 403);
  // The API token is not a cookie any more, under the old name or any other.
  const oldCookie = await fetch(`${origin}/api/status`, { headers: { cookie: `jackalope_session=${token}` } });
  assert.equal(oldCookie.status, 403);
  const authStatus = await fetch(`${origin}/api/status`, { headers: { 'x-jackalope-token': token } });
  assert.equal(authStatus.status, 200);
  const statusJson = await authStatus.json();
  assert.ok(Array.isArray(statusJson.agents) && statusJson.agents.length >= 6);
  assert.ok(Array.isArray(statusJson.changes));
  assert.ok(statusJson.ledger && Array.isArray(statusJson.ledger.entries));
});
