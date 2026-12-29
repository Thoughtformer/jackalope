import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { sessionFeed } from '../src/session-feed.mjs';
import { resolveAgyConversation } from '../src/session-conversation.mjs';
import { createTerminalActions } from '../src/workbench-terminals.mjs';

const id = '12345678-1234-1234-1234-123456789abc';
test('reads bounded synthetic session records for each supported agent', () => {
  const home = mkdtempSync(join(tmpdir(), 'session-feed-'));
  const put = (path, records) => { mkdirSync(dirname(path), { recursive: true }); writeFileSync(path, records.map(x => JSON.stringify(x)).join('\n')); };
  try {
    put(join(home, '.claude', 'projects', 'project', `${id}.jsonl`), [
      { type: 'user', uuid: 'u', message: { content: 'Make a thing' } },
      { type: 'assistant', message: { content: [{ type: 'tool_use', name: 'Bash', id: 't', input: { command: 'echo hi' } }, { type: 'text', text: 'Done' }] } },
    ]);
    put(join(home, '.codex', 'sessions', '2026', '01', '01', `rollout-test-${id}.jsonl`), [
      { type: 'response_item', payload: { type: 'message', role: 'user', content: [{ text: 'Hello' }] } },
      { type: 'response_item', payload: { type: 'function_call', name: 'apply_patch', arguments: 'patch', call_id: 'c' } },
      { type: 'response_item', payload: { type: 'function_call_output', output: 'ok', call_id: 'c' } },
      { type: 'event_msg', payload: { type: 'task_complete', last_agent_message: 'Finished' } },
    ]);
    put(join(home, '.gemini', 'antigravity-cli', 'brain', id, '.system_generated', 'logs', 'transcript.jsonl'), [
      { type: 'USER_INPUT', text: 'Hi' }, { type: 'PLANNER_RESPONSE', tool_calls: [{ name: 'read_file', args: { path: 'a' } }] }, { type: 'GENERIC', text: 'result' },
    ]);
    assert.deepEqual(sessionFeed('claude', id, { home }).map(x => x.kind), ['prompt', 'command', 'message']);
    const codex = sessionFeed('codex', id, { home });
    assert.deepEqual(codex.map(x => x.kind), ['prompt', 'edit', 'tool', 'message']);
    assert.equal(codex[0].anchor, 'Hello');
    assert.deepEqual(sessionFeed('agy', id, { home }).map(x => x.kind), ['prompt', 'read', 'tool']);
    assert.deepEqual(sessionFeed('claude', '../bad', { home }), []);
    assert.deepEqual(sessionFeed('muse', id, { home }), []);
    const grokDir = join(home, '.grok', 'agent-host', 'sessions', id);
    mkdirSync(grokDir, { recursive: true });
    const grokDb = new DatabaseSync(join(grokDir, 'session.sqlite'));
    grokDb.exec('CREATE TABLE ItemTable (key TEXT PRIMARY KEY, value BLOB); CREATE TABLE cursorDiskKV (key TEXT PRIMARY KEY, value BLOB);');
    grokDb.prepare('INSERT INTO ItemTable VALUES (?, ?)').run('agentHost:sessionManifest', JSON.stringify({ sessionId: id }));
    grokDb.prepare('INSERT INTO ItemTable VALUES (?, ?)').run('agentHost:checkpoints:000000000001:aaa', JSON.stringify({ v: 1, path: join(home, 'proj', 'a.txt') }));
    grokDb.prepare('INSERT INTO cursorDiskKV VALUES (?, ?)').run('agentKv:blob:u', JSON.stringify({ role: 'user', content: 'Plan the change' }));
    grokDb.prepare('INSERT INTO cursorDiskKV VALUES (?, ?)').run('agentKv:blob:a', JSON.stringify({
      role: 'assistant', id: 'a1', content: [
        { type: 'text', text: 'Working' },
        { type: 'tool-call', toolCallId: 'c1', toolName: 'Read', args: { path: 'a.txt' } },
      ],
    }));
    grokDb.prepare('INSERT INTO cursorDiskKV VALUES (?, ?)').run('agentKv:blob:t', JSON.stringify({
      role: 'tool', content: [{ type: 'tool-result', toolCallId: 'c1', result: 'ok' }],
    }));
    grokDb.close();
    const grok = sessionFeed('grok', id, { home, workspace: join(home, 'proj') });
    assert.deepEqual(grok.map(x => x.kind), ['prompt', 'message', 'read', 'tool', 'edit']);
    assert.equal(grok[0].anchor, 'Plan the change');
    assert.deepEqual(sessionFeed('grok', id, { home, workspace: join(home, 'other') }).map(x => x.kind), []);
    const huge = join(home, '.claude', 'projects', 'project', `${id}.jsonl`);
    writeFileSync(huge, `${JSON.stringify({ type: 'user', message: { content: 'x'.repeat(5 * 1024 * 1024) } })}\n${JSON.stringify({ type: 'user', message: { content: 'recent' } })}\n`);
    assert.deepEqual(sessionFeed('claude', id, { home }).map(x => x.detail), ['recent']);
  } finally { rmSync(home, { recursive: true, force: true }); }
});

test('terminal action resolves its own conversation and reports unavailable records', () => {
  const session = { agent: 'muse-code' };
  const actions = createTerminalActions({ stateDirectory: '.', sessions: new Map([['term', session]]), item: (map, key) => map.get(key), resolveSessionConversation: () => null });
  const result = actions['tool.sessionFeed']({ id: 'term' });
  assert.deepEqual(result.bullets, []);
  assert.match(result.reason, /No session record/);
});

test('Antigravity conversation attaches only when workspace and live process both match', () => {
  const home = mkdtempSync(join(tmpdir(), 'agy-feed-'));
  const workspace = join(home, 'proj');
  mkdirSync(join(home, '.gemini', 'antigravity-cli'), { recursive: true });
  const db = new DatabaseSync(join(home, '.gemini', 'antigravity-cli', 'conversation_summaries.db'));
  db.exec(`CREATE TABLE conversation_summaries (conversation_id TEXT PRIMARY KEY, workspace_uris TEXT);`);
  db.prepare('INSERT INTO conversation_summaries VALUES (?, ?)').run(id, JSON.stringify([pathToFileURL(workspace).href]));
  const other = '22345678-1234-1234-1234-123456789abc';
  db.prepare('INSERT INTO conversation_summaries VALUES (?, ?)').run(other, JSON.stringify([pathToFileURL(join(home, 'elsewhere')).href]));
  db.close();
  try {
    assert.equal(resolveAgyConversation({ projectRoot: workspace, shellPid: 4242, home, verifyLiveProcess: () => false }), null);
    assert.equal(resolveAgyConversation({
      projectRoot: workspace, shellPid: 4242, home,
      verifyLiveProcess: ({ conversationId }) => conversationId === id,
    }), id);
    assert.equal(resolveAgyConversation({
      projectRoot: workspace, shellPid: 4242, home,
      verifyLiveProcess: () => true,
    }), id);
    const extra = '32345678-1234-1234-1234-123456789abc';
    const again = new DatabaseSync(join(home, '.gemini', 'antigravity-cli', 'conversation_summaries.db'));
    again.prepare('INSERT INTO conversation_summaries VALUES (?, ?)').run(extra, JSON.stringify([pathToFileURL(workspace).href]));
    again.close();
    assert.equal(resolveAgyConversation({
      projectRoot: workspace, shellPid: 4242, home,
      verifyLiveProcess: () => true,
    }), null);
  } finally { rmSync(home, { recursive: true, force: true }); }
});
