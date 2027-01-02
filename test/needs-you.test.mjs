import test from 'node:test';
import assert from 'node:assert/strict';
import { attentionPromptKey, matchesNeedsYouPrompt, nextAttentionState, paneNeedsAttentionGlow, promptInputKind, recentTouch } from '../public/pane-terminal-detect.mjs';
import { parseHostStatus } from '../src/terminal-backends.mjs';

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

test('stray (y/n) and press enter do not set needs-you', () => {
  assert.equal(matchesNeedsYouPrompt('Continue with deployment? [y/n]'), false);
  assert.equal(matchesNeedsYouPrompt('Overwrite file? (y/n)'), false);
  assert.equal(matchesNeedsYouPrompt('Press enter to continue'), false);
  assert.equal(matchesNeedsYouPrompt('just writing (y/n) in the log', { agent: 'grok' }), false);
});

test('Grok approval and Claude edit prompts set needs-you', () => {
  const grok = ['Allow this edit?', 'src/foo.mjs', '[y] Allow  [n] Deny'].join('\n');
  const claudeEdit = ['Do you want to make this edit?', 'src/foo.mjs'].join('\n');
  assert.equal(matchesNeedsYouPrompt(grok, { agent: 'grok' }), true);
  assert.equal(matchesNeedsYouPrompt(claudeEdit, { agent: 'claude' }), true);
  assert.equal(matchesNeedsYouPrompt(claudeEdit, { agent: 'claude-code' }), true);
});

test('host blocked glows, working does not, and regex is fallback only', () => {
  assert.equal(nextAttentionState({ hostState: 'blocked', fallbackNeedsYou: false }).attention, true);
  assert.equal(nextAttentionState({ hostState: 'working', fallbackNeedsYou: true }).attention, false);
  assert.equal(nextAttentionState({ hostState: 'done', fallbackNeedsYou: true, modelChangeOpen: false }).attention, false);
  assert.equal(nextAttentionState({ hostState: 'done', modelChangeOpen: true }).attention, true);
  assert.equal(nextAttentionState({ hostState: null, fallbackNeedsYou: true }).attention, true);
});

test('Enter on a blocked prompt stays quiet until the question changes', () => {
  const key = attentionPromptKey({ hostState: 'blocked', tail: 'Do you want to proceed?' });
  const afterEnter = nextAttentionState({
    hostState: 'blocked',
    promptKey: key,
    previous: { attention: false, seen: true, acknowledgedKey: key },
  });
  assert.equal(afterEnter.attention, true);
  assert.equal(afterEnter.seen, true);
  const nextQuestion = nextAttentionState({
    hostState: 'blocked',
    promptKey: attentionPromptKey({ hostState: 'blocked', tail: 'Do you want to make this edit?' }),
    previous: afterEnter,
  });
  assert.equal(nextQuestion.attention, true);
  assert.equal(nextQuestion.seen, false);
});

test('answering or moving through a prompt never lights it up again', () => {
  const key = (tail) => attentionPromptKey({ hostState: 'blocked', tail });
  const look = (tail, previous, touched) => nextAttentionState({ hostState: 'blocked', promptKey: key(tail), touched, previous });
  const seen = { attention: true, seen: true, acknowledgedKey: key('Proceed? > Yes / No') };
  // Moving the marker redraws the question. It stays seen, also once the screen has settled.
  const moved = look('Proceed? Yes / > No', seen, 'move');
  assert.equal(moved.seen, true);
  assert.equal(look('Proceed? Yes / > No', moved, null).seen, true);
  // After an answer the menu goes, while the host still says blocked for a moment.
  const answered = { ...moved, attention: false };
  const gone = look('Running the command', answered, 'answer');
  assert.equal(gone.attention, false);
  assert.equal(nextAttentionState({ hostState: 'working', previous: gone }).attention, false);
  // Something else still being asked after that is a new question.
  const next = look('Make this edit?', gone, null);
  assert.deepEqual([next.attention, next.seen], [true, false]);
});

test('the marker on another choice is still the same question', () => {
  const key = (tail) => attentionPromptKey({ hostState: 'blocked', tail });
  assert.equal(key('Proceed?\n❯ 1. Yes\n  2. No'), key('Proceed?\n  1. Yes\n❯ 2. No'));
  assert.equal(key('Proceed? Waiting 59s 0:59'), key('Proceed? Waiting 1m 0s 1:00'));
  assert.notEqual(key('Delete 12 files?'), key('Delete 13 files?'));
  assert.notEqual(key('Do you want to proceed?'), key('Do you want to make this edit?'));
});

test('after an answer, a known question lights up sooner than an unexplained blocked status', () => {
  const answer = { kind: 'answer', at: 1000 };
  assert.equal(recentTouch(answer, { now: 3000, asking: true }), 'answer');
  assert.equal(recentTouch(answer, { now: 4000, asking: true }), null);
  assert.equal(recentTouch(answer, { now: 8000 }), 'answer');
  assert.equal(recentTouch(answer, { now: 9500 }), null);
  assert.equal(recentTouch({ kind: 'move', at: 1000 }, { now: 4000 }), null);
});

test('single keys answer a prompt, and the terminal\'s own reports are not input', () => {
  for (const data of ['\r', 'y', 'N', '2', '\x1b', 'yes\r']) assert.equal(promptInputKind(data), 'answer', JSON.stringify(data));
  for (const data of ['\x1b[A', '\x1b[B', '\t', 'hello', 'k']) assert.equal(promptInputKind(data), 'move', JSON.stringify(data));
  for (const data of ['\x1b[I', '\x1b[O', '\x1b[?1;2c', '\x1b[12;4R', '\x1b]11;rgb:0/0/0\x07']) assert.equal(promptInputKind(data), 'report', JSON.stringify(data));
});

test('a new fallback prompt glows after the previous one was acknowledged', () => {
  const first = attentionPromptKey({ fallbackNeedsYou: true, tail: 'Do you want to proceed?' });
  const quiet = nextAttentionState({
    hostState: null,
    fallbackNeedsYou: true,
    promptKey: first,
    previous: { attention: true, seen: true, acknowledgedKey: first },
  });
  assert.equal(quiet.seen, true);
  const second = attentionPromptKey({ fallbackNeedsYou: true, tail: 'Do you want to make this edit?' });
  const next = nextAttentionState({
    hostState: null,
    fallbackNeedsYou: true,
    promptKey: second,
    previous: quiet,
  });
  assert.equal(next.attention, true);
  assert.equal(next.seen, false);
});

test('glow clears once no prompt is pending', () => {
  const on = nextAttentionState({ hostState: null, fallbackNeedsYou: true });
  const scrolled = nextAttentionState({ hostState: null, fallbackNeedsYou: false, previous: on });
  assert.equal(scrolled.attention, false);
  assert.equal(nextAttentionState({ hostState: 'done', previous: on }).attention, false);
  assert.equal(nextAttentionState({ hostState: 'idle', previous: on }).attention, false);
  const seen = nextAttentionState({ hostState: 'blocked', fallbackNeedsYou: false, previous: { attention: true, seen: true } });
  assert.equal(seen.attention, true);
  assert.equal(seen.seen, true);
  const working = nextAttentionState({ hostState: 'working', previous: scrolled });
  assert.equal(working.attention, false);
  const processing = nextAttentionState({ hostState: null, processing: true, previous: scrolled });
  assert.equal(processing.attention, false);
});

test('context alert does not drive the moving glow', () => {
  assert.equal(paneNeedsAttentionGlow({ agent: 'claude', attention: false, contextAlert: true }), false);
  assert.equal(paneNeedsAttentionGlow({ agent: 'claude', attention: true, contextAlert: false }), true);
  assert.equal(paneNeedsAttentionGlow({ attention: true, contextAlert: true }), false);
});

test('parseHostStatus reads hc get status.state', () => {
  assert.deepEqual(parseHostStatus({ status: { app: 'claude', msg: 'ask', state: 'blocked' } }), { state: 'blocked', kind: null });
  assert.deepEqual(parseHostStatus({ status: { state: 'Working', kind: 'agent' } }), { state: 'working', kind: 'agent' });
  assert.equal(parseHostStatus({ state: 'live' }), null);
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
