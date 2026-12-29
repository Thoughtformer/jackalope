import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import { startWorkspace } from '../src/server.mjs';
import { removeTempSync } from './remove-temp.mjs';

test('docked chat open isolates legacy browser_profile accounts and falls back across browsers', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'jackalope-chat-open-'));
  const stateDirectory = join(dir, 'state');
  const muxAccountsFile = join(dir, 'accounts.toml');
  writeFileSync(muxAccountsFile, [
    '[[account]]',
    'id = "claude-legacy"',
    'provider = "claude"',
    'label = "Claude"',
    'role = "reviewer"',
    'tier = "paid"',
    'surface = "chat-manual"',
    'browser_profile = "Default"',
    '',
  ].join('\n'));

  const attempts = [];
  const ws = await startWorkspace({
    port: 0,
    workspaceRoot: dir,
    stateDirectory,
    muxAccountsFile,
    adapters: { discoverProviders: async () => [] },
    openChatProfile: async (browser, profile, url, profileStore, compact, dock) => {
      attempts.push({ browser, profile, url, profileStore, compact, dock });
      if (attempts.length === 1) throw Object.assign(new Error('Primary browser unavailable'), { statusCode: 404 });
      return { pid: 4242, executable: `C:\\Program Files\\${browser}\\browser.exe`, args: ['--new-window', `--user-data-dir=${profileStore}`, `--app=${url}`] };
    },
  });

  try {
    const response = await fetch(`${ws.origin}/api/mux-chat`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        origin: ws.origin,
        'x-jackalope-token': ws.token,
      },
      body: JSON.stringify({ action: 'open', account: 'claude-legacy', compact: true, dock: true }),
    });
    const body = await response.json();
    assert.equal(response.status, 200, JSON.stringify(body));
    assert.equal(body.ok, true);
    assert.equal(body.pid, 4242);
    assert.equal(attempts.length, 2, 'Should fall back to a second browser when the first fails');
    assert.notEqual(attempts[0].browser, attempts[1].browser);
    assert.equal(body.browser, attempts[1].browser);
    assert.equal(body.executable, `C:\\Program Files\\${body.browser}\\browser.exe`);
    assert.ok(Array.isArray(body.args) && body.args.includes('--new-window'));
    assert.equal(body.url, 'https://claude.ai/new');
    assert.equal(body.profileStore, resolve(stateDirectory, 'chat-profiles', body.browser, 'claude-legacy'));
    assert.equal(attempts[1].dock, true);
  } finally {
    await ws.close();
    removeTempSync(dir);
  }
});
