import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { decodeCodexQuota, decodeGrokQuota, decodeMuseAiQuota, decodeMuseQuota, findProviderBinary, readProviderQuota } from '../src/providers.mjs';
import { removeTemp } from './remove-temp.mjs';

const now = new Date('2026-12-26T12:00:00Z');
const live = {
  status: 'ok', plan: 'Free', period: null, usedPercent: 8.0,
  resetsAt: '2099-01-02T07:05:17Z', payAsYouGo: { mode: 'disabled' }, partialFailure: null,
};

function unavailable(summary) {
  assert.equal(summary.status, 'unknown');
  assert.equal(summary.remainingPercent, null);
  assert.equal(summary.limitReached, false);
}

test('decodeGrokQuota maps the live grok usage payload to one plan window', () => {
  const summary = decodeGrokQuota('grok', live, now);
  assert.equal(summary.status, 'known');
  assert.equal(summary.remainingPercent, 92);
  assert.equal(summary.limitReached, false);
  assert.equal(summary.windows.length, 1);
  assert.equal(summary.windows[0].durationMinutes, 10080);
  assert.equal(summary.windows[0].label, 'Free');
  assert.equal(summary.windows[0].remainingPercent, 92);
  assert.equal(summary.windows[0].resetAt, '2099-01-02T07:05:17.000Z');
});

test('expired Grok quota is absent from the returned windows', () => {
  const summary = decodeGrokQuota('grok', { ...live, usedPercent: 100 }, new Date(live.resetsAt));
  unavailable(summary);
  assert.deepEqual(summary.windows, []);
});

test('decodeGrokQuota keeps 0% and 100% used as known remaining', () => {
  const empty = decodeGrokQuota('grok', { ...live, usedPercent: 0 }, now);
  assert.equal(empty.status, 'known');
  assert.equal(empty.remainingPercent, 100);
  assert.equal(empty.limitReached, false);
  const full = decodeGrokQuota('grok', { ...live, usedPercent: 100 }, now);
  assert.equal(full.status, 'known');
  assert.equal(full.remainingPercent, 0);
  assert.equal(full.limitReached, true);
});

test('decodeGrokQuota treats a bad status, missing usedPercent, or unreadable payload as unavailable', () => {
  unavailable(decodeGrokQuota('grok', { ...live, status: 'error', usedPercent: 0 }, now));
  unavailable(decodeGrokQuota('grok', { ...live, status: 'limited', usedPercent: 100 }, now));
  unavailable(decodeGrokQuota('grok', { status: 'ok', plan: 'Free', resetsAt: live.resetsAt }, now));
  unavailable(decodeGrokQuota('grok', null, now));
});

test('readProviderQuota runs grok usage --json and does not treat a failed exit as 0% or 100%', async () => {
  const root = await mkdtemp(join(tmpdir(), 'jackalope-grok-usage-'));
  const home = join(root, 'home');
  const bin = join(home, '.grok', 'bin');
  await mkdir(bin, { recursive: true });
  const binaryName = process.platform === 'win32' ? 'grok.exe' : 'grok';
  await writeFile(join(bin, binaryName), '', { mode: 0o755 });
  const saved = { PATH: process.env.PATH, USERPROFILE: process.env.USERPROFILE, HOME: process.env.HOME };
  process.env.PATH = join(root, 'missing-path');
  process.env.USERPROFILE = home;
  process.env.HOME = home;
  const calls = [];
  const launcher = async (command, args, options) => {
    calls.push({ command, args, options });
    return { code: 1, stdout: JSON.stringify({ status: 'ok', plan: 'Free', usedPercent: 0 }) };
  };
  try {
    const found = findProviderBinary('grok', { binaryFor: () => 'grok' });
    assert.equal(found, join(bin, binaryName));
    const summary = await readProviderQuota('grok', { refresh: true, launcher });
    unavailable(summary);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].command, join(bin, binaryName));
    assert.deepEqual(calls[0].args, ['usage', '--json']);
    assert.equal(calls[0].options.timeout, 15000);
    const known = await readProviderQuota('grok', {
      refresh: true,
      launcher: async () => ({ code: 0, stdout: JSON.stringify(live) }),
    });
    assert.equal(known.remainingPercent, 92);
    assert.equal(known.windows[0].label, 'Free');
    const garbled = await readProviderQuota('grok', {
      refresh: true,
      launcher: async () => ({ code: 0, stdout: '{not json' }),
    });
    unavailable(garbled);
  } finally {
    process.env.PATH = saved.PATH;
    process.env.USERPROFILE = saved.USERPROFILE;
    process.env.HOME = saved.HOME;
    await removeTemp(root);
  }
});

test('a weekly Grok allowance counts as the weekly window', async () => {
  const { decodeGrokQuota } = await import('../src/providers.mjs');
  const quota = decodeGrokQuota('grok', { status: 'ok', plan: 'Premium', period: 'weekly', usedPercent: 25, resetsAt: '2099-01-01T00:00:00Z' });
  assert.equal(quota.windows[0].durationMinutes, 10080);
});

test('non-Grok providers keep expired windows in quotaSummary while computing remaining from active windows', () => {
  const pastReset = '2026-12-26T11:00:00Z';
  const futureReset = '2027-01-02T12:00:00Z';
  const summary = decodeCodexQuota('codex', {
    rateLimits: {
      limitId: 'codex',
      primary: { usedPercent: 28, windowDurationMins: 300, resetsAt: pastReset },
      secondary: { usedPercent: 10, windowDurationMins: 10080, resetsAt: futureReset },
    },
  }, null, now);
  assert.equal(summary.status, 'known');
  assert.equal(summary.remainingPercent, 90);
  assert.equal(summary.windows.length, 2);
  assert.equal(summary.windows[0].id, 'codex-primary');
  assert.equal(summary.windows[1].id, 'codex-secondary');
});

test('decodeMuseQuota maps the current and weekly windows, and reports nothing without them', () => {
  const later = Date.parse('2099-01-01T00:00:00Z');
  const summary = decodeMuseQuota('muse', { tier: 't', window: { usedPercent: 130, resetsAtMs: later, windowDurationMins: 300 }, weekly: { usedPercent: 25, resetsAtMs: later } }, now);
  assert.deepEqual(summary.windows.map((w) => [w.label, w.durationMinutes, w.remainingPercent]), [['Current', 300, 0], ['Weekly', 10080, 75]]);
  assert.equal(summary.limitReached, true);
  unavailable(decodeMuseQuota('muse', {}, now));
});

test('decodeMuseAiQuota maps the muse.ai usage bar', () => {
  const summary = decodeMuseAiQuota('muse-cli', { plan: 'Muse Free', percentUsed: 9, resetsAt: 4070908800, note: 'Weekly limit resets on Jan 5' }, now);
  assert.deepEqual(summary.windows.map((w) => [w.label, w.durationMinutes, w.remainingPercent]), [['Muse Free', 10080, 91]]);
  unavailable(decodeMuseAiQuota('muse-cli', { percentUsed: null }, now));
});
