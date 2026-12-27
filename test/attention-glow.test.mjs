import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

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
globalThis.localStorage ??= { getItem: () => null, setItem() {} };
globalThis.Image ??= class {
  set src(_v) {}
  decode() { return new Promise(() => {}); }
};
globalThis.window ??= {};

const { buildDogiesRenderState } = await import('../public/ui-tools.mjs');

const styleCss = readFileSync(new URL('../public/style.css', import.meta.url), 'utf8');
const uiToolsSrc = readFileSync(new URL('../public/ui-tools.mjs', import.meta.url), 'utf8');

test('attention glow CSS uses var(--attention) on pane, grouped pane, Dogie, and hidden tab', () => {
  assert.match(styleCss, /@keyframes attention-glow\s*\{[\s\S]*?var\(--attention\)/);
  assert.match(
    styleCss,
    /\.workbench-pane\[data-attention\],[\s\S]*?\.pane-group\[data-multiple\]:has\(>\s*\.workbench-pane\[data-attention\]:not\(\[hidden\]\)\),[\s\S]*?\.dogie-row\[data-attention\],[\s\S]*?\.group-tab\[data-attention\]\s*>\s*button:first-child\s*\{[\s\S]*?border-color:\s*var\(--attention\);[\s\S]*?box-shadow:[\s\S]*?var\(--attention\)/,
  );
  // Steady glow must not hardcode hex/rgb/hsl colors.
  const glowBlock = styleCss.match(/@keyframes attention-glow[\s\S]*?@keyframes alert-flash-burst/)?.[0] ?? '';
  assert.ok(glowBlock.length > 0);
  assert.doesNotMatch(glowBlock, /#[0-9a-f]{3,8}\b|rgb\(|rgba\(|hsl\(/i);
  // Reduced motion disables the pulse animation while preserving the static glow.
  assert.match(
    styleCss,
    /@media \(prefers-reduced-motion: reduce\)\s*\{[\s\S]*?\.workbench-pane\[data-attention\][\s\S]*?\.dogie-row\[data-attention\][\s\S]*?\.group-tab\[data-attention\]\s*>\s*button:first-child[\s\S]*?animation:\s*none;/,
  );
  // Existing flash classes remain intact alongside the steady glow.
  assert.match(styleCss, /\.alert-flash-burst\s*\{/);
  assert.match(styleCss, /\.alert-flash-static\s*\{/);
});

test('ui-tools toggles data-attention on pane, Dogie row, and grouped tab and clears it', () => {
  // Terminal pane toggles data-attention from agent attention state.
  assert.match(uiToolsSrc, /const needsAttention = Boolean\(state\?\.agent && state\.attention\);[\s\S]*?leaf\.section\.toggleAttribute\('data-attention', needsAttention\);/);
  // Dogie row sets data-attention only when entry.needs is true.
  assert.match(uiToolsSrc, /row\.className = 'sidebar-row dogie-row';\s*if \(entry\.needs\) row\.dataset\.attention = '';/);
  // Grouped/tabbed terminal tab toggles data-attention when hidden or visible.
  assert.match(uiToolsSrc, /const needsAttention = Boolean\(state\?\.attention\);[\s\S]*?tab\.toggleAttribute\('data-attention', needsAttention\);/);
});

test('Dogie state marks needs=true when attention is set and clears it when attention clears', () => {
  const pane = { id: 'p1', kind: 'terminal', session: 's1', startedAgent: 'claude', label: 'Claude' };
  const now = 1_700_000_060_000;
  const withAttention = buildDogiesRenderState({
    groupId: 'r1',
    folder: 'demo',
    entries: [{ pane, agent: 'claude', name: 'Claude', attention: true, activity: now, working: false }],
    showYolo: false,
    showRuntime: false,
    showAgentHours: false,
    focusedPane: null,
    now,
  });
  assert.equal(withAttention.display.length, 1);
  assert.equal(withAttention.display[0].needs, true);

  const cleared = buildDogiesRenderState({
    groupId: 'r1',
    folder: 'demo',
    entries: [{ pane, agent: 'claude', name: 'Claude', attention: false, activity: now, working: false }],
    showYolo: false,
    showRuntime: false,
    showAgentHours: false,
    focusedPane: null,
    now,
  });
  assert.equal(cleared.display.length, 1);
  assert.equal(cleared.display[0].needs, false);
  assert.notEqual(withAttention.signature, cleared.signature);
});
