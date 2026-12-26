import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { installGitWithWinget } from '../src/git-install.mjs';
import { addAgent, doctorAgents } from '../src/onboard.mjs';

test('a second Git install request joins the one already running', async () => {
  let starts = 0;
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  const options = {
    consent: true,
    platform: 'win32',
    wingetProbe: () => ({ available: true, version: '1' }),
    runner: async () => { starts += 1; await gate; return { exitCode: 0, output: 'ok', error: null }; },
    recheck: () => ({ available: true, version: '2.0.0' }),
  };
  const first = installGitWithWinget(options);
  const second = installGitWithWinget(options);
  release();
  const [a, b] = await Promise.all([first, second]);
  assert.equal(starts, 1);
  assert.equal(a, b);
  // The guard clears afterwards, so a later request runs again.
  await installGitWithWinget({ ...options, runner: async () => { starts += 1; return { exitCode: 0, output: '', error: null }; } });
  assert.equal(starts, 2);
});

test('doctor keeps checking other agents when one agent can no longer be reached', async () => {
  const home = mkdtempSync(join(tmpdir(), 'jk-doctor-'));
  const previous = process.env.MUX_HOME;
  process.env.MUX_HOME = home;
  try {
    const help = '--start --safe --write --model';
    const recipe = { headless: { enabled: false, verified: false, prompt: 'stdin', args: ['--start'], output: 'text', access: { 'read-only': ['--safe'], 'workspace-write': ['--write'] }, model: ['--model', '{model}'], timeoutMinutes: 1 } };
    const ok = { resolver: () => ({ command: process.execPath, prefixArgs: [] }), launcher: async (_b, args) => ({ code: 0, stdout: args.at(-1) === '--version' ? 'v1\n' : help }) };
    const runner = async ({ prompt, access, cwd }) => {
      if (prompt.includes('ONBOARD.txt') && access === 'workspace-write') writeFileSync(join(cwd, 'ONBOARD.txt'), 'OK');
      return { ok: true, text: 'ONBOARD-OK', exitCode: 0 };
    };
    const recipeFile = join(home, 'recipe.json');
    writeFileSync(recipeFile, JSON.stringify(recipe));
    for (const id of ['aaa-gone', 'bbb-changed']) await addAgent({ id, from: recipeFile, ...ok, runner, print: () => {} });
    const messages = [];
    await doctorAgents({
      // The first agent's program is gone; the second one's help text changed.
      resolver: (binary) => binary === 'aaa-gone' ? { command: null, error: 'not installed' } : ok.resolver(),
      launcher: async (_b, args) => ({ code: 0, stdout: args.at(-1) === '--version' ? 'v1\n' : help + ' changed' }),
      print: (message) => messages.push(message),
    });
    assert.ok(messages.some((message) => message.includes('aaa-gone.json') && message.includes('could not check')), messages.join('\n'));
    assert.ok(messages.some((message) => message.startsWith('bbb-changed changed since onboarding')), messages.join('\n'));
  } finally {
    if (previous === undefined) delete process.env.MUX_HOME; else process.env.MUX_HOME = previous;
    rmSync(home, { recursive: true, force: true });
  }
});

test('every npm install in the shipped agent catalog is pinned to an exact version', async () => {
  const { loadAgentCatalog } = await import('../src/onboard.mjs');
  const { entries } = await loadAgentCatalog();
  const npmInstalls = entries.filter((entry) => entry.shipped).flatMap((entry) =>
    Object.entries(entry.install).filter(([, command]) => /^npm\s+/i.test(command)).map(([platform, command]) => ({ id: entry.id, platform, command })));
  assert.ok(npmInstalls.length > 0, 'expected at least one npm-based install (Codex)');
  for (const { id, platform, command } of npmInstalls) {
    assert.match(command, /(?:^|\s)(?:@[\w.-]+\/)?[\w.-]+@\d+\.\d+\.\d+(?:-[\w.]+)?\s*$/, `${id} (${platform}) must pin an exact version: ${command}`);
  }
});

test('sign-in refuses unsafe login arguments from a custom agent and ignores a repeat click', async () => {
  const { readFileSync, mkdtempSync, writeFileSync, rmSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const { createControl } = await import('../src/control.mjs');
  const { openStore } = await import('../src/store.mjs');
  const dir = mkdtempSync(join(tmpdir(), 'jk-signin-'));
  const prior = process.env.MUX_HOME;
  process.env.MUX_HOME = dir;
  const shipped = JSON.parse(readFileSync(new URL('../kit/AGENT_CATALOG.json', import.meta.url), 'utf8'));
  const template = shipped.find((entry) => entry.id === 'agy') ?? shipped[0];
  const custom = (id, login) => ({ ...structuredClone(template), id, providerId: id, binary: id, label: id, recipe: null, signIn: { login } });
  writeFileSync(join(dir, 'agent-catalog.json'), JSON.stringify([custom('evil-one', ['login', '; calc.exe']), custom('evil-two', ['login\nrm']), custom('tidy-one', ['auth', 'login'])]));
  const store = openStore(join(dir, 'workspace.db'));
  const opened = [];
  const control = createControl({ root: dir, stateDirectory: dir, base: store,
    openSignInTerminal: async (options) => { opened.push(options); return { id: 'term' }; },
    adapters: { discoverProviders: async () => [], resolveProviderCommand: () => ({ command: null }) } });
  try {
    await assert.rejects(control.handle('agents.signIn', { id: 'evil-one' }), { statusCode: 400 });
    await assert.rejects(control.handle('agents.signIn', { id: 'evil-two' }), { statusCode: 400 });
    assert.equal(opened.length, 0);
    const first = await control.handle('agents.signIn', { id: 'tidy-one' });
    assert.equal(first.mode, 'terminal');
    assert.equal(first.commandText, 'tidy-one auth login');
    const again = await control.handle('agents.signIn', { id: 'tidy-one' });
    assert.equal(again.mode, 'already-started');
    assert.equal(opened.length, 1);
  } finally {
    await control.close();
    store.close();
    if (prior === undefined) delete process.env.MUX_HOME; else process.env.MUX_HOME = prior;
    rmSync(dir, { recursive: true, force: true });
  }
});
