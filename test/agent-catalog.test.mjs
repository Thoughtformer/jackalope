import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadAgentCatalog } from '../src/onboard.mjs';

test('catalog merges valid user entries without granting auto-install and reports invalid entries', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'jackalope-catalog-'));
  const previous = process.env.MUX_HOME;
  process.env.MUX_HOME = dir;
  try {
    const initial = await loadAgentCatalog();
    assert.deepEqual(initial.invalid, []);
    const claude = initial.entries.find((entry) => entry.id === 'claude-code');
    assert.equal(claude.autoInstall, true);
    await writeFile(join(dir, 'agent-catalog.json'), JSON.stringify([
      { ...claude, id: 'custom', providerId: 'custom', binary: 'custom', autoInstall: true },
      { ...claude, id: 'custom' },
      { id: 'bad' },
    ]));
    const merged = await loadAgentCatalog();
    assert.equal(merged.entries.find((entry) => entry.id === 'custom').autoInstall, false);
    assert.equal(merged.invalid.length, 2);
  } finally {
    if (previous === undefined) delete process.env.MUX_HOME;
    else process.env.MUX_HOME = previous;
    await rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});
