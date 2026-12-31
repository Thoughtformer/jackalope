import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  WIZARD_COPY,
  applyWizardPlan,
  buildChoiceConfirmation,
  buildReviewChecklist,
  createInitialWizardState,
  findBannedJargon,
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

test('Part 1 logic: choice confirmations, inline routing preview from real helpers, Skipped summary, and banned-jargon check', async () => {
  const state = createInitialWizardState({
    helpers: [
      { id: 'claude', label: 'Claude Code', state: 'ready' },
      { id: 'codex', label: 'Codex', state: 'ready' },
      { id: 'agy', label: 'Antigravity', state: 'ready' },
    ],
  });

  // All 5 question steps start unanswered
  assert.equal(state.useChats, null);
  assert.equal(state.useWorkflow, null);
  assert.equal(state.useRoles, null);
  assert.equal(state.useRouting, null);
  assert.equal(state.useSkills, null);

  // Confirmations for Yes & No across all 5 question steps
  const strings = [];
  for (const [stepId, field] of [
    ['chats', 'useChats'],
    ['workflows', 'useWorkflow'],
    ['roles', 'useRoles'],
    ['routing', 'useRouting'],
    ['skills', 'useSkills'],
  ]) {
    state[field] = true;
    const yesMsg = buildChoiceConfirmation(stepId, state);
    assert.ok(yesMsg.length > 0, `${stepId} Yes confirmation must be non-empty`);
    strings.push(yesMsg);

    state[field] = false;
    const noMsg = buildChoiceConfirmation(stepId, state);
    assert.ok(noMsg.length > 0, `${stepId} No confirmation must be non-empty`);
    strings.push(noMsg);
  }

  // Routing Yes includes real chosen agent names
  state.useRouting = true;
  const routingYes = buildChoiceConfirmation('routing', state);
  assert.ok(routingYes.includes('Claude Code') && routingYes.includes('Codex') && routingYes.includes('Antigravity'));

  // Skipped answers appear as "Skipped: ..." in review checklist and Apply does nothing for them
  state.useChats = false;
  state.useWorkflow = false;
  state.useRoles = false;
  state.useRouting = false;
  state.useSkills = false;
  const review = buildReviewChecklist(state);
  strings.push(...review);
  assert.ok(review.includes('Skipped: browser chat tabs.'));
  assert.ok(review.includes('Skipped: recommended workflow.'));
  assert.ok(review.includes('Skipped: helper jobs.'));
  assert.ok(review.includes('Skipped: automatic job routing.'));
  assert.ok(review.includes('Skipped: extra skills.'));

  const writes = [];
  await applyWizardPlan(state, {
    async onboardHelper(h) { writes.push('onboard:' + h.id); return { ok: true }; },
    async addChatProfile(c) { writes.push('chat:' + c.label); },
    async saveRouting() { writes.push('routing'); },
    async installSkill(s) { writes.push('skill:' + s); },
    async saveTheme(t) { writes.push('theme:' + t); },
  });
  assert.deepEqual(writes, [], 'Apply must do nothing for skipped items');

  // Banned jargon check across all copy, confirmations, and review
  const collect = (v) => {
    if (typeof v === 'string') strings.push(v);
    else if (Array.isArray(v)) v.forEach(collect);
    else if (v && typeof v === 'object') Object.values(v).forEach(collect);
  };
  collect(WIZARD_COPY);
  for (const text of strings) {
    assert.deepEqual(findBannedJargon(text), [], `Banned jargon found in: "${text}"`);
  }
});

test('Part 1 & Part 2 UI: wizard choices visibly select/confirm/highlight Next + Settings buttons match Library Install 22px compact style with no overflow at 900px', { skip: process.platform !== 'win32' }, async () => {
  await withTempDir('jk-choices-settings-', async (dir) => {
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
      await cdp('Emulation.setDeviceMetricsOverride', { width: 900, height: 740, deviceScaleFactor: 1, mobile: false });
      await cdp('Page.navigate', { url: runtime.bootstrapUrl });
      await wait('document.getElementById("guided-setup-dialog")?.open === true', 'welcome opened');
      await evaluate('document.querySelector("#guided-setup-dialog .guided-setup-skip")?.click()');
      await wait('!document.getElementById("guided-setup-dialog")?.open', 'welcome closed');

      // PART 1 UI: test every question screen (chats, workflows, roles, routing, skills),
      // Back preserving selection, switching Yes -> No, routing preview, summary, and zero disk writes
      const wizardCheck = await evaluate(`(async () => {
        const { createGuidedSetup } = await import('/guided-setup.mjs');
        const writes = [];
        const wizard = createGuidedSetup({
          loadHelpers: async () => [
            { id: 'claude', label: 'Claude Code', state: 'ready' },
            { id: 'codex', label: 'Codex', state: 'ready' },
            { id: 'agy', label: 'Antigravity', state: 'ready' },
          ],
          loadSkills: async () => [{ name: 'verify-first', source: 'Library', summary: 'Verify' }],
          getKeybindings: () => ({}),
          getCurrentThemeId: () => 'green-crt',
          previewTheme: () => {},
          saveTheme: async (t) => { writes.push('theme:' + t); },
          onboardHelper: async (h) => { writes.push('onboard:' + h.id); return { ok: true }; },
          addChatProfile: async (c) => { writes.push('chat:' + c.label); },
          saveRouting: async () => { writes.push('routing'); },
          installSkill: async (s) => { writes.push('skill:' + s); },
          onOpenProject: () => {},
        });

        await wizard.open();
        // Project -> helpers -> chats
        document.querySelector('#guided-setup-dialog .guided-setup-foot .primary').click();
        document.querySelector('#guided-setup-dialog .guided-setup-foot .primary').click();

        const stepReports = [];
        for (const stepName of ['chats', 'workflows', 'roles', 'routing', 'skills']) {
          const dlg = document.getElementById('guided-setup-dialog');
          const nextBefore = dlg.querySelector('.guided-setup-foot .primary');
          const hintBefore = dlg.querySelector('.guided-setup-next-hint')?.textContent || '';
          const beforeDisabled = nextBefore.disabled;

          // Click Yes
          const yesBtn = dlg.querySelectorAll('.guided-setup-choice')[0];
          yesBtn.click();
          const afterYes = (() => {
            const d = document.getElementById('guided-setup-dialog');
            const btns = d.querySelectorAll('.guided-setup-choice');
            const next = d.querySelector('.guided-setup-foot .primary');
            return {
              yesPressed: btns[0].getAttribute('aria-pressed'),
              noPressed: btns[1].getAttribute('aria-pressed'),
              yesBg: getComputedStyle(btns[0]).backgroundColor,
              noBg: getComputedStyle(btns[1]).backgroundColor,
              confirm: d.querySelector('.guided-setup-confirm')?.textContent || '',
              nextDisabled: next.disabled,
              nextHighlighted: next.classList.contains('guided-setup-next-ready'),
              nextFocused: document.activeElement === next,
            };
          })();

          // Switch to No
          document.querySelectorAll('#guided-setup-dialog .guided-setup-choice')[1].click();
          const afterNo = (() => {
            const d = document.getElementById('guided-setup-dialog');
            const btns = d.querySelectorAll('.guided-setup-choice');
            return {
              yesPressed: btns[0].getAttribute('aria-pressed'),
              noPressed: btns[1].getAttribute('aria-pressed'),
              confirm: d.querySelector('.guided-setup-confirm')?.textContent || '',
            };
          })();

          stepReports.push({ stepName, beforeDisabled, hintBefore, afterYes, afterNo });
          document.querySelector('#guided-setup-dialog .guided-setup-foot .primary').click();
        }

        // Back from Step 7 -> Step 6 (skills): No selection must be preserved and Next already highlighted
        document.querySelector('#guided-setup-dialog .guided-setup-foot button:not(.primary)').click();
        const backCheck = (() => {
          const d = document.getElementById('guided-setup-dialog');
          const btns = d.querySelectorAll('.guided-setup-choice');
          const next = d.querySelector('.guided-setup-foot .primary');
          return {
            noPressed: btns[1].getAttribute('aria-pressed'),
            nextDisabled: next.disabled,
            nextHighlighted: next.classList.contains('guided-setup-next-ready'),
          };
        })();

        // Advance to Step 11 review (Steps 6->7->8->9->10->11)
        for (let i = 0; i < 5; i++) {
          document.querySelector('#guided-setup-dialog .guided-setup-foot .primary').click();
        }
        const reviewItems = Array.from(document.querySelectorAll('#guided-setup-dialog .guided-setup-checklist li')).map((li) => li.textContent);
        const writesBeforeApply = writes.length;
        document.querySelector('#guided-setup-dialog .guided-setup-close').click();

        return { stepReports, backCheck, reviewItems, writesBeforeApply };
      })()`);

      for (const s of wizardCheck.stepReports) {
        assert.equal(s.beforeDisabled, true, `${s.stepName}: Next must be disabled before choice`);
        assert.equal(s.hintBefore, 'Pick one to continue', `${s.stepName}: muted hint shown`);
        assert.equal(s.afterYes.yesPressed, 'true', `${s.stepName}: Yes aria-pressed=true`);
        assert.equal(s.afterYes.noPressed, 'false', `${s.stepName}: No aria-pressed=false`);
        assert.notEqual(s.afterYes.yesBg, s.afterYes.noBg, `${s.stepName}: selected button must visually differ from unselected`);
        assert.ok(s.afterYes.confirm.length > 0, `${s.stepName}: confirmation sentence shown`);
        assert.equal(s.afterYes.nextDisabled, false, `${s.stepName}: Next enabled after choice`);
        assert.equal(s.afterYes.nextHighlighted, true, `${s.stepName}: Next highlighted after choice`);
        assert.equal(s.afterYes.nextFocused, true, `${s.stepName}: Next focused after choice`);
        assert.equal(s.afterNo.yesPressed, 'false', `${s.stepName}: switching to No unselects Yes`);
        assert.equal(s.afterNo.noPressed, 'true', `${s.stepName}: switching to No selects No`);
        assert.ok(s.afterNo.confirm.length > 0, `${s.stepName}: No confirmation shown`);
      }
      const routingStep = wizardCheck.stepReports.find((s) => s.stepName === 'routing');
      assert.ok(routingStep.afterYes.confirm.includes('Claude Code') && routingStep.afterYes.confirm.includes('Codex'), 'Routing Yes previews real chosen agents');
      assert.equal(wizardCheck.backCheck.noPressed, 'true', 'Back preserves earlier choice');
      assert.equal(wizardCheck.backCheck.nextDisabled, false);
      assert.equal(wizardCheck.backCheck.nextHighlighted, true);
      assert.ok(wizardCheck.reviewItems.some((l) => l.startsWith('Skipped:')), 'Review lists skipped answers');
      assert.equal(wizardCheck.writesBeforeApply, 0, 'Zero writes before Apply');

      // PART 2 UI: open Settings (#view-activity) at 900px, verify EVERY visible button uses .btn.btn-compact
      // and matches the 22px height of the Library Install button, with no horizontal overflow at 900px
      await evaluate('document.querySelector("button[data-view=library]").click()');
      await wait('!document.getElementById("view-library").hidden', 'library visible');
      const libraryInstallHeight = await evaluate(`(() => {
        const btn = document.querySelector('#view-library .btn.btn-compact');
        return btn ? Math.round(btn.getBoundingClientRect().height) : 0;
      })()`);
      assert.equal(libraryInstallHeight, 22, 'Library compact button baseline height is 22px');

      await evaluate('document.querySelector("button[data-view=activity]").click()');
      await wait('!document.getElementById("view-activity").hidden', 'settings visible');

      const settingsButtons = await evaluate(`(() => {
        const view = document.getElementById('view-activity');
        const buttons = Array.from(view.querySelectorAll('button')).filter((b) => !b.hidden && b.offsetParent !== null);
        return {
          count: buttons.length,
          overflowX: document.documentElement.scrollWidth > window.innerWidth,
          items: buttons.map((b) => ({
            text: (b.textContent || '').trim(),
            hasBtn: b.classList.contains('btn'),
            hasCompact: b.classList.contains('btn-compact'),
            height: Math.round(b.getBoundingClientRect().height),
            width: Math.round(b.getBoundingClientRect().width),
          })),
        };
      })()`);

      assert.ok(settingsButtons.count >= 10, `Expected Settings buttons, found ${settingsButtons.count}`);
      assert.equal(settingsButtons.overflowX, false, 'Settings must not horizontally overflow at 900px');
      for (const b of settingsButtons.items) {
        assert.equal(b.hasBtn, true, `Settings button "${b.text}" must have .btn class`);
        assert.equal(b.hasCompact, true, `Settings button "${b.text}" must have .btn-compact class`);
        assert.equal(b.height, libraryInstallHeight, `Settings button "${b.text}" height (${b.height}px) must match Library compact height (${libraryInstallHeight}px)`);
      }

      const mapPaletteBtn = settingsButtons.items.find((b) => b.text === 'Map pasted palette');
      assert.ok(mapPaletteBtn && mapPaletteBtn.width >= 200, 'Map pasted palette keeps full width');
      assert.equal(browser.errors.length, 0);
    } finally {
      await browser?.close?.().catch(() => {});
      await runtime.close().catch(() => {});
      if (prevMuxHome === undefined) delete process.env.MUX_HOME;
      else process.env.MUX_HOME = prevMuxHome;
    }
  });
});
