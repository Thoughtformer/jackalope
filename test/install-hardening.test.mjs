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
