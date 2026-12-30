import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createWorkbench } from '../src/workbench.mjs';
import { buildContextStatusCommand, contextLaunchArgs, inspectGrokStatusLine, parseContextPayload, readCodexContext, setGrokStatusLine, writeContextSnapshot } from '../src/context-usage.mjs';
import { contextLabel, contextLevel, DEFAULT_THRESHOLDS } from '../public/context-meter.mjs';
import { removeTemp, removeTempSync } from './remove-temp.mjs';

test('context: each agent payload is read from its own numbers, and no number means not reported', () => {
  const claude = { context_window: { total_input_tokens: 126_000, context_window_size: 200_000, used_percentage: 63 } };
  assert.deepEqual(parseContextPayload(claude), { tokens: 126_000, windowSize: 200_000, percent: 63 });
  const grok = { context_window: { context_tokens: 5000, session_input_tokens: 900_000, context_window_size: 500_000, used_percentage: 1 } };
  assert.equal(parseContextPayload(grok).tokens, 5000);
  assert.equal(parseContextPayload({ context_window: { total_input_tokens: 0, used_percentage: null } }), null);
  assert.equal(parseContextPayload({}), null);
  assert.equal(contextLabel({ tokens: 126_000, percent: 63 }), 'ctx 63% · 126k');
  assert.equal(contextLabel(null), 'ctx not reported');
});

test('context: warning levels trip on percent or tokens, whichever comes first', () => {
  assert.equal(contextLevel({ percent: 10, tokens: 1000 }, DEFAULT_THRESHOLDS), '');
  assert.equal(contextLevel({ percent: 60, tokens: 1000 }, DEFAULT_THRESHOLDS), 'amber');
  assert.equal(contextLevel({ percent: 21, tokens: 200_000 }, DEFAULT_THRESHOLDS), 'amber');
  assert.equal(contextLevel({ percent: 80, tokens: 1000 }, DEFAULT_THRESHOLDS), 'red');
  assert.equal(contextLevel({ percent: 40, tokens: 400_000 }, DEFAULT_THRESHOLDS), 'red');
});

test('context: Codex numbers come from the last token count in its own session log', async (t) => {
  const home = await mkdtemp(join(tmpdir(), 'jk-ctx-codex-'));
  t.after(() => removeTemp(home));
  const id = '11111111-2222-3333-4444-555555555555';
  const day = join(home, 'sessions', '2026', '12', '28');
  await mkdir(day, { recursive: true });
  const line = (tokens) => JSON.stringify({ type: 'event_msg', payload: { type: 'token_count', info: { last_token_usage: { input_tokens: tokens }, model_context_window: 475_000 } } });
  await writeFile(join(day, `rollout-2026-12-28T00-00-00-${id}.jsonl`), `${line(100)}\n${line(42_771)}\n`);
  assert.equal(readCodexContext(id, { env: { CODEX_HOME: home } }).tokens, 42_771);
  assert.equal(readCodexContext('99999999-2222-3333-4444-555555555555', { env: { CODEX_HOME: home } }), null);
});

test('context: Codex /new resets the pane and captures only its new conversation', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'jk-ctx-new-'));
  const root = join(dir, 'project');
  const day = join(dir, '.codex', 'sessions', '2026', '12', '28');
  const oldHome = process.env.CODEX_HOME;
  process.env.CODEX_HOME = join(dir, '.codex');
  t.after(async () => {
    if (oldHome === undefined) delete process.env.CODEX_HOME; else process.env.CODEX_HOME = oldHome;
    await removeTemp(dir);
  });
  await mkdir(root, { recursive: true });
  await mkdir(day, { recursive: true });
  const oldId = '11111111-2222-3333-4444-555555555555';
  const otherId = '22222222-2222-3333-4444-555555555555';
  const newId = '33333333-2222-3333-4444-555555555555';
  const rollout = async (id, tokens) => writeFile(join(day, `rollout-2026-12-28T00-00-00-${id}.jsonl`), [
    JSON.stringify({ type: 'session_meta', payload: { id, cwd: root, timestamp: new Date().toISOString() } }),
    JSON.stringify({ type: 'event_msg', payload: { type: 'token_count', info: { last_token_usage: { input_tokens: tokens }, model_context_window: 1000 } } }),
  ].join('\n') + '\n');
  await rollout(oldId, 500);
  await rollout(otherId, 800);
  const startTerminal = async ({ log }) => ({ transport: 'herdr', format: 'ansi', active: true, log, shellPid: 123, input() {}, resize() {}, async stop() {} });
  const workbench = createWorkbench({ root, stateDirectory: join(dir, 'state'), homeDir: dir, startTerminal, verifySessionProcess: ({ conversationId }) => conversationId === newId, codexSearchIntervalMs: 0 });
  const { id } = await workbench.handle('tool.terminalStart', { agent: 'codex', resumeConversation: true, conversationId: oldId });
  const read = () => workbench.handle('tool.terminalRead', { id, offset: 0 });
  assert.equal((await read()).context.value.tokens, 500);
  await workbench.handle('tool.terminalInput', { id, text: '/ne' });
  await workbench.handle('tool.terminalInput', { id, text: 'w' });
  await workbench.handle('tool.terminalKeys', { id, keys: ['enter'] });
  assert.deepEqual((await read()).context.value, { reset: true });
  await rollout(newId, 120);
  const captured = await read();
  assert.equal(captured.conversation.id, newId);
  assert.equal(captured.context.value.tokens, 120);
  await workbench.handle('tool.terminalInput', { id, text: '/new', submit: true });
  assert.deepEqual((await read()).context.value, { reset: true });
  await workbench.handle('tool.terminalStop', { id });
});

test('context: a status line of the person\'s own is never replaced', async (t) => {
  const home = await mkdtemp(join(tmpdir(), 'jk-ctx-home-'));
  t.after(() => removeTemp(home));
  const env = { USERPROFILE: home };
  const options = { directory: join(home, 'ctx'), projectRoot: join(home, 'project'), env };
  const [flag, file] = contextLaunchArgs('claude', options);
  assert.equal(flag, '--settings');
  assert.match(JSON.parse(await readFile(file, 'utf8')).statusLine.command, /context-status$/);
  assert.deepEqual(contextLaunchArgs('grok', options), []);
  await mkdir(join(home, '.claude'), { recursive: true });
  await writeFile(join(home, '.claude', 'settings.json'), JSON.stringify({ statusLine: { type: 'command', command: 'my-own-line' } }));
  assert.equal(contextLaunchArgs('claude', options), null);
  assert.doesNotMatch(buildContextStatusCommand({ nodePath: 'C:\\Program Files\\nodejs\\node.exe' }), /^"/);

  await mkdir(join(home, '.grok'), { recursive: true });
  const config = join(home, '.grok', 'config.toml');
  await writeFile(config, '[ui]\ntheme = "dark"\n');
  assert.equal(setGrokStatusLine(true, { env }).state, 'ours');
  assert.equal(inspectGrokStatusLine({ env }), 'ours');
  setGrokStatusLine(false, { env });
  assert.equal(await readFile(config, 'utf8'), '[ui]\ntheme = "dark"\n');
  await writeFile(config, '[ui.status_line]\ntype = "builtin"\n');
  assert.equal(setGrokStatusLine(true, { env }).ok, false);
});

test('context: a launched agent is told where to report, and its pane then reads the number', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'jk-ctx-wb-'));
  const root = join(dir, 'project');
  const stateDirectory = join(dir, 'state');
  await mkdir(root, { recursive: true });
  await mkdir(stateDirectory, { recursive: true });
  const inputs = [];
  const startTerminal = async ({ log, terminalName }) => ({
    transport: 'herdr', format: 'ansi', active: true, log, name: terminalName,
    input: (text) => inputs.push(text), resize() {}, async stop() {},
  });
  const workbench = createWorkbench({ root, stateDirectory, homeDir: dir, startTerminal, roleDelivery: { delayMs: 5, maxWaitMs: 15, pollMs: 5 } });
  t.after(async () => { await removeTemp(dir); });

  const { id } = await workbench.handle('tool.terminalStart', { agent: 'agy' });
  const line = inputs[0];
  const file = /JACKALOPE_CONTEXT_FILE='([^']+)'/.exec(line)?.[1];
  assert.ok(file, `launch line names the report file: ${line}`);
  assert.match(line, /--settings/);
  assert.equal((await workbench.handle('tool.terminalRead', { id, offset: 0 })).context.value, null);

  const cli = fileURLToPath(new URL('../bin/jackalope.mjs', import.meta.url));
  const run = spawnSync(process.execPath, [cli, 'context-status'], {
    input: JSON.stringify({ context_window: { total_input_tokens: 9000, context_window_size: 10_000, used_percentage: 90 } }),
    env: { ...process.env, JACKALOPE_CONTEXT_FILE: file }, encoding: 'utf8',
  });
  assert.equal(run.stdout.trim(), 'ctx 90%');
  await new Promise((resolve) => setTimeout(resolve, 2100));
  assert.equal((await workbench.handle('tool.terminalRead', { id, offset: 0 })).context.value.percent, 90);
  await workbench.handle('tool.terminalStop', { id });
});

test('a cleared or compacted window drops the old figure', async () => {
  const { mkdtempSync, rmSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const { writeContextSnapshot, readContextSnapshot } = await import('../src/context-usage.mjs');
  const { contextLabel } = await import('../public/context-meter.mjs');
  const directory = mkdtempSync(join(tmpdir(), 'jk-ctx-reset-'));
  const file = join(directory, 'one.json');
  const full = { context_window: { total_input_tokens: 1000, context_window_size: 2000, used_percentage: 50, current_usage: { input_tokens: 1000 } } };
  try {
    writeContextSnapshot(file, { context_window: { current_usage: null } });
    assert.equal(readContextSnapshot(file), null, 'nothing is claimed before the first reply');
    for (const empty of [{ current_usage: null, used_percentage: 50, total_input_tokens: 1000 }, { current_usage: { input_tokens: 0 } }, { total_input_tokens: 0, used_percentage: null }]) {
      writeContextSnapshot(file, full);
      writeContextSnapshot(file, { context_window: empty });
      assert.equal(contextLabel(readContextSnapshot(file)), 'ctx reset', JSON.stringify(empty));
    }
    writeContextSnapshot(file, full);
    assert.equal(contextLabel(readContextSnapshot(file)), 'ctx 50% · 1k');
  } finally { removeTempSync(directory); }
});

test('context: Grok /new drops the old figure without waiting for a status line run', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'jk-ctx-grok-'));
  const root = join(dir, 'project');
  const oldHome = process.env.GROK_HOME;
  process.env.GROK_HOME = join(dir, '.grok');
  t.after(async () => {
    if (oldHome === undefined) delete process.env.GROK_HOME; else process.env.GROK_HOME = oldHome;
    await removeTemp(dir);
  });
  await mkdir(root, { recursive: true });
  assert.equal(setGrokStatusLine(true).state, 'ours');
  const inputs = [];
  const startTerminal = async ({ log }) => ({ transport: 'herdr', format: 'ansi', active: true, log, input: (text) => inputs.push(text), resize() {}, async stop() {} });
  const workbench = createWorkbench({ root, stateDirectory: join(dir, 'state'), homeDir: dir, startTerminal, roleDelivery: { delayMs: 5, maxWaitMs: 15, pollMs: 5 } });
  const { id } = await workbench.handle('tool.terminalStart', { agent: 'grok' });
  const file = /JACKALOPE_CONTEXT_FILE='([^']+)'/.exec(inputs[0])?.[1];
  assert.ok(file, `launch line names the report file: ${inputs[0]}`);
  writeContextSnapshot(file, { context_window: { context_tokens: 182_000, context_window_size: 256_000 } });
  await workbench.handle('tool.terminalInput', { id, text: '/new' });
  await workbench.handle('tool.terminalKeys', { id, keys: ['enter'] });
  assert.deepEqual((await workbench.handle('tool.terminalRead', { id, offset: 0 })).context.value, { reset: true });
  await workbench.handle('tool.terminalStop', { id });
});
