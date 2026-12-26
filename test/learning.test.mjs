import assert from 'node:assert/strict';
import test from 'node:test';
import { jobOutcome, learnedPick, learnStats } from '../src/learning.mjs';

const at = (minutes) => ({ startedAt: '2026-01-01T00:00:00.000Z', endedAt: new Date(Date.parse('2026-01-01T00:00:00.000Z') + minutes * 60_000).toISOString() });
const job = (provider, status, minutes = 5, extra = {}) => ({ type: 'managed', task: 'implementation', status, attempts: [{ providerId: provider, ...at(minutes) }], ...extra });

test('only finished work counts, and failed verification overrides a completed run', () => {
  assert.equal(jobOutcome(job('codex', 'completed')), 'pass');
  assert.equal(jobOutcome(job('codex', 'verified')), 'pass');
  assert.equal(jobOutcome(job('codex', 'failed')), 'fail');
  assert.equal(jobOutcome(job('codex', 'completed', 5, { verification: { passed: false } })), 'fail');
  for (const status of ['cancelled', 'interrupted', 'queued', 'running', 'awaiting-handoff']) assert.equal(jobOutcome(job('codex', status)), null);
});

test('stats are per task and agent, ignore chat, and need five outcomes before an agent has a score', () => {
  const jobs = [...Array.from({ length: 5 }, () => job('codex', 'completed', 4)), job('codex', 'failed', 4),
    ...Array.from({ length: 4 }, () => job('gemini', 'completed', 2)), job('gemini', 'completed', 2, { type: 'chat' })];
  const stats = learnStats(jobs);
  const codex = stats.get('implementation|codex');
  assert.equal(codex.n, 6);
  assert.equal(Math.round(codex.successRate * 100), 83);
  assert.equal(codex.medianMinutes, 4);
  assert.ok(codex.ecs > 4 && codex.ecs < 6);
  assert.equal(stats.get('implementation|gemini').ecs, null);
});

test('a challenger must beat the current first choice by a clear margin', () => {
  const group = [{ id: 'codex' }, { id: 'gemini' }];
  const stats = (geminiMinutes) => learnStats([...Array.from({ length: 6 }, () => job('codex', 'completed', 10)),
    ...Array.from({ length: 6 }, () => job('gemini', 'completed', geminiMinutes))]);
  assert.equal(learnedPick(group, 'implementation', stats(9)), null);
  assert.equal(learnedPick(group, 'implementation', stats(7.9))?.id, 'gemini');
  assert.equal(learnedPick(group, 'implementation', null), null);
  assert.equal(learnedPick([{ id: 'codex' }], 'implementation', stats(1)), null);
});

test('an unmeasured first choice keeps its place', () => {
  const stats = learnStats(Array.from({ length: 6 }, () => job('gemini', 'completed', 1)));
  assert.equal(learnedPick([{ id: 'codex' }, { id: 'gemini' }], 'implementation', stats), null);
});
