import assert from 'node:assert/strict';
import test from 'node:test';
import { matchesNeedsYouPrompt } from '../public/pane-terminal-detect.mjs';

test('a model-switch question is a needs-you prompt for every agent', () => {
  for (const [agent, row] of [['claude', '⏺ MODEL CHANGE: Sonnet -> Opus? Higher cost. (yes/no)'], ['codex', '• MODEL CHANGE: Terra -> Sol? (yes/no)'],
    ['agy', 'MODEL CHANGE: Neon -> Carbon? Scored 64.55 vs 61.21 and\n  cost less in the benchmark. (yes/no)'], ['grok', '  ┃ MODEL CHANGE: a -> b? (yes/no)']]) {
    assert.equal(matchesNeedsYouPrompt(`earlier output\n${row}\n\n> \nfooter`, { agent }), true, agent);
  }
});

test('mentioning the marker mid-sentence does not raise an alert', () => {
  assert.equal(matchesNeedsYouPrompt('The check prints MODEL CHANGE: x -> y? (yes/no) when it suggests one.', { agent: 'claude' }), false);
  assert.equal(matchesNeedsYouPrompt('Reply line, with no indent: "MODEL CHANGE: Terra -> Sol? (yes/no)"', { agent: 'codex' }), false);
});

test('a model-switch question wrapped over up to 6 rows still alerts', () => {
  const wrapped = [
    'MODEL CHANGE: anthropic/claude-haiku-5-5 ->',
    'openrouter/deepseek/deepseek-v4.1-flash-1214?',
    'benchmark 40 -> 56.97, cost $952.47 ->',
    '$68.69 (yes/no)',
  ].join('\n');
  assert.equal(matchesNeedsYouPrompt(wrapped, { agent: 'claude' }), true);
  const six = 'MODEL CHANGE: a -> b?\none\ntwo\nthree\nfour\n(yes/no)';
  assert.equal(matchesNeedsYouPrompt(six, { agent: 'claude' }), true);
});

test('an answered model-switch line does not alert again, and a different one does', async () => {
  const { modelChangeStillOpen } = await import('../public/pane-terminal-detect.mjs');
  const asked = 'MODEL CHANGE: Terra -> Sol? (yes/no)\n> no';
  assert.equal(modelChangeStillOpen(asked, ''), true);
  assert.equal(modelChangeStillOpen(asked, 'MODEL CHANGE: Terra -> Sol? (yes/no)'), false);
  assert.equal(modelChangeStillOpen('MODEL CHANGE: Sol -> Astra? (yes/no)', 'MODEL CHANGE: Terra -> Sol? (yes/no)'), true);
});
