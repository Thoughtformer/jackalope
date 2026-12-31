import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { extractTerminalBullets } from '../public/pane-summary.mjs';
import { resolveClaudeConversation } from '../src/session-conversation.mjs';
import { sessionFeed } from '../src/session-feed.mjs';

const screen = (...rows) => ({ buffer: { active: { length: rows.length, baseY: 0, cursorY: 0,
  getLine: (i) => (rows[i] === undefined ? undefined : { isWrapped: false, translateToString: () => rows[i] }) } } });
const titles = (agent, ...rows) => extractTerminalBullets(screen(...rows), { agent }).map((b) => b.title);

test('summary: a Codex dot screen gives one line per message, with its time', () => {
  assert.deepEqual(titles('codex',
    '    22:36 you │ Please reply with the', '              │ word RECEIVED.', '              │ Read 22:36', '',
    '    22:36 dot │ RECEIVED', '', '› Ask Codex to do anything', '  Clever'),
  ['22:36 you: Please reply with the word RECEIVED.', '22:36 dot: RECEIVED']);
});

test('summary: a muse.ai screen leaves out the chat list and the input box', () => {
  const row = (left, right) => `${left.padEnd(20)}│  ${right}`;
  assert.deepEqual(titles('muse-cli',
    row(' Chats', 'Main chat'), row(' Browse all', 'You  ·  11:12 PM'), row('', '  Please reply RECEIVED.'), row('', ''),
    row('', '◆ Muse  ·  11:13 PM'), row('', '  RECEIVED        ▄'), row('', '┃  Message your Muse')),
  ['11:12 PM You: Please reply RECEIVED.', '11:13 PM Muse: RECEIVED']);
});

test('summary: other screens keep wrapped sentences together and drop status bars', () => {
  assert.deepEqual(titles('codex',
    '● The loop is green, and drag resizes', '  arrive clean.', '● Ran 1 shell command',
    '  [Sonnet 5.6] | 5h used 11% | 7d used 39%', '  ▸▸ auto mode on · 1 shell · ↓ to manage'),
  ['The loop is green, and drag resizes arrive clean.', 'Ran 1 shell command']);
});

test('summary: a Claude pane is matched to the session running under its shell', async (t) => {
  const home = await mkdtemp(join(tmpdir(), 'jk-claude-'));
  t.after(() => rm(home, { recursive: true, force: true }));
  await mkdir(join(home, '.claude', 'sessions'), { recursive: true });
  const id = crypto.randomUUID();
  await writeFile(join(home, '.claude', 'sessions', '30.json'), JSON.stringify({ pid: 30, sessionId: id, cwd: home }));
  const parents = new Map([[30, 20], [20, 10]]);
  assert.equal(await resolveClaudeConversation({ projectRoot: home, shellPid: 20, home, parents }), id);
  assert.equal(await resolveClaudeConversation({ projectRoot: home, shellPid: 99, home, parents }), null);
});

test('summary: an idle agent screen shows nothing rather than its banner and input box', () => {
  assert.deepEqual(titles('agy', '      ▄▀▀▄        Antigravity CLI 1.6.5', ' ┃ Introducing Gemini Helium', ' ┃ esc to dismiss',
    '> Accept-edits mode: file edits auto-approved (shift+tab to cycle)', '› Ask Codex to do anything', '  Local  ctrl+x b cycle',
    '  GPT-6.3 Astra high fast · C:\\Projects\\demo'), []);
});

test('summary: highlights keep the request, changed files, test result and outcome, with times', async (t) => {
  const home = await mkdtemp(join(tmpdir(), 'jk-highlights-'));
  t.after(() => rm(home, { recursive: true, force: true }));
  const id = crypto.randomUUID();
  const at = '2026-01-05T10:00:00.000Z';
  const say = (type, content) => JSON.stringify({ type, timestamp: at, uuid: crypto.randomUUID(), message: { content } });
  const call = (callId, name, input) => say('assistant', [{ type: 'tool_use', id: callId, name, input }]);
  const done = (callId, text) => say('user', [{ type: 'tool_result', tool_use_id: callId, content: text }]);
  await mkdir(join(home, '.claude', 'projects', 'p'), { recursive: true });
  await writeFile(join(home, '.claude', 'projects', 'p', `${id}.jsonl`), [
    say('user', 'Fix the flashing'), say('assistant', [{ type: 'text', text: 'Looking.' }]),
    call('a', 'Read', { file_path: 'app.mjs' }), done('a', 'ok'),
    call('b', 'Edit', { file_path: 'src/app.mjs' }), done('b', 'ok'),
    call('c', 'Bash', { command: 'npm test', description: 'Run tests' }), done('c', 'ℹ pass 18\nℹ fail 0'),
    say('assistant', [{ type: 'text', text: 'Fixed the flashing.' }]),
  ].join('\n'));
  const feed = sessionFeed('claude', id, { home, view: 'highlights' });
  assert.deepEqual(feed.map((b) => b.title), ['Prompt: Fix the flashing', 'Changed: app.mjs', 'Tests: 18 passed', 'Fixed the flashing.']);
  assert.equal(feed[1].at, at);
  assert.equal(sessionFeed('claude', id, { home }).length, 6, 'show all keeps every step');
});

test('summary: repeated messages stay apart, and a shortcut mentioned in chat does not end the message', () => {
  const dot = extractTerminalBullets(screen('    22:36 dot │ Done.', '    22:36 dot │ Done.'), { agent: 'codex' });
  assert.equal(new Set(dot.map((b) => b.id)).size, 2);
  assert.deepEqual(titles('muse-cli', 'You  ·  11:12 PM', '  What does Ctrl+K do?'), ['11:12 PM You: What does Ctrl+K do?']);
});

test('summary: highlights keep a failing suite, read the failure count, and skip unfinished edits', async (t) => {
  const home = await mkdtemp(join(tmpdir(), 'jk-highlights-'));
  t.after(() => rm(home, { recursive: true, force: true }));
  const id = crypto.randomUUID();
  const say = (type, content) => JSON.stringify({ type, uuid: crypto.randomUUID(), message: { content } });
  const call = (callId, name, input) => say('assistant', [{ type: 'tool_use', id: callId, name, input }]);
  const done = (callId, text, failed) => say('user', [{ type: 'tool_result', tool_use_id: callId, content: text, is_error: failed }]);
  const run = (callId, command, text, failed) => [call(callId, 'Bash', { command }), done(callId, text, failed)];
  await mkdir(join(home, '.claude', 'projects', 'p'), { recursive: true });
  await writeFile(join(home, '.claude', 'projects', 'p', `${id}.jsonl`), [
    say('user', 'Check it'),
    ...run('a', 'npm test', '3 failed, 9 passed'),
    ...run('b', 'npm run test:ui', '18 passed, 0 failed'),
    ...run('c', 'npm run test:e2e', '4 passed', true),
    ...run('d', 'npm run test:unit', '7 passed, 0 failed'),
    call('e', 'Edit', { file_path: 'app.mjs' }),
  ].join('\n'));
  const feed = sessionFeed('claude', id, { home, view: 'highlights' });
  assert.deepEqual(feed.filter((b) => b.title.startsWith('Tests:')).map((b) => b.state), ['failed', 'failed', 'done']);
  assert.ok(!feed.some((b) => b.title.startsWith('Changed:')));
});
