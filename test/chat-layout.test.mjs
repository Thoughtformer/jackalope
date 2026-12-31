import assert from 'node:assert/strict';
import test from 'node:test';
import { defineChatPanes } from '../public/panes-chat.mjs';

test('the app is told when a divider is being dragged, and again on release', (t) => {
  globalThis.window = { devicePixelRatio: 1 };
  globalThis.document = { getElementById: () => ({ hidden: true }), querySelector: () => null, querySelectorAll: () => [] };
  t.after(() => { delete globalThis.window; delete globalThis.document; });
  const sent = [];
  const surface = { dataset: { nativeChat: 'pane', account: 'account' }, getBoundingClientRect: () => ({ left: 0, top: 0, right: 100, bottom: 100, width: 100, height: 100 }) };
  const scope = {
    native: { postMessage: (message) => sent.push(message) },
    root: { closest: () => null, querySelectorAll: () => [surface] },
    menu: { hidden: true }, externalChats: new Set(), resizingDivider: true,
  };
  defineChatPanes(scope);
  scope.root.closest = () => ({ hidden: false });
  document.getElementById = (id) => ({ hidden: id === 'core-update' || id === 'splash' });
  scope.syncNativeLayout();
  scope.resizingDivider = false;
  scope.syncNativeLayout();
  assert.deepEqual(sent.map((message) => message.dragging), [true, false]);
});

test('a chat pane hidden behind a zoomed pane is not docked, and returns afterwards', (t) => {
  globalThis.window = { devicePixelRatio: 1 };
  globalThis.document = { getElementById: (id) => ({ hidden: id === 'core-update' || id === 'splash' }), querySelector: () => null, querySelectorAll: () => [] };
  t.after(() => { delete globalThis.window; delete globalThis.document; });
  const sent = [];
  let zoomedElsewhere = true;
  // Zoom hides the other panes with `visibility`, so they keep their size.
  const surface = {
    dataset: { nativeChat: 'pane', account: 'account' },
    getBoundingClientRect: () => ({ left: 0, top: 0, right: 100, bottom: 100, width: 100, height: 100 }),
    checkVisibility: (options) => !(options?.visibilityProperty && zoomedElsewhere),
  };
  const scope = {
    native: { postMessage: (message) => sent.push(message) },
    root: { closest: () => ({ hidden: false }), querySelectorAll: () => [surface] },
    externalChats: new Set(),
  };
  defineChatPanes(scope);
  scope.syncNativeLayout();
  zoomedElsewhere = false;
  scope.syncNativeLayout();
  assert.deepEqual(sent.map((message) => message.slots.length), [0, 1]);
});

test('closing the last pane that shows a chat quits its browser, in any project', () => {
  const sent = [];
  const pane = (...accounts) => ({ id: accounts.join() || 'empty', kind: 'chat', accounts });
  const here = { id: 'here', layout: { children: [pane('dot'), pane('muse')] } };
  const other = { id: 'other', layout: pane('claude') };
  const scope = {
    native: { postMessage: (message) => sent.push(message) }, data: { ranges: [here, other, { id: 'new' }] },
    openingChats: new Set(['dot']), leaves: new Map(),
  };
  defineChatPanes(scope);
  scope.closeUnusedChats();
  here.layout = { tabs: [pane('muse'), pane('dot')] };
  scope.closeUnusedChats();
  assert.deepEqual(sent, [], 'moving a chat keeps it open');
  here.layout = pane('muse');
  scope.closeUnusedChats();
  scope.closeUnusedChats();
  assert.deepEqual(sent, [{ action: 'chat.closeAccount', account: 'dot' }]);
  assert.equal(scope.openingChats.has('dot'), false);
  scope.data.ranges = [here];
  scope.closeUnusedChats();
  assert.equal(sent.at(-1).account, 'claude', 'removing a project quits its chats too');
});
