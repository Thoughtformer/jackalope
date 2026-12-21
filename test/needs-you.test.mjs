import test from 'node:test';
import assert from 'node:assert/strict';
import { matchesNeedsYouPrompt } from '../public/pane-terminal-detect.mjs';

test('real Claude approval menu sets needs-you', () => {
  const claudePrompt = [
    'Bash(git status)',
    'Do you want to proceed?',
    '› 1. Allow once',
    '  2. Allow for this session',
    '  3. Deny',
  ].join('\n');

  assert.equal(matchesNeedsYouPrompt(claudePrompt, { agent: 'claude' }), true);
});

test('real Codex approval prompts set needs-you', () => {
  const runCmd = [
    'Would you like to run the following command?',
    '$ npm test',
    '› 1. Yes, proceed',
    '  2. No, cancel',
  ].join('\n');

  const editPrompt = [
    'Would you like to make the following edits?',
    'src/app.mjs (+4/-1)',
    '› 1. Yes, proceed',
    '  2. No',
  ].join('\n');

  assert.equal(matchesNeedsYouPrompt(runCmd, { agent: 'codex' }), true);
  assert.equal(matchesNeedsYouPrompt(editPrompt, { agent: 'codex' }), true);
});

test('standard [y/n] and press enter prompts set needs-you', () => {
  assert.equal(matchesNeedsYouPrompt('Continue with deployment? [y/n]'), true);
  assert.equal(matchesNeedsYouPrompt('Overwrite file? (y/n)'), true);
  assert.equal(matchesNeedsYouPrompt('Press enter to continue'), true);
});

test('generic waiting/allow/roster/NEEDS PANE/typed command lines do not set needs-you', () => {
  const nonPrompts = [
    'waiting for subagent to finish...',
    'Refactor allowed: [scope]',
    'Please allow 5 seconds for startup',
    'Approval mode: ask',
    'Confirmed with hc read',
    'NEEDS PANE: codex',
    'codex build x',
    '| Role | Agent | Backup |\n| Builder | agy | codex |\nPS C:\\Projects\\demo> ',
  ];

  for (const sample of nonPrompts) {
    assert.equal(
      matchesNeedsYouPrompt(sample, { agent: 'claude' }),
      false,
      `should not flag as needs-you: ${sample}`,
    );
    assert.equal(
      matchesNeedsYouPrompt(sample, { agent: 'codex' }),
      false,
      `should not flag as needs-you: ${sample}`,
    );
  }
});

test('manifest needsYouPatterns still add on top of built-in patterns', () => {
  const custom = 'Custom agent gate: type ACCEPT to launch';
  assert.equal(matchesNeedsYouPrompt(custom, { agent: 'claude' }), false);
  assert.equal(
    matchesNeedsYouPrompt(custom, { agent: 'claude', agentPatterns: ['type ACCEPT to launch'] }),
    true,
  );
});
