import assert from 'node:assert/strict';
import { test } from 'node:test';
import { validatePaneLayout } from '../src/pane-layout.mjs';
import {
  activePane,
  cloneCleanLayout,
  collapse,
  createLayoutHistory,
  findNode,
  groupFor,
  hasPane,
  keepTerminals,
  linkedMembers,
  linkedSplit,
  migrateLayout,
  newPane,
  parentSplit,
  replace,
  unlinkPane,
  visitPanes,
} from '../public/pane-tree.mjs';

test('pane-tree: migrateLayout wraps terminals in groups and preserves non-tab panes', () => {
  const raw = {
    direction: 'right',
    children: [
      { id: 't1', kind: 'terminal', collapsed: true },
      { id: 'f1', kind: 'files' },
    ],
  };
  const tree = migrateLayout(raw);
  assert.ok(Array.isArray(tree.children[0].tabs));
  assert.equal(tree.children[0].active, 't1');
  assert.equal(tree.children[0].collapsed, true);
  assert.equal(tree.children[1].kind, 'files');
  assert.equal(hasPane(tree, 'terminal'), true);
  assert.equal(hasPane(tree, 'files'), true);
  assert.equal(hasPane(tree, 'editor'), false);
  const visited = [];
  visitPanes(tree, (p) => visited.push(p.id));
  assert.deepEqual(visited, ['t1', 'f1']);
  assert.equal(groupFor(tree.children[0].tabs[0], tree), tree.children[0]);
  assert.equal(activePane(tree.children[0]).id, 't1');
  assert.equal(findNode('f1', tree).kind, 'files');
});

test('pane-tree: replace, collapse, linkedMembers, and unlinkPane behave consistently', () => {
  const files = { id: 'f1', kind: 'files', linkGroup: 'lg-1' };
  const editor = { id: 'e1', kind: 'editor', linkGroup: 'lg-1' };
  let tree = { direction: 'below', ratio: 50, children: [files, editor] };
  assert.equal(parentSplit(files, tree), tree);
  assert.deepEqual(linkedMembers(tree), [files, editor]);
  assert.equal(linkedSplit(files, tree), tree);

  unlinkPane(files, tree);
  assert.equal(linkedMembers(tree), undefined);

  const changes = newPane('changes');
  tree = replace(tree, editor, changes);
  assert.equal(hasPane(tree, 'changes'), true);
  assert.equal(hasPane(tree, 'editor'), false);

  tree = collapse(tree, changes);
  assert.equal(tree, files);
});

test('pane-tree: cloneCleanLayout remaps IDs and linkGroups while stripping runtime state', () => {
  const original = {
    direction: 'right',
    ratio: 60,
    children: [
      { id: 'g1', tabs: [{ id: 't1', kind: 'terminal', session: 's1', transport: 'herdr', agent: 'codex' }], active: 't1' },
      { direction: 'below', children: [
        { id: 'f1', kind: 'files', linkGroup: 'pair-1' },
        { id: 'e1', kind: 'editor', linkGroup: 'pair-1' },
      ] },
    ],
  };
  const cloned = cloneCleanLayout(original);
  assert.equal(cloned.ratio, 60);
  const term = cloned.children[0].tabs[0];
  assert.notEqual(term.id, 't1');
  assert.equal(cloned.children[0].active, term.id);
  assert.equal(term.session, undefined);
  assert.equal(term.transport, undefined);
  assert.equal(term.agent, undefined);
  const [f, e] = cloned.children[1].children;
  assert.notEqual(f.linkGroup, 'pair-1');
  assert.equal(f.linkGroup, e.linkGroup);
});

test('pane-tree: createLayoutHistory enforces 20-step cap, undo/redo bounds, and redo truncation', () => {
  const history = createLayoutHistory(20);
  let cur = { id: 'p0', kind: 'empty' };
  history.record('r1', cur);
  for (let i = 1; i <= 25; i++) {
    cur = { id: `p${i}`, kind: 'empty' };
    history.record('r1', cur);
  }
  // Redo at current stops immediately
  assert.equal(history.step('r1', cur, 1), null);
  // Can undo at most 20 steps (from p25 back to p5)
  let steps = 0;
  while (true) {
    const prev = history.step('r1', cur, -1);
    if (!prev) break;
    cur = prev;
    steps += 1;
  }
  assert.equal(steps, 20);
  assert.equal(cur.id, 'p5');
  // Redo 2 steps forward to p7
  cur = history.step('r1', cur, 1);
  cur = history.step('r1', cur, 1);
  assert.equal(cur.id, 'p7');
  // Recording a new branch truncates redo history
  cur = { id: 'branch', kind: 'files' };
  history.record('r1', cur);
  assert.equal(history.step('r1', cur, 1), null);
  assert.equal(history.step('r1', cur, -1).id, 'p7');
});

test('pane-tree: layout history keeps a conversation found after its pane closed', () => {
  const history = createLayoutHistory();
  const found = { agentId: 'codex', id: 'found', approvalMode: 'ask' };
  const other = { agentId: 'codex', id: 'other' };
  const layout = (...tabs) => ({ id: 'g', tabs: tabs.map((pane) => ({ kind: 'terminal', ...pane })), active: tabs[0].id });
  const ids = (node) => node.tabs.map((pane) => pane.conversation?.id);
  history.record('r1', layout({ id: 'a' }, { id: 'b' }));
  history.record('r1', layout({ id: 'a', conversation: other }, { id: 'b' }));
  history.record('r1', layout({ id: 'a' }, { id: 'b', conversation: found }));
  history.record('r1', layout({ id: 'b' }));
  history.record('r2', layout({ id: 'a' }));
  history.record('r2', layout({ id: 'b' }));

  const live = layout({ id: 'a' }, { id: 'b' });
  history.attachConversation('r1', 'a', found, live);
  assert.deepEqual(ids(live), ['found', undefined], 'a pane already brought back gets it');
  const busy = layout({ id: 'a', conversation: other });
  history.attachConversation('r1', 'a', found, busy);
  assert.deepEqual(ids(busy), ['other'], 'a different conversation is never replaced');

  assert.deepEqual(ids(history.step('r1', live, -1)), [undefined, 'found'], 'never one conversation in two panes');
  assert.deepEqual(ids(history.step('r1', live, -1)), ['other', undefined]);
  assert.deepEqual(ids(history.step('r1', live, -1)), ['found', undefined]);
  assert.deepEqual(ids(history.step('r2', live, -1)), [undefined], 'other Ranges are untouched');
  history.attachConversation('none', 'a', found, undefined);
});

test('pane-tree: keepTerminals never drops an open terminal when the layout changes', () => {
  const open = ['a', 'b', 'c'].map((id) => ({ id, kind: 'terminal', session: `s-${id}` }));
  const ids = (tree) => {
    const found = [];
    visitPanes(tree, (pane) => { if (pane.kind === 'terminal') found.push(pane.id); });
    return found;
  };
  const slot = () => ({ id: 'g1', tabs: [{ id: 'new1', kind: 'terminal' }], active: 'new1' });

  // Fewer slots than terminals: the slot takes the first and the rest become its tabs.
  const one = keepTerminals({ direction: 'right', children: [slot(), { id: 'f', kind: 'files' }] }, [...open]);
  assert.deepEqual(ids(one), ['a', 'b', 'c']);
  assert.equal(one.children[0].active, 'a');

  // A named slot stays; the running terminal joins it as the tab in front.
  const named = keepTerminals({ id: 'g4', tabs: [{ id: 'new4', kind: 'terminal', label: 'Planner' }], active: 'new4' }, [{ ...open[0] }]);
  assert.deepEqual(ids(named), ['new4', 'a']);
  assert.equal(named.active, 'a');

  // No terminal pane in the new layout, and "Clear all panes".
  assert.deepEqual(ids(keepTerminals({ id: 'f', kind: 'files' }, [...open])), ['a', 'b', 'c']);
  assert.deepEqual(ids(keepTerminals({ id: 'e', kind: 'empty' }, [...open])), ['a', 'b', 'c']);

  // More slots than terminals: the spare slot stays.
  const two = keepTerminals({ direction: 'down', children: [slot(), { id: 'g2', tabs: [{ id: 'new2', kind: 'terminal' }], active: 'new2' }] }, [open[0]]);
  assert.deepEqual(ids(two), ['a', 'new2']);

  // Undo and redo: panes already there stay where they are.
  const same = { id: 'g3', tabs: [open[0]], active: 'a' };
  assert.equal(keepTerminals(same, [open[0]]), same);
  assert.deepEqual(ids(same), ['a']);
});

test('pane-tree: migrateLayout leaves one tab per chat account, in the pane showing it', () => {
  const tree = migrateLayout({
    direction: 'right',
    children: [
      { id: 'c1', kind: 'chat', accounts: ['dot', 'muse'], account: 'dot' },
      { id: 'c2', kind: 'chat', accounts: ['muse'], account: 'muse' },
    ],
  });
  assert.deepEqual(tree.children.map((pane) => pane.accounts), [['dot'], ['muse']]);
});

test('pane-tree: chat panes can be tabbed, and the grouped layout is accepted when saved', () => {
  const layout = migrateLayout({ direction: 'right', children: [{ id: 'c1', kind: 'chat' }, { id: 't1', kind: 'terminal' }] });
  assert.equal(layout.children[0].id, 'c1', 'a lone chat pane stays a plain pane');
  const ids = [crypto.randomUUID(), crypto.randomUUID(), crypto.randomUUID()];
  const tabbed = { id: ids[0], tabs: [{ id: ids[1], kind: 'chat' }, { id: ids[2], kind: 'chat' }], active: ids[2] };
  assert.equal(validatePaneLayout(tabbed).tabs.length, 2);
});

test('activity sweep refreshes each tab group once and single renders immediately', async () => {
  const { defineSessionPanes } = await import('../public/panes-session.mjs');
  const groups = [{}, {}], updates = [];
  const scope = { leaves: new Map(), terminalAgents: new Map(), agentLabels: {}, agentBusy: () => false };
  defineSessionPanes(scope);
  scope.groupFor = (pane) => groups[pane.id % 2];
  scope.updateTabLabels = (group) => updates.push(group);
  scope.renderDogies = scope.syncAgentHoursDisplay = () => {};
  for (let id = 0; id < 8; id++) {
    const section = { closest: () => null, toggleAttribute() {}, querySelector: () => ({ dataset: { agent: '' }, setAttribute() {}, querySelector: () => null }) };
    scope.leaves.set(id, { kind: 'terminal', pane: { id }, section });
  }
  scope.renderAgentActivity();
  assert.deepEqual(updates, groups);
  scope.renderAgent(scope.leaves.get(1));
  assert.deepEqual(updates, [...groups, groups[1]]);
});
