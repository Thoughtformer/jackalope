import test from 'node:test';
import assert from 'node:assert/strict';
import { sortChanges } from '../public/pane-changes.mjs';

test('sortChanges orders oldest-to-newest and newest-to-oldest without mutating input', () => {
  const input = [
    { path: 'b.mjs', status: 'M', firstSeen: '2026-12-06T02:00:00Z' },
    { path: 'a.mjs', status: 'A', firstSeen: '2026-12-06T01:00:00Z' },
    { path: 'c.mjs', status: 'D', firstSeen: '2026-12-06T03:00:00Z' },
  ];
  assert.deepEqual(sortChanges(input, true).map((c) => c.path), ['a.mjs', 'b.mjs', 'c.mjs']);
  assert.deepEqual(sortChanges(input, false).map((c) => c.path), ['c.mjs', 'b.mjs', 'a.mjs']);
  assert.deepEqual(input.map((c) => c.path), ['b.mjs', 'a.mjs', 'c.mjs']);

  const numeric = [
    { path: 'late.mjs', status: 'M', firstSeen: 1700000003000 },
    { path: 'early.mjs', status: 'A', firstSeen: 1700000001000 },
  ];
  assert.deepEqual(sortChanges(numeric, true).map((c) => c.path), ['early.mjs', 'late.mjs']);
  assert.deepEqual(sortChanges(numeric, false).map((c) => c.path), ['late.mjs', 'early.mjs']);
});
