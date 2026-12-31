import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { isPrerequisiteAvailable, loadAgentCatalog, onboardAgent } from '../src/onboard.mjs';
import { findProviderBinary } from '../src/providers.mjs';
import { applyWizardPlan, createInitialWizardState } from '../public/guided-setup-logic.mjs';
import { startWorkspace } from '../src/server.mjs';
import { browserSession } from '../src/test-browser.mjs';
import { removeTemp } from './remove-temp.mjs';

async function withTempDir(prefix, fn) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
  try {
    return await fn(dir);
  } finally {
    await removeTemp(dir);
  }
}

test('shipped catalog enables verified autoInstall for Claude Code, Codex, and Antigravity; user catalog never auto-installs', async () => {
  await withTempDir('jk-cat-install-', async (dir) => {
    const prevMuxHome = process.env.MUX_HOME;
    process.env.MUX_HOME = dir;
    try {
      await fs.writeFile(
        path.join(dir, 'agent-catalog.json'),
        JSON.stringify([
          {
            id: 'user-tool',
            label: 'User Tool',
            vendor: 'User',
            binary: 'user-tool',
            providerId: 'user-tool',
            planNote: 'User account',
            install: { win32: 'echo fake', darwin: 'echo fake', linux: 'echo fake' },
            docsUrl: 'https://example.com/user-tool',
            autoInstall: true,
            knownPaths: {},
            signIn: null,
            personalAccounts: true,
            recipe: null,
            defaults: { preset: 'everything', placement: 'secondary', subscriptionLabel: 'User', tier: 'free' },
            caveats: [],
            status: 'supported',
          },
        ]),
        'utf8',
      );

      const { entries, invalid } = await loadAgentCatalog();
      assert.deepEqual(invalid, []);

      const claude = entries.find((e) => e.id === 'claude-code');
      const codex = entries.find((e) => e.id === 'codex');
      const agy = entries.find((e) => e.id === 'agy');
      const userTool = entries.find((e) => e.id === 'user-tool');

      assert.equal(claude?.autoInstall, true);
      assert.equal(codex?.autoInstall, true);
      assert.equal(codex?.prerequisite, 'npm');
      assert.equal(codex?.install?.win32, 'npm install -g --prefix "$env:LOCALAPPDATA\\Jackalope\\tools" @openai/codex@0.179.0');
      assert.equal(codex?.docsUrl, 'https://developers.openai.com/codex/cli/');
      assert.deepEqual(codex?.signIn, { login: ['login'], status: ['login', 'status'] });

      assert.equal(agy?.autoInstall, true);
      assert.equal(agy?.install?.win32, 'irm https://antigravity.google/cli/install.ps1 | iex');
      assert.equal(agy?.install?.linux, 'curl -fsSL https://antigravity.google/cli/install.sh | bash');
      assert.equal(agy?.docsUrl, 'https://antigravity.google/download');

      assert.equal(userTool?.shipped, false);
      assert.equal(userTool?.autoInstall, false, 'user catalog entries must never auto-install');
    } finally {
      if (prevMuxHome === undefined) delete process.env.MUX_HOME;
      else process.env.MUX_HOME = prevMuxHome;
    }
  });
});

test('isPrerequisiteAvailable detects missing vs present prerequisite binary', async () => {
  await withTempDir('jk-prereq-', async (dir) => {
    const emptyBin = path.join(dir, 'empty');
    const filledBin = path.join(dir, 'filled');
    await fs.mkdir(emptyBin, { recursive: true });
    await fs.mkdir(filledBin, { recursive: true });

    const npmName = process.platform === 'win32' ? 'npm.cmd' : 'npm';
    const npmFile = path.join(filledBin, npmName);
    await fs.writeFile(npmFile, process.platform === 'win32' ? '@echo off\r\n' : '#!/bin/sh\n', 'utf8');
    if (process.platform !== 'win32') await fs.chmod(npmFile, 0o755);

    assert.equal(isPrerequisiteAvailable({ prerequisite: 'npm' }, { env: { PATH: emptyBin }, execPath: path.join(emptyBin, 'node') }), false);
    assert.equal(isPrerequisiteAvailable({ prerequisite: 'npm' }, { env: { PATH: filledBin }, execPath: path.join(emptyBin, 'node') }), true);
    assert.equal(isPrerequisiteAvailable({ prerequisite: null }, { env: { PATH: emptyBin }, execPath: path.join(emptyBin, 'node') }), true);
  });
});

test('known-paths lookup finds newly installed Codex and Antigravity binaries without changing PATH', async () => {
  await withTempDir('jk-known-paths-', async (dir) => {
    const prevEnv = {
      PATH: process.env.PATH,
      APPDATA: process.env.APPDATA,
      LOCALAPPDATA: process.env.LOCALAPPDATA,
      USERPROFILE: process.env.USERPROFILE,
      HOME: process.env.HOME,
      MUX_HOME: process.env.MUX_HOME,
    };
    try {
      process.env.PATH = path.join(dir, 'empty-path');
      process.env.APPDATA = path.join(dir, 'appdata');
      process.env.LOCALAPPDATA = path.join(dir, 'localappdata');
      process.env.USERPROFILE = path.join(dir, 'home');
      process.env.HOME = path.join(dir, 'home');
      process.env.MUX_HOME = path.join(dir, 'mux');
      await fs.mkdir(process.env.PATH, { recursive: true });

      assert.equal(findProviderBinary('codex'), null);
      assert.equal(findProviderBinary('gemini'), null);

      if (process.platform === 'win32') {
        const codexBin = path.join(process.env.APPDATA, 'npm', 'codex.exe');
        const agyBin = path.join(process.env.LOCALAPPDATA, 'agy', 'bin', 'agy.exe');
        await fs.mkdir(path.dirname(codexBin), { recursive: true });
        await fs.mkdir(path.dirname(agyBin), { recursive: true });
        await fs.writeFile(codexBin, 'fake', 'utf8');
        await fs.writeFile(agyBin, 'fake', 'utf8');

        assert.equal(findProviderBinary('codex'), codexBin);
        assert.equal(findProviderBinary('gemini'), agyBin);
      } else {
        const codexBin = path.join(process.env.HOME, '.local', 'bin', 'codex');
        const agyBin = path.join(process.env.HOME, '.local', 'bin', 'agy');
        await fs.mkdir(path.dirname(codexBin), { recursive: true });
        await fs.writeFile(codexBin, '#!/bin/sh\n', 'utf8');
        await fs.writeFile(agyBin, '#!/bin/sh\n', 'utf8');
        await fs.chmod(codexBin, 0o755);
        await fs.chmod(agyBin, 0o755);

        assert.equal(findProviderBinary('codex'), codexBin);
        assert.equal(findProviderBinary('gemini'), agyBin);
      }
    } finally {
      for (const [k, v] of Object.entries(prevEnv)) {
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
      }
    }
  });
});

test('onboardAgent installs missing shipped Codex via fake installer, runs sign-in + read-only check, and never auto-installs custom agents', async () => {
  await withTempDir('jk-onboard-codex-', async (dir) => {
    const prevMuxHome = process.env.MUX_HOME;
    process.env.MUX_HOME = dir;
    try {
      const { entries } = await loadAgentCatalog();
      const codex = entries.find((e) => e.id === 'codex');
      assert.ok(codex);

      let installed = false;
      let signedIn = false;
      const phases = [];

      const res = await onboardAgent({
        entry: codex,
        resolver: () => installed
          ? { command: 'fake-codex', prefixArgs: [], installed: true, error: null }
          : { command: null, prefixArgs: [], installed: false, error: 'not found' },
        installer: async () => {
          installed = true;
          return { code: 0, stdout: 'installed', stderr: '' };
        },
        launcher: async (_cmd, args) => {
          if (args.includes('--version')) return { code: 0, stdout: 'codex 1.0.0\n', stderr: '' };
          if (args.includes('--help')) return { code: 0, stdout: 'Usage: codex\n', stderr: '' };
          if (args.includes('status')) return { code: signedIn ? 0 : 1, stdout: signedIn ? 'Logged in' : 'Not logged in', stderr: '' };
          if (args.includes('login')) {
            signedIn = true;
            return { code: 0, stdout: 'Logged in', stderr: '' };
          }
          return { code: 0, stdout: '', stderr: '' };
        },
        runner: async ({ prompt, cwd, access }) => {
          if (access === 'workspace-write') {
            const match = prompt.match(/([A-Za-z0-9._-]+\.txt)/);
            if (match) await fs.writeFile(path.join(cwd, match[1]), 'OK', 'utf8');
            return { ok: true, text: 'DONE', exitCode: 0 };
          }
          if (prompt.includes('ONBOARD-OK')) return { ok: true, text: 'ONBOARD-OK', exitCode: 0 };
          return { ok: true, text: 'NONE', exitCode: 0 };
        },
        onProgress: (ev) => phases.push(`${ev.phase}:${ev.status}`),
      });

      assert.equal(res.ok, true, `Expected Codex onboarding to succeed: ${JSON.stringify(res)}`);
      assert.ok(phases.includes('install:passed'));
      assert.ok(phases.includes('sign-in:passed'));
      assert.ok(phases.includes('verify:passed'));
      assert.ok(phases.includes('save:passed'));

      // Custom agent NEVER auto-installs even if caller passes autoInstall: true
      let customInstallerCalled = false;
      const customRes = await onboardAgent({
        entry: {
          id: 'custom-cli',
          providerId: 'custom-cli',
          binary: 'custom-cli',
          label: 'Custom CLI',
          shipped: false,
          autoInstall: true,
          install: { [process.platform]: 'echo should-never-run' },
          knownPaths: {},
          signIn: null,
          recipe: null,
          defaults: { preset: 'everything', placement: 'secondary', subscriptionLabel: 'Custom', tier: 'free' },
        },
        resolver: () => ({ command: null, prefixArgs: [], installed: false, error: 'not found' }),
        installer: async () => { customInstallerCalled = true; return { code: 0 }; },
      });
      assert.equal(customRes.ok, false);
      assert.equal(customInstallerCalled, false, 'custom agents must never auto-install');
    } finally {
      if (prevMuxHome === undefined) delete process.env.MUX_HOME;
      else process.env.MUX_HOME = prevMuxHome;
    }
  });
});

test('tick-all Apply installs only missing auto-installable agents, skips ready ones, and failed install does not block others', async () => {
  const state = createInitialWizardState({
    helpers: [
      { id: 'claude-code', label: 'Claude Code', state: 'ready', autoInstall: true, installCommand: 'irm https://claude.ai/install.ps1 | iex' },
      { id: 'codex', label: 'Codex', state: 'not_installed', autoInstall: true, installCommand: 'npm install -g @openai/codex' },
      { id: 'agy', label: 'Antigravity', state: 'not_installed', autoInstall: true, installCommand: 'irm https://antigravity.google/cli/install.ps1 | iex' },
      { id: 'aider', label: 'Aider', state: 'not_installed', autoInstall: false, docsUrl: 'https://aider.chat/docs/install.html', planNote: 'Model backend' },
    ],
  });
  state.selectedHelpers = ['claude-code', 'codex', 'agy', 'aider'];

  const onboarded = [];
  const summary = await applyWizardPlan(state, {
    async onboardHelper(h) {
      onboarded.push(h.id);
      if (h.id === 'codex') return { ok: false, message: 'Could not install Codex.' };
      return { ok: true };
    },
    async addChatProfile() {},
    async saveRouting() {},
    async installSkill() {},
    async saveTheme() {},
  });

  assert.deepEqual(onboarded, ['codex', 'agy'], 'already-installed claude-code and non-auto aider are skipped');
  assert.equal(summary.find((s) => s.key === 'helper-codex')?.ok, false);
  assert.equal(summary.find((s) => s.key === 'helper-agy')?.ok, true, 'failed Codex install must not block Antigravity');
});

test('Wizard consent shows exact commands, nothing runs before confirm, and non-auto agents get guided manual card with Check again', { skip: process.platform !== 'win32' }, async () => {
  await withTempDir('jk-wizard-install-ui-', async (dir) => {
    const workspaceRoot = path.join(dir, 'workspace');
    const stateDirectory = path.join(dir, 'state');
    await fs.mkdir(workspaceRoot, { recursive: true });
    await fs.mkdir(stateDirectory, { recursive: true });
    const prevMuxHome = process.env.MUX_HOME;
    process.env.MUX_HOME = stateDirectory;

    const runtime = await startWorkspace({
      port: 0,
      workspaceRoot,
      stateDirectory,
      adapters: { discoverProviders: async () => [] },
    });
    let browser;
    try {
      browser = await browserSession(path.join(dir, 'edge'));
      const { cdp, evaluate, wait } = browser;
      await cdp('Emulation.setDeviceMetricsOverride', { width: 1024, height: 760, deviceScaleFactor: 1, mobile: false });
      await cdp('Page.navigate', { url: runtime.bootstrapUrl });
      await wait('document.getElementById("guided-setup-dialog")?.open === true', 'welcome opened');
      await evaluate('document.querySelector("#guided-setup-dialog .guided-setup-skip")?.click()');
      await wait('!document.getElementById("guided-setup-dialog")?.open', 'welcome closed');

      const result = await evaluate(`(async () => {
        const { createGuidedSetup } = await import('/guided-setup.mjs');
        let loadCount = 0;
        const ranBeforeConfirm = [];
        const ranAfterConfirm = [];
        let confirmed = false;

        const wizard = createGuidedSetup({
          loadHelpers: async () => {
            loadCount += 1;
            return [
              { id: 'claude-code', label: 'Claude Code', state: 'ready', autoInstall: true, installCommand: 'irm https://claude.ai/install.ps1 | iex' },
              { id: 'codex', label: 'Codex', state: 'not_installed', autoInstall: true, installCommand: 'npm install -g @openai/codex', docsUrl: 'https://developers.openai.com/codex/cli/', planNote: 'ChatGPT Plus or Pro' },
              { id: 'agy', label: 'Antigravity', state: 'not_installed', autoInstall: true, installCommand: 'irm https://antigravity.google/cli/install.ps1 | iex', docsUrl: 'https://antigravity.google/download', planNote: 'Google account' },
              { id: 'aider', label: 'Aider', state: loadCount > 1 ? 'ready' : 'not_installed', autoInstall: false, docsUrl: 'https://aider.chat/docs/install.html', planNote: 'Model backend' },
            ];
          },
          loadSkills: async () => [],
          getKeybindings: () => ({}),
          getCurrentThemeId: () => 'green-crt',
          previewTheme: () => {},
          saveTheme: async () => {},
          onboardHelper: async (h) => {
            if (!confirmed) ranBeforeConfirm.push(h.id);
            else ranAfterConfirm.push(h.id);
            return { ok: true };
          },
          addChatProfile: async () => {},
          saveRouting: async () => {},
          installSkill: async () => {},
          onOpenProject: () => {},
        });

        await wizard.open();
        document.querySelector('#guided-setup-dialog .guided-setup-foot .primary').click();
        const dlg1 = document.getElementById('guided-setup-dialog');
        const manualCard = dlg1.querySelector('[data-manual-helper="aider"]');
        const manualLinkEl = manualCard?.querySelector('a');
        const manualLink = manualLinkEl?.href || '';
        const manualText = manualCard?.textContent || '';
        // No manual "Check again" button; clicking the install link triggers automatic re-detection
        manualLinkEl?.addEventListener('click', (e) => e.preventDefault());
        manualLinkEl?.click();
        await new Promise((r) => setTimeout(r, 80));

        // After auto-recheck, Aider became ready so its manual card disappears
        const manualCardAfter = Boolean(document.querySelector('#guided-setup-dialog [data-manual-helper="aider"]'));

        // Tick Codex and Antigravity, walk to Step 11 review
        for (const box of document.querySelectorAll('#guided-setup-dialog .guided-setup-option:not(.guided-setup-custom) input[type=checkbox]')) {
          if (!box.checked) box.click();
        }
        for (let i = 0; i < 14; i++) {
          const dlg = document.querySelector('#guided-setup-dialog');
          if (dlg.querySelector('.guided-setup-foot .primary')?.textContent === 'Set it up') break;
          const next = dlg.querySelector('.guided-setup-foot .primary');
          if (next?.disabled) dlg.querySelectorAll('.guided-setup-choice')[1]?.click();
          dlg.querySelector('.guided-setup-foot .primary').click();
        }

        const reviewCmds = Array.from(document.querySelectorAll('#guided-setup-dialog .guided-setup-cmd')).map((n) => n.textContent);
        const reviewText = document.querySelector('#guided-setup-dialog .guided-setup-body')?.textContent || '';
        const beforeCount = ranBeforeConfirm.length;

        confirmed = true;
        document.querySelector('#guided-setup-dialog .guided-setup-foot .primary').click();
        const end = Date.now() + 4000;
        while (Date.now() < end && !document.querySelector('#guided-setup-dialog .guided-setup-done')) {
          await new Promise((r) => setTimeout(r, 25));
        }
        const doneTitle = document.querySelector('#guided-setup-dialog .guided-setup-done h3')?.textContent || '';
        document.querySelector('#guided-setup-dialog .guided-setup-close')?.click();

        return {
          hasManualCard: Boolean(manualCard),
          manualLink,
          manualHasAccountNote: manualText.includes('Model backend'),
          manualCardAfter,
          loadCount,
          reviewCmds,
          hasInstallCodexSentence: reviewText.includes('Install Codex. This will run:'),
          hasInstallAgySentence: reviewText.includes('Install Antigravity. This will run:'),
          beforeCount,
          ranAfterConfirm,
          doneTitle,
        };
      })()`);

      assert.equal(result.hasManualCard, true, 'Non-auto agent gets guided manual install card');
      assert.equal(result.manualLink, 'https://aider.chat/docs/install.html');
      assert.equal(result.manualHasAccountNote, true);
      assert.equal(result.manualCardAfter, false, 'Check again re-ran detection and cleared manual card once installed');
      assert.ok(result.loadCount >= 2);
      assert.deepEqual(result.reviewCmds, [
        'npm install -g @openai/codex',
        'irm https://antigravity.google/cli/install.ps1 | iex',
      ]);
      assert.equal(result.hasInstallCodexSentence, true);
      assert.equal(result.hasInstallAgySentence, true);
      assert.equal(result.beforeCount, 0, 'Nothing runs before confirm');
      assert.deepEqual(result.ranAfterConfirm, ['codex', 'agy'], 'Installs only missing agents');
      assert.equal(result.doneTitle, "You're all set!");
      assert.equal(browser.errors.length, 0);
    } finally {
      await browser?.close?.().catch(() => {});
      await runtime.close().catch(() => {});
      if (prevMuxHome === undefined) delete process.env.MUX_HOME;
      else process.env.MUX_HOME = prevMuxHome;
    }
  });
});
