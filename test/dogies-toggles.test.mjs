import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

// Minimal browser globals so public/ui-tools.mjs can be imported directly in Node.
const stubNode = () => ({
  style: { setProperty() {} },
  dataset: {},
  hidden: true,
  addEventListener() {},
  getBoundingClientRect: () => ({ left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0 }),
  querySelectorAll: () => [],
  querySelector: () => null,
});

globalThis.document ??= {
  documentElement: stubNode(),
  body: stubNode(),
  getElementById: () => stubNode(),
  querySelector: () => null,
  querySelectorAll: () => [],
  addEventListener() {},
};
globalThis.localStorage ??= {
  getItem: () => null,
  setItem() {},
};
globalThis.Image ??= class {
  set src(_v) {}
  decode() { return new Promise(() => {}); }
};
globalThis.window ??= {};

const { buildAgentHoursDisplay, buildDogiesRenderState } = await import('../public/ui-tools.mjs');

test('showDogieRunTime toggle shows run time for every running agent regardless of startedAt history and hides when off', () => {
  const now = 1_700_000_060_000;
  const paneA = { id: 'pane-a' };
  const paneB = { id: 'pane-b' };
  const entries = [
    { pane: paneA, agent: 'claude', name: 'Claude Code', startedAt: now - 45_000, activity: now - 1000, working: true },
    // Missing/reset startedAt (e.g. after prior identity reset) must still render run time when toggled on.
    { pane: paneB, agent: 'codex', name: 'Codex', startedAt: 0, activity: 0, working: false },
  ];

  const on = buildDogiesRenderState({
    groupId: 'r1',
    folder: 'demo',
    entries,
    showYolo: false,
    showRuntime: true,
    showAgentHours: false,
    focusedPane: paneA,
    now,
  });
  assert.equal(on.display[0].runtimeLabel, 'running 45s');
  assert.equal(on.display[1].runtimeLabel, 'running 0s');
  assert.ok(on.display[1].startedAt > 0);

  const off = buildDogiesRenderState({
    groupId: 'r1',
    folder: 'demo',
    entries,
    showYolo: false,
    showRuntime: false,
    showAgentHours: false,
    focusedPane: paneA,
    now,
  });
  assert.equal(off.display[0].runtimeLabel, '');
  assert.equal(off.display[0].startedAt, 0);
  assert.equal(off.display[1].runtimeLabel, '');
  assert.equal(off.display[1].startedAt, 0);
  assert.notEqual(on.signature, off.signature);
});

test('showAgentHoursCounter toggle renders immediately at 0s when ticked on and is absent when off', () => {
  const now = 1_700_000_060_000;
  const on = buildAgentHoursDisplay({ enabled: true, daysMap: {}, now });
  assert.ok(on);
  assert.equal(on.text, 'Agent time today 0s');
  assert.equal(on.todayMs, 0);

  const off = buildAgentHoursDisplay({ enabled: false, daysMap: {}, now });
  assert.equal(off, null);
});

test('renderDogies signature changes whenever either toggle flips even with no entries', () => {
  const base = {
    groupId: 'r1',
    folder: 'demo',
    entries: [],
    showYolo: false,
    focusedPane: null,
    now: 1_700_000_000_000,
  };
  const bothOff = buildDogiesRenderState({ ...base, showRuntime: false, showAgentHours: false });
  const runtimeOn = buildDogiesRenderState({ ...base, showRuntime: true, showAgentHours: false });
  const hoursOn = buildDogiesRenderState({ ...base, showRuntime: false, showAgentHours: true });
  const bothOn = buildDogiesRenderState({ ...base, showRuntime: true, showAgentHours: true });

  const unique = new Set([bothOff.signature, runtimeOn.signature, hoursOn.signature, bothOn.signature]);
  assert.equal(unique.size, 4);
});

test('app.mjs activates both toggles immediately on input without waiting for form submit', () => {
  const appSource = fs.readFileSync(new URL('../public/app.mjs', import.meta.url), 'utf8');
  assert.match(appSource, /event\.target\.name === 'showDogieRunTime'[\s\S]*?jackalope-show-dogie-runtime[\s\S]*?workbenchPanes\.refreshTimers\(\)/);
  assert.match(appSource, /event\.target\.name === 'showAgentHoursCounter'[\s\S]*?jackalope-show-agent-hours[\s\S]*?workbenchPanes\.refreshTimers\(\)/);
});
