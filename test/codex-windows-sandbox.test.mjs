import assert from 'node:assert/strict';
import { test } from 'node:test';
import { loadAgentRegistry } from '../src/agent-registry.mjs';
import { providerInvocation } from '../src/providers.mjs';

const override = 'JACKALOPE_CODEX_WINDOWS_SANDBOX';
const registry = loadAgentRegistry();
const request = { providerId: 'codex', prompt: 'Fix the test', registry };
const prefix = [
  'exec', '--ignore-user-config', '--disable', 'plugins', '--disable', 'hooks', '--disable',
  'apps', '-c', 'model_provider="openai"',
];
const tail = ['--sandbox', 'workspace-write', '--skip-git-repo-check', '--json', '-'];

function restoreOverride(t) {
  const original = process.env[override];
  t.after(() => {
    if (original === undefined) delete process.env[override];
    else process.env[override] = original;
  });
}

test('Codex defaults to the unelevated Windows mode and preserves the access argument', (t) => {
  restoreOverride(t);
  delete process.env[override];
  const windowsMode = ['-c', 'windows.sandbox="unelevated"'];
  const invocation = providerInvocation({ ...request, platform: 'win32', access: 'workspace-write' });
  assert.deepEqual(invocation, { args: [...prefix, ...windowsMode, ...tail], input: request.prompt });

  const readOnly = providerInvocation({ ...request, platform: 'win32', model: 'gpt-6.2-sol', effort: 'high', sessionId: 'existing' });
  assert.deepEqual(readOnly.args, [
    ...prefix, ...windowsMode, '--sandbox', 'read-only', '--skip-git-repo-check', '--json',
    '--model', 'gpt-6.2-sol', '-c', 'model_reasoning_effort="high"', 'resume', 'existing', '-',
  ]);
});

test('Codex honors the three valid Windows overrides and ignores invalid values', (t) => {
  restoreOverride(t);
  for (const [value, pair] of [
    ['elevated', ['-c', 'windows.sandbox="elevated"']],
    ['unelevated', ['-c', 'windows.sandbox="unelevated"']],
    ['none', []],
    ['invalid', ['-c', 'windows.sandbox="unelevated"']],
  ]) {
    process.env[override] = value;
    const { args } = providerInvocation({ ...request, platform: 'win32', access: 'workspace-write' });
    assert.deepEqual(args, [...prefix, ...pair, ...tail], value);
  }
});

test('A Windows override leaves non-Windows Codex and other provider invocations unchanged', (t) => {
  restoreOverride(t);
  process.env[override] = 'elevated';
  for (const platform of ['linux', 'darwin']) {
    const { args } = providerInvocation({ ...request, platform, access: 'workspace-write' });
    assert.deepEqual(args, [...prefix, ...tail]);
  }

  const onboarded = {
    headless: { enabled: true, status: 'active', args: ['--headless'], access: { 'read-only': [] }, prompt: 'stdin' },
  };
  const genericRequest = { providerId: 'onboarded-agent', prompt: 'Check the fixture', registry: { byProviderId: new Map([['onboarded-agent', onboarded]]) } };
  assert.deepEqual(providerInvocation({ ...genericRequest, platform: 'win32' }), {
    args: ['--headless'], input: genericRequest.prompt,
  });
  const geminiRequest = { ...request, providerId: 'gemini' };
  assert.deepEqual(providerInvocation({ ...geminiRequest, platform: 'win32' }),
    providerInvocation({ ...geminiRequest, platform: 'linux' }));
});
