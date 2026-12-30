import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { chmodSync, copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import test from 'node:test';
import { defaultAgentRegistry, isAutoApproveAvailable, isHeadlessActive } from '../src/agent-registry.mjs';
import { startWorkspace } from '../src/server.mjs';
import { herdrExecutable } from '../src/terminal-backends.mjs';
import { browserSession } from '../src/test-browser.mjs';
import { findSignInBrowsers, openSignInWindow, saveMuseCookies } from '../src/browser-signin.mjs';
import { findBrowserExecutable } from '../src/browser-path.mjs';
import { discoverProviders, findProviderBinary, providerInvocation, resolveWindowsExeShim } from '../src/providers.mjs';
import { buildInstallInvocation, loadAgentCatalog, onboardAgent, probeAgentSignInStatus } from '../src/onboard.mjs';
import { buildMusterRoster, buildRolePreamble, recommendTeam, resolveTeam } from '../src/project-team.mjs';
import { buildAgentLaunchLine, createWorkbench } from '../src/workbench.mjs';
import { detectCommandAgentHint, resolvePaneAgent } from '../public/pane-terminal-detect.mjs';
import { hasPermissionBypassFlag } from '../public/paste-guard.mjs';
import { normalizeHelperOption } from '../public/guided-setup-logic.mjs';
import { createFirstRun } from '../public/first-run.mjs';

async function withTempDir(prefix, fn) {
  const dir = mkdtempSync(join(resolve(tmpdir()), prefix));
  try {
    return await fn(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 200 });
  }
}

function makeFakeTerminalFactory() {
  const created = [];
  const startTerminal = async ({ cwd, log, terminalName, agentId, approvalMode }) => {
    const inputs = [];
    const session = {
      transport: 'herdr',
      format: 'ansi',
      active: true,
      shellPid: 45000 + created.length,
      identity: Promise.resolve(null),
      log,
      name: terminalName || `fake-${created.length + 1}`,
      adopted: false,
      labels: agentId ? { jk_agent: agentId, jk_mode: approvalMode || 'ask' } : {},
      inputs,
      input(bytes) {
        inputs.push(String(bytes));
        log.append(String(bytes));
      },
      resize() {},
      async stop() { session.active = false; },
    };
    created.push({ cwd, agentId, approvalMode, terminalName: session.name, session });
    return session;
  };
  return { created, startTerminal };
}

test('muse & muse-cli manifests, launch lines, approval flags, resume pattern, and disabled session capture', () => {
  const muse = defaultAgentRegistry.byId.get('muse');
  const museCli = defaultAgentRegistry.byId.get('muse-cli');
  assert.ok(muse, 'muse manifest registered');
  assert.ok(museCli, 'muse-cli manifest registered');

  assert.equal(muse.label, 'Muse Code');
  assert.equal(muse.binary, 'muse');
  assert.deepEqual(muse.launchArgs, ['--approval-mode', 'on-request']);
  assert.equal(muse.session, null, 'Muse Code session ID capture stays off until verified on a signed-in session');
  assert.equal(isHeadlessActive(muse), false);
  assert.equal(isAutoApproveAvailable(muse), true);

  assert.equal(
    buildAgentLaunchLine(muse, 'ask', { env: {}, isWindows: true }),
    "muse '--approval-mode' 'on-request'",
  );
  assert.equal(
    buildAgentLaunchLine(muse, 'auto', { env: {}, isWindows: true }),
    "muse '--approval-mode' 'on-request' '--disable-approval'",
  );
  assert.equal(
    defaultAgentRegistry.matchesResume('muse resume 1564c8e1-f595-4cf0-baad-27c76da9d2c9'),
    true,
  );
  assert.equal(defaultAgentRegistry.matchesResume('muse resume bad;whoami'), false);

  assert.equal(museCli.label, 'muse.ai');
  assert.equal(museCli.binary, 'muse-cli');
  assert.deepEqual(museCli.launchArgs, []);
  assert.equal(museCli.session, null);
  assert.equal(museCli.resumePattern, null);
  assert.equal(isHeadlessActive(museCli), false);
  assert.equal(isAutoApproveAvailable(museCli), false);
  assert.match(museCli.autoApprove?.reason ?? '', /cannot run local commands/i);
  assert.equal(
    buildAgentLaunchLine(museCli, 'ask', { env: {}, isWindows: true }),
    'muse-cli',
  );
  assert.equal(
    buildAgentLaunchLine(museCli, 'auto', { env: {}, isWindows: true }),
    'muse-cli',
    'muse-cli never appends auto-approve flags',
  );

  for (const id of ['muse', 'muse-cli']) {
    assert.throws(
      () => providerInvocation({ providerId: id, prompt: 'hello', registry: defaultAgentRegistry }),
      /manual browser handoff/i,
    );
  }
});

test('shipped catalog: Muse Code official installer, pinned PyPI muse-cli, unofficial any-browser sign-in', async () => {
  const { entries, invalid } = await loadAgentCatalog();
  assert.deepEqual(invalid, []);
  const muse = entries.find((e) => e.id === 'muse');
  const museCli = entries.find((e) => e.id === 'muse-cli');
  assert.equal(muse?.autoInstall, true);
  assert.equal(muse?.install?.win32, 'irm https://dev.meta.ai/install.ps1 | iex');
  assert.equal(muse?.signIn?.login?.join(' '), 'login');
  assert.equal(museCli?.autoInstall, true);
  assert.equal(museCli?.prerequisite, 'python');
  assert.match(museCli?.install?.win32 ?? '', /venv .*muse-cli.*pip(\.exe"|) .*install muse-cli==0\.3\.39|venv .*muse-cli.*install muse-cli==0\.3\.39/);
  assert.match(museCli?.install?.darwin ?? '', /venv .*muse-cli.*pip(\.exe"|) .*install muse-cli==0\.3\.39|venv .*muse-cli.*install muse-cli==0\.3\.39/);
  assert.match(museCli?.install?.linux ?? '', /venv .*muse-cli.*pip(\.exe"|) .*install muse-cli==0\.3\.39|venv .*muse-cli.*install muse-cli==0\.3\.39/);
  assert.equal(JSON.stringify(museCli?.install ?? {}).includes('dev.meta.ai'), false);
  assert.match(museCli?.install?.win32 ?? '', /irm https:\/\/bun\.sh\/install\.ps1 \| iex/);
  assert.deepEqual(museCli?.signIn?.login, ['auth', 'export']);
  assert.deepEqual(museCli?.signIn?.status, ['status']);
  assert.equal(museCli?.signIn?.openUrl, 'https://muse.ai/');
  assert.equal(museCli?.signIn?.browser, 'any');
  assert.match(museCli?.planNote ?? '', /unofficial/i);
  assert.doesNotMatch(museCli?.planNote ?? '', /Firefox/);
  assert.match(museCli?.caveats?.join(' ') ?? '', /Python/);

  const museWin = buildInstallInvocation(muse.install.win32, { platform: 'win32' });
  assert.equal(museWin.cmd, 'powershell.exe');
  assert.equal(museWin.args[3], 'irm https://dev.meta.ai/install.ps1 | iex');
  const cliWin = buildInstallInvocation(museCli.install.win32, { platform: 'win32' });
  assert.match(cliWin.args[3], /muse-cli==0\.3\.39/);
  const fromPwsh = buildInstallInvocation(museCli.install.win32, { platform: 'win32', env: { PSModulePath: 'C:\\pwsh7\\Modules' } });
  assert.equal('PSModulePath' in fromPwsh.env, false);
  assert.equal(/githubusercontent/.test(cliWin.args[3]), false);

  const firstRun = readFileSync(new URL('../public/first-run.mjs', import.meta.url), 'utf8');
  assert.match(firstRun, /const AGENTS = \['claude', 'codex', 'agy', 'grok', 'muse', 'muse-cli'\]/);
  assert.equal(normalizeHelperOption({ id: 'muse-cli', label: 'muse.ai', shipped: true, autoInstall: true }).catalogId, 'muse-cli');
  assert.equal(normalizeHelperOption({ id: 'muse-cli', label: 'muse.ai' }).description.includes('Unofficial'), true);
});

test('fake install and sign-in for Muse Code and muse-cli never launch the real tools', { skip: process.platform !== 'win32' }, async () => {
  await withTempDir('jk-muse-onboard-', async (dir) => {
    const prevMux = process.env.MUX_HOME;
    process.env.MUX_HOME = dir;
    try {
      for (const id of ['muse', 'muse-cli']) {
        const { entries } = await loadAgentCatalog();
        const entry = entries.find((e) => e.id === id);
        let installed = false;
        let signedIn = false;
        const installerCalls = [];
        const launcherCalls = [];
        const res = await onboardAgent({
          entry: { ...entry, prerequisite: null },
          force: false,
          mode: 'full',
          pollIntervalMs: 20,
          ttyFallbackDelayMs: 0,
          browserFinder: async () => [{ kind: 'firefox', path: 'C:\\Program Files\\Mozilla Firefox\\firefox.exe', label: 'Firefox' }],
          firefoxOpener: async (cmd, url) => { launcherCalls.push({ cmd, args: [url] }); },
          resolver: () => installed
            ? { command: `fake-${id}`, prefixArgs: [], installed: true, error: null }
            : { command: null, prefixArgs: [], installed: false, error: 'not found' },
          installer: async ({ platform }) => {
            installerCalls.push(entry.install[platform] || entry.install.win32);
            installed = true;
            return { code: 0, stdout: 'installed', stderr: '' };
          },
          launcher: async (cmd, args) => {
            launcherCalls.push({ cmd, args: [...args] });
            if (String(cmd).includes('Firefox')) return { code: 0, stdout: '', stderr: '' };
            if (args.includes('--version')) return { code: 0, stdout: `${id} 1.0.0\n`, stderr: '' };
            if (args.includes('--help')) return { code: 0, stdout: 'Usage\n', stderr: '' };
            if (args.includes('status')) {
              return { code: 0, stdout: `${JSON.stringify({ authenticated: signedIn })}\n`, stderr: '' };
            }
            if (args.includes('login') || args.includes('auth')) {
              signedIn = true;
              return { code: 0, stdout: 'ok', stderr: '' };
            }
            return { code: 0, stdout: '', stderr: '' };
          },
        });
        assert.equal(res.ok, true, res.error);
        assert.equal(installerCalls.length, 1);
        assert.equal(String(installerCalls[0]).includes('muse login'), false);
        assert.equal(String(installerCalls[0]).includes('muse-cli auth'), false);
        assert.equal(launcherCalls.some((c) => String(c.cmd).includes('install.ps1')), false);
        if (id === 'muse') {
          assert.equal(launcherCalls.some((c) => c.args.includes('login')), true);
          assert.equal(res.ok, true);
        } else {
          assert.equal(launcherCalls.some((c) => String(c.cmd).includes('Firefox') && c.args.some((arg) => arg === 'https://muse.ai/')), true);
          assert.equal(launcherCalls.some((c) => c.args.includes('auth') && c.args.includes('export')), true);
          assert.equal(launcherCalls.some((c) => c.args.includes('status')), true);
        }
      }

      const unsignedMuse = await onboardAgent({
        entry: { ...(await loadAgentCatalog()).entries.find((e) => e.id === 'muse'), prerequisite: null },
        force: false,
        mode: 'full',
        pollIntervalMs: 20,
        ttyFallbackDelayMs: 0,
        signInTimeoutMs: 80,
        resolver: () => ({ command: 'fake-muse', prefixArgs: [], installed: true, error: null }),
        installer: async () => { throw new Error('must not install'); },
        launcher: async (_cmd, args) => {
          if (args.includes('--version')) return { code: 0, stdout: 'muse 1.0.0\n', stderr: '' };
          if (args.includes('--help')) return { code: 0, stdout: 'Usage\n', stderr: '' };
          if (args.includes('login')) return { code: 1, stdout: '', stderr: 'not signed in' };
          return { code: 1, stdout: '', stderr: 'not signed in' };
        },
      });
      assert.equal(unsignedMuse.ok, false);
      assert.equal(unsignedMuse.phase, 'sign-in');
    } finally {
      if (prevMux === undefined) delete process.env.MUX_HOME;
      else process.env.MUX_HOME = prevMux;
    }
  });

  const signIn = await probeAgentSignInStatus(
    { binary: 'muse-cli', signIn: { login: ['auth', 'export', '--browser', 'firefox'], status: ['status'] } },
    { command: 'fake-muse-cli', prefixArgs: [] },
    { launcher: async (_cmd, args) => {
      assert.deepEqual(args, ['status']);
      return { code: 0, stdout: '{"authenticated":false}\n', stderr: '' };
    } },
  );
  assert.equal(signIn.signInState, 'sign_in_needed');
  assert.equal(signIn.signInCommand, 'muse-cli auth export --browser firefox');
});

test('Windows .muse-version binary lookup, .cmd exe-shim resolution, and terminalCli provider discovery', { skip: process.platform !== 'win32' }, async () => {
  await withTempDir('jk-muse-bin-', async (dir) => {
    const exeTarget = join(dir, 'Scripts', 'muse-cli.exe');
    mkdirSync(join(dir, 'Scripts'), { recursive: true });
    writeFileSync(exeTarget, 'stub', 'utf8');
    const shimPath = join(dir, 'bin', 'muse-cli.cmd');
    mkdirSync(join(dir, 'bin'), { recursive: true });

    const prevLocal = process.env.LOCALAPPDATA;
    process.env.LOCALAPPDATA = dir;
    try {
      const resolved = resolveWindowsExeShim(
        shimPath,
        '@echo off\r\n@"%LOCALAPPDATA%\\Scripts\\muse-cli.exe" %*\r\n',
        { platform: 'win32' },
      );
      assert.equal(resolved?.command, exeTarget);
      assert.deepEqual(resolved?.prefixArgs, []);
    } finally {
      if (prevLocal === undefined) delete process.env.LOCALAPPDATA;
      else process.env.LOCALAPPDATA = prevLocal;
    }

    assert.equal(
      resolveWindowsExeShim(shimPath, '@"%~dp0\\..\\..\\evil.exe" %*', { exists: () => true, platform: 'win32' }),
      null,
      'rejects parent traversal',
    );
    assert.equal(
      resolveWindowsExeShim(shimPath, '@"\\\\attacker\\share\\evil.exe" %*', { exists: () => true, platform: 'win32' }),
      null,
      'rejects UNC path',
    );

    if (process.platform === 'win32') {
      const museDir = join(dir, 'muse-install');
      mkdirSync(museDir, { recursive: true });
      writeFileSync(join(museDir, 'muse.cmd'), '@echo off\r\n', 'utf8');
      writeFileSync(join(museDir, '.muse-version'), '1.5.5-R11585.1\n', 'utf8');
      const fakeNative = join(museDir, 'muse-bin-1.5.5-R11585.1.exe');
      copyFileSync(process.execPath, fakeNative);

      const prevPath = process.env.PATH;
      process.env.PATH = museDir;
      try {
        const found = findProviderBinary('muse', defaultAgentRegistry);
        assert.equal(found, fakeNative, 'resolves active muse-bin-<version>.exe from .muse-version');
      } finally {
        process.env.PATH = prevPath;
      }
    } else {
      const binDir = join(dir, 'posix-bin');
      mkdirSync(binDir, { recursive: true });
      for (const [name, ver] of [['muse', 'Muse Code 1.5.5'], ['muse-cli', 'muse-cli 0.3.39']]) {
        const p = join(binDir, name);
        writeFileSync(p, `#!/bin/sh\necho "${ver}"\n`, 'utf8');
        chmodSync(p, 0o755);
      }
      const prevPath = process.env.PATH;
      process.env.PATH = `${binDir}:${prevPath || ''}`;
      try {
        const catalog = await discoverProviders({ refresh: true, registry: defaultAgentRegistry });
        const museEntry = catalog.find((p) => p.id === 'muse');
        const museCliEntry = catalog.find((p) => p.id === 'muse-cli');
        assert.equal(museEntry?.terminalCli, true);
        assert.equal(museEntry?.mode, 'manual');
        assert.equal(museEntry?.available, true);
        assert.equal(museCliEntry?.terminalCli, true);
        assert.equal(museCliEntry?.available, true);
      } finally {
        process.env.PATH = prevPath;
      }
    }
  });
});

test('command/banner detection, permission-bypass flags, project team, and cloud-safe muse-cli muster brief', async () => {
  assert.equal(detectCommandAgentHint('muse'), 'muse');
  assert.equal(detectCommandAgentHint('muse --approval-mode on-request'), 'muse');
  assert.equal(detectCommandAgentHint('muse-cli chat'), 'muse-cli');
  assert.equal(detectCommandAgentHint('muse-cli.cmd chat'), 'muse-cli');
  assert.equal(detectCommandAgentHint('museum'), undefined);

  const banners = { muse: /\bMuse Code\b/, 'muse-cli': /^You: / };
  assert.equal(resolvePaneAgent({ rows: ['Muse Code 1.5.5'], agentBanners: banners }).agent, 'muse');
  assert.equal(resolvePaneAgent({ rows: ['You: '], agentBanners: banners }).agent, 'muse-cli');

  assert.equal(hasPermissionBypassFlag("muse '--approval-mode' 'on-request'"), false);
  assert.equal(hasPermissionBypassFlag("muse '--approval-mode' 'on-request' '--disable-approval'"), true);
  assert.equal(hasPermissionBypassFlag('muse --approval-mode never'), true);
  assert.equal(hasPermissionBypassFlag('muse --yolo'), true);

  const withMuseCli = recommendTeam(['claude', 'muse-cli']);
  for (const role of ['orchestrator', 'planner', 'builder', 'explorer', 'reviewer']) {
    assert.notEqual(withMuseCli.team[role], 'muse-cli', `muse-cli must not be auto-assigned to ${role}`);
  }
  const withMuseCode = recommendTeam(['claude', 'muse']);
  assert.equal(withMuseCode.team.orchestrator, 'claude');
  assert.equal(withMuseCode.team.builder, 'claude');
  assert.equal(withMuseCode.team.reviewer, 'muse');

  const roles = resolveTeam({
    profile: {
      agents: ['claude', 'muse', 'muse-cli'],
      team: { enabled: true, orchestrator: 'claude', builder: 'muse', researcher: 'muse-cli' },
    },
    registry: defaultAgentRegistry,
  });
  const roster = buildMusterRoster({ roles, project: 'demo', profile: { agents: ['claude', 'muse', 'muse-cli'], team: { enabled: true } } });
  assert.match(roster, /muse-cli send/);

  const cloudBrief = buildRolePreamble({ roles: ['researcher'], project: 'demo', profile: {}, agentId: 'muse-cli' });
  assert.match(cloudBrief, /cannot read local files or run commands/);
  assert.doesNotMatch(cloudBrief, /Read your charter now/);

  await withTempDir('jk-muse-wb-', async (dir) => {
    const root = join(dir, 'project');
    const stateDirectory = join(dir, 'state');
    mkdirSync(root, { recursive: true });
    mkdirSync(stateDirectory, { recursive: true });
    writeFileSync(
      join(root, 'jackalope.toml'),
      'agents = ["claude", "muse", "muse-cli"]\n[team]\nenabled = true\norchestrator = "claude"\nbuilder = "muse"\nresearcher = "muse-cli"\n',
      'utf8',
    );
    const { created, startTerminal } = makeFakeTerminalFactory();
    const wb = createWorkbench({
      root,
      stateDirectory,
      startTerminal,
      agentInstalled: (id) => ['claude', 'muse', 'muse-cli'].includes(id),
      roleDelivery: { delayMs: 5, maxWaitMs: 15, pollMs: 5 },
    });
    try {
      const team = await wb.handle('tool.teamGet', {});
      const ids = team.agents.map((a) => [a.id, a.label]);
      assert.ok(ids.some(([id, label]) => id === 'muse' && label === 'Muse Code'));
      assert.ok(ids.some(([id, label]) => id === 'muse-cli' && label === 'muse.ai'));

      await assert.rejects(
        wb.handle('tool.projectApprovalSet', { agentId: 'muse-cli', mode: 'auto', confirmed: true }),
        /cannot run local commands/i,
      );

      const museTerm = await wb.handle('tool.terminalStart', { agent: 'muse' });
      const museCliTerm = await wb.handle('tool.terminalStart', { agent: 'muse-cli' });
      assert.equal(museTerm.terminalName, 'project-muse');
      assert.equal(museCliTerm.terminalName, 'project-muse-cli');
      assert.equal(museTerm.approvalMode, 'ask');
      assert.equal(museTerm.conversation, null);
      assert.equal(museCliTerm.conversation, null);

      await new Promise((r) => setTimeout(r, 40));
      assert.match(created[0].session.inputs[0], /muse '--approval-mode' 'on-request'/);
      assert.match(created[1].session.inputs[0], /^muse-cli\r/m);
      assert.match(created[1].session.inputs[1] ?? '', /cannot read local files or run commands/);

      const musterText = readFileSync(join(root, '.agent', 'muster.md'), 'utf8');
      assert.match(musterText, /\| Builder \| muse \|/);
      assert.match(musterText, /\| Researcher \| muse-cli \|/);
      assert.match(musterText, /muse-cli send/);
    } finally {
      await wb.close();
    }
  });
});

function fakeFirstRun(overrides = {}) {
  class Node {
    constructor(tag) { this.tagName = tag; this.children = []; this.handlers = {}; this.dataset = {}; this.textContent = ''; this.open = false; }
    append(...nodes) { this.children.push(...nodes); }
    replaceChildren(...nodes) { this.children = nodes; }
    setAttribute() {}
    addEventListener(type, fn) { this.handlers[type] = fn; }
    click() { this.handlers.click?.(); }
    showModal() { this.open = true; }
    close() { this.open = false; }
    focus() {}
  }
  const dialog = new Node('dialog');
  const original = globalThis.document;
  globalThis.document = { getElementById: () => dialog, createElement: tag => new Node(tag) };
  const deps = { loadHelpers: async () => [{ id: 'muse-cli', label: 'muse.ai', state: 'installed', autoInstall: false }],
    startHistory: async () => {}, onComplete() {}, openAgents: async () => {}, ...overrides };
  const ui = createFirstRun(deps);
  const find = (text, node = dialog) => node.textContent === text ? node : node.children.map(child => find(text, child)).find(Boolean);
  return { ui, dialog, find, restore() { globalThis.document = original; } };
}

async function firstRunAgentStep(fixture) {
  fixture.ui.open();
  await new Promise(resolve => setImmediate(resolve));
  fixture.find('Use this folder').click();
  await new Promise(resolve => setImmediate(resolve));
}

test('fake Connect: browser opener is separate from the timed CLI launcher', async () => {
  await withTempDir('jk-muse-open-', async dir => {
    const old = process.env.MUX_HOME; process.env.MUX_HOME = dir;
    try {
      const entry = (await loadAgentCatalog()).entries.find(e => e.id === 'muse-cli');
      const calls = [];
      let loggedIn = false;
      const result = await onboardAgent({ entry: { ...entry, prerequisite: null }, pollIntervalMs: 20,
        browserFinder: async () => [{ kind: 'firefox', path: 'fake-firefox', label: 'Firefox' }], firefoxOpener: async (binary, url) => calls.push(['open', binary, url]),
        resolver: () => ({ command: 'fake-cli', prefixArgs: [], installed: true }),
        launcher: async (binary, args) => { calls.push(['cli', binary, ...args]); if (args.includes('export')) loggedIn = true; return { code: 0, stdout: JSON.stringify({ authenticated: loggedIn }), stderr: '' }; },
      });
      assert.equal(result.ok, true);
      assert.equal(calls.filter(c => c[0] === 'open').length, 1);
      assert.equal(calls.some(c => c[0] === 'cli' && c[1] === 'fake-firefox'), false);
    } finally { if (old === undefined) delete process.env.MUX_HOME; else process.env.MUX_HOME = old; }
  });
});

test('fake Connect: retry export after browser login and confirm status', async () => {
  await withTempDir('jk-muse-retry-', async dir => {
    const old = process.env.MUX_HOME; process.env.MUX_HOME = dir;
    try {
      const entry = (await loadAgentCatalog()).entries.find(e => e.id === 'muse-cli');
      let attempts = 0;
      const result = await onboardAgent({ entry: { ...entry, prerequisite: null }, pollIntervalMs: 20, signInTimeoutMs: 1000,
        browserFinder: async () => [{ kind: 'firefox', path: 'fake-firefox', label: 'Firefox' }], firefoxOpener: async () => {},
        resolver: () => ({ command: 'fake-cli', prefixArgs: [], installed: true }),
        launcher: async (_binary, args) => {
          if (args.includes('export')) return { code: ++attempts === 1 ? 1 : 0, stdout: '', stderr: '' };
          return { code: 0, stdout: JSON.stringify({ authenticated: attempts >= 2 }), stderr: '' };
        },
      });
      assert.equal(result.ok, true);
      assert.equal(attempts, 2);
    } finally { if (old === undefined) delete process.env.MUX_HOME; else process.env.MUX_HOME = old; }
  });
});

test('fake Connect: confirmation cannot approve a failed Muse Code login', async () => {
  const entry = (await loadAgentCatalog()).entries.find(e => e.id === 'muse');
  const result = await onboardAgent({ entry: { ...entry, prerequisite: null }, signInTimeoutMs: 100, pollIntervalMs: 20,
    resolver: () => ({ command: 'fake-muse', prefixArgs: [], installed: true }), waitForConfirmation: async () => {},
    launcher: async () => ({ code: 1, stdout: '', stderr: 'login failed' }),
  });
  assert.equal(result.ok, false);
  assert.equal(result.phase, 'sign-in');
});

test('fake first run: installed muse.ai still exposes Connect without starting it', async () => {
  let connects = 0;
  const fixture = fakeFirstRun({ connectHelper: async () => { connects++; return { ok: false }; } });
  try { await firstRunAgentStep(fixture); assert.ok(fixture.find('Connect')); assert.equal(connects, 0); }
  finally { fixture.restore(); }
});

test('fake first run: cancel aborts an active Connect', async () => {
  let signal;
  const fixture = fakeFirstRun({ connectHelper: (_helper, opts) => { signal = opts.signal; return new Promise(resolve => signal.addEventListener('abort', () => resolve({ ok: false }), { once: true })); } });
  try {
    await firstRunAgentStep(fixture);
    fixture.find('Connect').click();
    await new Promise(resolve => setImmediate(resolve));
    fixture.find('Cancel connection').click();
    assert.equal(signal.aborted, true);
    await new Promise(resolve => setImmediate(resolve));
  } finally { fixture.restore(); }
});

test('fake Connect: a Chromium browser signs in through its own window, which is then closed', async () => {
  const entry = (await loadAgentCatalog()).entries.find(e => e.id === 'muse-cli');
  let reads = 0, closed = 0, saved = false;
  const opened = [];
  const result = await onboardAgent({ entry: { ...entry, prerequisite: null }, pollIntervalMs: 20, browserPreference: 'brave',
    browserFinder: async ({ preference }) => { assert.equal(preference, 'brave'); return [{ kind: 'chromium', path: 'broken', label: 'Brave' }, { kind: 'chromium', path: 'fake-edge', label: 'Edge' }]; },
    signInWindowOpener: async (path) => {
      if (path === 'broken') throw new Error('no window');
      opened.push(path);
      return { cookies: async () => [++reads], close: async () => { closed++; } };
    },
    cookieSaver: async ([read]) => { saved = read > 1; return saved; },
    resolver: () => ({ command: 'fake-cli', prefixArgs: [], installed: true }),
    launcher: async (_binary, args) => {
      assert.equal(args.includes('export'), false);
      return { code: 0, stdout: JSON.stringify({ authenticated: saved }), stderr: '' };
    },
  });
  assert.equal(result.ok, true, result.error);
  assert.deepEqual(opened, ['fake-edge']);
  assert.equal(closed, 1);
});

test('sign-in browsers: the selected or default browser comes first', async () => {
  const env = { PROGRAMFILES: 'C:\\PF' };
  const edge = 'C:\\PF\\Microsoft\\Edge\\Application\\msedge.exe';
  const brave = 'C:\\PF\\BraveSoftware\\Brave-Browser\\Application\\brave.exe';
  const exists = path => path === edge || path === brave;
  const picked = await findSignInBrowsers({ preference: 'brave', platform: 'win32', env, exists });
  assert.deepEqual(picked.map(b => b.label), ['Brave', 'Edge']);
  const run = async (_file, args) => ({ stdout: args.includes('ProgId') ? '    ProgId    REG_SZ    VivaldiHTM' : '    (Default)    REG_SZ    "C:\\V\\vivaldi.exe" -- "%1"' });
  const fallback = await findSignInBrowsers({ platform: 'win32', env, exists, run });
  assert.deepEqual(fallback.map(b => b.label), ['vivaldi', 'Edge', 'Brave']);
});

test('only a muse.ai login is saved for muse-cli', async () => {
  await withTempDir('jk-muse-cookie-', async dir => {
    const file = join(dir, 'muse-cli', 'cookies.txt');
    assert.equal(await saveMuseCookies([{ domain: 'muse.ai', name: 'other', value: 'x' }], { file }), false);
    assert.equal(await saveMuseCookies([
      { domain: '.muse.ai', name: 'hatch_sess', value: 'abc', expires: -1 },
      { domain: 'example.com', name: 'secret', value: 'no' },
    ], { file }), true);
    assert.equal(readFileSync(file, 'utf8'), 'hatch_sess=abc\n');
  });
});

test('a real sign-in window hands back cookies and closes', { skip: process.platform !== 'win32' }, async () => {
  const executable = findBrowserExecutable({ allowMissing: true });
  if (!executable) return;
  const signInWindow = await openSignInWindow(executable, 'about:blank', { args: ['--headless=new'] });
  try { assert.ok(Array.isArray(await signInWindow.cookies())); }
  finally { await signInWindow.close(); }
});

const noHc = process.platform !== 'win32' ? 'Windows only'
  : spawnSync(herdrExecutable(), ['--version'], { windowsHide: true }).status !== 0 && 'hc is not installed';

test('headless Edge UI + hc reachability: Muse Code and muse.ai appear in Open agent terminals and Project team with their SVG marks, and teammates reach them via hc', { skip: noHc, timeout: 90000 }, async () => {
  await withTempDir('jk-muse-ui-', async (dir) => {
    const workspaceRoot = join(dir, 'workspace');
    const stateDirectory = join(dir, 'state');
    const shimDir = join(dir, 'fake-muse');
    for (const d of [workspaceRoot, stateDirectory, shimDir]) mkdirSync(d, { recursive: true });

    // Fake isolated shims so neither real `muse` nor real `muse-cli` is ever invoked or prompted.
    writeFileSync(join(shimDir, 'muse-repl.mjs'), [
      "process.stdout.write('Muse Code 1.5.5 ' + process.argv.slice(2).join(' ') + '\\n> ');",
      "process.stdin.setEncoding('utf8');",
      "let buf = '';",
      "process.stdin.on('data', (chunk) => {",
      "  buf += chunk;",
      "  const lines = buf.split(/\\r?\\n/);",
      "  buf = lines.pop() ?? '';",
      "  for (const line of lines) {",
      "    if (line.trim() === '/exit') process.exit(0);",
      "    if (line.trim()) process.stdout.write('MUSE-CODE-REPLY:' + line.trim() + '\\n> ');",
      "  }",
      "});",
    ].join('\n'), 'utf8');
    writeFileSync(join(shimDir, 'muse.cmd'), `@echo off\r\n"${process.execPath}" "%~dp0muse-repl.mjs" %*\r\n`, 'utf8');

    writeFileSync(join(shimDir, 'muse-cli-repl.mjs'), [
      "process.stdout.write('muse.ai (' + process.argv.slice(2).join(' ') + ')\\nYou: ');",
      "process.stdin.setEncoding('utf8');",
      "let buf = '';",
      "process.stdin.on('data', (chunk) => {",
      "  buf += chunk;",
      "  const lines = buf.split(/\\r?\\n/);",
      "  buf = lines.pop() ?? '';",
      "  for (const line of lines) {",
      "    if (line.trim() === '/exit') process.exit(0);",
      "    if (line.trim()) setTimeout(() => process.stdout.write('MUSE-AI-REPLY:' + line.trim() + '\\nYou: '), 80);",
      "  }",
      "});",
    ].join('\n'), 'utf8');
    writeFileSync(join(shimDir, 'muse-cli.cmd'), `@echo off\r\n"${process.execPath}" "%~dp0muse-cli-repl.mjs" %*\r\n`, 'utf8');

    const prevPath = process.env.PATH;
    process.env.PATH = `${shimDir};${prevPath || ''}`;
    const runtime = await startWorkspace({
      port: 0,
      workspaceRoot,
      stateDirectory,
      muxAccountsFile: join(dir, 'mux', 'accounts.toml'),
      updateCacheFile: join(dir, 'u.json'),
      adapters: {
        discoverProviders: async () => [
          { id: 'muse', label: 'Muse Code', mode: 'manual', terminalCli: true, installed: true, available: true, version: 'Muse Code 1.5.5', models: [], modelDetails: [], plan: null, supportsWorkspaceWrite: false },
          { id: 'muse-cli', label: 'muse.ai', mode: 'manual', terminalCli: true, installed: true, available: true, version: 'muse-cli 0.3.39', models: [], modelDetails: [], plan: null, supportsWorkspaceWrite: false },
        ],
      },
    });
    let browser;
    try {
      for (const svgPath of ['/assets/agents/muse.svg', '/assets/agents/muse-cli.svg']) {
        const res = await fetch(new URL(svgPath, runtime.bootstrapUrl));
        assert.equal(res.status, 200, `${svgPath} served`);
        assert.match(res.headers.get('content-type') ?? '', /image\/svg\+xml/);
      }

      browser = await browserSession(join(dir, 'edge'));
      const { cdp, evaluate, wait } = browser;
      await cdp('Page.addScriptToEvaluateOnNewDocument', {
        source: `
          try {
            localStorage.setItem('jackalope-setup-choice', 'skipped');
            localStorage.setItem('jackalope-skip-splash', 'true');
          } catch {}
        `,
      });
      await cdp('Emulation.setDeviceMetricsOverride', { width: 1360, height: 860, deviceScaleFactor: 1, mobile: false });
      await cdp('Page.navigate', { url: runtime.bootstrapUrl });
      await wait('Boolean(document.querySelector(".sidebar-row[aria-current=true]"))', 'range row mounted');

      // 1. Project team dialog lists both Muse Code and muse.ai
      await evaluate(`document.querySelector('.sidebar-row[aria-current=true]').dispatchEvent(new MouseEvent('contextmenu',{bubbles:true,cancelable:true,button:2,clientX:100,clientY:200}))`);
      await wait(`Boolean([...document.querySelectorAll('button')].find(b => b.textContent === 'Project team' && !b.hidden))`, 'Project team menu item');
      await evaluate(`[...document.querySelectorAll('button')].find(b => b.textContent === 'Project team' && !b.hidden).click()`);
      await wait('document.getElementById("jackalope-team-dialog")?.open === true', 'Project team dialog opened');
      const teamOptions = await evaluate(`[...document.querySelector('#jackalope-team-dialog select[aria-label="Builder agent"]').options].map(o => [o.value, o.textContent])`);
      assert.ok(teamOptions.some(([v, t]) => v === 'muse' && t === 'Muse Code'), 'Muse Code in Project team');
      assert.ok(teamOptions.some(([v, t]) => v === 'muse-cli' && t === 'muse.ai'), 'muse.ai in Project team');
      await evaluate(`document.getElementById('jackalope-team-dialog').close()`);

      // 2. Open agent terminals dialog lists both Muse Code (Ask me default) and muse.ai (auto-approve unavailable)
      await evaluate(`document.querySelector('.sidebar-row[aria-current=true]').dispatchEvent(new MouseEvent('contextmenu',{bubbles:true,cancelable:true,button:2,clientX:100,clientY:200}))`);
      await wait(`Boolean([...document.querySelectorAll('button')].find(b => b.textContent === 'Open agent terminals' && !b.hidden))`, 'Open agent terminals menu item');
      await evaluate(`[...document.querySelectorAll('button')].find(b => b.textContent === 'Open agent terminals' && !b.hidden).click()`);
      await wait('document.getElementById("jackalope-open-terminals-dialog")?.open === true', 'Open agent terminals dialog opened');
      const dialogRows = await evaluate(`[...document.querySelectorAll('#jackalope-open-terminals-dialog .agent-check-row')].map(r => ({
        text: r.querySelector('label')?.textContent?.trim(),
        selectValue: r.querySelector('select')?.value ?? null,
      }))`);
      assert.deepEqual(dialogRows, [
        { text: 'Muse Code', selectValue: 'ask' },
        { text: 'muse.ai', selectValue: 'ask' },
      ]);
      await evaluate(`[...document.querySelectorAll('#jackalope-open-terminals-dialog button')].find(b => b.textContent === 'Open terminals').click()`);

      // 3. Both terminals open with their distinct SVG marks and labels, and are reachable via hc
      await wait(`document.querySelectorAll('img.agent-mark[data-agent="muse"]').length >= 1 && document.querySelectorAll('img.agent-mark[data-agent="muse-cli"]').length >= 1`, 'Muse Code and muse.ai SVG marks rendered');

      const exe = herdrExecutable();
      let museTarget = null;
      let museCliTarget = null;
      for (let tries = 0; tries < 40 && (!museTarget || !museCliTarget); tries += 1) {
        await new Promise((r) => setTimeout(r, 250));
        const ls = JSON.parse(execFileSync(exe, ['ls', '--json'], { encoding: 'utf8' }));
        const list = Array.isArray(ls) ? ls : (ls.terminals ?? []);
        museTarget = list.find((t) => t.state === 'live' && t.name === 'workspace-muse' && resolve(t.cwd || '').toLowerCase() === resolve(workspaceRoot).toLowerCase());
        museCliTarget = list.find((t) => t.state === 'live' && t.name === 'workspace-muse-cli' && resolve(t.cwd || '').toLowerCase() === resolve(workspaceRoot).toLowerCase());
      }
      assert.ok(museTarget, 'Muse Code terminal visible in hc ls');
      assert.ok(museCliTarget, 'muse.ai terminal visible in hc ls');

      // Wait for initial REPL prompts to finish appearing before sending via hc
      for (let tries = 0; tries < 30; tries += 1) {
        const screen = execFileSync(exe, ['read', museCliTarget.name], { encoding: 'utf8' });
        if (screen.includes('You: ')) break;
        await new Promise((r) => setTimeout(r, 200));
      }
      for (let tries = 0; tries < 30; tries += 1) {
        const screen = execFileSync(exe, ['read', museTarget.name], { encoding: 'utf8' });
        if (screen.includes('Muse Code 1.5.5 --approval-mode on-request')) break;
        await new Promise((r) => setTimeout(r, 200));
      }

      // Teammate sends prompt to muse.ai (`muse-cli chat`) and waits on "You: " via hc
      execFileSync(exe, ['send', '--json', museCliTarget.name, 'ping-muse-ai']);
      // The fake tools answer faster than `hc wait` can start listening, so read until the reply shows.
      const readUntil = async (name, reply) => {
        let screen = '';
        for (let tries = 0; tries < 50 && !screen.includes(reply); tries += 1) {
          await new Promise((r) => setTimeout(r, 200));
          screen = execFileSync(exe, ['read', name], { encoding: 'utf8' });
        }
        assert.ok(screen.includes(reply), `${name} replied through hc`);
      };
      await readUntil(museCliTarget.name, 'MUSE-AI-REPLY:ping-muse-ai');

      // Teammate sends prompt to Muse Code (`muse --approval-mode on-request`) and reads reply via hc
      execFileSync(exe, ['send', '--json', museTarget.name, 'ping-muse-code']);
      await readUntil(museTarget.name, 'MUSE-CODE-REPLY:ping-muse-code');

      assert.deepEqual(browser.errors, []);
      const activeList = await evaluate(`fetch('/api/control', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'tool.terminalList' }) }).then(r => r.json()).then(d => d.result || [])`);
      for (const t of activeList) {
        await evaluate(`fetch('/api/control', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'tool.terminalStop', id: ${JSON.stringify(t.id)} }) })`);
      }
    } finally {
      process.env.PATH = prevPath;
      if (browser) await browser.close();
      await runtime.close();
    }
  });
});
