import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { createControl } from '../src/control.mjs';
import { openStore } from '../src/store.mjs';
import {
  explainRouteChoice,
  initialPreferences,
  providerUsageBlocked,
  routeJob,
} from '../src/workflows.mjs';

const makeProviders = (overrides = {}) => ([
  { id: 'claude', available: true, mode: 'cli', supportsWorkspaceWrite: true, models: ['claude-sonnet'], ...(overrides.claude || {}) },
  { id: 'gemini', available: true, mode: 'cli', supportsWorkspaceWrite: true, models: ['gemini-neon-high'], ...(overrides.gemini || {}) },
  { id: 'codex', available: true, mode: 'cli', supportsWorkspaceWrite: true, models: ['gpt-sol'], ...(overrides.codex || {}) },
]);

test('(a) unavailable role primary falls back to role backup and Why line explains fallback #1', () => {
  const now = Date.now();
  const providers = makeProviders({ claude: { available: false } });
  const preferences = { ...initialPreferences, routes: { architecture: ['claude', 'gemini'] } };
  const job = { task: 'architecture', access: 'read-only', priority: 'normal' };

  const route = routeJob(job, providers, {}, preferences, now, { architecture: ['claude', 'gemini'] });
  assert.equal(route.providerId, 'gemini');
  const why = explainRouteChoice(job, route, null, preferences);
  assert.match(why, /gemini: fallback #1 in your saved route for Architecture/i);
});

test('(b) primary at/below 5% remaining usage falls back to backup; above 5%, expired, or unreported stays eligible', () => {
  const now = Date.now();
  const providers = makeProviders();
  const preferences = { ...initialPreferences, autoSwitch: true, routes: { architecture: ['claude', 'gemini'] } };
  const job = { task: 'architecture', access: 'read-only', priority: 'normal' };

  const atThreshold = { remaining: 5, observedAt: new Date(now - 1000).toISOString(), resetsAt: new Date(now + 60_000).toISOString() };
  const belowWindow = { remaining: 40, windows: [{ remainingPercent: 4 }], observedAt: new Date(now - 1000).toISOString() };
  const aboveThreshold = { remaining: 6, observedAt: new Date(now - 1000).toISOString() };
  const expired = { remaining: 2, observedAt: new Date(now - 60_000).toISOString(), resetsAt: new Date(now - 1000).toISOString() };
  const unreported = { remaining: null, observedAt: new Date(now - 1000).toISOString() };

  assert.equal(providerUsageBlocked('claude', atThreshold, preferences, now), true);
  assert.equal(providerUsageBlocked('claude', belowWindow, preferences, now), true);
  assert.equal(providerUsageBlocked('claude', aboveThreshold, preferences, now), false);
  assert.equal(providerUsageBlocked('claude', expired, preferences, now), false);
  assert.equal(providerUsageBlocked('claude', unreported, preferences, now), false);
  assert.equal(providerUsageBlocked('claude', undefined, preferences, now), false);

  assert.equal(routeJob(job, providers, { claude: atThreshold }, preferences, now, {}).providerId, 'gemini');
  assert.equal(routeJob(job, providers, { claude: belowWindow }, preferences, now, {}).providerId, 'gemini');
  assert.equal(routeJob(job, providers, { claude: aboveThreshold }, preferences, now, {}).providerId, 'claude');
  assert.equal(routeJob(job, providers, { claude: unreported }, preferences, now, {}).providerId, 'claude');
});

test('(c) primary and backup both blocked returns null and control transitions job to awaiting-handoff with clear message', async (t) => {
  const now = Date.now();
  const freshExhausted = { remaining: 2, observedAt: new Date(now - 1000).toISOString(), resetsAt: new Date(now + 60_000).toISOString() };
  const providers = makeProviders({ codex: { available: false } });
  const preferences = { ...initialPreferences, routes: { architecture: ['claude', 'gemini'] } };
  const job = { task: 'architecture', access: 'read-only', priority: 'normal' };

  const route = routeJob(job, providers, { claude: freshExhausted, gemini: freshExhausted }, preferences, now, { architecture: ['claude', 'gemini'] });
  assert.equal(route, null);

  // Verify end-to-end control dispatch behavior when all providers are unavailable/blocked
  const root = mkdtempSync(join(tmpdir(), 'jackalope-routing-blocked-'));
  const priorMuxHome = process.env.MUX_HOME;
  process.env.MUX_HOME = root;
  const base = openStore(':memory:');
  const control = createControl({
    root,
    stateDirectory: root,
    base,
    adapters: {
      discoverProviders: async () => makeProviders({
        claude: { available: false },
        gemini: { available: false },
        codex: { available: false },
      }),
      runProvider: async () => ({ ok: true, text: 'should not run' }),
    },
    prelaunch: false,
  });
  t.after(async () => {
    await control.close();
    base.close();
    if (priorMuxHome === undefined) delete process.env.MUX_HOME;
    else process.env.MUX_HOME = priorMuxHome;
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  });

  await control.handle('provider.refresh', {});
  const note = await control.handle('note.add', { text: 'Plan the release.' });
  const created = await control.handle('job.create', { noteId: note.id, task: 'architecture', access: 'read-only' });
  const dispatched = await control.handle('job.run', { jobId: created.id });
  assert.equal(dispatched.status, 'awaiting-handoff');
  const eventText = control.snapshot().events.map((e) => e.text || e.message || e.detail || '').join(' ');
  assert.match(eventText, /No eligible provider/i);
});

test('(d) with Route around exhausted providers (autoSwitch) OFF, exhausted primary is NOT routed around, while unavailable primary still uses backup', () => {
  const now = Date.now();
  const exhausted = { remaining: 3, observedAt: new Date(now - 1000).toISOString(), resetsAt: new Date(now + 60_000).toISOString() };
  const preferences = { ...initialPreferences, autoSwitch: false, routes: { architecture: ['claude', 'gemini'] } };
  const job = { task: 'architecture', access: 'read-only', priority: 'normal' };

  // Primary is available but exhausted -> autoSwitch: false refuses to route around it
  const blockedRoute = routeJob(job, makeProviders(), { claude: exhausted }, preferences, now, { architecture: ['claude', 'gemini'] });
  assert.equal(blockedRoute, null);

  // Primary is unavailable (not installed/disabled) -> backup is still used
  const unavailableRoute = routeJob(job, makeProviders({ claude: { available: false } }), {}, preferences, now, { architecture: ['claude', 'gemini'] });
  assert.equal(unavailableRoute.providerId, 'gemini');
});

test('(e) saved wizard route wins over allocation [routes], and blocked saved route falls through to allocation [routes] with accurate Why line', () => {
  const now = Date.now();
  const providers = makeProviders();
  const preferences = { ...initialPreferences, routes: { architecture: ['claude'] } };
  const allocation = {
    routes: { architecture: ['gemini', 'codex'] },
    explicitRoutes: { architecture: ['gemini', 'codex'] },
    routeSources: { architecture: 'routes table' },
  };
  const job = { task: 'architecture', access: 'read-only', priority: 'normal' };

  // Saved wizard route wins when eligible
  const first = routeJob(job, providers, {}, preferences, now, allocation.routes);
  assert.equal(first.providerId, 'claude');
  assert.match(explainRouteChoice(job, first, allocation, preferences), /claude: first choice in your saved route/i);

  // When saved route is blocked, falls through to allocation [routes]
  const exhausted = { remaining: 1, observedAt: new Date(now - 1000).toISOString() };
  const fallback = routeJob(job, providers, { claude: exhausted }, preferences, now, allocation.routes);
  assert.equal(fallback.providerId, 'gemini');
  assert.match(explainRouteChoice(job, fallback, allocation, preferences), /gemini: first choice in your allocation \[routes\]/i);
});

test('(f) multiple backups honour exact order (backup #1 then backup #2)', () => {
  const now = Date.now();
  const exhausted = { remaining: 2, observedAt: new Date(now - 1000).toISOString() };
  const providers = makeProviders();
  const preferences = { ...initialPreferences, routes: { architecture: ['claude', 'gemini', 'codex'] } };
  const job = { task: 'architecture', access: 'read-only', priority: 'normal' };

  const b1 = routeJob(job, providers, { claude: exhausted }, preferences, now, {});
  assert.equal(b1.providerId, 'gemini');
  assert.match(explainRouteChoice(job, b1, null, preferences), /gemini: fallback #1/i);

  const b2 = routeJob(job, providers, { claude: exhausted, gemini: exhausted }, preferences, now, {});
  assert.equal(b2.providerId, 'codex');
  assert.match(explainRouteChoice(job, b2, null, preferences), /codex: fallback #2/i);
});
