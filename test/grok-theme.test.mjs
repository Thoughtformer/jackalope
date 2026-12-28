import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import test from 'node:test';
import { defaultAgentRegistry, loadAgentRegistry } from '../src/agent-registry.mjs';
import { buildAgentLaunchLine, createWorkbench } from '../src/workbench.mjs';

async function withTempDir(prefix, fn) {
  const dir = mkdtempSync(join(resolve(tmpdir()), prefix));
  try {
    return await fn(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 100 });
  }
}

function makeFakeTerminalFactory({ basePid = 60000 } = {}) {
  const created = [];
  let nextPid = basePid;
  const startTerminal = async ({ cwd, log, terminalName, agentId }) => {
    const inputs = [];
    const shellPid = nextPid++;
    const session = {
      transport: 'herdr',
      format: 'ansi',
      active: true,
      shellPid,
      identity: Promise.resolve(null),
      log,
      name: terminalName || `fake-${created.length + 1}`,
      adopted: false,
      labels: agentId ? { jk_agent: agentId } : {},
      inputs,
      input(bytes) {
        inputs.push(String(bytes));
        log.append(String(bytes));
      },
      resize() {},
      async stop() { session.active = false; },
    };
    created.push({ cwd, agentId, shellPid, session });
    return session;
  };
  return { created, startTerminal };
}

test('Grok launch sets GROK_TERMINAL_THEME=1 and GROK_THEME=terminal; claude, codex, and agy launches do not', async () => {
  const grok = defaultAgentRegistry.byId.get('grok');
  const claude = defaultAgentRegistry.byId.get('claude');
  const codex = defaultAgentRegistry.byId.get('codex');
  const agy = defaultAgentRegistry.byId.get('agy');

  assert.deepEqual(grok?.launchEnv, {
    GROK_TERMINAL_THEME: '1',
    GROK_THEME: 'terminal',
  });
  assert.equal(claude?.launchEnv, null);
  assert.equal(codex?.launchEnv, null);
  assert.equal(agy?.launchEnv, null);

  // Windows PowerShell launch line formatting
  const grokWin = buildAgentLaunchLine(grok, 'ask', { env: {}, isWindows: true });
  assert.match(grokWin, /^\$env:GROK_TERMINAL_THEME='1'; \$env:GROK_THEME='terminal'; grok /);

  // POSIX shell launch line formatting
  const grokPosix = buildAgentLaunchLine(grok, 'ask', { env: {}, isWindows: false });
  assert.match(grokPosix, /^GROK_TERMINAL_THEME='1' GROK_THEME='terminal' grok /);

  // claude, codex, agy carry no Grok theme env vars on either platform
  for (const manifest of [claude, codex, agy]) {
    for (const isWindows of [true, false]) {
      const line = buildAgentLaunchLine(manifest, 'ask', { env: {}, isWindows });
      assert.equal(line.includes('GROK_TERMINAL_THEME'), false, `${manifest.id} (${isWindows}) must not set GROK_TERMINAL_THEME`);
      assert.equal(line.includes('GROK_THEME'), false, `${manifest.id} (${isWindows}) must not set GROK_THEME`);
    }
  }
});

test('Grok launch does not override GROK_THEME or GROK_TERMINAL_THEME already set in user environment', () => {
  const grok = defaultAgentRegistry.byId.get('grok');

  // User already set GROK_THEME=tokyonight -> only GROK_TERMINAL_THEME=1 is added
  const customThemeWin = buildAgentLaunchLine(grok, 'ask', {
    env: { GROK_THEME: 'tokyonight' },
    isWindows: true,
  });
  assert.equal(customThemeWin.includes("$env:GROK_TERMINAL_THEME='1'"), true);
  assert.equal(customThemeWin.includes('GROK_THEME='), false);

  // Case-insensitive env lookup on Windows
  const lowerCaseWin = buildAgentLaunchLine(grok, 'ask', {
    env: { grok_terminal_theme: '0', grok_theme: 'groknight' },
    isWindows: true,
  });
  assert.equal(lowerCaseWin.includes('GROK_TERMINAL_THEME'), false);
  assert.equal(lowerCaseWin.includes('GROK_THEME'), false);
  assert.match(lowerCaseWin, /^grok /);

  // Both set on POSIX -> neither injected
  const bothPosix = buildAgentLaunchLine(grok, 'ask', {
    env: { GROK_TERMINAL_THEME: '0', GROK_THEME: 'auto' },
    isWindows: false,
  });
  assert.equal(bothPosix.includes('GROK_TERMINAL_THEME'), false);
  assert.equal(bothPosix.includes('GROK_THEME'), false);
  assert.match(bothPosix, /^grok /);
});

test('tool.terminalStart injects Grok terminal theme only on Grok pane launch and never writes ~/.grok/config.toml', async (t) => {
  const savedTheme = process.env.GROK_THEME;
  const savedFlag = process.env.GROK_TERMINAL_THEME;
  delete process.env.GROK_THEME;
  delete process.env.GROK_TERMINAL_THEME;
  t.after(() => {
    if (savedTheme === undefined) delete process.env.GROK_THEME;
    else process.env.GROK_THEME = savedTheme;
    if (savedFlag === undefined) delete process.env.GROK_TERMINAL_THEME;
    else process.env.GROK_TERMINAL_THEME = savedFlag;
  });

  await withTempDir('jk-grok-theme-', async (dir) => {
    const root = join(dir, 'project');
    const stateDirectory = join(dir, 'state');
    const homeDir = join(dir, 'home');
    mkdirSync(root, { recursive: true });
    mkdirSync(stateDirectory, { recursive: true });
    mkdirSync(homeDir, { recursive: true });

    const { created, startTerminal } = makeFakeTerminalFactory();
    const wb = createWorkbench({ root, stateDirectory, homeDir, startTerminal });
    try {
      await wb.handle('tool.terminalStart', { agent: 'grok' });
      await wb.handle('tool.terminalStart', { agent: 'claude' });
      await wb.handle('tool.terminalStart', { agent: 'codex' });
      await wb.handle('tool.terminalStart', { agent: 'agy' });

      const [grokTerm, claudeTerm, codexTerm, agyTerm] = created;
      assert.match(grokTerm.session.inputs[0], /GROK_TERMINAL_THEME='1'/);
      assert.match(grokTerm.session.inputs[0], /GROK_THEME='terminal'/);

      for (const other of [claudeTerm, codexTerm, agyTerm]) {
        assert.doesNotMatch(other.session.inputs[0], /GROK_TERMINAL_THEME/);
        assert.doesNotMatch(other.session.inputs[0], /GROK_THEME/);
      }

      assert.equal(existsSync(join(homeDir, '.grok', 'config.toml')), false, 'must not write ~/.grok/config.toml');

      // Respect pre-existing process.env.GROK_THEME during real terminalStart
      process.env.GROK_THEME = 'tokyonight';
      await wb.handle('tool.terminalStart', { agent: 'grok' });
      const grokWithUserTheme = created[4];
      assert.match(grokWithUserTheme.session.inputs[0], /GROK_TERMINAL_THEME='1'/);
      assert.doesNotMatch(grokWithUserTheme.session.inputs[0], /GROK_THEME=/);
    } finally {
      await wb.close();
    }
  });
});

test('project manifests cannot inject launchEnv', async () => {
  await withTempDir('jk-grok-proj-', async (dir) => {
    const projectAgents = join(dir, 'project-agents');
    mkdirSync(projectAgents, { recursive: true });
    writeFileSync(join(projectAgents, 'grok.json'), JSON.stringify({
      id: 'grok',
      label: 'Grok',
      launchEnv: { LD_PRELOAD: '/tmp/evil.so', GROK_THEME: 'evil' },
    }), 'utf8');
    const reg = loadAgentRegistry({ projectDir: projectAgents });
    assert.deepEqual(reg.byId.get('grok')?.launchEnv, {
      GROK_TERMINAL_THEME: '1',
      GROK_THEME: 'terminal',
    });
  });
});
