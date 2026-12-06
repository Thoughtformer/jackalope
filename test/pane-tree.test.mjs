import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  activePane,
  cloneCleanLayout,
  collapse,
  createLayoutHistory,
  findNode,
  groupFor,
  hasPane,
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
