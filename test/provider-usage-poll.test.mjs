import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startWorkspace } from '../src/server.mjs';
import { removeTemp } from './remove-temp.mjs';

test('failed usage reads show a reason and the background poll recovers usage without a refresh', async () => {
  const root = await mkdtemp(join(tmpdir(), 'jackalope-usage-poll-'));
  await mkdir(join(root, 'workspace'));
  let healthy = false;
  const ws = await startWorkspace({
    port: 0,
    workspaceRoot: join(root, 'workspace'),
    stateDirectory: join(root, 'state'),
    quotaPollMs: 40,
    adapters: {
      discoverProviders: async () => [{ id: 'codex', label: 'Codex', mode: 'cli', installed: true, available: true, version: '1' }],
      readProviderQuota: async (providerId) => {
        if (!healthy) throw new Error('boom');
        return { providerId, status: 'known', remainingPercent: 42, windows: [], checkedAt: new Date().toISOString(), limitReached: false };
      },
    },
  });
  const call = async (init) => (await fetch(`${ws.origin}/api/control`, {
    ...init, headers: { 'content-type': 'application/json', origin: ws.origin, 'x-jackalope-token': ws.token },
  })).json();
  try {
    await call({ method: 'POST', body: JSON.stringify({ action: 'provider.refresh' }) });
    const failed = (await call({})).usage.find((entry) => entry.providerId === 'codex');
    assert.equal(failed.remaining, null);
    assert.match(failed.usageError, /boom/);
    healthy = true;
    let recovered;
    for (let attempt = 0; attempt < 50 && !recovered; attempt += 1) {
      await new Promise((resolve) => setTimeout(resolve, 40));
      const entry = (await call({})).usage.find((candidate) => candidate.providerId === 'codex');
      if (entry.remaining === 42) recovered = entry;
    }
    assert.ok(recovered, 'background poll should have read usage without another refresh');
    assert.equal(recovered.usageError, null);
  } finally {
    await ws.close();
    await removeTemp(root);
  }
});
