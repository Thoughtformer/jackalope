import assert from 'node:assert/strict';
import test from 'node:test';
import { GUARD_DEFAULTS, dispatchBlock, mergeGuard, readGuard, startsInLastHour } from '../src/run-guard.mjs';

test('defaults apply, and saved values outside the allowed range are ignored', () => {
  assert.deepEqual(readGuard({}), GUARD_DEFAULTS);
  assert.equal(readGuard({ guard: { maxConcurrent: 2, paused: true } }).maxConcurrent, 2);
  assert.equal(readGuard({ guard: { maxConcurrent: 0 } }).maxConcurrent, GUARD_DEFAULTS.maxConcurrent);
  assert.equal(readGuard({ guard: { maxJobMinutes: '90' } }).maxJobMinutes, GUARD_DEFAULTS.maxJobMinutes);
});

test('changes are validated, not clamped, and unknown settings are refused', () => {
  assert.equal(mergeGuard({}, { maxJobMinutes: 30 }).maxJobMinutes, 30);
  assert.equal(mergeGuard({ guard: { maxJobMinutes: 30 } }, { swarm: false }).maxJobMinutes, 30);
  for (const bad of [{ maxConcurrent: 99 }, { maxConcurrent: 1.5 }, { paused: 'yes' }, { budget: 5 }, null, []]) {
    assert.throws(() => mergeGuard({}, bad), RangeError);
  }
});

test('a job may not start while paused, at the concurrency limit, or past the hourly limit', () => {
  const guard = { ...GUARD_DEFAULTS, maxConcurrent: 2, maxJobsPerHour: 5 };
  assert.equal(dispatchBlock(guard, { running: 1, startsLastHour: 4 }), null);
  assert.match(dispatchBlock({ ...guard, paused: true }, { running: 0, startsLastHour: 0 }), /paused/);
  assert.match(dispatchBlock(guard, { running: 2, startsLastHour: 0 }), /limit 2/);
  assert.match(dispatchBlock(guard, { running: 0, startsLastHour: 5 }), /limit 5/);
});

test('only attempts started in the last hour count', () => {
  const now = Date.parse('2026-01-01T12:00:00Z');
  const jobs = [{ attempts: [{ startedAt: '2026-01-01T11:30:00Z' }, { startedAt: '2026-01-01T10:30:00Z' }] }, { attempts: [{ startedAt: '2026-01-01T11:59:00Z' }] }, {}];
  assert.equal(startsInLastHour(jobs, now), 2);
});
