import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  createProviderDecoder, decodeCodexQuota, decodeGeminiQuota, providerInvocation,
  readProviderQuota, runProvider,
} from '../src/providers.mjs';

const checkTime = new Date('2026-11-29T22:00:00Z');
const future = new Date('2026-12-05T00:00:00Z');
const threadId = '0165a3ad-679f-40aa-9fb7-9a365f3480e2';

test('Codex uses a structured read-only subprocess with resume and a private stdin prompt', () => {
  const prompt = 'Use stdin rather than embedding this in a process command line.';
  const invocation = providerInvocation({ providerId: 'codex', prompt, model: 'gpt-6.2-sol',
    effort: 'medium', sessionId: threadId });
  assert.equal(invocation.input, prompt);
  assert.ok(!invocation.args.includes(prompt));
  assert.deepEqual(invocation.args.slice(-3), ['resume', threadId, '-']);
  assert.equal(invocation.args[invocation.args.indexOf('--sandbox') + 1], 'read-only');
  assert.ok(invocation.args.includes('model_reasoning_effort="medium"'));
  assert.ok(!invocation.args.some((item) => item.startsWith('--dangerously')));
});

test('Antigravity denies shell, external browser actions and MCP and scopes any authorized edits', () => {
  const prompt = 'Inspect this plan without making edits.';
  const request = { providerId: 'gemini', prompt, model: 'gemini-4-neon-high', effort: 'high', sessionId: threadId };
  const invocation = providerInvocation(request);
  const settings = JSON.parse(invocation.args[invocation.args.indexOf('--settings') + 1]);
  assert.deepEqual(JSON.parse(invocation.input), { event: 'user', message: { content: prompt } });
  assert.ok(invocation.args.includes('--sandbox'));
  assert.ok(!invocation.args.includes('--effort'));
  assert.ok(!invocation.args.includes('--dangerously-skip-permissions'));
  assert.equal(settings.allowNonWorkspaceAccess, false);
  assert.deepEqual(settings.permissions.deny, ['command(*)', 'mcp(*)', 'execute_url(*)', 'write_file(*)']);

  const workspace = providerInvocation({ ...request, access: 'workspace-write' });
  assert.equal(workspace.args[workspace.args.indexOf('--mode') + 1], 'accept-edits');
  const workspaceSettings = JSON.parse(workspace.args[workspace.args.indexOf('--settings') + 1]);
  assert.ok(workspaceSettings.permissions.deny.includes('write_file(.jackalope)'));
  assert.ok(!workspaceSettings.permissions.deny.includes('write_file(*)'));
});

test('Codex streams only normalized events and requires a completed turn', () => {
  const events = [];
  const decoder = createProviderDecoder('codex', (event) => events.push(event));
  const read = (data) => decoder.accept(JSON.stringify(data));
  read({ type: 'thread.started', thread_id: threadId });
  read({ type: 'item.completed', item: { type: 'command_execution', status: 'completed', command: 'private data' } });
  read({ type: 'item.completed', item: { type: 'reasoning', text: 'private reasoning' } });
  read({ type: 'item.completed', item: { type: 'agent_message', text: 'Checked.' } });
  assert.equal(decoder.finish(0).ok, false);
  read({ type: 'turn.completed', usage: { input_tokens: 300, output_tokens: 9, cached_input_tokens: 0 } });
  assert.deepEqual(decoder.finish(0), {
    text: 'Checked.', sessionId: threadId, usage: { input_tokens: 300, cached_input_tokens: 0, output_tokens: 9 },
    quotaLimited: false, needsInput: false, ok: true, exitCode: 0, error: null,
  });
  assert.deepEqual(events, [
    { type: 'session', sessionId: threadId },
    { type: 'tool', tool: 'command_execution', state: 'completed' },
    { type: 'message', text: 'Checked.' },
  ]);
});

test('Antigravity distinguishes its completion state, provider quota, and user input', () => {
  let result = createProviderDecoder('gemini');
  result.accept(JSON.stringify({ event: 'step_update', conversation_id: threadId,
    step_update: { step_type: 'agent_response', text_delta: 'streaming' } }));
  result.accept(JSON.stringify({ event: 'result', result: { status: 'SUCCESS', response: 'Answer',
    usage: { input_tokens: 100, output_tokens: 2, total_tokens: 102 } } }));
  assert.equal(result.finish(0).text, 'Answer');
  assert.equal(result.finish(0).ok, true);
  assert.equal(result.finish(0).sessionId, threadId);
  assert.equal(result.finish(0).usage.total_tokens, 102);

  result = createProviderDecoder('gemini');
  result.accept(JSON.stringify({ event: 'result', result: { status: 'WAITING' } }));
  assert.equal(result.finish(0).needsInput, true);
  assert.equal(result.finish(0).ok, false);
  assert.equal(createProviderDecoder('gemini').finish(1, 'Error: RESOURCE_EXHAUSTED').quotaLimited, true);
  assert.equal(createProviderDecoder('gemini').finish(1, 'Please sign in').needsInput, true);
});

test('quota retains native provider windows and avoids substituting turn token counts', () => {
  const codex = decodeCodexQuota('codex', { rateLimits: {
    limitId: 'codex',
    primary: { usedPercent: 28, windowDurationMins: 300, resetsAt: +future / 1000 },
    secondary: { usedPercent: 96, windowDurationMins: 10080, resetsAt: +future / 1000 },
  } }, { dailyUsageBuckets: [{ startDate: '2026-11-29', tokens: 1200 }] }, checkTime);
  assert.equal(codex.remainingPercent, 4);
  assert.equal(codex.windows.length, 2);
  assert.deepEqual(codex.dailyBuckets, [{ date: '2026-11-29', tokens: 1200 }]);

  const payload = { status: 'SUCCESS', command: { name: 'usage', data: { groups: [
    { name: 'Gemini Models', buckets: [
      { id: 'gemini-5h', window: '5h', remaining_fraction: 0.52, reset_time: future.toISOString() },
      { id: 'gemini-weekly', window: 'weekly', remaining_fraction: 0.04, reset_time: future.toISOString() },
    ] },
    { name: 'Third-party Models', buckets: [
      { id: '3p-weekly', window: 'weekly', remaining_fraction: 0.30, reset_time: future.toISOString() },
    ] },
  ] } } };
  assert.equal(decodeGeminiQuota('gemini', payload, checkTime).remainingPercent, 4);
  assert.equal(decodeGeminiQuota('gemini', payload, checkTime, 'claude-opus-5-5-medium').remainingPercent, 30);
  assert.equal(decodeGeminiQuota('gemini', payload, future).status, 'unknown');
  assert.equal(decodeGeminiQuota('gemini', { usage: { total_tokens: 800 } }, checkTime).remainingPercent, null);
});

test('manual providers stay as handoffs and cannot fall through to an execution CLI', async () => {
  const manual = await readProviderQuota('grok', { launcher: async () => ({ code: 1, stdout: '' }) });
  assert.equal(manual.status, 'unknown');
  assert.equal(manual.remainingPercent, null);
  assert.match((await runProvider({ providerId: 'claude', prompt: 'Review', cwd: process.cwd() })).error, /manual browser/i);
  assert.throws(() => providerInvocation({ providerId: 'codex', prompt: 'Review', access: 'all' }), /access scope/i);
  assert.throws(() => providerInvocation({ providerId: 'gemini', prompt: 'Review', model: '--add-dir' }), /model/i);
  const canceled = await runProvider({ providerId: 'gemini', signal: AbortSignal.abort() });
  assert.equal(canceled.ok, false);
  assert.match(canceled.error, /canceled/i);
});
