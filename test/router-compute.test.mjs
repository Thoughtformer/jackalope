import assert from 'node:assert/strict';
import test from 'node:test';
import { initialPreferences, routeJob, usageHeadroom } from '../src/workflows.mjs';

const now = Date.now();
const providers = [
  { id: 'codex', available: true, mode: 'cli', supportsWorkspaceWrite: true, models: ['gpt-sol', 'gpt-astra'] },
  { id: 'gemini', available: true, mode: 'cli', supportsWorkspaceWrite: true, models: ['gemini-hydrogen-low', 'gemini-neon-medium', 'gemini-neon-high'] },
];
const reading = (remaining) => ({ remaining, observedAt: new Date(now - 1000).toISOString(), resetsAt: new Date(now + 3_600_000).toISOString() });
const job = { task: 'implementation', priority: 'normal', access: 'read-only' };

test('headroom is the lowest known window and 100 when unknown', () => {
  assert.equal(usageHeadroom(undefined, now), 100);
  assert.equal(usageHeadroom({ ...reading(80), windows: [{ remainingPercent: 22 }] }, now), 22);
});

test('saved agents are tried before built-in defaults', () => {
  const prefs = { ...initialPreferences, routes: { implementation: ['gemini'] } };
  assert.equal(routeJob(job, providers, {}, prefs, now).providerId, 'gemini');
  assert.equal(routeJob(job, providers, { gemini: reading(3) }, prefs, now).providerId, 'codex');
});

test('tight quota moves work to the agent with headroom and lightens the tier', () => {
  const route = routeJob(job, providers, { codex: reading(20) }, initialPreferences, now);
  assert.equal(route.providerId, 'gemini');
  const only = routeJob({ ...job, priority: 'urgent' }, [providers[0]], { codex: reading(20) }, initialPreferences, now);
  assert.equal(only.model, 'gpt-sol');
  assert.match(only.routeReason, /premium model was skipped/);
});

test('urgent work keeps the premium model when headroom is healthy', () => {
  assert.equal(routeJob({ ...job, priority: 'urgent' }, providers, {}, initialPreferences, now).model, 'gpt-astra');
});

import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { createControl } from '../src/control.mjs';
import { openStore } from '../src/store.mjs';

test('legacy blank-task routes and per-agent fallbacks migrate into task routes and are dropped', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'jk-migrate-'));
  const seed = new DatabaseSync(join(dir, 'control.db'));
  seed.exec('CREATE TABLE control_state (id INTEGER PRIMARY KEY CHECK (id = 1), data TEXT NOT NULL) STRICT');
  seed.prepare('INSERT INTO control_state VALUES (1, ?)').run(JSON.stringify({
    notes: [], jobs: [], skills: [], events: [], observations: {},
    preferences: { routes: {}, blankTaskRoutes: { gemini: 'claude' },
      agentFallbacks: { codex: { fallback: 'gemini', promptForApproval: true } } },
  }));
  seed.close();
  const priorMux = process.env.MUX_HOME;
  process.env.MUX_HOME = join(dir, 'mux-home');
  const base = openStore(':memory:');
  const control = createControl({ root: dir, base, stateDirectory: dir,
    adapters: { discoverProviders: async () => providers } });
  try {
    const prefs = control.snapshot().preferences;
    assert.deepEqual(prefs.routes.implementation, ['codex', 'gemini']);
    assert.deepEqual(prefs.routes.analysis, ['gemini', 'claude']);
    assert.equal(prefs.askBeforeSwitching, true);
    assert.equal('blankTaskRoutes' in prefs, false);
    assert.equal('agentFallbacks' in prefs, false);
  } finally {
    await control.close();
    base.close();
    if (priorMux === undefined) delete process.env.MUX_HOME; else process.env.MUX_HOME = priorMux;
    rmSync(dir, { recursive: true, force: true });
  }
});

test('modes, spend-before-reset, early warning and swarm recommendation', () => {
  const inAnHour = new Date(now + 30 * 60_000).toISOString();
  const expiring = { remaining: 80, observedAt: new Date(now - 1000).toISOString(), resetsAt: inAnHour,
    windows: [{ remainingPercent: 80, resetAt: inAnHour }] };
  // Saver lightens ordinary work; Balanced does not; Max keeps the same tier until nearly empty.
  assert.equal(routeJob(job, [providers[0]], {}, { ...initialPreferences, routingMode: 'saver' }, now).effort, 'low');
  assert.equal(routeJob(job, [providers[0]], {}, initialPreferences, now).effort, 'medium');
  assert.equal(routeJob(job, [providers[0]], { codex: reading(25) }, { ...initialPreferences, routingMode: 'max' }, now).effort, 'medium');
  // Quota that resets within the hour is spent first.
  assert.equal(routeJob(job, providers, { gemini: expiring }, initialPreferences, now).providerId, 'gemini');
  // A heavy job on an almost-empty agent is warned about.
  const warned = routeJob({ ...job, task: 'architecture' }, [providers[1]], { gemini: reading(10) }, initialPreferences, now);
  assert.match(warned.warning, /10%/);
  // Swarm needs subtasks, a verify command, headroom, and a non-Saver mode.
  const big = { ...job, independentSubtasks: 4, verifyCommand: ['node', '--test'] };
  assert.equal(routeJob(big, [providers[1]], {}, initialPreferences, now).swarm, true);
  assert.equal(routeJob(big, [providers[1]], { gemini: reading(35) }, initialPreferences, now).swarm, false);
  assert.equal(routeJob(big, [providers[1]], {}, { ...initialPreferences, routingMode: 'saver' }, now).swarm, false);
  assert.equal(routeJob({ ...big, independentSubtasks: 2 }, [providers[1]], {}, initialPreferences, now).swarm, false);
  assert.equal(routeJob(big, [providers[0]], {}, initialPreferences, now).swarm, false);
});
