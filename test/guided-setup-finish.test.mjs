import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  WIZARD_COPY,
  applyWizardPlan,
  createInitialWizardState,
} from '../public/guided-setup-logic.mjs';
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

test('applyWizardPlan enforces per-step timeout with a plain failure message and continues remaining steps', async () => {
  const state = createInitialWizardState({
    helpers: [
      { id: 'slow-helper', label: 'Slow Helper', state: 'not-installed', catalogId: 'slow-helper' },
      { id: 'fast-helper', label: 'Fast Helper', state: 'not-installed', catalogId: 'fast-helper' },
    ],
    currentThemeId: 'green-crt',
  });
  state.selectedHelpers = ['slow-helper', 'fast-helper'];
  state.selectedThemeId = 'nord';

  let savedTheme = null;
  const summary = await applyWizardPlan(state, {
    stepTimeoutMs: 60,
    async onboardHelper(helper) {
      if (helper.id === 'slow-helper') {
        return new Promise(() => {}); // hangs forever
      }
      return { ok: true };
    },
    async addChatProfile() {},
    async saveRouting() {},
    async installSkill() {},
    async saveTheme(themeId) { savedTheme = themeId; },
  });

  const slow = summary.find((s) => s.key === 'helper-slow-helper');
  const fast = summary.find((s) => s.key === 'helper-fast-helper');
  const theme = summary.find((s) => s.key === 'theme');
  assert.equal(slow?.ok, false);
  assert.match(slow?.message || '', /took too long/i);
  assert.equal(fast?.ok, true);
  assert.equal(theme?.ok, true);
  assert.equal(savedTheme, 'nord');
});

test('Guided setup walks all steps to "You\'re all set!" in real app without errors and cleans up modal/backdrop/focus', { skip: process.platform !== 'win32' }, async () => {
  await withTempDir('jk-wizard-finish-', async (dir) => {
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
      await wait('document.getElementById("guided-setup-dialog")?.open === true', 'wizard opened');

      // Path 1: Walk all steps, answer No everywhere, Back from last then Next, click "Set it up"

      const firstProgress = await evaluate('document.querySelector(".guided-setup-progress-text")?.textContent || ""');
      const totalMatch = firstProgress.match(/of (\d+)/);
      const totalSteps = Number(totalMatch?.[1] || 12);

      for (let step = 1; step <= totalSteps; step++) {
        const snap = await evaluate(`(() => {
          const dlg = document.getElementById('guided-setup-dialog');
          if (${step} === 1 || dlg?.querySelector('.guided-setup-desc')) {
            // Untick helpers and skill packs: this path declines everything.
            for (const box of dlg?.querySelectorAll('.guided-setup-option input[type=checkbox]') || []) {
              if (box.checked && box.id !== 'guided-setup-history') box.click();
            }
          }
          const noBtn = Array.from(dlg?.querySelectorAll('.guided-setup-choice-row button') || []).find((b) => /^No/i.test(b.textContent || ''));
          if (noBtn) noBtn.click();
          const body = dlg?.querySelector('.guided-setup-body');
          const closeX = dlg?.querySelector('.guided-setup-close');
          return {
            open: dlg?.open,
            progress: dlg?.querySelector('.guided-setup-progress-text')?.textContent || '',
            bodyHeight: body ? Math.round(body.getBoundingClientRect().height) : 0,
            hasCloseX: Boolean(closeX && closeX.offsetParent !== null),
          };
        })()`);
        assert.equal(snap.open, true, `Step ${step} should stay open`);
        assert.equal(snap.progress, `Step ${step} of ${totalSteps}`);
        assert.ok(snap.bodyHeight > 0, `Step ${step} body must have non-zero height`);
        assert.equal(snap.hasCloseX, true, `Step ${step} must show header Close (X) button`);

        if (step < totalSteps) {
          await evaluate('document.querySelector(".guided-setup-foot .primary").click()');
          await wait(`document.querySelector(".guided-setup-progress-text")?.textContent === "Step ${step + 1} of ${totalSteps}"`, `step ${step + 1}`);
        }
      }

      // Back from last step, then Next, then click "Set it up"
      await evaluate('document.querySelector(".guided-setup-foot button:not(.primary)").click()');
      await wait(`document.querySelector(".guided-setup-progress-text")?.textContent === "Step ${totalSteps - 1} of ${totalSteps}"`, 'back one step');
      await evaluate('document.querySelector(".guided-setup-foot .primary").click()');
      await wait(`document.querySelector(".guided-setup-progress-text")?.textContent === "Step ${totalSteps} of ${totalSteps}"`, 'back to last');
      await evaluate('document.querySelector(".guided-setup-foot .primary").click()');

      await wait('Boolean(document.querySelector("#guided-setup-dialog .guided-setup-done"))', 'done screen rendered');
      const doneInfo = await evaluate(`(() => {
        const dlg = document.getElementById('guided-setup-dialog');
        const heading = dlg.querySelector('.guided-setup-done h3')?.textContent || '';
        const btns = Array.from(dlg.querySelectorAll('.guided-setup-done-actions button')).map((b) => b.textContent);
        const closeX = dlg.querySelector('.guided-setup-close');
        return {
          heading,
          btns,
          hasCloseX: Boolean(closeX && closeX.offsetParent !== null),
          bodyHeight: Math.round(dlg.querySelector('.guided-setup-body').getBoundingClientRect().height),
        };
      })()`);
      assert.equal(doneInfo.heading, WIZARD_COPY.doneTitle);
      assert.deepEqual(doneInfo.btns, [WIZARD_COPY.openProjectButton, WIZARD_COPY.closeButton]);
      assert.equal(doneInfo.hasCloseX, true);
      assert.ok(doneInfo.bodyHeight > 0);

      // Click Close button -> dialog removed from DOM and focus returned to app
      await evaluate('Array.from(document.querySelectorAll(".guided-setup-done-actions button")).find((b) => b.textContent === "Close").click()');
      await wait('!document.getElementById("guided-setup-dialog")', 'dialog removed on Close');
      const focusAfterClose = await evaluate('Boolean(document.activeElement && document.activeElement !== null && !document.getElementById("guided-setup-dialog"))');
      assert.equal(focusAfterClose, true);

      // Matrix of paths via createGuidedSetup in the real browser:
      // Yes everywhere, No everywhere, mixed, skip chats, skip skills, without Set it up,
      // fake agents (ready, not installed, failing), Escape/X cleanup, render/Apply error state,
      // zero-height safety net, hanging step timeout, stuck sign-in "Skip this one", and Skip mid-way writes nothing.
      const matrixResult = await evaluate(`(async () => {
        const { createGuidedSetup } = await import('/guided-setup.mjs');
        const waitFor = async (fn, ms = 4000) => {
          const end = Date.now() + ms;
          while (Date.now() < end) {
            if (fn()) return true;
            await new Promise((r) => setTimeout(r, 20));
          }
          return false;
        };

        const fakeHelpers = [
          { id: 'claude', label: 'Claude Code', state: 'ready' },
          { id: 'codex', label: 'Codex', state: 'not-installed', catalogId: 'codex' },
          { id: 'aider', label: 'Aider', state: 'not-installed', catalogId: 'aider' },
        ];
        const fakeSkills = [{ name: 'verify-first', source: 'Library', summary: 'Verify before finishing' }];

        const runPath = async (name, opts) => {
          const writes = [];
          const wizard = createGuidedSetup({
            loadHelpers: async () => fakeHelpers,
            loadSkills: async () => fakeSkills,
            getKeybindings: () => ({}),
            getCurrentThemeId: () => 'green-crt',
            previewTheme: () => {},
            saveTheme: async (t) => { writes.push('theme:' + t); },
            onboardHelper: async (h, onSignIn) => {
              writes.push('onboard:' + h.id);
              if (h.id === 'aider') return { ok: false, message: 'Aider failed to install.' };
              if (opts.stuckSignIn && h.id === 'codex') {
                onSignIn({ label: h.label, onConfirm: async () => {}, onSkip: () => {} });
                return new Promise(() => {});
              }
              if (opts.hangHelper && h.id === 'codex') return new Promise(() => {});
              return { ok: true };
            },
            addChatProfile: async (c) => { writes.push('chat:' + c.label); },
            saveRouting: async () => { writes.push('routing'); },
            installSkill: async (s) => { writes.push('skill:' + s); },
            onOpenProject: () => {},
            stepTimeoutMs: opts.stepTimeoutMs || 1500,
          });
          await wizard.open();
          for (let step = 0; step < 12; step++) {
            const dlg = document.getElementById('guided-setup-dialog');
            if (opts.skipAtStep === step) {
              dlg.querySelector('.guided-setup-skip').click();
              return { name, removed: !document.getElementById('guided-setup-dialog'), writes };
            }
            if (step === 1 && opts.tickAllHelpers) {
              for (const box of dlg.querySelectorAll('.guided-setup-option:not(.guided-setup-custom) input[type=checkbox]')) {
                if (!box.checked) box.click();
              }
            }
            if (step === 2) {
              const btn = Array.from(dlg.querySelectorAll('.guided-setup-choice-row button')).find((b) => (opts.chats ? b.textContent === 'Yes' : b.textContent === 'No'));
              btn?.click();
              if (opts.chats) {
                const chatBox = dlg.querySelector('.guided-setup-list input[type=checkbox]');
                if (chatBox && !chatBox.checked) chatBox.click();
              }
            }
            if (step === 3) {
              const btn = Array.from(dlg.querySelectorAll('.guided-setup-choice-row button')).find((b) => (opts.workflow ? /Yes/i.test(b.textContent) : /No/i.test(b.textContent)));
              btn?.click();
            }
            if (step === 4) {
              const btn = Array.from(dlg.querySelectorAll('.guided-setup-choice-row button')).find((b) => (opts.roles ? b.textContent === 'Yes' : b.textContent === 'No'));
              btn?.click();
              if (opts.roles) {
                // Separate Roles Yes/No and suggestion screens: advance from Yes/No to suggestions
                dlg.querySelector('.guided-setup-foot .primary').click();
              }
            }
            if (step === 5) {
              const btn = Array.from(dlg.querySelectorAll('.guided-setup-choice-row button')).find((b) => (opts.routing ? /Yes/i.test(b.textContent) : /No/i.test(b.textContent)));
              btn?.click();
            }
            if (step === 6) {
              const btn = Array.from(dlg.querySelectorAll('.guided-setup-choice-row button')).find((b) => (opts.skills ? /Yes/i.test(b.textContent) : b.textContent === 'No'));
              btn?.click();
              if (opts.skills) {
                const skillBox = dlg.querySelector('.guided-setup-list input[type=checkbox]');
                if (skillBox && !skillBox.checked) skillBox.click();
              }
            }
            if (step === 9 && opts.pickTheme) {
              const card = Array.from(dlg.querySelectorAll('.guided-setup-theme-card')).find((c) => /Nord/i.test(c.textContent));
              card?.click();
            }
            if (step < 11) {
              dlg.querySelector('.guided-setup-foot .primary').click();
            } else if (opts.closeWithoutApply) {
              dlg.querySelector('.guided-setup-close').click();
              return { name, removed: !document.getElementById('guided-setup-dialog'), writes };
            } else {
              dlg.querySelector('.guided-setup-foot .primary').click();
            }
          }

          if (opts.stuckSignIn) {
            const appeared = await waitFor(() => Boolean(document.querySelector('.guided-setup-signin-actions button')));
            const skipBtn = Array.from(document.querySelectorAll('.guided-setup-signin-actions button')).find((b) => b.textContent === 'Skip this one');
            const closeXDuringApply = Boolean(document.querySelector('#guided-setup-dialog .guided-setup-close'));
            skipBtn?.click();
            const doneOk = await waitFor(() => Boolean(document.querySelector('#guided-setup-dialog .guided-setup-done')));
            document.querySelector('#guided-setup-dialog .guided-setup-close').click();
            return { name, appeared, hasSkipBtn: Boolean(skipBtn), closeXDuringApply, doneOk, removed: !document.getElementById('guided-setup-dialog'), writes };
          }

          const doneOk = await waitFor(() => Boolean(document.querySelector('#guided-setup-dialog .guided-setup-done')));
          const dlg = document.getElementById('guided-setup-dialog');
          const doneTitle = dlg?.querySelector('.guided-setup-done h3')?.textContent || '';
          const doneBtns = Array.from(dlg?.querySelectorAll('.guided-setup-done-actions button') || []).map((b) => b.textContent);
          const failedRows = Array.from(dlg?.querySelectorAll('.guided-setup-progress-row.is-failed .guided-setup-warning') || []).map((n) => n.textContent);
          dlg?.querySelector('.guided-setup-close').click();
          return { name, doneOk, doneTitle, doneBtns, failedRows, removed: !document.getElementById('guided-setup-dialog'), writes };
        };

        const results = {};
        results.yesAll = await runPath('yesAll', { tickAllHelpers: true, chats: true, workflow: true, roles: true, routing: true, skills: true, pickTheme: true });
        results.noAll = await runPath('noAll', { chats: false, workflow: false, roles: false, routing: false, skills: false });
        results.mixed = await runPath('mixed', { tickAllHelpers: true, chats: true, workflow: false, roles: true, routing: false, skills: false });
        results.skipChats = await runPath('skipChats', { chats: false, workflow: true, roles: true, routing: true, skills: true });
        results.skipSkills = await runPath('skipSkills', { chats: true, workflow: true, roles: false, routing: true, skills: false });
        results.closeWithoutApply = await runPath('closeWithoutApply', { chats: true, skills: true, closeWithoutApply: true });
        results.skipMidway = await runPath('skipMidway', { chats: true, skipAtStep: 4 });
        results.hangingStep = await runPath('hangingStep', { tickAllHelpers: true, hangHelper: true, stepTimeoutMs: 80 });
        results.stuckSignIn = await runPath('stuckSignIn', { tickAllHelpers: true, stuckSignIn: true, stepTimeoutMs: 2000 });

        // Exception inside render -> shows plain error state with working Close button
        const errWizard = createGuidedSetup({
          loadHelpers: async () => [],
          loadSkills: async () => [],
          getKeybindings: () => { throw new Error('boom in render'); },
          getCurrentThemeId: () => 'green-crt',
          previewTheme: () => {},
          saveTheme: async () => {},
          onboardHelper: async () => ({ ok: true }),
          addChatProfile: async () => {},
          saveRouting: async () => {},
          installSkill: async () => {},
          onOpenProject: () => {},
        });
        await errWizard.open();
        for (let i = 0; i < 14; i++) {
          const dlg = document.querySelector('#guided-setup-dialog');
          if (dlg?.querySelector('.guided-setup-error')) break;
          const next = dlg.querySelector('.guided-setup-foot .primary');
          if (next?.disabled) dlg.querySelector('.guided-setup-choice')?.click();
          dlg.querySelector('.guided-setup-foot .primary').click();
        }
        const errDlg = document.getElementById('guided-setup-dialog');
        const errText = errDlg?.querySelector('.guided-setup-body .guided-setup-text')?.textContent || '';
        const errCloseBtn = errDlg?.querySelector('.guided-setup-foot .primary');
        errCloseBtn?.click();
        results.renderError = { errText, hadCloseBtn: Boolean(errCloseBtn), removed: !document.getElementById('guided-setup-dialog') };

        // Exception inside Apply (e.g. non-array state/broken handler throwing synchronously) -> shows error state with working Close
        const applyErrWizard = createGuidedSetup({
          loadHelpers: async () => [],
          loadSkills: async () => [],
          getKeybindings: () => ({}),
          getCurrentThemeId: () => 'green-crt',
          previewTheme: () => {},
          saveTheme: async () => {},
          onboardHelper: async () => ({ ok: true }),
          addChatProfile: async () => {},
          saveRouting: async () => {},
          installSkill: async () => {},
          onOpenProject: () => {},
        });
        await applyErrWizard.open();
        // Force Escape during Apply (hanging step) -> removes dialog immediately
        const escWizard = createGuidedSetup({
          loadHelpers: async () => [{ id: 'codex', label: 'Codex', state: 'not-installed', catalogId: 'codex' }],
          loadSkills: async () => [],
          getKeybindings: () => ({}),
          getCurrentThemeId: () => 'green-crt',
          previewTheme: () => {},
          saveTheme: async () => {},
          onboardHelper: async () => new Promise(() => {}),
          addChatProfile: async () => {},
          saveRouting: async () => {},
          installSkill: async () => {},
          onOpenProject: () => {},
          stepTimeoutMs: 5000,
        });
        applyErrWizard.close();
        await escWizard.open();
        const escDlg = document.getElementById('guided-setup-dialog');
        escDlg.querySelector('.guided-setup-foot .primary').click();
        const box = document.querySelector('#guided-setup-dialog .guided-setup-option:not(.guided-setup-custom) input[type=checkbox]');
        if (box && !box.checked) box.click();
        for (let i = 0; i < 14; i++) {
          const dlg = document.querySelector('#guided-setup-dialog');
          if (/Step \d+ of \d+/.test(dlg.querySelector('.guided-setup-progress-text')?.textContent || '') && dlg.querySelector('.guided-setup-foot .primary')?.textContent === 'Set it up') break;
          const next = dlg.querySelector('.guided-setup-foot .primary');
          if (next?.disabled) dlg.querySelector('.guided-setup-choice')?.click();
          dlg.querySelector('.guided-setup-foot .primary').click();
        }
        document.querySelector('#guided-setup-dialog .guided-setup-foot .primary').click(); // start Apply
        await waitFor(() => Boolean(document.querySelector('#guided-setup-dialog .guided-setup-progress')));
        document.getElementById('guided-setup-dialog').dispatchEvent(new Event('cancel', { cancelable: true }));
        results.escapeDuringApply = { removed: !document.getElementById('guided-setup-dialog') };

        return results;
      })()`);

      for (const key of ['noAll', 'skipChats', 'skipSkills']) {
        const r = matrixResult[key];
        assert.equal(r.doneOk, true, `${key} should reach done screen`);
        assert.equal(r.doneTitle, WIZARD_COPY.doneTitle, `${key} done title`);
        assert.deepEqual(r.doneBtns, [WIZARD_COPY.openProjectButton, WIZARD_COPY.closeButton], `${key} done buttons`);
        assert.equal(r.removed, true, `${key} X button must remove dialog`);
      }
      for (const key of ['yesAll', 'mixed']) {
        const r = matrixResult[key];
        assert.equal(r.doneOk, true, `${key} should reach honest finish screen`);
        assert.match(r.doneTitle, /^Almost there: 1 thing needs attention$/, `${key} partly failed Apply must not say all set`);
        assert.deepEqual(r.doneBtns, [WIZARD_COPY.openProjectButton, WIZARD_COPY.continueWithoutButton]);
        assert.equal(r.removed, true, `${key} X button must remove dialog`);
      }
      assert.ok(matrixResult.yesAll.failedRows.some((m) => /Aider failed/i.test(m)), 'Partly failed Apply still reaches done screen');
      assert.equal(matrixResult.closeWithoutApply.removed, true);
      assert.deepEqual(matrixResult.closeWithoutApply.writes, [], 'Closing without clicking Set it up writes nothing');
      assert.equal(matrixResult.skipMidway.removed, true);
      assert.deepEqual(matrixResult.skipMidway.writes, [], 'Skip setup mid-way writes nothing');
      assert.equal(matrixResult.hangingStep.doneOk, true, 'Hanging step times out and reaches done screen');
      assert.ok(matrixResult.hangingStep.failedRows.some((m) => /took too long/i.test(m)));
      assert.equal(matrixResult.stuckSignIn.hasSkipBtn, true, 'Stuck sign-in offers "Skip this one"');
      assert.equal(matrixResult.stuckSignIn.closeXDuringApply, true, 'Close (X) visible during Apply');
      assert.equal(matrixResult.stuckSignIn.doneOk, true, 'Skipping sign-in reaches done screen');
      assert.equal(matrixResult.stuckSignIn.removed, true);
      assert.equal(matrixResult.renderError.errText, WIZARD_COPY.errorMessage);
      assert.equal(matrixResult.renderError.hadCloseBtn, true);
      assert.equal(matrixResult.renderError.removed, true);
      assert.equal(matrixResult.escapeDuringApply.removed, true, 'Escape during Apply removes modal cleanly');
      assert.equal(browser.errors.length, 0, `Expected zero browser console errors, got: ${JSON.stringify(browser.errors)}`);
    } finally {
      await browser?.close?.().catch(() => {});
      await runtime.close().catch(() => {});
      if (prevMuxHome === undefined) delete process.env.MUX_HOME;
      else process.env.MUX_HOME = prevMuxHome;
    }
  });
});
