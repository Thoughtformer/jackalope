import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createControl } from '../src/control.mjs';
import { openStore } from '../src/store.mjs';
import { probeAgentSignInStatus } from '../src/onboard.mjs';
import { MAX_INSTALL_LOGS, writeInstallLog } from '../src/install-log.mjs';
import {
  NO_AGENT_DETECTED_NOTE,
  applyWizardPlan,
  computeMascotProgress,
  createInitialWizardState,
  hasDetectedAgent,
} from '../public/guided-setup-logic.mjs';

async function withTempDir(prefix, fn) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
  try {
    return await fn(dir);
  } finally {
    await fs.rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
}

test('separate per-agent locks: pending sign-in never blocks another agent install, and Try again attaches to live install', async () => {
  await withTempDir('jk-per-agent-locks-', async (dir) => {
    const prevMux = process.env.MUX_HOME;
    process.env.MUX_HOME = dir;
    const logsDir = path.join(dir, 'logs');
    let now = 2_000_000;
    const store = openStore(path.join(dir, 'workspace.db'));
    const installedBins = new Set(['claude']);
    let releaseAgyInstall;
    const agyInstallGate = new Promise((resolve) => { releaseAgyInstall = resolve; });

    const control = createControl({
      root: dir,
      stateDirectory: dir,
      base: store,
      clock: () => now,
      adapters: {
        logsDir,
        discoverProviders: async () => [],
        onboardingLockMaxAgeMs: 5_000,
        pollIntervalMs: 50,
        resolveProviderCommand: (providerId, reg) => {
          const bin = reg?.binaryFor?.(providerId) ?? providerId;
          return installedBins.has(bin)
            ? { command: `fake-${bin}`, prefixArgs: [], installed: true, error: null }
            : { command: null, prefixArgs: [], installed: false, error: 'not found' };
        },
        launch: async (cmd, args, { signal } = {}) => {
          if (args.includes('--version')) return { code: 0, stdout: `${cmd} 1.5.30\n`, stderr: '' };
          if (args.includes('status')) return { code: 0, stdout: JSON.stringify({ loggedIn: false }), stderr: '' };
          if (args.includes('login')) {
            return new Promise((resolve) => {
              signal?.addEventListener('abort', () => resolve({ code: null, stdout: '', stderr: '' }), { once: true });
            });
          }
          return { code: 0, stdout: '', stderr: '' };
        },
        installer: async ({ entry, signal }) => {
          if (entry.id === 'agy') {
            await Promise.race([
              agyInstallGate,
              new Promise((r) => signal?.addEventListener('abort', r, { once: true })),
            ]);
            if (signal?.aborted) return { code: null, reason: 'aborted' };
            installedBins.add('agy');
            return { code: 0, stdout: 'Installed agy 1.5.30', stderr: '' };
          }
          installedBins.add(entry.binary);
          return { code: 0, stdout: `Installed ${entry.binary}`, stderr: '' };
        },
      },
    });
    try {
      // 1. Start Claude Code connect-only (enters passive browser sign-in wait)
      const claudeConnect = await control.handle('agents.add.start', {
        consent: true,
        catalogId: 'claude-code',
        mode: 'connect-only',
      });
      assert.ok(claudeConnect.runId);

      // 2. While Claude Code is waiting for sign-in, Install Antigravity MUST NOT be blocked!
      const agyInstall = await control.handle('agents.add.start', {
        consent: true,
        catalogId: 'agy',
        mode: 'install-only',
        attachIfRunning: true,
      });
      assert.ok(agyInstall.runId);
      assert.notEqual(agyInstall.runId, claudeConnect.runId);

      // 3. While Antigravity is installing, Try again (attachIfRunning: true) attaches to the live run instead of erroring!
      const agyAttach = await control.handle('agents.add.start', {
        consent: true,
        catalogId: 'agy',
        mode: 'install-only',
        attachIfRunning: true,
      });
      assert.equal(agyAttach.attached, true);
      assert.equal(agyAttach.runId, agyInstall.runId);

      // 4. Release Antigravity install -> completes, releases lock, and writes an install log
      releaseAgyInstall();
      let agyStatus;
      for (let i = 0; i < 40; i += 1) {
        agyStatus = await control.handle('agents.add.status', { runId: agyInstall.runId });
        if (agyStatus.status !== 'running') break;
        await new Promise((r) => setTimeout(r, 20));
      }
      assert.equal(agyStatus.status, 'completed');
      assert.ok(agyStatus.logFile && agyStatus.logFile.startsWith(logsDir), 'Install log file must be written');
      assert.ok(agyStatus.logTail.includes('Installed agy 1.5.30'), 'logTail must include captured output');

      // 5. Re-requesting install-only for already-installed Antigravity resolves immediately to Done!
      const alreadyRes = await control.handle('agents.add.start', {
        consent: true,
        catalogId: 'agy',
        mode: 'install-only',
        attachIfRunning: true,
      });
      assert.equal(alreadyRes.alreadyInstalled, true);
      const alreadyStatus = await control.handle('agents.add.status', { runId: alreadyRes.runId });
      assert.equal(alreadyStatus.status, 'completed');

      // Clean up Claude Code connect run
      await control.handle('agents.add.cancel', { runId: claudeConnect.runId });
    } finally {
      await control.close();
      store.close();
      if (prevMux === undefined) delete process.env.MUX_HOME;
      else process.env.MUX_HOME = prevMux;
    }
  });
});

test('install log writes redacted file, strips tokens and user profile, and prunes to last 20', async () => {
  await withTempDir('jk-install-logs-', async (dir) => {
    const fakeProfile = 'C:\\Users\\Alice';
    const secret = 'sk-ant-api03-AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA';
    let last;
    for (let i = 0; i < 25; i += 1) {
      last = writeInstallLog({
        agentId: 'codex',
        mode: 'install-only',
        command: 'npm install -g @openai/codex',
        exitCode: 0,
        output: `Installing in C:\\Users\\Alice\\AppData\\Local\\Jackalope\\tools with token ${secret}`,
        logsDir: dir,
        now: new Date(Date.UTC(2026, 0, 1, 0, 0, i, 0)),
        userProfile: fakeProfile,
        platform: 'win32',
      });
    }
    const files = (await fs.readdir(dir)).filter((f) => /^install-.+\.log$/i.test(f));
    assert.equal(files.length, MAX_INSTALL_LOGS, 'Must prune install logs to last 20');
    const content = await fs.readFile(last.logFile, 'utf8');
    assert.ok(!content.includes('Alice'), 'User profile must be redacted');
    assert.ok(content.includes('%USERPROFILE%'), 'Redacted profile must use %USERPROFILE%');
    assert.ok(!content.includes(secret), 'Secrets/tokens must be redacted');
  });
});

test('probeAgentSignInStatus uses documented CLI status commands only, handles no-command and timeout, and never reads credential files', async () => {
  const codexEntry = { id: 'codex', binary: 'codex', signIn: { login: ['login'], status: ['login', 'status'] } };
  const agyEntry = { id: 'agy', binary: 'agy', signIn: null };
  const resolved = { command: 'fake-bin', prefixArgs: [] };

  const notInstalled = await probeAgentSignInStatus(codexEntry, { command: null });
  assert.equal(notInstalled.signInState, 'not_installed');

  const signedIn = await probeAgentSignInStatus(codexEntry, resolved, {
    launcher: async () => ({ code: 0, stdout: JSON.stringify({ loggedIn: true }), stderr: '' }),
  });
  assert.equal(signedIn.signInState, 'signed_in');

  const needsSignIn = await probeAgentSignInStatus(codexEntry, resolved, {
    launcher: async () => ({ code: 1, stdout: 'Not logged in', stderr: '' }),
  });
  assert.equal(needsSignIn.signInState, 'sign_in_needed');

  const timedOut = await probeAgentSignInStatus(codexEntry, resolved, {
    launcher: async () => ({ code: null, timedOut: true, reason: 'Command timed out' }),
  });
  assert.equal(timedOut.signInState, 'unknown');

  const noDocCmd = await probeAgentSignInStatus(agyEntry, resolved, {
    launcher: async () => { throw new Error('must not be called when no documented status command exists'); },
  });
  assert.equal(noDocCmd.signInState, 'unknown');
  assert.equal(noDocCmd.signInCommand, 'agy');

  // Static guard: onboarding, control, and install-log code must NEVER read credential files
  const controlFiles = (await fs.readdir('src')).filter((name) => /^control.*\.mjs$/.test(name)).map((name) => `src/${name}`);
  for (const rel of ['src/onboard.mjs', ...controlFiles, 'src/install-log.mjs']) {
    const src = await fs.readFile(path.resolve(rel), 'utf8');
    assert.doesNotMatch(src, /auth\.json|\.credentials\.json|keychain|credentials\.json/i, `${rel} must never read credential files`);
  }
});

test('wizard order runs ALL installs before ANY connect', async () => {
  const state = createInitialWizardState({
    helpers: [
      { id: 'claude-code', label: 'Claude Code', state: 'not_installed', catalogId: 'claude-code', autoInstall: true },
      { id: 'agy', label: 'Antigravity', state: 'not_installed', catalogId: 'agy', autoInstall: true },
    ],
  });
  state.selectedHelpers = ['claude-code', 'agy'];

  const order = [];
  await applyWizardPlan(state, {
    async installHelper(helper) {
      order.push(`install:${helper.id}`);
      return { ok: true };
    },
    async connectHelper(helper) {
      order.push(`connect:${helper.id}`);
      return { ok: true };
    },
    async addChatProfile() {},
    async saveRouting() {},
    async installSkill() {},
    async saveTheme() {},
  });

  const lastInstall = Math.max(order.indexOf('install:claude-code'), order.indexOf('install:agy'));
  const firstConnect = Math.min(order.indexOf('connect:claude-code'), order.indexOf('connect:agy'));
  assert.ok(lastInstall < firstConnect, `All installs must finish before any connect; got ${JSON.stringify(order)}`);
});

test('hasDetectedAgent toggles cleanly from 0 to 1 agent and NO_AGENT_DETECTED_NOTE matches spec', () => {
  assert.equal(hasDetectedAgent([]), false);
  assert.equal(hasDetectedAgent([{ id: 'codex', installed: false, state: 'not_installed' }]), false);
  assert.equal(hasDetectedAgent([{ id: 'codex', installed: true, state: 'installed' }]), true);
  assert.equal(NO_AGENT_DETECTED_NOTE, 'Install at least one agent to use this. You can do that in Settings > Agents.');
});

test('computeMascotProgress stays within bounds at 0% and 100% and handles indeterminate mode', () => {
  const at0 = computeMascotProgress({ completed: 0, total: 5, barWidthPx: 200, spriteWidthPx: 20 });
  assert.equal(at0.mode, 'determinate');
  assert.equal(at0.fillPercent, 0);
  assert.equal(at0.leftPx, 0);
  assert.ok(at0.leftPx >= 0 && at0.leftPx <= 180);

  const at50 = computeMascotProgress({ completed: 2, total: 4, barWidthPx: 200, spriteWidthPx: 20 });
  assert.equal(at50.fillPercent, 50);
  assert.equal(at50.leftPx, 80);

  const at100 = computeMascotProgress({ completed: 5, total: 5, barWidthPx: 200, spriteWidthPx: 20 });
  assert.equal(at100.fillPercent, 100);
  assert.equal(at100.leftPx, 180, 'Sprite must stay fully inside right edge (barWidth - spriteWidth)');

  const indet = computeMascotProgress({ completed: 1, total: 5, indeterminate: true, barWidthPx: 200, spriteWidthPx: 20 });
  assert.equal(indet.mode, 'indeterminate');
  assert.ok(indet.leftPx >= 0 && indet.leftPx <= 180);
});
