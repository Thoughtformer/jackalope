import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createControl } from '../src/control.mjs';
import { openStore } from '../src/store.mjs';
import { buildInstallInvocation, onboardAgent } from '../src/onboard.mjs';
import {
  WIZARD_COPY,
  applyWizardPlan,
  countPlannedWizardSteps,
  createInitialWizardState,
  findBannedJargon,
  formatFinishTitle,
  suggestRoutingFromRoles,
} from '../public/guided-setup-logic.mjs';

async function withTempDir(prefix, fn) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
  try {
    return await fn(dir);
  } finally {
    await fs.rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
}

function makeFakeCatalogEntry(overrides = {}) {
  return {
    id: 'test-agent',
    providerId: 'test-agent',
    binary: 'test-agent',
    label: 'Test Agent',
    shipped: true,
    autoInstall: true,
    install: { win32: 'echo install', darwin: 'echo install', linux: 'echo install' },
    knownPaths: { win32: [], darwin: [], linux: [] },
    signIn: { login: ['auth', 'login'], status: ['auth', 'status'] },
    defaults: { preset: 'everything', placement: 'secondary', subscriptionLabel: 'Test', tier: 'paid' },
    recipe: {
      headless: {
        enabled: true,
        verified: true,
        prompt: 'stdin',
        args: ['--print'],
        output: 'text',
        access: { 'read-only': ['--plan'], 'workspace-write': ['--write'] },
        model: [],
        resume: [],
        timeoutMinutes: 5,
      },
    },
    ...overrides,
  };
}

test('install timeout probes known paths before failing and succeeds if binary is present and runnable', async () => {
  await withTempDir('jk-install-probe-', async (dir) => {
    const prevMux = process.env.MUX_HOME;
    process.env.MUX_HOME = dir;
    try {
      let installedOnDisk = false;
      const phases = [];
      const result = await onboardAgent({
        entry: makeFakeCatalogEntry(),
        mode: 'install-only',
        onProgress: (ev) => phases.push(`${ev.phase}:${ev.status}`),
        resolver: () => installedOnDisk
          ? { command: 'fake-test-agent', prefixArgs: [], installed: true, error: null }
          : { command: null, prefixArgs: [], installed: false, error: 'not found' },
        installer: async () => {
          // Simulate installer placing binary on disk right before timing out
          installedOnDisk = true;
          return { code: null, timedOut: true, reason: 'Command timed out' };
        },
        launcher: async (_cmd, args) => {
          if (args.includes('--version')) return { code: 0, stdout: 'test-agent 2.1.346\n', stderr: '' };
          return { code: 0, stdout: '', stderr: '' };
        },
      });
      assert.equal(result.ok, true);
      assert.equal(result.installedOnly, true);
      assert.ok(phases.includes('install:passed'));
    } finally {
      if (prevMux === undefined) delete process.env.MUX_HOME;
      else process.env.MUX_HOME = prevMux;
    }
  });
});

test('sign-in wait completes automatically when existing status detection reports signed in', async () => {
  await withTempDir('jk-signin-auto-', async (dir) => {
    const prevMux = process.env.MUX_HOME;
    process.env.MUX_HOME = dir;
    try {
      let statusCalls = 0;
      let reopenRegistered = false;
      const phases = [];
      const entry = makeFakeCatalogEntry();
      const result = await onboardAgent({
        entry,
        mode: 'connect-only',
        pollIntervalMs: 25,
        signInTimeoutMs: 60_000,
        ttyFallbackDelayMs: 60_000,
        onProgress: (ev) => phases.push(`${ev.phase}:${ev.status}:${ev.needsUser ? 'waiting' : ''}`),
        onRegisterReopenSignIn: (fn) => { reopenRegistered = typeof fn === 'function'; },
        resolver: () => ({ command: 'fake-test-agent', prefixArgs: [], installed: true, error: null }),
        launcher: async (_cmd, args, { signal } = {}) => {
          if (args.includes('status')) {
            statusCalls += 1;
            // First check: signed out; second check (auto-poll): signed in!
            return { code: 0, stdout: JSON.stringify({ loggedIn: statusCalls >= 2 }), stderr: '' };
          }
          if (args.includes('login')) {
            // Simulate browser login process staying open until aborted
            return new Promise((resolve) => {
              signal?.addEventListener('abort', () => resolve({ code: null, stdout: '', stderr: '' }), { once: true });
            });
          }
          if (args.includes('--version')) return { code: 0, stdout: 'test-agent 1.0.0\n', stderr: '' };
          if (args.includes('--help')) return { code: 0, stdout: '--print --plan --write\n', stderr: '' };
          return { code: 0, stdout: '', stderr: '' };
        },
        runner: async ({ prompt, cwd, access }) => {
          if (prompt.includes('ONBOARD-OK')) return { ok: true, text: 'ONBOARD-OK', exitCode: 0 };
          if (prompt.includes('ONBOARD.txt') && access === 'workspace-write') {
            await fs.writeFile(path.join(cwd, 'ONBOARD.txt'), 'OK', 'utf8');
            return { ok: true, text: 'created', exitCode: 0 };
          }
          return { ok: true, text: 'NONE', exitCode: 0 };
        },
        validateAllocationAfterWrite: () => {},
      });
      assert.equal(result.ok, true, `Expected sign-in auto-complete, got: ${JSON.stringify(result)}`);
      assert.equal(reopenRegistered, true);
      assert.ok(statusCalls >= 2, 'Should poll sign-in status automatically');
      assert.ok(phases.some((p) => p.startsWith('sign-in:waiting:waiting')));
      assert.ok(phases.some((p) => p.startsWith('sign-in:passed:')));
    } finally {
      if (prevMux === undefined) delete process.env.MUX_HOME;
      else process.env.MUX_HOME = prevMux;
    }
  });
});

test('onboarding lock exposes active owner, releases on cancel, and auto-expires when stale', async () => {
  await withTempDir('jk-lock-', async (dir) => {
    const prevMux = process.env.MUX_HOME;
    process.env.MUX_HOME = dir;
    let now = 1_000_000;
    const store = openStore(path.join(dir, 'workspace.db'));
    const control = createControl({
      root: dir,
      stateDirectory: dir,
      base: store,
      clock: () => now,
      adapters: {
        discoverProviders: async () => [],
        onboardingLockMaxAgeMs: 5_000,
        onboardingLockAbsoluteMaxMs: 10_000,
        resolveProviderCommand: () => ({ command: null, prefixArgs: [], installed: false, error: 'missing' }),
        installer: ({ signal }) => new Promise((resolve) => {
          signal?.addEventListener('abort', () => resolve({ code: null, reason: 'aborted' }), { once: true });
        }),
      },
    });
    try {
      // Start Claude Code install-only which hangs on installer stub
      const started = await control.handle('agents.add.start', {
        consent: true,
        catalogId: 'claude-code',
        mode: 'install-only',
      });
      assert.ok(started.runId);

      // Concurrent start for the same agent (without attachIfRunning) fails with structured onboarding-busy naming Claude Code
      await assert.rejects(
        () => control.handle('agents.add.start', { consent: true, catalogId: 'claude-code', mode: 'install-only' }),
        (err) => err.statusCode === 409 && err.code === 'onboarding-busy' && err.activeRun?.label === 'Claude Code',
      );

      // Cancel releases lock immediately
      await control.handle('agents.add.cancel', { runId: started.runId });
      const afterCancel = await control.handle('agents.add.active', {});
      assert.equal(afterCancel.active, null);

      // Start again and advance fake clock past onboardingLockMaxAgeMs -> auto-expires!
      const started2 = await control.handle('agents.add.start', {
        consent: true,
        catalogId: 'claude-code',
        mode: 'install-only',
      });
      assert.ok(started2.runId);
      now += 6_000;
      const afterExpiry = await control.handle('agents.add.active', {});
      assert.equal(afterExpiry.active, null, 'Stale lock should auto-expire');
    } finally {
      await control.close();
      store.close();
      if (prevMux === undefined) delete process.env.MUX_HOME;
      else process.env.MUX_HOME = prevMux;
    }
  });
});

test('buildInstallInvocation uses npm.cmd with bundled Node on PATH for Codex and preserves Antigravity script', () => {
  const codexWin = buildInstallInvocation(
    'npm install -g --prefix "$env:LOCALAPPDATA\\Jackalope\\tools" @openai/codex@0.179.0',
    { platform: 'win32', env: { PATH: 'C:\\Windows\\System32' }, execPath: 'C:\\App\\runtime\\node\\node.exe' },
  );
  assert.equal(codexWin.cmd, 'powershell.exe');
  assert.ok(codexWin.args[3].includes('npm.cmd'), 'Codex Windows install must invoke npm.cmd to avoid Restricted ExecutionPolicy on npm.ps1');
  assert.ok(codexWin.args[3].includes('Jackalope\\tools'), 'Codex Windows install must ensure tools folder exists');
  assert.ok(codexWin.env.PATH.startsWith('C:\\App\\runtime\\node;'), 'Bundled node dir must be prepended to child PATH');

  const agyWin = buildInstallInvocation(
    'irm https://antigravity.google/cli/install.ps1 | iex',
    { platform: 'win32', env: { PATH: 'C:\\Windows\\System32' }, execPath: 'C:\\App\\runtime\\node\\node.exe' },
  );
  assert.equal(agyWin.cmd, 'powershell.exe');
  assert.equal(agyWin.args[3], 'irm https://antigravity.google/cli/install.ps1 | iex');
});

test('preference.save routes handles 0, 1, and 3 agents cleanly without throwing Invalid task route', async () => {
  await withTempDir('jk-routing-013-', async (dir) => {
    const store = openStore(path.join(dir, 'workspace.db'));
    let currentProviders = [];
    const control = createControl({
      root: dir,
      stateDirectory: dir,
      base: store,
      adapters: { discoverProviders: async () => currentProviders },
    });
    try {
      const requested = suggestRoutingFromRoles(
        { planner: 'claude-code', explorer: 'agy', builder: 'codex', reviewer: 'agy' },
        ['claude-code', 'codex', 'agy'],
      );

      // 0 agents installed
      await control.refresh();
      const prefs0 = await control.handle('preference.save', { preferences: { routes: requested } });
      assert.deepEqual(prefs0.routes, {});
      assert.deepEqual(prefs0.pendingRoutes.architecture, ['claude-code', 'gemini', 'codex']);

      // 1 agent installed (codex only)
      currentProviders = [{ id: 'codex', label: 'Codex', mode: 'cli', installed: true, available: true, models: [] }];
      await control.refresh();
      const prefs1 = await control.handle('preference.save', { preferences: { routes: requested } });
      assert.deepEqual(prefs1.routes.implementation, ['codex']);
      assert.deepEqual(prefs1.routes.architecture, ['codex']);
      assert.deepEqual(prefs1.pendingRoutes.architecture, ['claude-code', 'gemini', 'codex']);

      // 3 agents installed
      currentProviders = [
        { id: 'claude-code', label: 'Claude Code', mode: 'cli', installed: true, available: true, models: [] },
        { id: 'codex', label: 'Codex', mode: 'cli', installed: true, available: true, models: [] },
        { id: 'gemini', label: 'Antigravity', mode: 'cli', installed: true, available: true, models: [] },
      ];
      await control.refresh();
      const prefs3 = await control.handle('preference.save', { preferences: { routes: requested } });
      assert.deepEqual(prefs3.routes.architecture, ['claude-code', 'gemini', 'codex']);
      assert.equal(prefs3.pendingRoutes.architecture, undefined);

      // Invalid/garbage slug still rejected
      await assert.rejects(
        () => control.handle('preference.save', { preferences: { routes: { architecture: ['../bad'] } } }),
        (err) => err.statusCode === 400 && err.message === 'Invalid task route',
      );
    } finally {
      await control.close();
      store.close();
    }
  });
});

test('applyWizardPlan advances phases, keeps items independent, supports Try again, and formatFinishTitle is honest', async () => {
  const state = createInitialWizardState({
    helpers: [
      { id: 'claude-code', label: 'Claude Code', state: 'not-installed', catalogId: 'claude-code', autoInstall: true },
      { id: 'codex', label: 'Codex', state: 'not-installed', catalogId: 'codex', autoInstall: true },
    ],
    currentThemeId: 'green-crt',
  });
  state.selectedHelpers = ['claude-code', 'codex'];
  state.useTheme = true;
  state.selectedThemeId = 'nord';

  assert.equal(countPlannedWizardSteps(state, { splitAgentSteps: true }), 5); // 2 install + 2 connect + 1 theme

  const updates = [];
  let codexAttempts = 0;
  const summary = await applyWizardPlan(state, {
    async installHelper(helper, { onPhase }) {
      onPhase('Downloading');
      onPhase('Installing');
      if (helper.id === 'codex') {
        codexAttempts += 1;
        if (codexAttempts === 1) return { ok: false, message: 'Codex install failed once.' };
      }
      return { ok: true };
    },
    async connectHelper(helper, { onPhase }) {
      onPhase('Waiting for you to sign in in your browser');
      if (helper.id === 'claude-code') {
        return { ok: false, pending: true, message: 'Sign in to Claude Code later in Accounts.' };
      }
      return { ok: true };
    },
    async addChatProfile() {},
    async saveRouting() {},
    async installSkill() {},
    async saveTheme() {},
    onStepUpdate: (ev) => updates.push(ev),
  });

  // Independent items: codex failure did not block theme save
  assert.equal(summary.find((s) => s.key === 'theme')?.ok, true);
  assert.ok(updates.some((u) => u.phase === 'Downloading'));
  assert.ok(updates.some((u) => u.phase === 'Installing'));
  assert.ok(updates.some((u) => u.phase === 'Waiting for you to sign in in your browser'));
  assert.ok(updates.some((u) => u.phase === 'Done'));

  // Honest finish: 2 items need attention (claude-code pending sign-in + codex failed install)
  const attention = summary.filter((s) => !s.ok && s.status !== 'skipped');
  assert.equal(attention.length, 2);
  const partialTitle = formatFinishTitle(attention.length);
  assert.equal(partialTitle, 'Almost there: 2 things need attention');
  assert.ok(!/all set/i.test(partialTitle));
  assert.equal(formatFinishTitle(1), 'Almost there: 1 thing needs attention');
  assert.equal(formatFinishTitle(0), WIZARD_COPY.doneTitle);

  // Try again on Codex visibly transitions running -> done
  const codexItem = summary.find((s) => s.key === 'helper-install-codex');
  assert.equal(codexItem?.ok, false);
  const beforeLen = updates.length;
  const retryRes = await codexItem.retry();
  assert.equal(retryRes.ok, true);
  const retryUpdates = updates.slice(beforeLen);
  assert.equal(retryUpdates[0].status, 'running');
  assert.equal(retryUpdates.at(-1).status, 'done');

  // Zero banned jargon in new wizard copy
  for (const val of Object.values(WIZARD_COPY)) {
    if (typeof val === 'string') {
      assert.deepEqual(findBannedJargon(val), [], `Banned jargon in WIZARD_COPY: ${val}`);
    }
  }
});

test('ui-tools.mjs auto-creates a chat panel when autoCreate is true and layout has capacity', async () => {
  const uiTools = await fs.readFile(path.resolve('public', 'ui-tools.mjs'), 'utf8');
  assert.match(uiTools, /attachChatAccountToExistingPane\(id,\s*\{\s*autoCreate\s*=\s*false\s*\}\s*=\s*\{\}\)/);
  assert.ok(uiTools.includes("const created = newPane('chat');"));
  assert.ok(uiTools.includes('addPane(created);'));
  const appMjs = await fs.readFile(path.resolve('public', 'app-setup.mjs'), 'utf8');
  assert.ok(appMjs.includes('autoCreatePane: true'));
});
