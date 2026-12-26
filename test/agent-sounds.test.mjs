import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { AGENT_SOUNDS, ALERT_TYPES, agentSound, alertAgentId, createAlertController } from '../public/alerts.mjs';

test('each registered agent has a distinct, short, safe sound', () => {
  const files = readdirSync(new URL('../agents/', import.meta.url)).filter((name) => name.endsWith('.json'));
  const ids = files.map((name) => JSON.parse(readFileSync(new URL(`../agents/${name}`, import.meta.url), 'utf8')).id);
  assert.equal(ids.length, 8);
  assert.deepEqual(Object.keys(AGENT_SOUNDS).sort(), ids.sort());
  const patterns = Object.values(AGENT_SOUNDS);
  assert.equal(new Set(patterns.map((pattern) => JSON.stringify(pattern))).size, ids.length);
  for (const pattern of patterns) {
    assert.ok(pattern.length > 0);
    for (const note of pattern) {
      assert.ok(note.start >= 0 && note.length > 0 && note.start + note.length < 0.7);
      assert.ok(note.gain > 0 && note.gain <= 0.15);
      assert.ok(note.frequency > 0);
    }
  }
  assert.equal(agentSound('unknown'), null);
  assert.equal(agentSound('constructor'), null);
});

test('terminal agent names map to registry ids', () => {
  for (const id of Object.keys(AGENT_SOUNDS)) assert.equal(alertAgentId(id), id);
  assert.equal(alertAgentId('claude-code'), 'claude');
  assert.equal(alertAgentId('gemini-cli'), 'gemini');
  assert.equal(alertAgentId('antigravity'), 'agy');
  assert.equal(alertAgentId('lm-studio'), 'lmstudio');
  assert.equal(alertAgentId('unknown'), '');
});

test('different agent sounds wait for each other, and Play works with sounds off', () => {
  const oscillators = [];
  const gains = [];
  class AudioContext {
    currentTime = 0;
    state = 'running';
    destination = {};
    createOscillator() {
      const osc = { frequency: { setValueAtTime() {}, exponentialRampToValueAtTime() {} }, detune: {}, connect(node) { return node; }, start() {}, stop() {} };
      oscillators.push(osc);
      return osc;
    }
    createGain() {
      return { gain: { setValueAtTime() {}, linearRampToValueAtTime(value) { gains.push(value); }, exponentialRampToValueAtTime() {} }, connect(node) { return node; } };
    }
    createBiquadFilter() { return { frequency: {}, connect(node) { return node; } }; }
  }
  class Element {
    children = [];
    handlers = {};
    append(...items) { this.children.push(...items); }
    addEventListener(type, handler) { this.handlers[type] = handler; }
    setAttribute(name, value) { this[name] = value; }
  }
  const oldWindow = globalThis.window;
  const oldStorage = globalThis.localStorage;
  const oldDocument = globalThis.document;
  let settings = '{"soundsEnabled":true,"types":{"attention":{"volume":0.5}}}';
  globalThis.window = { AudioContext, addEventListener() {} };
  globalThis.localStorage = { getItem() { return settings; }, setItem() {} };
  globalThis.document = { createElement() { return new Element(); }, createTextNode(text) { return text; } };
  try {
    const controller = createAlertController({ post: async () => ({ sounds: [] }), tell() {} });
    controller.fireAlert('attention', null, 'claude');
    assert.equal(oscillators.length, 2);
    controller.fireAlert('attention', null, 'codex');
    assert.equal(oscillators.length, 2);
    oscillators[1].onended();
    assert.equal(oscillators.length, 4);
    oscillators[3].onended();
    settings = '{"soundsEnabled":false,"types":{"attention":{"volume":0.5}}}';
    const section = controller.createSettingsSection();
    const rows = section.children.find((child) => child.className === 'alert-agent-sounds').children;
    const claude = rows.find((row) => row.children?.[0]?.textContent === 'Claude');
    claude.children[1].handlers.click();
    assert.equal(oscillators.length, 6);
    assert.ok(gains.some((value) => Math.abs(value - 0.06) < 1e-9));
  } finally {
    globalThis.window = oldWindow;
    globalThis.localStorage = oldStorage;
    globalThis.document = oldDocument;
  }
});

test('unknown agents play the existing attention sound', () => {
  const frequencies = [];
  class AudioContext {
    currentTime = 0;
    state = 'running';
    destination = {};
    createOscillator() {
      const frequency = { set value(value) { frequencies.push(value); } };
      return { frequency, connect(node) { return node; }, start() {}, stop() {} };
    }
    createGain() {
      return { gain: { setValueAtTime() {}, exponentialRampToValueAtTime() {} }, connect(node) { return node; } };
    }
  }
  const previousWindow = globalThis.window;
  const previousStorage = globalThis.localStorage;
  globalThis.window = { AudioContext, addEventListener() {} };
  globalThis.localStorage = { getItem() { return '{"soundsEnabled":true}'; } };
  try {
    const controller = createAlertController({ post: async () => ({}), tell() {} });
    controller.fireAlert('attention', null, 'unknown');
    assert.deepEqual(frequencies, ALERT_TYPES.attention.tones);
  } finally {
    globalThis.window = previousWindow;
    globalThis.localStorage = previousStorage;
  }
});
