import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runInNewContext } from 'node:vm';
import { startWorkspace } from '../src/server.mjs';

const appSource = readFileSync(new URL('../public/app.mjs', import.meta.url), 'utf8');

function loadSetupLaunchSplash() {
  const start = appSource.indexOf("const SPLASH_SEEN_KEY = 'jackalope-splash-seen';");
  const end = appSource.indexOf('function loadAppearance(', start);
  assert.ok(start >= 0 && end > start, 'Could not extract setupLaunchSplash');
  return runInNewContext(`${appSource.slice(start, end)}\nsetupLaunchSplash`, { document: makeFakeDoc() });
}

function makeFakeOverlay() {
  const listeners = new Map();
  const classes = new Set();
  return {
    hidden: false,
    classList: {
      add: (...names) => names.forEach((n) => classes.add(n)),
      remove: (...names) => names.forEach((n) => classes.delete(n)),
      has: (n) => classes.has(n),
    },
    addEventListener(event, fn) {
      const list = listeners.get(event) ?? [];
      list.push(fn);
      listeners.set(event, list);
    },
    dispatch(event, payload = {}) {
      for (const fn of [...(listeners.get(event) ?? [])]) fn({ target: this, ...payload });
    },
  };
}

function makeFakeDoc() {
  const listeners = new Map();
  return {
    addEventListener(event, fn) {
      const list = listeners.get(event) ?? [];
      list.push(fn);
      listeners.set(event, list);
    },
    removeEventListener(event, fn) {
      const list = listeners.get(event) ?? [];
      listeners.set(event, list.filter((item) => item !== fn));
    },
    dispatch(event, payload = {}) {
      for (const fn of [...(listeners.get(event) ?? [])]) {
        fn({ preventDefault() {}, stopPropagation() {}, ...payload });
      }
    },
    listenerCount(event) {
      return (listeners.get(event) ?? []).length;
    },
  };
}

function makeStorage(initial = {}) {
  const map = new Map(Object.entries(initial));
  return {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => { map.set(k, String(v)); },
  };
}

test('splash plays in full on very first launch, then becomes skippable by click or keypress on subsequent launches', () => {
  const setupLaunchSplash = loadSetupLaunchSplash();
  const storage = makeStorage();

  // Launch 1: not seen yet -> click and keypress do NOT skip
  const overlay1 = makeFakeOverlay();
  const doc1 = makeFakeDoc();
  const r1 = setupLaunchSplash({ overlay: overlay1, enabled: true, reducedMotion: false, storage, doc: doc1 });
  assert.equal(r1.playing, true);
  assert.equal(r1.skippable, false);
  assert.equal(overlay1.hidden, false);
  doc1.dispatch('click');
  doc1.dispatch('keydown', { key: 'Enter' });
  assert.equal(overlay1.hidden, false);

  // Full animation completes -> hides overlay and records seen once
  overlay1.dispatch('animationend');
  assert.equal(overlay1.hidden, true);
  assert.equal(storage.getItem('jackalope-splash-seen'), '1');

  // Launch 2: seen once -> mouse click skips immediately and cleans up listeners
  const overlay2 = makeFakeOverlay();
  const doc2 = makeFakeDoc();
  const r2 = setupLaunchSplash({ overlay: overlay2, enabled: true, reducedMotion: false, storage, doc: doc2 });
  assert.equal(r2.playing, true);
  assert.equal(r2.skippable, true);
  assert.equal(overlay2.classList.has('is-skippable'), true);
  doc2.dispatch('click');
  assert.equal(overlay2.hidden, true);
  assert.equal(doc2.listenerCount('click'), 0);
  assert.equal(doc2.listenerCount('keydown'), 0);

  // Launch 3: seen once -> any keypress skips immediately
  const overlay3 = makeFakeOverlay();
  const doc3 = makeFakeDoc();
  setupLaunchSplash({ overlay: overlay3, enabled: true, reducedMotion: false, storage, doc: doc3 });
  assert.equal(overlay3.hidden, false);
  doc3.dispatch('keydown', { key: ' ' });
  assert.equal(overlay3.hidden, true);
});

test('splash respects prefers-reduced-motion and handles unavailable/throwing storage safely', () => {
  const setupLaunchSplash = loadSetupLaunchSplash();

  // prefers-reduced-motion skips automatically
  const overlayRm = makeFakeOverlay();
  const rRm = setupLaunchSplash({ overlay: overlayRm, enabled: true, reducedMotion: true, storage: makeStorage(), doc: makeFakeDoc() });
  assert.equal(rRm.playing, false);
  assert.equal(overlayRm.hidden, true);

  // Throwing storage -> treated as not seen (plays in full, no crash)
  const brokenStorage = {
    getItem() { throw new Error('SecurityError'); },
    setItem() { throw new Error('SecurityError'); },
  };
  const overlayBroken = makeFakeOverlay();
  const docBroken = makeFakeDoc();
  const rBroken = setupLaunchSplash({ overlay: overlayBroken, enabled: true, reducedMotion: false, storage: brokenStorage, doc: docBroken });
  assert.equal(rBroken.playing, true);
  assert.equal(rBroken.skippable, false);
  docBroken.dispatch('click');
  assert.equal(overlayBroken.hidden, false);
  overlayBroken.dispatch('animationend');
  assert.equal(overlayBroken.hidden, true);
});

test('splash remains skippable across different random loopback ports via persisted server preference and honors early tap/click', () => {
  const setupLaunchSplash = loadSetupLaunchSplash();
  const serverPrefs = { splashSeen: false };

  // Launch 1 on port A: empty localStorage + splashSeen=false -> plays in full, early click ignored
  const overlayA = makeFakeOverlay();
  const docA = makeFakeDoc();
  const rA = setupLaunchSplash({
    overlay: overlayA,
    enabled: true,
    reducedMotion: false,
    seenFromPrefs: serverPrefs.splashSeen,
    earlySkipped: true,
    onSeen: () => { serverPrefs.splashSeen = true; },
    storage: makeStorage(),
    doc: docA,
  });
  assert.equal(rA.playing, true);
  assert.equal(rA.skippable, false);
  assert.equal(overlayA.hidden, false);
  overlayA.dispatch('animationend');
  assert.equal(serverPrefs.splashSeen, true);

  // Launch 2 on port B: brand-new empty localStorage, but serverPrefs.splashSeen=true -> skippable by click/tap/key!
  const overlayB = makeFakeOverlay();
  const docB = makeFakeDoc();
  const rB = setupLaunchSplash({
    overlay: overlayB,
    enabled: true,
    reducedMotion: false,
    seenFromPrefs: serverPrefs.splashSeen,
    storage: makeStorage(),
    doc: docB,
  });
  assert.equal(rB.playing, true);
  assert.equal(rB.skippable, true);
  docB.dispatch('mousedown');
  assert.equal(overlayB.hidden, true);

  // Launch 3 on port C: user clicked/tapped before /api/control finished -> skips immediately
  const overlayC = makeFakeOverlay();
  const rC = setupLaunchSplash({
    overlay: overlayC,
    enabled: true,
    reducedMotion: false,
    seenFromPrefs: serverPrefs.splashSeen,
    earlySkipped: true,
    storage: makeStorage(),
    doc: makeFakeDoc(),
  });
  assert.equal(rC.playing, false);
  assert.equal(overlayC.hidden, true);
});

test('preference.save persists splashSeen:true across server restarts on different random ports', async () => {
  const root = await mkdtemp(join(tmpdir(), 'jackalope-splash-prefs-'));
  const workspaceRoot = join(root, 'workspace');
  const stateDirectory = join(root, 'state');
  await mkdir(workspaceRoot, { recursive: true });
  await mkdir(stateDirectory, { recursive: true });

  const ws1 = await startWorkspace({
    port: 0,
    workspaceRoot,
    stateDirectory,
    adapters: { discoverProviders: async () => [] },
  });
  try {
    const saveRes = await fetch(`${ws1.origin}/api/control`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: ws1.origin, 'x-jackalope-token': ws1.token },
      body: JSON.stringify({ action: 'preference.save', preferences: { splashSeen: true } }),
    });
    assert.equal(saveRes.status, 200);
  } finally {
    await ws1.close();
  }

  // Restart on a new random port, reading the same stateDirectory
  const ws2 = await startWorkspace({
    port: 0,
    workspaceRoot,
    stateDirectory,
    adapters: { discoverProviders: async () => [] },
  });
  try {
    const snap = await (await fetch(`${ws2.origin}/api/control`, { headers: { 'x-jackalope-token': ws2.token } })).json();
    assert.equal(snap.preferences.splashSeen, true);
  } finally {
    await ws2.close();
    await rm(root, { recursive: true, force: true, maxRetries: 5 });
  }
});
