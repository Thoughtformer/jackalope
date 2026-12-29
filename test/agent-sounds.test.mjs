import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { AGENT_ALERT_SOUNDS, AGENT_SOUNDS, ALERT_TYPES, agentSound, alertAgentId, createAlertController, readAlertSettings } from '../public/alerts.mjs';

test('each registered agent has a distinct, short, safe sound', () => {
  const files = readdirSync(new URL('../agents/', import.meta.url)).filter((name) => name.endsWith('.json'));
  const ids = files.map((name) => JSON.parse(readFileSync(new URL(`../agents/${name}`, import.meta.url), 'utf8')).id);
  assert.equal(ids.length, 10);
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

test('all 10 agents have 3 distinct sounds each (30 total) sharing agent timbre', () => {
  const agents = Object.keys(AGENT_SOUNDS);
  const types = Object.keys(ALERT_TYPES);
  assert.equal(agents.length, 10);
  assert.deepEqual(types.sort(), ['attention', 'finished', 'quota']);
  const signatures = new Set();
  for (const id of agents) {
    assert.equal(agentSound(id), AGENT_SOUNDS[id]);
    assert.equal(agentSound(id, 'attention'), AGENT_SOUNDS[id]);
    const agentWave = AGENT_SOUNDS[id][0].wave;
    const finished = agentSound(id, 'finished');
    const quota = agentSound(id, 'quota');
    assert.ok(finished?.length > 0 && quota?.length > 0);
    assert.equal(finished[0].wave, agentWave);
    assert.equal(quota[0].wave, agentWave);
    const finishedAvgFreq = finished.reduce((sum, n) => sum + n.frequency, 0) / finished.length;
    const quotaAvgFreq = quota.reduce((sum, n) => sum + n.frequency, 0) / quota.length;
    const finishedEnd = Math.max(...finished.map((n) => n.start + n.length));
    const quotaEnd = Math.max(...quota.map((n) => n.start + n.length));
    assert.ok(quotaAvgFreq < finishedAvgFreq, `${id} quota should be lower than finished`);
    assert.ok(quotaEnd > finishedEnd, `${id} quota should be slower than finished`);
    for (const type of types) {
      const notes = AGENT_ALERT_SOUNDS[id][type];
      assert.equal(agentSound(id, type), notes);
      signatures.add(JSON.stringify(notes));
      for (const note of notes) {
        assert.ok(note.gain > 0 && note.gain <= 0.15);
        assert.ok(note.frequency > 0 && note.length > 0);
      }
    }
  }
  assert.equal(signatures.size, 30);
  assert.equal(agentSound('unknown', 'finished'), null);
  assert.equal(agentSound('claude', 'unknown'), null);
});

test('sounds default to on, and a saved off setting stays off', () => {
  const oldStorage = globalThis.localStorage;
  try {
    globalThis.localStorage = { getItem() { return null; } };
    assert.equal(readAlertSettings().soundsEnabled, true);
    globalThis.localStorage = { getItem() { return '{"soundsEnabled":false}'; } };
    assert.equal(readAlertSettings().soundsEnabled, false);
  } finally {
    globalThis.localStorage = oldStorage;
  }
});

test('finished and quota play agent sounds, unknown falls back to generic, custom sound wins', async () => {
  const startedOscs = [];
  const startedBuffers = [];
  class AudioContext {
    currentTime = 0;
    state = 'running';
    destination = {};
    createOscillator() {
      const osc = {
        type: '',
        freqs: [],
        frequency: {
          setValueAtTime(v) { osc.freqs.push(v); },
          exponentialRampToValueAtTime() {},
          set value(v) { osc.freqs.push(v); },
        },
        detune: {},
        connect(node) { return node; },
        start() { startedOscs.push(osc); },
        stop() {},
      };
      return osc;
    }
    createGain() {
      return { gain: { value: 0, setValueAtTime() {}, linearRampToValueAtTime() {}, exponentialRampToValueAtTime() {} }, connect(node) { return node; } };
    }
    createBiquadFilter() { return { frequency: {}, connect(node) { return node; } }; }
    createBufferSource() {
      const src = { buffer: null, connect(node) { return node; }, start() { startedBuffers.push(src); } };
      return src;
    }
    async decodeAudioData() { return { decoded: true }; }
  }
  const oldWindow = globalThis.window;
  const oldStorage = globalThis.localStorage;
  let stored = '{}';
  globalThis.window = { AudioContext, addEventListener() {} };
  globalThis.localStorage = { getItem() { return stored; } };
  try {
    const controller = createAlertController({
      post: async (action) => (action === 'tool.alertSoundGet' ? { data: btoa('fake-audio') } : {}),
      tell() {},
    });
    controller.fireAlert('finished', null, 'claude');
    assert.deepEqual(startedOscs.map((o) => o.freqs[0]), agentSound('claude', 'finished').map((n) => n.frequency));
    startedOscs.at(-1).onended();
    startedOscs.length = 0;

    controller.fireAlert('quota', null, 'codex');
    assert.deepEqual(startedOscs.map((o) => o.freqs[0]), agentSound('codex', 'quota').map((n) => n.frequency));
    startedOscs.at(-1).onended();
    startedOscs.length = 0;

    controller.fireAlert('quota', null, 'unknown');
    assert.deepEqual(startedOscs.map((o) => o.freqs[0]), ALERT_TYPES.quota.tones);
    startedOscs.at(-1).onended();
    startedOscs.length = 0;

    stored = JSON.stringify({ soundsEnabled: true, types: { finished: { custom: true, soundEnabled: true, volume: 0.7 } } });
    controller.fireAlert('finished', null, 'gemini');
    await new Promise((resolve) => setTimeout(resolve, 10));
    assert.equal(startedBuffers.length, 1);
    assert.equal(startedOscs.length, 0);
  } finally {
    globalThis.window = oldWindow;
    globalThis.localStorage = oldStorage;
  }
});
