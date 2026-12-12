import assert from 'node:assert/strict';
import test from 'node:test';
import { createAwayDigestState, formatAwayDuration, formatAwaySummary } from '../public/away-digest.mjs';

test('formatAwayDuration and formatAwaySummary format compact human strings', () => {
  assert.equal(formatAwayDuration(45_000), '45s');
  assert.equal(formatAwayDuration(4 * 60_000), '4m');
  assert.equal(formatAwayDuration(95 * 60_000), '1h 35m');
  assert.equal(formatAwaySummary(240_000, { finished: 2, attention: 1 }), 'While away 4m: 2 finished, 1 needs attention');
  assert.equal(formatAwaySummary(240_000, { finished: 0, attention: 0 }), '');
});

test('createAwayDigestState deduplicates per session, honors threshold, and prefers attention pane', () => {
  const state = createAwayDigestState({ thresholdMs: 30_000 });
  state.markAway(1000);
  state.record('finished', 's1', 'p1');
  state.record('finished', 's1', 'p1');
  state.record('finished', 's2', 'p2');
  state.record('attention', 's3', 'p3');
  state.record('attention', 's3', 'p3');

  // Below threshold -> null and resets
  const short = createAwayDigestState({ thresholdMs: 30_000 });
  short.markAway(1000);
  short.record('attention', 's1', 'p1');
  assert.equal(short.markReturn(10_000), null);

  // Above threshold -> summary and focuses first attention pane
  const digest = state.markReturn(241_000);
  assert.ok(digest);
  assert.equal(digest.finished, 2);
  assert.equal(digest.attention, 1);
  assert.equal(digest.focusPaneId, 'p3');
  assert.equal(digest.summary, 'While away 4m: 2 finished, 1 needs attention');
  assert.equal(state.markReturn(300_000), null);
});
