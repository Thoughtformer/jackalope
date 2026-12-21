import test from 'node:test';
import assert from 'node:assert/strict';
import { adviseModel, delegationAdvice, estimateBurnRatePctPerHour } from '../src/model-advice.mjs';
import { roleModelPolicy } from '../src/role-policy.mjs';

test('building on Astra at 30% headroom advises switching to balanced (Sol) with reason and saving', () => {
  const advice = delegationAdvice({
    role: 'builder',
    taskKind: 'build',
    agent: 'codex',
    currentTier: 'Astra',
    headroomPct: 30,
    burnPctPerHour: 18,
    failures: 0,
  });

  assert.equal(advice.tier, 'balanced');
  assert.equal(advice.switch, true);
  assert.ok(advice.reason && advice.reason.length > 0);
  assert.match(advice.reason, /30%/);
  assert.ok(advice.estimatedSaving);
  assert.equal(advice.requiresApproval, true);
});

test('planning on Astra at 80% headroom keeps deep tier with no switch', () => {
  const advice = delegationAdvice({
    role: 'planner',
    taskKind: 'planning',
    agent: 'claude',
    currentTier: 'deep',
    headroomPct: 80,
    burnPctPerHour: 8,
    failures: 0,
  });

  assert.equal(advice.tier, 'deep');
  assert.equal(advice.switch, false);
  assert.ok(advice.reason && advice.reason.length > 0);
});

test('failures >= 2 allows deep tier even for building at low headroom', () => {
  const advice = delegationAdvice({
    role: 'builder',
    taskKind: 'fix',
    agent: 'codex',
    currentTier: 'deep',
    headroomPct: 25,
    burnPctPerHour: 20,
    failures: 2,
  });

  assert.equal(advice.tier, 'deep');
  assert.equal(advice.switch, false);
  assert.match(advice.reason, /2 prior failures/);
});

test('burn rate above 2x peer average advises switching to a lighter tier', () => {
  const advice = delegationAdvice({
    role: 'builder',
    taskKind: 'build',
    agent: 'codex',
    currentTier: 'balanced',
    headroomPct: 70,
    burnPctPerHour: 30,
    otherBurnPctPerHour: 10,
    failures: 0,
  });

  assert.equal(advice.tier, 'fast');
  assert.equal(advice.switch, true);
  assert.match(advice.reason, /2x peer average/);
});

test('delegationAdvice never returns switch=true without a non-empty reason', () => {
  const cases = [
    { role: 'builder', currentTier: 'deep', headroomPct: 90 },
    { role: 'explorer', currentTier: 'deep', headroomPct: 85 },
    { role: 'explorer', currentTier: 'balanced', headroomPct: 85 },
    { role: 'planner', currentTier: 'deep', headroomPct: 20 },
    { role: 'builder', currentTier: 'fast', headroomPct: 90, failures: 2 },
  ];
  for (const input of cases) {
    const res = delegationAdvice(input);
    if (res.switch) {
      assert.equal(typeof res.reason, 'string');
      assert.ok(res.reason.trim().length > 0, `expected reason for ${JSON.stringify(input)}`);
    }
  }
});

test('adviseModel exposes text-only switchAdvice requiring approval and estimateBurnRatePctPerHour computes burn', () => {
  const now = Date.parse('2026-12-21T02:00:00Z');
  const jobs = [
    {
      type: 'managed',
      providerId: 'codex',
      task: 'implementation',
      status: 'completed',
      startedAt: '2026-12-21T01:00:00Z',
      finishedAt: '2026-12-21T02:00:00Z',
    },
  ];
  assert.equal(estimateBurnRatePctPerHour({ headroomPct: 60, jobs, providerId: 'codex', now }), 40);

  const advice = adviseModel({
    jobs: [{ type: 'managed', task: 'implementation', status: 'queued', priority: 'normal' }],
    current: 'claude-opus-5-5',
    headroom: 15,
    burnPctPerHour: 40,
    otherBurnPctPerHour: 10,
  });
  assert.equal(advice.switch, true);
  assert.ok(advice.switchAdvice);
  assert.equal(advice.switchAdvice.requiresApproval, true);
  assert.ok(advice.switchAdvice.reason.length > 0);
  assert.ok(advice.switchAdvice.estimatedSaving.length > 0);
});

test('roleModelPolicy lowers tier when burn rate exceeds 2x peer average unless failures >= 2', () => {
  const highBurnBuilder = roleModelPolicy('builder', { headroom: 70, burnPctPerHour: 35, otherBurnPctPerHour: 10 });
  assert.equal(highBurnBuilder.tier, 'fast');
  assert.match(highBurnBuilder.reasons.join(' '), /2x peer average/);

  const highBurnPlanner = roleModelPolicy('planner', { headroom: 70, burnPctPerHour: 35, otherBurnPctPerHour: 10 });
  assert.equal(highBurnPlanner.tier, 'balanced');

  const failingBuilder = roleModelPolicy('builder', { headroom: 70, burnPctPerHour: 35, otherBurnPctPerHour: 10, failures: 2 });
  assert.equal(failingBuilder.tier, 'deep');
});
