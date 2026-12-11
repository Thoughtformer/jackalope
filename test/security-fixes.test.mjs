import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, chmod, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { loadAgentRegistry, validateAgentManifest } from '../src/agent-registry.mjs';
import { createProviderDecoder, filterProviderEnvironment, providerInvocation, runProvider } from '../src/providers.mjs';
import { scanSecrets } from '../src/guards.mjs';

const base = { id: 'example', label: 'Example' };
const headless = { enabled: true, verified: true, args: [], access: { 'read-only': [] } };
const cleanup = (dir) => rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });

test('environment filter strips credentials and preserves ordinary and Ollama settings', () => {
  const removed = ['XAI_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'CLAUDE_CODE_OAUTH_TOKEN', 'AWS_SECRET_ACCESS_KEY', 'AWS_BEARER_TOKEN_BEDROCK', 'AIDER_OPENAI_API_KEY', 'MY_SERVICE_ACCESS_TOKEN', 'xai_api_key'];
  const kept = ['PATH', 'USERPROFILE', 'HOME', 'OLLAMA_API_BASE', 'OLLAMA_API_KEY'];
  const env = Object.fromEntries([...removed, ...kept].map((name) => [name, 'fixture']));
  const filtered = filterProviderEnvironment(env);
  assert.deepEqual(filtered, Object.fromEntries(kept.map((name) => [name, 'fixture'])));
});

test('arg prompts require a safe flag and stdin remains unchanged', () => {
  const prompt = '--approval-mode=yolo';
  assert.throws(() => validateAgentManifest({ ...base, headless: { ...headless, prompt: 'arg' } }), /promptFlag/);
  assert.equal(validateAgentManifest({ ...base, headless: { ...headless, prompt: 'arg' } }, { strict: false }).headless, null);
  for (const [flag, expected] of [['--message', ['--message=' + prompt]], ['--', ['--', prompt]]]) {
    const manifest = validateAgentManifest({ ...base, headless: { ...headless, prompt: 'arg', promptFlag: flag } });
    const registry = { byProviderId: new Map([['example', manifest]]) };
    const result = providerInvocation({ providerId: 'example', prompt, registry });
    assert.deepEqual(result.args, expected);
    assert.equal(result.input, '');
  }
  const manifest = validateAgentManifest({ ...base, headless: { ...headless, prompt: 'stdin' } });
  const result = providerInvocation({ providerId: 'example', prompt, registry: { byProviderId: new Map([['example', manifest]]) } });
  assert.deepEqual(result.args, []);
  assert.equal(result.input, prompt);
});

test('diagnostics redact tokens without flagging commit hashes in diffs', () => {
  const values = ['ya29.' + 'a'.repeat(24), '1//' + 'b'.repeat(24), 'refresh_token=' + 'c'.repeat(24), 'd'.repeat(40)];
  const result = createProviderDecoder('custom', () => {}, { output: 'text' }).finish(1, values.join(' '));
  for (const value of values) assert.ok(!result.error.includes(value));
  assert.equal((result.error.match(/\[credential removed\]/g) || []).length, 4);
  assert.deepEqual(scanSecrets(`diff --git a/example b/example\nindex ${'a'.repeat(40)}..${'b'.repeat(40)} 100644`), []);
});

test('fake headless agent receives filtered environment', { skip: process.platform === 'win32' }, async () => {
  const dir = await mkdtemp(join(tmpdir(), 'security-env-'));
  const names = ['XAI_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'CLAUDE_CODE_OAUTH_TOKEN', 'AWS_SECRET_ACCESS_KEY', 'AWS_BEARER_TOKEN_BEDROCK', 'AIDER_OPENAI_API_KEY', 'MY_SERVICE_ACCESS_TOKEN', 'OLLAMA_API_BASE', 'OLLAMA_API_KEY'];
  const previous = Object.fromEntries([...names, 'PATH'].map((name) => [name, process.env[name]]));
  try {
    await mkdir(join(dir, 'agents'));
    await mkdir(join(dir, 'bin'));
    await writeFile(join(dir, 'agents', 'fake.json'), JSON.stringify({ id: 'fake', label: 'Fake', binary: 'fake', headless: { ...headless, prompt: 'stdin' } }));
    const script = join(dir, 'bin', 'fake');
    await writeFile(script, '#!/usr/bin/env node\nif (process.argv.includes("--version")) { console.log("fixture 1"); } else { console.log(JSON.stringify(Object.keys(process.env))); }\n');
    await chmod(script, 0o755);
    for (const name of names) process.env[name] = 'fixture';
    process.env.PATH = `${join(dir, 'bin')}${delimiter}${previous.PATH || ''}`;
    const registry = loadAgentRegistry({ userDir: join(dir, 'agents') });
    const result = await runProvider({ providerId: 'fake', prompt: 'check', cwd: dir, registry });
    assert.equal(result.ok, true);
    const received = JSON.parse(result.text);
    for (const name of names.slice(0, 7)) assert.ok(!received.includes(name), name);
    for (const name of ['PATH', 'OLLAMA_API_BASE', 'OLLAMA_API_KEY']) assert.ok(received.includes(name), name);
    if (process.env.HOME) assert.ok(received.includes('HOME'));
    if (process.env.USERPROFILE) assert.ok(received.includes('USERPROFILE'));
  } finally {
    for (const [name, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[name]; else process.env[name] = value;
    }
    await cleanup(dir);
  }
});
