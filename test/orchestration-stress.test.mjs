import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import test from 'node:test';
import { createControl } from '../src/control.mjs';
import { openStore } from '../src/store.mjs';

const providers = [
  { id: 'codex', mode: 'cli', available: true, label: 'Codex', models: ['gpt-sol', 'gpt-astra'], supportsWorkspaceWrite: true },
  { id: 'gemini', mode: 'cli', available: true, label: 'Gemini', models: ['gemini-neon-high', 'gemini-hydrogen-low'], supportsWorkspaceWrite: true },
];

async function until(check, label, ms = 15000) {
  const end = Date.now() + ms;
  while (Date.now() < end) { const value = check(); if (value) return value; await delay(10); }
  throw new Error(`Timed out waiting for ${label}`);
}

test('forty queued jobs drain through the concurrency limit without exceeding it, and every one finishes', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'jk-stress-'));
  const base = openStore(':memory:');
  let running = 0;
  let peak = 0;
  const byProvider = { codex: 0, gemini: 0 };
  const control = createControl({ root: dir, base, stateDirectory: dir, prelaunch: false, adapters: {
    discoverProviders: async () => providers,
    // Codex is nearly out of usage, Gemini is fresh: the router should steer the whole queue to Gemini.
    readProviderQuota: async (id) => ({ status: 'known', providerId: id, remainingPercent: id === 'codex' ? 12 : 90, limitReached: false,
      checkedAt: new Date().toISOString(), windows: [{ remainingPercent: id === 'codex' ? 12 : 90, resetAt: new Date(Date.now() + 3 * 3_600_000).toISOString() }] }),
    readClaudeRateLimits: () => null, readClaudeLocalUsage: () => null,
    inspectClaudeStatusLine: () => ({ kind: 'none', stale: false, command: null }),
    runProvider: async (request) => {
      running += 1; peak = Math.max(peak, running); byProvider[request.providerId] += 1;
      await delay(5 + (byProvider.codex + byProvider.gemini) % 7);
      running -= 1;
      return { ok: true, text: 'done', exitCode: 0, usage: { inputTokens: 1, outputTokens: 1 } };
    },
  } });
  t.after(async () => { await control.close(); base.close(); rmSync(dir, { recursive: true, force: true, maxRetries: 4 }); });
  await control.refresh();
  await control.handle('preference.save', { preferences: { guard: { maxConcurrent: 3, maxJobsPerHour: 500 } } });
  const note = await control.handle('note.add', { text: 'Large build' });
  const ids = [];
  for (let index = 0; index < 40; index += 1) {
    const job = await control.handle('job.create', { noteId: note.id, task: index % 2 ? 'implementation' : 'frontend', requireSignoff: false });
    ids.push(job.id);
    const started = await control.handle('job.run', { jobId: job.id, whenReady: true });
    assert.ok(started, 'job.run always answers with the job, even when it has to wait');
  }
  await until(() => control.snapshot().jobs.filter((job) => ids.includes(job.id) && job.status === 'completed').length === 40, 'all 40 jobs to complete');
  assert.ok(peak <= 3, `never more than 3 at once, saw ${peak}`);
  assert.ok(peak >= 2, 'it did run work in parallel');
  assert.equal(byProvider.codex + byProvider.gemini, 40);
  assert.equal(byProvider.gemini, 40, 'low Codex usage steered all work to Gemini: ' + JSON.stringify(byProvider));
});

test('the kill switch halts a busy queue, nothing new starts while paused, and resuming drains the rest', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'jk-stress-'));
  const base = openStore(':memory:');
  let started = 0;
  const control = createControl({ root: dir, base, stateDirectory: dir, prelaunch: false, adapters: {
    discoverProviders: async () => providers,
    readClaudeRateLimits: () => null, readClaudeLocalUsage: () => null,
    inspectClaudeStatusLine: () => ({ kind: 'none', stale: false, command: null }),
    runProvider: (request) => new Promise((resolve) => {
      started += 1;
      const timer = setTimeout(() => resolve({ ok: true, text: 'done', exitCode: 0 }), 40);
      request.signal.addEventListener('abort', () => { clearTimeout(timer); resolve({ ok: false, error: 'aborted' }); });
    }),
  } });
  t.after(async () => { await control.close(); base.close(); rmSync(dir, { recursive: true, force: true, maxRetries: 4 }); });
  await control.refresh();
  await control.handle('preference.save', { preferences: { guard: { maxConcurrent: 2 } } });
  const note = await control.handle('note.add', { text: 'Large build' });
  const ids = [];
  for (let index = 0; index < 10; index += 1) {
    const job = await control.handle('job.create', { noteId: note.id, task: 'implementation', requireSignoff: false });
    ids.push(job.id);
    await control.handle('job.run', { jobId: job.id, whenReady: true });
  }
  await until(() => started >= 2, 'work to start');
  const stopped = await control.handle('runs.stopAll', {});
  assert.ok(stopped.stopped >= 1);
  const afterStop = started;
  await delay(150);
  assert.equal(started, afterStop, 'nothing new starts while paused');
  const queued = control.snapshot().jobs.filter((job) => ids.includes(job.id) && job.status === 'queued').length;
  assert.ok(queued >= 6, `waiting jobs stay queued (saw ${queued})`);

  await control.handle('runs.resume', {});
  await until(() => control.snapshot().jobs.filter((job) => ids.includes(job.id) && ['completed', 'cancelled'].includes(job.status)).length === 10, 'the queue to drain after resume');
  assert.ok(control.snapshot().jobs.filter((job) => ids.includes(job.id) && job.status === 'completed').length >= 6);
});
