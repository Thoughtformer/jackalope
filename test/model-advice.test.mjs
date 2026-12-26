import assert from 'node:assert/strict';
import test from 'node:test';
import { adviseModel, modelTier } from '../src/model-advice.mjs';

const job = (task, status, extra = {}) => ({ type: 'managed', task, status, priority: 'normal', ...extra });

test('model names map to tiers, and unknown names are not guessed', () => {
  assert.equal(modelTier('claude-opus-5-5'), 'deep');
  assert.equal(modelTier('gemini-neon-high'), 'deep');
  assert.equal(modelTier('Sonnet 5.5'), 'balanced');
  assert.equal(modelTier('gemini-hydrogen-low'), 'fast');
  assert.equal(modelTier('gemini-4-hydrogen-medium'), 'fast');
  assert.equal(modelTier('gpt-6.2-sol'), 'balanced');
  assert.equal(modelTier('mystery'), null);
  assert.equal(modelTier(null), null);
});

test('an empty queue stays balanced, with no switch for an unknown model', () => {
  const advice = adviseModel({ jobs: [], current: null });
  assert.equal(advice.recommended, 'balanced');
  assert.equal(advice.switch, false);
  assert.deepEqual(advice.reasons, ['no work yet']);
});

test('repeated failures and hard open work recommend moving up, whichever model is running', () => {
  const jobs = [job('implementation', 'failed'), job('implementation', 'failed'), job('architecture', 'queued')];
  const fromSonnet = adviseModel({ jobs, current: 'Sonnet 5.5' });
  assert.deepEqual([fromSonnet.recommended, fromSonnet.switch, fromSonnet.direction], ['deep', true, 'up']);
  assert.match(fromSonnet.reasons.join(' '), /2 recent implementation jobs failed/);
  const alreadyDeep = adviseModel({ jobs, current: 'claude-opus-5-5' });
  assert.deepEqual([alreadyDeep.recommended, alreadyDeep.switch], ['deep', false]);
});

test('a pending swarm or a large plan calls for a stronger coordinator', () => {
  assert.match(adviseModel({ jobs: [job('implementation', 'queued', { independentSubtasks: 3 })], current: 'sonnet' }).reasons.join(' '), /swarm/);
  const plan = Array.from({ length: 6 }, (_, index) => job('implementation', 'queued', { workflowRunId: 'r', stepId: `s${index}` }));
  assert.match(adviseModel({ jobs: plan, current: 'sonnet' }).reasons.join(' '), /6 workflow steps/);
});

test('routine bulk work, or low usage, recommends a lighter model', () => {
  const routine = [job('testing', 'queued'), job('scaffold', 'queued'), job('conversation', 'queued', { priority: 'low' })];
  const down = adviseModel({ jobs: routine, current: 'claude-opus-5-5' });
  assert.deepEqual([down.recommended, down.switch, down.direction], ['fast', true, 'down']);
  const tired = adviseModel({ jobs: [job('implementation', 'queued')], current: 'opus', headroom: 12 });
  assert.equal(tired.recommended, 'fast');
  assert.match(tired.reasons.join(' '), /12%/);
});

test('low usage holds back an upgrade unless the work is actually failing', () => {
  const hard = [job('architecture', 'queued')];
  const held = adviseModel({ jobs: hard, current: 'sonnet', headroom: 10 });
  assert.equal(held.recommended, 'fast');
  const failing = adviseModel({ jobs: [job('fix', 'failed'), job('fix', 'failed'), ...hard], current: 'sonnet', headroom: 10 });
  assert.equal(failing.recommended, 'deep');
});

test('chat and baseline jobs are ignored', () => {
  const noise = Array.from({ length: 5 }, () => job('architecture', 'queued', { type: 'chat' }));
  assert.equal(adviseModel({ jobs: noise, current: 'sonnet' }).recommended, 'balanced');
});
