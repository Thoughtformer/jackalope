import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';

const appSource = readFileSync(new URL('../public/app.mjs', import.meta.url), 'utf8');

function loadSetupLaunchSplash() {
  const start = appSource.indexOf("const SPLASH_SEEN_KEY = 'jackalope-splash-seen';");
  const end = appSource.indexOf('function loadAppearance(', start);
  assert.ok(start >= 0 && end > start, 'Could not extract setupLaunchSplash');
  return runInNewContext(`${appSource.slice(start, end)}\nsetupLaunchSplash`, {});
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
