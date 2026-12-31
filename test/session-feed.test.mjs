import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createHash } from 'node:crypto';
import { appendFileSync, mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { sessionFeed } from '../src/session-feed.mjs';
import { resolveAgyConversation, resolveRecordConversation } from '../src/session-conversation.mjs';
import { createTerminalActions } from '../src/workbench-terminals.mjs';

const id = '12345678-1234-1234-1234-123456789abc';
const put = (path, records) => {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, records.map((x) => JSON.stringify(x)).join('\n') + '\n');
};

test('reads Aider project history and refreshes after an append', () => {
  const workspace = mkdtempSync(join(tmpdir(), 'aider-feed-'));
  try {
    const file = join(workspace, '.aider.chat.history.md');
    writeFileSync(file, '# aider chat started\n\n#### Fix the bug\n\nFixed it.\n');
    assert.deepEqual(sessionFeed('aider', undefined, { workspace }).map((b) => [b.kind, b.detail]), [
      ['prompt', 'Fix the bug'], ['message', 'Fixed it.'],
    ]);
    appendFileSync(file, '\n#### Explain it\n\nHere is why.\n');
    assert.deepEqual(sessionFeed('aider', undefined, { workspace }).map((b) => b.detail),
      ['Fix the bug', 'Fixed it.', 'Explain it', 'Here is why.']);
  } finally { rmSync(workspace, { recursive: true, force: true }); }
});

test('Muse ownership finds the last of 30 files held by a child within one scan', { skip: process.platform !== 'win32', timeout: 25000 }, async (t) => {
  const home = mkdtempSync(join(tmpdir(), 'muse-ownership-'));
  const folder = join(home, '.local', 'share', 'muse');
  mkdirSync(folder, { recursive: true });
  const db = new DatabaseSync(join(folder, 'session-index.db'));
  let file;
  try {
    db.exec('CREATE TABLE sessions (session_id TEXT, workspace_root TEXT, session_log_path TEXT)');
    const insert = db.prepare('INSERT INTO sessions VALUES (?, ?, ?)');
    for (let i = 0; i < 30; i++) {
      file = join(folder, 'saved ' + i + '.jsonl');
      writeFileSync(file, '{}');
      insert.run(i === 29 ? id : crypto.randomUUID(), home, file);
    }
  } finally { db.close(); }
  const holder = spawn(process.execPath, ['-e', 'require("node:fs").openSync(process.argv[1],"r+"); console.log("ready"); setInterval(()=>{},1000)', file],
    { windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] });
  try {
    await once(holder.stdout, 'data');
    const before = Date.now();
    const result = await resolveRecordConversation({ agent: 'muse', home, projectRoot: home, shellPid: process.pid });
    const elapsed = Date.now() - before;
    t.diagnostic('30 files took ' + elapsed + ' ms');
    assert.deepEqual(result, { id, file });
    assert.ok(elapsed < 15000);
  } finally {
    if (holder.exitCode === null && holder.signalCode === null) {
      const exited = once(holder, 'exit');
      holder.kill();
      await exited;
    }
    rmSync(home, { recursive: true, force: true });
  }
});

test('Summary waits 30 seconds after a timed-out scan unless the agent changes', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: 100000 });
  const timeout = t.mock.method(AbortSignal, 'timeout', () => AbortSignal.abort(new DOMException('timeout', 'TimeoutError')));
  const session = { agent: 'muse', active: true };
  const actions = createTerminalActions({ stateDirectory: '.', sessions: new Map([['term', session]]), item: (map, key) => map.get(key), resolveSessionConversation: () => null });
  const refresh = () => actions['tool.sessionFeed']({ id: 'term' });
  await refresh();
  assert.equal(timeout.mock.callCount(), 1);
  t.mock.timers.tick(29999);
  await refresh();
  assert.equal(timeout.mock.callCount(), 1);
  t.mock.timers.tick(1);
  await refresh();
  assert.equal(timeout.mock.callCount(), 2);
  session.agent = 'gemini';
  await refresh();
  assert.equal(timeout.mock.callCount(), 3);
});

test('Muse attaches only the matching live workspace and reports run states', async () => {
  const home = mkdtempSync(join(tmpdir(), 'muse-feed-'));
  try {
    const workspace = join(home, 'project');
    const file = join(home, 'session.jsonl');
    const index = join(home, '.local', 'share', 'muse', 'session-index.db');
    mkdirSync(dirname(index), { recursive: true });
    const db = new DatabaseSync(index);
    db.exec('CREATE TABLE sessions (session_id TEXT, workspace_root TEXT, session_log_path TEXT)');
    db.prepare('INSERT INTO sessions VALUES (?, ?, ?)').run(id, workspace, file);
    db.close();
    const event = (event) => ({ payload_type: 'runtime.session', payload: { kind: 'run', event } });
    put(file, [event({ kind: 'started', prompt: 'Inspect the file' })]);
    const opts = { agent: 'muse', projectRoot: workspace, shellPid: 42, home };
    assert.equal(await resolveRecordConversation({ ...opts, verifyLiveProcess: () => false }), null);
    assert.equal(await resolveRecordConversation({ ...opts, projectRoot: join(home, 'other'), verifyLiveProcess: () => true }), null);
    const match = await resolveRecordConversation({ ...opts, verifyLiveProcess: ({ file: path }) => path === file });
    assert.deepEqual(match, { id, file });
    assert.equal(sessionFeed('muse', id, { workspace, recordFile: file })[0].state, 'running');
    appendFileSync(file, JSON.stringify(event({ kind: 'assistant_message_committed', text: 'Inspected.' })) + '\n' + JSON.stringify(event({ kind: 'terminal', terminal: 'completed' })) + '\n');
    const bullets = sessionFeed('muse', id, { workspace, recordFile: file });
    assert.deepEqual(bullets.map((b) => b.state), ['done', 'done']);
    assert.equal(bullets[1].detail, 'Inspected.');
    appendFileSync(file, JSON.stringify(event({ kind: 'started', prompt: 'Try again' })) + '\n' + JSON.stringify(event({ kind: 'terminal', terminal: 'failed' })) + '\n');
    assert.equal(sessionFeed('muse', id, { workspace, recordFile: file }).at(-1).state, 'failed');
  } finally { rmSync(home, { recursive: true, force: true }); }
});

test('Gemini reads project chat messages and tool outcomes', async () => {
  const home = mkdtempSync(join(tmpdir(), 'gemini-feed-'));
  try {
    const workspace = join(home, 'project');
    const hash = createHash('sha256').update(workspace).digest('hex');
    const file = join(home, '.gemini', 'tmp', hash, 'chats', 'session-one.json');
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, JSON.stringify({ sessionId: id, projectHash: hash, messages: [
      { type: 'user', content: [{ text: 'Inspect the file' }] },
      { type: 'gemini', content: 'Done.', toolCalls: [{ name: 'read_file', args: { file_path: 'a.txt' }, status: 'success', result: 'ok' }] },
    ] }));
    const opts = { agent: 'gemini', projectRoot: workspace, shellPid: 42, home };
    assert.equal(await resolveRecordConversation({ ...opts, verifyLiveProcess: () => false }), null);
    assert.deepEqual(await resolveRecordConversation({ ...opts, verifyLiveProcess: () => true }), { id, file });
    const bullets = sessionFeed('gemini', id, { workspace, recordFile: file });
    assert.deepEqual(bullets.map((b) => b.state), ['done', 'done', 'done']);
    assert.equal(bullets[0].detail, 'Inspect the file');
  } finally { rmSync(home, { recursive: true, force: true }); }
});

test('reads bounded synthetic session records and pairs steps in place for each supported agent', () => {
  const home = mkdtempSync(join(tmpdir(), 'session-feed-'));
  const workspace = join(home, 'proj');
  try {
    put(join(home, '.claude', 'projects', 'project', `${id}.jsonl`), [
      { type: 'user', uuid: 'u', message: { content: 'Make a thing' } },
      { type: 'assistant', message: { content: [{ type: 'tool_use', name: 'Bash', id: 't', input: { command: 'echo hi' } }, { type: 'text', text: 'Done' }] } },
    ]);
    put(join(home, '.codex', 'sessions', '2026', '01', '01', `rollout-test-${id}.jsonl`), [
      { type: 'response_item', payload: { type: 'message', role: 'user', content: [{ text: 'Hello' }] } },
      { type: 'response_item', payload: { type: 'function_call', name: 'apply_patch', arguments: '*** Update File: src/a.mjs', call_id: 'c' } },
      { type: 'response_item', payload: { type: 'function_call_output', output: 'ok', call_id: 'c' } },
      { type: 'event_msg', payload: { type: 'task_complete', last_agent_message: 'Finished' } },
    ]);
    put(join(home, '.gemini', 'antigravity-cli', 'brain', id, '.system_generated', 'logs', 'transcript.jsonl'), [
      { type: 'USER_INPUT', text: 'Hi' },
      { type: 'PLANNER_RESPONSE', tool_calls: [{ name: 'read_file', args: { path: 'src/a.mjs' } }] },
      { type: 'GENERIC', text: 'result' },
    ]);

    const claude = sessionFeed('claude', id, { home, workspace });
    assert.deepEqual(claude.map((x) => x.kind), ['prompt', 'command', 'message']);
    assert.equal(claude[1].state, undefined, 'unpaired tool_use followed by closing text must not guess running');

    const codex = sessionFeed('codex', id, { home, workspace });
    assert.deepEqual(codex.map((x) => x.kind), ['prompt', 'edit', 'message']);
    assert.equal(codex[0].anchor, 'Hello');
    assert.equal(codex[1].id, 'c');
    assert.equal(codex[1].state, 'done');
    assert.equal(codex[1].title, 'Edited src/a.mjs');

    const agy = sessionFeed('agy', id, { home, workspace });
    assert.deepEqual(agy.map((x) => x.kind), ['prompt', 'read']);
    assert.equal(agy[1].state, 'done');
    assert.equal(agy[1].title, 'Read src/a.mjs');

    assert.deepEqual(sessionFeed('claude', '../bad', { home }), []);
    assert.deepEqual(sessionFeed('muse', id, { home }), []);

    const grokDir = join(home, '.grok', 'agent-host', 'sessions', id);
    mkdirSync(grokDir, { recursive: true });
    const grokDb = new DatabaseSync(join(grokDir, 'session.sqlite'));
    grokDb.exec('CREATE TABLE ItemTable (key TEXT PRIMARY KEY, value BLOB); CREATE TABLE cursorDiskKV (key TEXT PRIMARY KEY, value BLOB);');
    grokDb.prepare('INSERT INTO ItemTable VALUES (?, ?)').run('agentHost:sessionManifest', JSON.stringify({ sessionId: id }));
    grokDb.prepare('INSERT INTO ItemTable VALUES (?, ?)').run('agentHost:checkpoints:000000000001:aaa', JSON.stringify({ v: 1, path: join(workspace, 'a.txt') }));
    grokDb.prepare('INSERT INTO cursorDiskKV VALUES (?, ?)').run('agentKv:blob:u', JSON.stringify({ role: 'user', content: 'Plan the change' }));
    grokDb.prepare('INSERT INTO cursorDiskKV VALUES (?, ?)').run('agentKv:blob:a', JSON.stringify({
      role: 'assistant', id: 'a1', content: [
        { type: 'text', text: 'Working' },
        { type: 'tool-call', toolCallId: 'c1', toolName: 'Read', args: { path: join(workspace, 'a.txt') } },
      ],
    }));
    grokDb.prepare('INSERT INTO cursorDiskKV VALUES (?, ?)').run('agentKv:blob:t', JSON.stringify({
      role: 'tool', content: [{ type: 'tool-result', toolCallId: 'c1', result: 'ok' }],
    }));
    grokDb.close();
    const grok = sessionFeed('grok', id, { home, workspace });
    assert.deepEqual(grok.map((x) => x.kind), ['prompt', 'message', 'read', 'edit']);
    assert.equal(grok[0].anchor, 'Plan the change');
    assert.equal(grok[2].state, 'done');
    assert.equal(grok[2].title, 'Read a.txt');
    assert.equal(grok[3].title, 'Edited a.txt');
    assert.deepEqual(sessionFeed('grok', id, { home, workspace: join(home, 'other') }).map((x) => x.kind), []);

    const huge = join(home, '.claude', 'projects', 'project', `${id}.jsonl`);
    writeFileSync(huge, `${JSON.stringify({ type: 'user', message: { content: 'x'.repeat(5 * 1024 * 1024) } })}\n${JSON.stringify({ type: 'user', message: { content: 'recent' } })}\n`);
    assert.deepEqual(sessionFeed('claude', id, { home }).map((x) => x.detail), ['recent']);
  } finally { rmSync(home, { recursive: true, force: true }); }
});

test('tracks running steps and transitions them to done or failed in place across claude, codex, agy, and grok', () => {
  const home = mkdtempSync(join(tmpdir(), 'session-feed-states-'));
  try {
    const claudeFile = join(home, '.claude', 'projects', 'project', `${id}.jsonl`);
    put(claudeFile, [
      { type: 'user', uuid: 'u1', message: { content: 'Run tests' } },
      { type: 'assistant', uuid: 'a1', message: { content: [{ type: 'tool_use', id: 'toolu_run', name: 'Bash', input: { command: 'npm test' } }] } },
    ]);
    let claude = sessionFeed('claude', id, { home });
    assert.equal(claude.at(-1).id, 'toolu_run');
    assert.equal(claude.at(-1).state, 'running');

    put(claudeFile, [
      { type: 'user', uuid: 'u1', message: { content: 'Run tests' } },
      { type: 'assistant', uuid: 'a1', message: { content: [{ type: 'tool_use', id: 'toolu_run', name: 'Bash', input: { command: 'npm test' } }] } },
      { type: 'user', uuid: 'u2', message: { content: [{ type: 'tool_result', tool_use_id: 'toolu_run', content: '12 passed', is_error: false }] } },
      { type: 'assistant', uuid: 'a2', message: { content: [{ type: 'tool_use', id: 'toolu_fail', name: 'Bash', input: { command: 'npm run lint' } }] } },
      { type: 'user', uuid: 'u3', message: { content: [{ type: 'tool_result', tool_use_id: 'toolu_fail', content: 'Exit code 1', is_error: true }] } },
    ]);
    claude = sessionFeed('claude', id, { home });
    assert.equal(claude.find((b) => b.id === 'toolu_run')?.state, 'done');
    assert.match(claude.find((b) => b.id === 'toolu_run')?.title, /12 passed/);
    assert.equal(claude.find((b) => b.id === 'toolu_fail')?.state, 'failed');

    const codexFile = join(home, '.codex', 'sessions', '2026', '01', '01', `rollout-test-${id}.jsonl`);
    put(codexFile, [
      { type: 'response_item', payload: { type: 'message', role: 'user', content: [{ text: 'Check build' }] } },
      { type: 'response_item', payload: { type: 'function_call', name: 'exec_command', arguments: '{"cmd":"node --test"}', call_id: 'call_1' } },
    ]);
    let codex = sessionFeed('codex', id, { home });
    assert.equal(codex.at(-1).id, 'call_1');
    assert.equal(codex.at(-1).state, 'running');

    put(codexFile, [
      { type: 'response_item', payload: { type: 'message', role: 'user', content: [{ text: 'Check build' }] } },
      { type: 'response_item', payload: { type: 'function_call', name: 'exec_command', arguments: '{"cmd":"node --test"}', call_id: 'call_1' } },
      { type: 'response_item', payload: { type: 'function_call_output', call_id: 'call_1', output: JSON.stringify({ output: 'fail', metadata: { exit_code: 1 } }) } },
    ]);
    codex = sessionFeed('codex', id, { home });
    assert.equal(codex.find((b) => b.id === 'call_1')?.state, 'failed');

    const agyFile = join(home, '.gemini', 'antigravity-cli', 'brain', id, '.system_generated', 'logs', 'transcript.jsonl');
    put(agyFile, [
      { type: 'USER_INPUT', text: 'Edit file' },
      { type: 'PLANNER_RESPONSE', id: 'pr1', tool_calls: [{ name: 'edit_file', args: { Path: 'src/x.mjs' } }, { name: 'run_command', args: { CommandLine: 'npm test' } }] },
      { type: 'GENERIC', text: 'Applied 1 edit' },
    ]);
    const agy = sessionFeed('agy', id, { home });
    assert.equal(agy[1].state, 'done');
    assert.equal(agy[2].state, 'running');
  } finally { rmSync(home, { recursive: true, force: true }); }
});

test('review 1.1: caches by size and mtime (including sqlite -wal), caps to newest 200 bullets, and omits unused fields', () => {
  const home = mkdtempSync(join(tmpdir(), 'session-feed-perf-'));
  const workspace = join(home, 'proj');
  try {
    // 260 records -> capped to newest 200, cached reference returned when unchanged, lean keys only.
    const claudeFile = join(home, '.claude', 'projects', 'project', `${id}.jsonl`);
    const many = Array.from({ length: 260 }, (_, i) => ({
      type: 'assistant',
      uuid: `m-${i}`,
      timestamp: '2026-12-29T10:00:00Z',
      message: { content: [{ type: 'text', text: `Completed step ${i}` }] },
    }));
    put(claudeFile, many);

    const first = sessionFeed('claude', id, { home, workspace });
    const second = sessionFeed('claude', id, { home, workspace });
    assert.equal(first.length, 200, 'returns only newest 200 bullets');
    assert.equal(first[0].title, 'Completed step 60');
    assert.equal(first[199].title, 'Completed step 259');
    assert.equal(first, second, 'unchanged file returns cached bullets without re-parsing');
    for (const b of first) {
      assert.equal(b.at, '2026-12-29T10:00:00Z', 'the record time is sent for the summary to show');
      assert.equal('output' in b, false, 'unused duplicate output field is not sent');
      assert.deepEqual(Object.keys(b).sort(), ['anchor', 'at', 'detail', 'id', 'kind', 'state', 'title']);
    }

    appendFileSync(claudeFile, JSON.stringify({
      type: 'assistant',
      uuid: 'm-260',
      message: { content: [{ type: 'text', text: 'Completed step 260' }] },
    }) + '\n');
    const third = sessionFeed('claude', id, { home, workspace });
    assert.notEqual(third, first, 'appended file invalidates cache');
    assert.equal(third.at(-1).title, 'Completed step 260');

    // SQLite WAL mode invalidation: commits in WAL mode mutate session.sqlite-wal without changing session.sqlite.
    const grokDir = join(home, '.grok', 'agent-host', 'sessions', id);
    mkdirSync(grokDir, { recursive: true });
    const sqlitePath = join(grokDir, 'session.sqlite');
    const writer = new DatabaseSync(sqlitePath);
    writer.exec('PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL;');
    writer.exec('CREATE TABLE ItemTable (key TEXT PRIMARY KEY, value BLOB); CREATE TABLE cursorDiskKV (key TEXT PRIMARY KEY, value BLOB);');
    writer.prepare('INSERT INTO ItemTable VALUES (?, ?)').run('agentHost:sessionManifest', JSON.stringify({ sessionId: id }));
    writer.prepare('INSERT INTO cursorDiskKV VALUES (?, ?)').run('agentKv:blob:1', JSON.stringify({ role: 'user', content: 'First WAL prompt' }));

    const g1 = sessionFeed('grok', id, { home, workspace });
    const g1Cached = sessionFeed('grok', id, { home, workspace });
    assert.equal(g1, g1Cached, 'unchanged WAL hits cache');
    assert.equal(g1.length, 1);

    // Keep writer open so SQLite appends strictly to session.sqlite-wal without checkpointing session.sqlite.
    writer.prepare('INSERT INTO cursorDiskKV VALUES (?, ?)').run('agentKv:blob:2', JSON.stringify({
      role: 'assistant', id: 'a2', content: [{ type: 'text', text: 'WAL reply detected' }],
    }));
    const g2 = sessionFeed('grok', id, { home, workspace });
    writer.close();
    assert.equal(g2.length, 2, 'WAL file growth invalidates SQLite cache immediately');
    assert.equal(g2[1].title, 'WAL reply detected');
  } finally { rmSync(home, { recursive: true, force: true }); }
});

test('review 1.2: skips harness/meta records across agents and unwraps <hc> wrappers to message text only', () => {
  const home = mkdtempSync(join(tmpdir(), 'session-feed-harness-'));
  try {
    put(join(home, '.claude', 'projects', 'project', `${id}.jsonl`), [
      { type: 'user', uuid: 'm1', isMeta: true, message: { content: 'Caveat: local command caveats' } },
      { type: 'user', uuid: 'm2', message: { content: '<task-notification>\n<task-id>t1</task-id>\n<status>completed</status>\n</task-notification>' } },
      { type: 'user', uuid: 'm3', message: { content: '<system-reminder>Internal system instructions</system-reminder>' } },
      { type: 'user', uuid: 'm4', message: { content: '<command-name>/clear</command-name><command-message>clear</command-message><command-args></command-args>' } },
      { type: 'user', uuid: 'm5', message: { content: '<local-command-stdout></local-command-stdout>' } },
      { type: 'user', uuid: 'm6', message: { content: '<hc from="t6rx j-a-c-k-a-l-o-p-e-claude-code">Build summary-ui cleanly</hc>\n<system-reminder>extra</system-reminder>' } },
    ]);
    const claude = sessionFeed('claude', id, { home });
    assert.equal(claude.length, 1, 'all harness/meta wrappers skipped');
    assert.equal(claude[0].title, 'Task: Build summary-ui cleanly');
    assert.equal(claude[0].detail, 'Build summary-ui cleanly');

    const codexId = '22345678-1234-1234-1234-123456789abc';
    put(join(home, '.codex', 'sessions', '2026', '01', '01', `rollout-test-${codexId}.jsonl`), [
      { type: 'response_item', payload: { type: 'message', role: 'user', content: [{ text: '# AGENTS.md instructions for C:\\proj\n<INSTRUCTIONS>\nFollow rules\n</INSTRUCTIONS>' }] } },
      { type: 'response_item', payload: { type: 'message', role: 'user', content: [{ text: '<environment_context>\n<cwd>C:\\proj</cwd>\n</environment_context>' }] } },
      { type: 'response_item', payload: { type: 'message', role: 'user', content: [{ text: '<hc from="orchestrator">Verify the diff</hc>' }] } },
      { type: 'event_msg', payload: { type: 'task_complete', last_agent_message: 'Diff verified.' } },
    ]);
    const codex = sessionFeed('codex', codexId, { home });
    assert.deepEqual(codex.map((b) => b.title), ['Prompt: Verify the diff', 'Diff verified.']);

    const agyId = '32345678-1234-1234-1234-123456789abc';
    put(join(home, '.gemini', 'antigravity-cli', 'brain', agyId, '.system_generated', 'logs', 'transcript.jsonl'), [
      { type: 'USER_INPUT', text: '<USER_REQUEST>\n<hc from="t6rx">Inspect src/server.mjs</hc>\n</USER_REQUEST>\n<ADDITIONAL_METADATA>time</ADDITIONAL_METADATA>' },
      { type: 'USER_INPUT', text: 'The following is a <SYSTEM_MESSAGE> not actually sent by the user.\n<SYSTEM_MESSAGE>Task finished</SYSTEM_MESSAGE>' },
      { type: 'PLANNER_RESPONSE', text: 'Inspected server routes.' },
    ]);
    const agy = sessionFeed('agy', agyId, { home });
    assert.deepEqual(agy.map((b) => b.title), ['Prompt: Inspect src/server.mjs', 'Inspected server routes.']);
  } finally { rmSync(home, { recursive: true, force: true }); }
});

test('review 1.3: uses record descriptions, unwraps codex exec wrappers, and omits heredocs and inline script bodies', () => {
  const home = mkdtempSync(join(tmpdir(), 'session-feed-cmds-'));
  const workspace = 'C:\\Projects\\J.A.C.K.A.L.O.P.E';
  try {
    put(join(home, '.claude', 'projects', 'project', `${id}.jsonl`), [
      {
        type: 'assistant', uuid: 'a1', message: {
          content: [
            { type: 'tool_use', id: 'c1', name: 'Bash', input: { command: 'node --test test/foo.test.mjs', description: 'Run foo unit tests' } },
            { type: 'tool_use', id: 'c2', name: 'Bash', input: { command: "cat >> C:\\Projects\\J.A.C.K.A.L.O.P.E\\.agent\\tasks\\summary-ui.md <<'EOF'\n## Review\nline 2\nEOF" } },
            { type: 'tool_use', id: 'c3', name: 'Bash', input: { command: 'node -e "\nconst r=await Promise.allSettled([\n  fetch(u)\n]);\n"' } },
          ],
        },
      },
      {
        type: 'user', uuid: 'u1', message: {
          content: [
            { type: 'tool_result', tool_use_id: 'c1', content: 'ℹ pass 7\nℹ fail 0' },
            { type: 'tool_result', tool_use_id: 'c2', content: '' },
            { type: 'tool_result', tool_use_id: 'c3', content: 'ok' },
          ],
        },
      },
    ]);
    const claude = sessionFeed('claude', id, { home, workspace });
    assert.equal(claude[0].title, 'Run foo unit tests — 7 passed');
    assert.equal(claude[1].title, 'Ran cat >> .agent/tasks/summary-ui.md');
    assert.ok(!claude[1].title.includes('EOF') && !claude[1].detail.includes('line 2'), 'heredoc body omitted');
    assert.equal(claude[2].title, 'Ran node -e');
    assert.ok(!claude[2].title.includes('Promise.allSettled'), 'inline script body omitted');

    const codexId = '42345678-1234-1234-1234-123456789abc';
    put(join(home, '.codex', 'sessions', '2026', '01', '01', `rollout-test-${codexId}.jsonl`), [
      { type: 'response_item', payload: { type: 'function_call', call_id: 'x1', name: 'shell', arguments: JSON.stringify({ command: ['powershell.exe', '-NoProfile', '-Command', "Set-Location 'C:\\Projects\\J.A.C.K.A.L.O.P.E'; node --test test/summary-view.test.mjs"] }) } },
      { type: 'response_item', payload: { type: 'function_call_output', call_id: 'x1', output: '2 passed' } },
      { type: 'response_item', payload: { type: 'function_call', call_id: 'x2', name: 'exec_command', arguments: JSON.stringify({ cmd: '/bin/bash -lc "git status -sb"' }) } },
      { type: 'response_item', payload: { type: 'function_call_output', call_id: 'x2', output: '## feat/summary-view' } },
    ]);
    const codex = sessionFeed('codex', codexId, { home, workspace });
    assert.equal(codex[0].title, 'Ran node --test test/summary-view.test.mjs — 2 passed');
    assert.equal(codex[1].title, 'Ran git status -sb');

    const agyId = '52345678-1234-1234-1234-123456789abc';
    put(join(home, '.gemini', 'antigravity-cli', 'brain', agyId, '.system_generated', 'logs', 'transcript.jsonl'), [
      { type: 'PLANNER_RESPONSE', id: 'p1', tool_calls: [
        { name: 'run_command', args: { CommandLine: 'node src/check-baseline.mjs', toolSummary: 'Verify runtime baseline integrity' } },
        { name: 'run_command', args: { CommandLine: "@'\nconst r=await Promise.allSettled([]);\n'@ | node --input-type=module" } },
        { name: 'edit_file', args: '{"Path":"C:\\\\Projects\\\\J.A.C.K.A.L.O.P.E\\\\public\\\\pane-summary.mjs","Replacement":"very long truncated...' },
      ] },
      { type: 'GENERIC', text: 'PASS' },
      { type: 'GENERIC', text: 'ok' },
      { type: 'GENERIC', text: 'Applied 1 edit' },
    ]);
    const agy = sessionFeed('agy', agyId, { home, workspace });
    assert.equal(agy[0].title, 'Verify runtime baseline integrity');
    assert.equal(agy[1].title, 'Ran node --input-type=module');
    assert.equal(agy[2].title, 'Edited public/pane-summary.mjs');
  } finally { rmSync(home, { recursive: true, force: true }); }
});

test('review 1.4 & 1.5: decodes Agy quoted/escaped paths, relativizes to project folder, and drops noise bullets', () => {
  const home = mkdtempSync(join(tmpdir(), 'session-feed-paths-noise-'));
  const workspace = 'C:\\Projects\\J.A.C.K.A.L.O.P.E';
  try {
    put(join(home, '.gemini', 'antigravity-cli', 'brain', id, '.system_generated', 'logs', 'transcript.jsonl'), [
      {
        type: 'PLANNER_RESPONSE',
        id: 'p1',
        tool_calls: [
          { name: 'update_steps', args: { steps: [{ title: 'Step 1', status: 'in_progress' }] } },
          { name: 'read_file', args: JSON.stringify({ Path: '"C:\\\\Projects\\\\J.A.C.K.A.L.O.P.E\\\\public\\\\pane-terminal.mjs"' }) },
          { name: 'manage_task', args: { Action: 'status', TaskId: 't-1' } },
          { name: 'schedule', args: { DurationSeconds: 10, Prompt: 'wakeup' } },
          { name: 'edit_file', args: { Path: 'C:\\\\Projects\\\\J.A.C.K.A.L.O.P.E\\\\src\\\\session-feed.mjs' } },
          { name: 'run_command', args: { CommandLine: 'Start-Sleep -Seconds 5', toolSummary: 'Wait' } },
        ],
      },
      { type: 'GENERIC', text: 'OK' },
      { type: 'GENERIC', text: 'Showing lines 1-80' },
      { type: 'GENERIC', text: 'Task RUNNING' },
      { type: 'GENERIC', text: 'Scheduled' },
      { type: 'GENERIC', text: 'Applied 1 edit' },
      { type: 'GENERIC', text: '' },
    ]);
    const agy = sessionFeed('agy', id, { home, workspace });
    assert.deepEqual(agy.map((b) => b.title), [
      'Read public/pane-terminal.mjs',
      'Edited src/session-feed.mjs',
    ], 'noise steps dropped and Agy escaped project paths decoded & relativized');
    assert.ok(agy.every((b) => b.state === 'done'), 'positional GENERIC outputs stay aligned when noise calls are skipped');

    // Claude & Codex noise tools (TodoWrite, TaskUpdate, TaskOutput, hc wait, write_stdin empty polling)
    const codexId = '62345678-1234-1234-1234-123456789abc';
    put(join(home, '.codex', 'sessions', '2026', '01', '01', `rollout-test-${codexId}.jsonl`), [
      { type: 'response_item', payload: { type: 'function_call', call_id: 'n1', name: 'update_plan', arguments: '{"plan":[]}' } },
      { type: 'response_item', payload: { type: 'function_call_output', call_id: 'n1', output: 'ok' } },
      { type: 'response_item', payload: { type: 'function_call', call_id: 'n2', name: 'write_stdin', arguments: '{"session_id":1,"chars":""}' } },
      { type: 'response_item', payload: { type: 'function_call_output', call_id: 'n2', output: 'still running...' } },
      { type: 'response_item', payload: { type: 'function_call', call_id: 'n3', name: 'exec_command', arguments: '{"cmd":"hc wait builder"}' } },
      { type: 'response_item', payload: { type: 'function_call_output', call_id: 'n3', output: '{"reason":"idle"}' } },
      { type: 'response_item', payload: { type: 'function_call', call_id: 'r1', name: 'apply_patch', arguments: `*** Update File: ${workspace}\\public\\style.css` } },
      { type: 'response_item', payload: { type: 'function_call_output', call_id: 'r1', output: 'Success' } },
    ]);
    const codex = sessionFeed('codex', codexId, { home, workspace });
    assert.deepEqual(codex.map((b) => b.title), ['Edited public/style.css']);
  } finally { rmSync(home, { recursive: true, force: true }); }
});

test('terminal action resolves its own conversation and reports unavailable records', async () => {
  const session = { agent: 'muse-code' };
  const actions = createTerminalActions({ stateDirectory: '.', sessions: new Map([['term', session]]), item: (map, key) => map.get(key), resolveSessionConversation: () => null });
  const result = await actions['tool.sessionFeed']({ id: 'term' });
  assert.deepEqual(result.bullets, []);
  assert.match(result.reason, /No session record/);
});

test('Antigravity conversation attaches only when workspace and live process both match', async () => {
  const home = mkdtempSync(join(tmpdir(), 'agy-feed-'));
  const workspace = join(home, 'proj');
  mkdirSync(join(home, '.gemini', 'antigravity-cli'), { recursive: true });
  const db = new DatabaseSync(join(home, '.gemini', 'antigravity-cli', 'conversation_summaries.db'));
  db.exec('CREATE TABLE conversation_summaries (conversation_id TEXT PRIMARY KEY, workspace_uris TEXT);');
  db.prepare('INSERT INTO conversation_summaries VALUES (?, ?)').run(id, JSON.stringify([pathToFileURL(workspace).href]));
  const other = '22345678-1234-1234-1234-123456789abc';
  db.prepare('INSERT INTO conversation_summaries VALUES (?, ?)').run(other, JSON.stringify([pathToFileURL(join(home, 'elsewhere')).href]));
  db.close();
  try {
    assert.equal(await resolveAgyConversation({ projectRoot: workspace, shellPid: 4242, home, verifyLiveProcess: () => false }), null);
    assert.equal(await resolveAgyConversation({
      projectRoot: workspace, shellPid: 4242, home,
      verifyLiveProcess: ({ conversationId }) => conversationId === id,
    }), id);
    assert.equal(await resolveAgyConversation({
      projectRoot: workspace, shellPid: 4242, home,
      verifyLiveProcess: () => true,
    }), id);
    const extra = '32345678-1234-1234-1234-123456789abc';
    const again = new DatabaseSync(join(home, '.gemini', 'antigravity-cli', 'conversation_summaries.db'));
    again.prepare('INSERT INTO conversation_summaries VALUES (?, ?)').run(extra, JSON.stringify([pathToFileURL(workspace).href]));
    again.close();
    assert.equal(await resolveAgyConversation({
      projectRoot: workspace, shellPid: 4242, home,
      verifyLiveProcess: () => true,
    }), null);
  } finally { rmSync(home, { recursive: true, force: true }); }
});

test('review 2.2: Codex exec wrappers show inner cmds, apply_patch files, or Ran a script', () => {
  const home = mkdtempSync(join(tmpdir(), 'session-feed-codex-exec-'));
  const workspace = 'C:\\Projects\\J.A.C.K.A.L.O.P.E';
  const conv = '72345678-1234-1234-1234-123456789abc';
  try {
    put(join(home, '.codex', 'sessions', '2026', '01', '01', `rollout-test-${conv}.jsonl`), [
      {
        type: 'response_item', payload: {
          type: 'custom_tool_call', call_id: 'e1', name: 'exec',
          input: 'const r=await Promise.allSettled([\n  tools.exec_command({cmd:"node --test test/session-feed.test.mjs",workdir:"C:\\\\Projects\\\\J.A.C.K.A.L.O.P.E"}),\n  tools.exec_command({cmd:"git status -sb"})\n]); for (const x of r) text(x.status === "fulfilled" ? x.value.output : String(x.reason));\n',
        },
      },
      { type: 'response_item', payload: { type: 'custom_tool_call_output', call_id: 'e1', output: 'ok' } },
      {
        type: 'response_item', payload: {
          type: 'custom_tool_call', call_id: 'e2', name: 'exec',
          input: 'const patch = "*** Begin Patch\\n*** Update File: C:\\\\Projects\\\\J.A.C.K.A.L.O.P.E\\\\src\\\\session-feed.mjs\\n@@\\n";\ntools.apply_patch({patch});\n',
        },
      },
      { type: 'response_item', payload: { type: 'custom_tool_call_output', call_id: 'e2', output: 'Success' } },
      {
        type: 'response_item', payload: {
          type: 'custom_tool_call', call_id: 'e3', name: 'exec',
          input: 'const r=await Promise.allSettled([\n  mystery_fn({code:"const patch=..."})\n]);\n',
        },
      },
      { type: 'response_item', payload: { type: 'custom_tool_call_output', call_id: 'e3', output: 'done' } },
    ]);
    const bullets = sessionFeed('codex', conv, { home, workspace });
    assert.equal(bullets[0].title, 'Ran node --test test/session-feed.test.mjs +1 more');
    assert.ok(!bullets[0].title.includes('Promise.allSettled') && !bullets[0].title.includes('const r'), 'wrapper JS omitted');
    assert.equal(bullets[1].kind, 'edit');
    assert.equal(bullets[1].title, 'Edited src/session-feed.mjs');
    assert.equal(bullets[2].title, 'Ran a script');
  } finally { rmSync(home, { recursive: true, force: true }); }
});
