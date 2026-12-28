import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { recommendModel } from '../src/recommend.mjs';

const scores = JSON.parse(readFileSync(new URL('../src/model-scores.json', import.meta.url), 'utf8'));
const terra = { agent: 'codex', current: 'GPT-6.1 Terra', available: ['GPT-6.2 Sol'], taskKind: 'implementation' };

test('app agent IDs match the same score rows as their benchmark IDs', () => {
  const cases = [
    [['claude', 'claude-code'], 'Opus 5.6', 'Sonnet 5.6'],
    [['agy', 'antigravity', 'antigravity-cli'], 'Hydrogen', 'Helium'],
  ];
  for (const [agents, current, model] of cases) {
    for (const agent of agents) {
      const choice = recommendModel({ agent, current, available: [model], taskKind: 'implementation' }, scores);
      assert.equal(choice?.model, model, agent);
    }
  }
});

test('requires finite numeric scores, margins and costs for both models', () => {
  const current = { model: 'current', agent: 'codex', score: 50, margin: 2, costUsd: 10 };
  const proposed = { ...current, model: 'proposed', score: 70, costUsd: 5 };
  const request = { agent: 'codex', current: current.model, available: [proposed.model], taskKind: 'build' };
  for (const field of ['score', 'margin', 'costUsd']) {
    for (const value of [undefined, null, '2', NaN, Infinity]) {
      assert.equal(recommendModel(request, { results: [{ ...current, [field]: value }, proposed] }), null);
      assert.equal(recommendModel(request, { results: [current, { ...proposed, [field]: value }] }), null);
    }
  }
});

test('recommends Sol over Terra with evidence for both benchmark results', () => {
  const suggestion = recommendModel(terra, scores);
  assert.equal(suggestion.direction, 'better');
  assert.equal(suggestion.model, 'GPT-6.2 Sol');
  assert.equal(suggestion.key, 'implementation:GPT-6.2 Sol');
  for (const [evidence, id] of [[suggestion.current, 'openai/gpt-6.1-terra'], [suggestion.proposed, 'openai/gpt-6.2-sol']]) {
    const { model, score, margin, costUsd, secondsPerTask, effort, date, url } = scores.results.find((row) => row.model === id && row.agent === terra.agent);
    assert.deepEqual(evidence, { model, score, margin, costUsd, secondsPerTask, effort, date, url });
  }
  assert.match(suggestion.reason, /benchmark.*53\.33.*max effort.*API cost of \$874\.44.*61\.52.*max effort.*API cost of \$349\.16/);
});

test('skips disabled, declined, unmeasured, ambiguous and non-building requests', () => {
  for (const overrides of [
    { enabled: false },
    { taskKind: 'review' },
    { declined: ['implementation:GPT-6.2 Sol'] },
    { current: 'unknown' },
    { current: 'Astra' },
    { current: 'Sonnet 5.6' },
    { available: ['unknown'] },
    { available: ['Astra'], demanding: true },
    { available: ['openai/gpt-6.2'], demanding: true },
    { available: ['Sonnet 5.6'], demanding: true },
    { available: ['openai/gpt-6.1-terra'] },
  ]) assert.equal(recommendModel({ ...terra, ...overrides }, scores), null, JSON.stringify(overrides));
});

test('higher benchmark cost requires a demanding task and a difference outside the margins', () => {
  const request = { ...terra, current: 'openai/gpt-6.2-sol', available: ['GPT-6.3 Astra'] };
  assert.equal(recommendModel(request, scores), null);
  assert.equal(recommendModel({ ...request, demanding: true }, scores).direction, 'up');
  assert.equal(recommendModel({ ...request, available: ['GPT-6.2 Astra'], demanding: true }, scores), null);

  const claude = { agent: 'claude-code', current: 'Haiku 5.5', available: ['Sonnet 5.6'], taskKind: 'fix', demanding: true };
  assert.equal(recommendModel(claude, scores).proposed.model, 'anthropic/claude-sonnet-5-6');
});

test('prefers better over up, and chooses the lowest cost among comparable downgrades', () => {
  const fixture = { results: [
    ['current', 60, 10], ['better-one', 70, 10], ['better-two', 75, 10],
    ['up-one', 80, 20], ['up-two', 85, 25], ['down-one', 58, 5], ['down-two', 58, 2], ['too-low', 50, 1],
  ].map(([model, score, costUsd]) => ({ model, score, costUsd, margin: 2, agent: 'codex' })) };
  const request = { agent: 'codex', current: 'current', taskKind: 'testing', available: fixture.results.map(({ model }) => model) };
  assert.equal(recommendModel({ ...request, demanding: true }, fixture).model, 'better-two');
  const declined = ['testing:better-one', 'testing:better-two'];
  const up = recommendModel({ ...request, declined, demanding: true }, fixture);
  assert.equal(up.direction, 'up');
  assert.equal(up.model, 'up-two');
  const down = recommendModel({ ...request, declined }, fixture);
  assert.equal(down.direction, 'down');
  assert.equal(down.model, 'down-two');
  assert.equal(recommendModel({ ...request, available: ['down-one'], demanding: true }, fixture), null);
});
