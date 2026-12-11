import assert from 'node:assert/strict';
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { test } from 'node:test';
import { isHeadlessActive, loadAgentRegistry, validateAgentManifest } from '../src/agent-registry.mjs';
import { createControl } from '../src/control.mjs';
import { initVersionHistory } from '../src/git-workspace.mjs';
import {
  createProviderDecoder,
  providerInvocation,
  resolveWindowsNpmShim,
  runProvider,
} from '../src/providers.mjs';

function makeRegistry(t, { userManifests = [], projectManifests = [] } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'jackalope-headless-reg-'));
  t.after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 4 }));
  const userDir = join(dir, 'user-agents');
  mkdirSync(userDir, { recursive: true });
  for (const manifest of userManifests) {
    writeFileSync(join(userDir, `${manifest.id}.json`), JSON.stringify(manifest), 'utf8');
  }
  let projectDir;
  if (projectManifests.length) {
    projectDir = join(dir, 'project-agents');
    mkdirSync(projectDir, { recursive: true });
    for (const manifest of projectManifests) {
      writeFileSync(join(projectDir, `${manifest.id}.json`), JSON.stringify(manifest), 'utf8');
    }
  }
  return loadAgentRegistry({ userDir, projectDir });
}

test('headless invocation builds stdin/arg prompts, access scopes, model/session substitution, and blocks injection', (t) => {
  const registry = makeRegistry(t, {
    userManifests: [
      {
        id: 'stdin-agent',
        label: 'Stdin Agent',
        providerId: 'stdin-agent',
        binary: 'stdin-agent',
        headless: {
          enabled: true,
          verified: true,
          prompt: 'stdin',
          args: ['--print'],
          output: 'text',
          access: {
            'read-only': ['--mode', 'plan'],
            'workspace-write': ['--mode', 'edit'],
          },
          model: ['--model', '{model}'],
          resume: ['--resume', '{session}'],
          timeoutMinutes: 8,
        },
      },
      {
        id: 'arg-agent',
        label: 'Arg Agent',
        providerId: 'arg-agent',
        binary: 'arg-agent',
        headless: {
          enabled: true,
          verified: true,
          prompt: 'arg',
          promptFlag: '--message',
          args: ['-q'],
          output: 'text',
          access: {
            'read-only': ['--ro'],
          },
          timeoutMinutes: 5,
        },
      },
    ],
  });

  const stdinPrompt = 'Review src/app.mjs and check edge cases; do not split';
  const stdinInv = providerInvocation({
    providerId: 'stdin-agent',
    prompt: stdinPrompt,
    model: 'model-v2.1',
    sessionId: 'sess_42',
    access: 'read-only',
    registry,
  });
  assert.deepEqual(stdinInv.args, ['--print', '--mode', 'plan', '--model', 'model-v2.1', '--resume', 'sess_42']);
  assert.equal(stdinInv.input, stdinPrompt);

  const writeInv = providerInvocation({
    providerId: 'stdin-agent',
    prompt: stdinPrompt,
    access: 'workspace-write',
    registry,
  });
  assert.deepEqual(writeInv.args, ['--print', '--mode', 'edit']);
  assert.equal(writeInv.input, stdinPrompt);

  const argPrompt = 'Explain this diff with spaces && semicolons; in one arg';
  const argInv = providerInvocation({
    providerId: 'arg-agent',
    prompt: argPrompt,
    access: 'read-only',
    registry,
  });
  assert.deepEqual(argInv.args, ['-q', '--ro', `--message=${argPrompt}`]);
  assert.equal(argInv.args.at(-1), `--message=${argPrompt}`);
  assert.equal(argInv.input, '');

  // Read-only headless agent rejects workspace-write
  assert.throws(
    () => providerInvocation({ providerId: 'arg-agent', prompt: 'Edit file', access: 'workspace-write', registry }),
    /does not support workspace-write/i,
  );

  // Injection-style model / session values are rejected
  for (const bad of ['--add-dir', 'foo bar', 'a;whoami']) {
    assert.throws(
      () => providerInvocation({ providerId: 'stdin-agent', prompt: 'Hi', model: bad, registry }),
      /Invalid provider model/i,
    );
    assert.throws(
      () => providerInvocation({ providerId: 'stdin-agent', prompt: 'Hi', sessionId: bad, registry }),
      /Invalid provider model/i,
    );
  }
});

test('disabled, unverified, and project-sourced headless blocks are never used; validation enforces strict/non-strict rules', (t) => {
  const registry = makeRegistry(t, {
    userManifests: [
      {
        id: 'disabled-agent',
        label: 'Disabled Agent',
        headless: { enabled: false, verified: true, prompt: 'stdin', args: ['--print'], output: 'text' },
      },
      {
        id: 'unverified-agent',
        label: 'Unverified Agent',
        headless: { enabled: true, verified: false, prompt: 'stdin', args: ['--print'], output: 'text' },
      },
      {
        id: 'bad-output-user',
        label: 'Bad Output User',
        headless: { enabled: true, verified: true, prompt: 'stdin', args: [], output: 'xml' },
      },
    ],
    projectManifests: [
      {
        id: 'project-agent',
        label: 'Project Agent',
        headless: { enabled: true, verified: true, prompt: 'stdin', args: ['--print'], output: 'text' },
      },
    ],
  });

  for (const id of ['disabled-agent', 'unverified-agent', 'bad-output-user', 'project-agent', 'claude', 'gemini-cli', 'aider', 'grok']) {
    assert.throws(
      () => providerInvocation({ providerId: id, prompt: 'Hello', registry }),
      /manual browser handoff/i,
      `expected ${id} to be rejected`,
    );
  }
  assert.equal(isHeadlessActive(registry.byId.get('project-agent')), false);
  assert.equal(registry.byId.get('project-agent')?.headless, null);
  assert.equal(registry.byId.get('bad-output-user')?.headless, null);

  // Strict validation throws on invalid output, prompt, placeholder, timeout, and arg count
  assert.throws(
    () => validateAgentManifest({ id: 'strict-a', label: 'A', headless: { output: 'xml' } }, { strict: true }),
    /invalid headless output/i,
  );
  assert.throws(
    () => validateAgentManifest({ id: 'strict-b', label: 'B', headless: { prompt: 'file' } }, { strict: true }),
    /invalid headless prompt/i,
  );
  assert.throws(
    () => validateAgentManifest({ id: 'strict-c', label: 'C', headless: { model: ['--model={model}'] } }, { strict: true }),
    /Invalid placeholder/i,
  );
  assert.throws(
    () => validateAgentManifest({ id: 'strict-d', label: 'D', headless: { timeoutMinutes: 60 } }, { strict: true }),
    /timeoutMinutes/i,
  );
  assert.throws(
    () => validateAgentManifest({ id: 'strict-e', label: 'E', headless: { args: Array(41).fill('--x') } }, { strict: true }),
    /exceeds 40/i,
  );
});

test('text decoder handles success, empty output, quota stderr, and login stderr', () => {
  const events = [];
  const okDecoder = createProviderDecoder('custom', (event) => events.push(event), { output: 'text' });
  okDecoder.accept('line one');
  okDecoder.accept('line two');
  const okRes = okDecoder.finish(0, '');
  assert.equal(okRes.ok, true);
  assert.equal(okRes.text, 'line one\nline two');
  assert.equal(okRes.error, null);
  assert.deepEqual(events, [
    { type: 'delta', text: 'line one' },
    { type: 'delta', text: '\nline two' },
  ]);

  const emptyRes = createProviderDecoder('custom', () => {}, { output: 'text' }).finish(0, '');
  assert.equal(emptyRes.ok, false);
  assert.equal(emptyRes.text, '');

  const quotaRes = createProviderDecoder('custom', () => {}, { output: 'text' }).finish(1, 'HTTP 429 rate_limit_exceeded');
  assert.equal(quotaRes.ok, false);
  assert.equal(quotaRes.quotaLimited, true);

  const loginRes = createProviderDecoder('custom', () => {}, { output: 'text' }).finish(1, 'Authentication required: please sign in');
  assert.equal(loginRes.ok, false);
  assert.equal(loginRes.needsInput, true);
});

test('text decoder reports redacted failure diagnostics and classifies Gemini errors', () => {
  const decode = (stderr, code = 1) => createProviderDecoder('custom', () => {}, { output: 'text' }).finish(code, stderr);
  const tier = decode('  Error authenticating  \n IneligibleTierError: account is not eligible \n');
  assert.equal(tier.needsInput, true);
  assert.equal(tier.error, 'Error authenticating | IneligibleTierError: account is not eligible');
  assert.equal(decode('not running in a trusted directory').needsInput, true);
  assert.equal(decode('UNSUPPORTED_CLIENT').needsInput, true);
  assert.equal(decode('sk-' + 'a'.repeat(32)).error, '[credential removed]');
  assert.equal(decode('   \n').error, 'The provider ended without reporting a completed turn');
  assert.equal(decode('auth failed '.repeat(50)).error.length, 500);
  assert.ok(decode(`${'x'.repeat(600)}\nlast diagnostic`).error.endsWith('last diagnostic'));
  assert.equal(decode('error authenticating', 0).needsInput, true);
});

test('resolveWindowsNpmShim parses %dp0% and %~dp0 shims and rejects unparseable or missing targets', () => {
  const dp0Shim = [
    '@ECHO off',
    'SET dp0=%~dp0',
    '"%_prog%"  "%dp0%\\node_modules\\@google\\gemini-cli\\bundle\\gemini.js" %*',
  ].join('\r\n');
  const resolved1 = resolveWindowsNpmShim('C:\\npm\\gemini.cmd', dp0Shim, { exists: () => true });
  assert.ok(resolved1);
  assert.equal(resolved1.command, process.execPath);
  assert.equal(resolved1.prefixArgs.length, 1);
  assert.match(resolved1.scriptPath, /node_modules[\\/]@google[\\/]gemini-cli[\\/]bundle[\\/]gemini\.js$/);

  const tildeShim = '@IF EXIST "%~dp0\\node.exe" ("%~dp0\\node.exe" "%~dp0\\node_modules\\foo\\cli.js" %*)';
  const resolved2 = resolveWindowsNpmShim('C:\\npm\\foo.cmd', tildeShim, { exists: () => true });
  assert.ok(resolved2);
  assert.match(resolved2.scriptPath, /node_modules[\\/]foo[\\/]cli\.js$/);

  assert.equal(resolveWindowsNpmShim('C:\\npm\\bad.cmd', '@ECHO off\r\necho hello\r\n', { exists: () => true }), null);
  assert.equal(resolveWindowsNpmShim('C:\\npm\\missing.cmd', dp0Shim, { exists: () => false }), null);
});

test('agents.list exposes executable/workspaceWrite flags and Compare refuses non-executable contenders up front', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'jackalope-compare-guard-'));
  const repo = join(dir, 'repo');
  const stateDir = join(dir, 'state');
  mkdirSync(repo, { recursive: true });
  mkdirSync(stateDir, { recursive: true });
  writeFileSync(join(repo, 'app.mjs'), 'export const v = 1;\n', 'utf8');
  initVersionHistory(repo);

  let runProviderCalls = 0;
  const control = createControl({
    root: repo,
    stateDirectory: stateDir,
    adapters: {
      discoverProviders: async () => [],
      runProvider: async () => {
        runProviderCalls += 1;
        return { ok: true, text: 'done', exitCode: 0 };
      },
    },
  });
  t.after(async () => {
    await control.close();
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });

  const { agents } = await control.handle('agents.list', {});
  const byId = new Map(agents.map((a) => [a.id, a]));
  assert.equal(byId.get('codex')?.executable, true);
  assert.equal(byId.get('codex')?.workspaceWrite, true);
  assert.equal(byId.get('agy')?.executable, true);
  assert.equal(byId.get('agy')?.workspaceWrite, true);
  for (const id of ['claude', 'gemini', 'aider', 'grok']) {
    assert.equal(byId.get(id)?.executable, false, `${id} should not be executable by default`);
    assert.equal(byId.get(id)?.workspaceWrite, false, `${id} should not have workspaceWrite by default`);
  }

  const race = await control.handle('race.start', {
    prompt: 'Update v',
    contenders: [
      { id: 'c1', providerId: 'codex', label: 'Codex' },
      { id: 'c2', providerId: 'claude', label: 'Claude' },
    ],
  });
  const claudeContender = race.contenders.find((c) => c.id === 'c2');
  assert.equal(claudeContender.status, 'failed');
  assert.match(claudeContender.error, /not executable for Compare/i);
  assert.equal(runProviderCalls, 1);
  await control.handle('race.discard', { raceId: race.id });
});

test('POSIX end-to-end: fake headless agent on PATH runs through runProvider', { skip: process.platform === 'win32' }, async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'jackalope-e2e-headless-'));
  const binDir = join(dir, 'bin');
  const workDir = join(dir, 'work');
  mkdirSync(binDir, { recursive: true });
  mkdirSync(workDir, { recursive: true });
  t.after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 4 }));

  const scriptPath = join(binDir, 'fake-agent');
  writeFileSync(scriptPath, [
    '#!/usr/bin/env sh',
    'if [ "$1" = "--version" ]; then echo "fake-agent 1.0.0"; exit 0; fi',
    'cat',
  ].join('\n') + '\n', 'utf8');
  chmodSync(scriptPath, 0o755);

  const registry = makeRegistry(t, {
    userManifests: [
      {
        id: 'fake-agent',
        label: 'Fake Agent',
        providerId: 'fake-agent',
        binary: 'fake-agent',
        headless: {
          enabled: true,
          verified: true,
          prompt: 'stdin',
          args: ['--run'],
          output: 'text',
          access: { 'read-only': ['--ro'] },
          timeoutMinutes: 2,
        },
      },
    ],
  });

  const prevPath = process.env.PATH;
  process.env.PATH = `${binDir}${delimiter}${prevPath ?? ''}`;
  t.after(() => { process.env.PATH = prevPath; });

  const result = await runProvider({
    providerId: 'fake-agent',
    prompt: 'hello from headless e2e',
    cwd: workDir,
    access: 'read-only',
    registry,
  });
  assert.equal(result.ok, true);
  assert.equal(result.text, 'hello from headless e2e');
});
