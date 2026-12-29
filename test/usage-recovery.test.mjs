import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import test from 'node:test';
import { createControl } from '../src/control.mjs';
import { openStore } from '../src/store.mjs';
import { removeTempSync } from './remove-temp.mjs';

test('an agent whose first sign-in check failed is rediscovered and its meter fills in', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'jk-usage-'));
  const base = openStore(':memory:');
  let discoveries = 0;
  const adapters = {
    discoverProviders: async () => {
      discoveries += 1;
      return [{ id: 'codex', label: 'Codex', mode: 'cli', installed: true, available: discoveries > 1, models: ['gpt-sol'] }];
    },
    readProviderQuota: async (providerId) => ({
      providerId, status: 'known', remainingPercent: 64, limitReached: false, checkedAt: new Date().toISOString(),
      windows: [{ id: 'w', label: 'Weekly', remainingPercent: 64, resetAt: new Date(Date.now() + 3_600_000).toISOString() }],
    }),
    readClaudeRateLimits: () => null, readClaudeLocalUsage: () => null,
    inspectClaudeStatusLine: () => ({ kind: 'none', stale: false, command: null }),
  };
  const control = createControl({ root: dir, base, stateDirectory: dir, adapters, quotaPollMs: 40 });
  try {
    await control.refresh();
    assert.equal(control.snapshot().usage.find((row) => row.providerId === 'codex').remaining, null);
    for (let i = 0; i < 100 && control.snapshot().usage.find((row) => row.providerId === 'codex').remaining === null; i += 1) await delay(20);
    assert.equal(control.snapshot().usage.find((row) => row.providerId === 'codex').remaining, 64);
  } finally {
    await control.close();
    base.close();
    removeTempSync(dir);
  }
});
