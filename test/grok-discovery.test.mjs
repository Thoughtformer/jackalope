import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { test } from 'node:test';
import { createControl } from '../src/control.mjs';
import { discoverProviders, providerInvocation } from '../src/providers.mjs';

test('an installed Grok keeps mode manual while enabling usage polling', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'grok-discovery-'));
  const path = process.env.PATH;
  t.after(async () => {
    if (path === undefined) delete process.env.PATH;
    else process.env.PATH = path;
    await rm(directory, { recursive: true, force: true });
  });
  process.env.PATH = [directory, path].filter(Boolean).join(delimiter);
  const registry = { agents: [], binaryFor: (id) => `test-grok-discovery-${id}-${process.pid}` };
  const grok = async () => (await discoverProviders({ registry })).filter(({ id }) => id === 'grok');
  assert.deepEqual((await grok()).map(({ mode, usagePoll }) => ({ mode, usagePoll: Boolean(usagePoll) })), [{ mode: 'manual', usagePoll: false }]);
  const extension = process.platform === 'win32' ? '.exe' : '';
  await writeFile(join(directory, registry.binaryFor('grok') + extension), '', { mode: 0o755 });
  const [provider, duplicate] = await grok();
  assert.equal(provider.mode, 'manual');
  assert.equal(provider.usagePoll, true);
  assert.equal(provider.installed, true);
  assert.equal(provider.available, true);
  assert.equal(provider.supportsWorkspaceWrite, false);
  assert.equal(duplicate, undefined);
  assert.throws(() => providerInvocation({ providerId: 'grok', prompt: 'test' }), /manual browser handoff/);
});

test('trends job with Grok installed reaches awaiting-handoff and Grok usage is polled', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'grok-trends-'));
  const stateDir = await mkdtemp(join(tmpdir(), 'grok-trends-state-'));
  const binDir = await mkdtemp(join(tmpdir(), 'grok-trends-bin-'));
  const path = process.env.PATH;
  const polled = [];
  let control;
  t.after(async () => {
    control?.close?.();
    if (path === undefined) delete process.env.PATH;
    else process.env.PATH = path;
    await rm(root, { recursive: true, force: true });
    await rm(stateDir, { recursive: true, force: true });
    await rm(binDir, { recursive: true, force: true });
  });
  process.env.PATH = [binDir, path].filter(Boolean).join(delimiter);
  const registry = { agents: [], binaryFor: (id) => `test-grok-trends-${id}-${process.pid}` };
  const extension = process.platform === 'win32' ? '.exe' : '';
  await writeFile(join(binDir, registry.binaryFor('grok') + extension), '', { mode: 0o755 });

  control = createControl({
    root,
    stateDirectory: stateDir,
    base: { snapshot: () => ({ notes: [{ id: 'n1', title: 'Trends', body: 'Check trends', files: [] }], threads: [] }) },
    quotaPollMs: 0,
    adapters: {
      discoverProviders: (opts) => discoverProviders({ ...opts, registry }),
      readProviderQuota: async (providerId) => {
        polled.push(providerId);
        if (providerId !== 'grok') return { providerId, status: 'unknown', remainingPercent: null, windows: [] };
        return {
          providerId: 'grok',
          status: 'known',
          remainingPercent: 95,
          limitReached: false,
          windows: [{ id: 'plan', group: 'grok', label: 'Free', durationMinutes: 10080, remainingPercent: 95, resetAt: '2099-01-01T00:00:00.000Z' }],
        };
      },
    },
  });

  await control.handle('provider.refresh', {});
  assert.ok(polled.includes('grok'), 'Grok usage should be polled with no Grok terminal open');

  const created = await control.handle('job.create', { task: 'trends', noteId: 'n1', prompt: 'Check current trends' });
  const result = await control.handle('job.run', { jobId: created.id });
  assert.equal(result.providerId, 'grok');
  assert.equal(result.status, 'awaiting-handoff');
});
