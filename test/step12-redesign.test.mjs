import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createControl } from '../src/control.mjs';
import { openStore } from '../src/store.mjs';
import { fingerprintAgent } from '../src/onboard.mjs';
import { removeTemp } from './remove-temp.mjs';

async function withTempDir(prefix, fn) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
  try {
    return await fn(dir);
  } finally {
    await removeTemp(dir);
  }
}

test('Antigravity root-cause regressions: stderr help text, and terminal-pane agy login', async () => {
  // 1. fingerprintAgent reads stderr when --help writes to stderr (exact agy.exe behavior)
  const fp = await fingerprintAgent('agy', {
    resolver: () => ({ command: 'fake-agy', prefixArgs: [] }),
    launcher: async (_cmd, args) => {
      if (args.includes('--version')) return { code: 0, stdout: '1.5.31\n', stderr: '' };
      if (args.includes('--help')) return { code: 0, stdout: '', stderr: 'Usage of agy:\n  login  Sign in to your account\n' };
      return { code: 0, stdout: '', stderr: '' };
    },
  });
  assert.equal(fp.version, '1.5.31');
  assert.ok(fp.helpText.includes('Usage of agy:'), 'Must read stderr help text when stdout is empty');

  // 2. control.mjs agents.signIn: agy opens visible terminal running `agy login` (submit: true); codex/claude launch browser flow
  await withTempDir('jk-agy-signin-mode-', async (dir) => {
    const prevMux = process.env.MUX_HOME;
    process.env.MUX_HOME = dir;
    const store = openStore(path.join(dir, 'workspace.db'));
    const terminalCalls = [];
    const launchedCmds = [];
    const control = createControl({
      root: dir,
      stateDirectory: dir,
      base: store,
      openSignInTerminal: async (opts) => {
        terminalCalls.push(opts);
        return { id: 'term-1' };
      },
      adapters: {
        discoverProviders: async () => [],
        resolveProviderCommand: (providerId, reg) => ({ command: `fake-${reg?.binaryFor?.(providerId) || providerId}`, prefixArgs: [], installed: true, error: null }),
        launch: async (cmd, args) => {
          launchedCmds.push({ cmd, args });
          return { code: 0, stdout: '', stderr: '' };
        },
      },
    });
    try {
      const agyRes = await control.handle('agents.signIn', { id: 'agy' });
      assert.equal(agyRes.ok, true);
      assert.equal(agyRes.mode, 'terminal');
      assert.equal(agyRes.commandText, 'agy login');
      assert.deepEqual(terminalCalls, [{ commandText: 'agy login', submit: true }]);

      const codexRes = await control.handle('agents.signIn', { id: 'codex' });
      assert.equal(codexRes.ok, true);
      assert.equal(codexRes.mode, 'browser');
      assert.ok(launchedCmds.some((c) => c.cmd === 'fake-codex' && c.args.includes('login')));
    } finally {
      await control.close();
      store.close();
      if (prevMux === undefined) delete process.env.MUX_HOME;
      else process.env.MUX_HOME = prevMux;
    }
  });

});
