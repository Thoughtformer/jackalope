import assert from 'node:assert/strict';
import test from 'node:test';
import {
  accumulateAgentTime,
  formatDuration,
  localDayKey,
  pruneAgentDays,
  summarizeLast7Days,
} from '../public/run-time.mjs';

test('formatDuration formats seconds, minutes, and hours cleanly', () => {
  assert.equal(formatDuration(0), '0s');
  assert.equal(formatDuration(45_000), '45s');
  assert.equal(formatDuration(12 * 60_000), '12m');
  assert.equal(formatDuration(84 * 60_000), '1h 24m');
  assert.equal(formatDuration(120 * 60_000), '2h');
});

test('accumulateAgentTime caps delta at 5s, sums concurrent agents, rolls over at local midnight, and prunes to 14 days', () => {
  const day1 = new Date(2026, 5, 10, 23, 59, 58).getTime();
  const day2 = new Date(2026, 5, 11, 0, 0, 2).getTime();
  // Sleep/hibernate gap of 60s gets capped to 5s, multiplied by 2 concurrent busy agents = 10s
  let map = accumulateAgentTime({}, { now: day1, lastTickAt: day1 - 60_000, busyCount: 2 });
  assert.equal(map[localDayKey(day1)], 10_000);

  // Midnight rollover into day2 (4s elapsed * 1 busy agent = 4s)
  map = accumulateAgentTime(map, { now: day2, lastTickAt: day1, busyCount: 1 });
  assert.equal(map[localDayKey(day1)], 10_000);
  assert.equal(map[localDayKey(day2)], 4_000);

  // Old entries > 14 days are pruned
  const oldKey = localDayKey(new Date(2026, 4, 1));
  const pruned = pruneAgentDays({ ...map, [oldKey]: 99_000 }, day2, 14);
  assert.equal(pruned[oldKey], undefined);
  assert.equal(pruned[localDayKey(day2)], 4_000);
});

test('summarizeLast7Days produces today total and 7-day tooltip', () => {
  const now = new Date(2026, 5, 11, 12, 0, 0).getTime();
  const key = localDayKey(now);
  const summary = summarizeLast7Days({ [key]: 5_040_000 }, now);
  assert.equal(summary.todayMs, 5_040_000);
  assert.equal(summary.rows.length, 7);
  assert.ok(summary.tooltip.includes(`${key}: 1h 24m`));
});
