import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { loadAllocation, saveAllocationRoutes } from '../src/allocation-config.mjs';
import { computeWorkflowRequirements } from '../src/workflow-requirements.mjs';
import { loadTrustedRegistry } from '../src/agent-registry.mjs';
import {
  WIZARD_COPY,
  buildByHelperSummary,
  buildReviewChecklist,
  createInitialWizardState,
  findBannedJargon,
  getJobSuggestionReason,
  suggestRoleAssignments,
  suggestRoutingFromRoles,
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

test('By-helper summary, several jobs per agent, real reason lines, backup route ordering, and banned-jargon check', () => {
  const picked = [
    { id: 'claude', label: 'Claude Code' },
    { id: 'codex', label: 'Codex' },
    { id: 'agy', label: 'Antigravity' },
  ];
  const suggested = suggestRoleAssignments(['claude', 'codex', 'agy']);
  const roleLists = {
    planner: ['claude', 'agy'],
    explorer: ['claude'],
    builder: ['codex', 'claude'],
    reviewer: ['claude', 'codex'],
  };

  const summary = buildByHelperSummary(picked, roleLists);
  assert.equal(summary.find((s) => s.id === 'claude')?.text, 'Claude Code: Planner, Explorer, Reviewer (backup: Builder)');
  assert.equal(summary.find((s) => s.id === 'codex')?.text, 'Codex: Builder (backup: Reviewer)');
  assert.equal(summary.find((s) => s.id === 'agy')?.text, 'Antigravity: Backup for Planner');

  // Helper with no job shows "No job yet"
  const unassignedSummary = buildByHelperSummary(picked, {
    planner: ['claude'],
    explorer: ['claude'],
    builder: ['codex'],
    reviewer: ['claude'],
  });
  assert.equal(unassignedSummary.find((s) => s.id === 'agy')?.text, 'Antigravity: No job yet');

  // Reason lines come from real logic
  const plannerReason = getJobSuggestionReason('planner', 'claude', picked, suggested);
  const reviewerReason = getJobSuggestionReason('reviewer', 'agy', picked, suggested);
  const customReason = getJobSuggestionReason('builder', 'claude', picked, suggested);
  const soloReason = getJobSuggestionReason('builder', 'codex', [{ id: 'codex', label: 'Codex' }], suggestRoleAssignments(['codex']));
  assert.ok(plannerReason.includes('Claude Code'));
  assert.ok(reviewerReason.includes('Antigravity') && reviewerReason.includes('Codex'));
  assert.ok(customReason.includes('You picked Claude Code'));
  assert.ok(soloReason.includes('only helper'));

  // Ordered routing preserves backups
  const routes = suggestRoutingFromRoles(roleLists, ['claude', 'codex', 'agy']);
  assert.deepEqual(routes.architecture.slice(0, 2), ['claude', 'gemini']);
  assert.deepEqual(routes.implementation.slice(0, 2), ['codex', 'claude']);
  assert.deepEqual(routes.review.slice(0, 2), ['claude', 'codex']);

  // Banned jargon check
  const state = createInitialWizardState({ helpers: picked.map((p) => ({ ...p, state: 'ready' })) });
  state.useRoles = true;
  state.roleLists = roleLists;
  const allStrings = [
    plannerReason,
    reviewerReason,
    customReason,
    soloReason,
    ...summary.map((s) => s.text),
    ...unassignedSummary.map((s) => s.text),
    ...buildReviewChecklist(state),
  ];
  const collect = (v) => {
    if (typeof v === 'string') allStrings.push(v);
    else if (Array.isArray(v)) v.forEach(collect);
    else if (v && typeof v === 'object') Object.values(v).forEach(collect);
  };
  collect(WIZARD_COPY);
  for (const text of allStrings) {
    assert.deepEqual(findBannedJargon(text), [], `Banned jargon in: "${text}"`);
  }
});

test('saveAllocationRoutes writes ordered backup lists atomically with timestamped backup and round-trips through loadAllocation', async () => {
  await withTempDir('jk-alloc-routes-', async (dir) => {
    const file = path.join(dir, 'allocation.toml');
    const firstWrite = saveAllocationRoutes({
      architecture: ['claude', 'gemini'],
      implementation: ['codex', 'gemini'],
      review: ['gemini', 'claude'],
    }, { file });
    assert.deepEqual(firstWrite.allocation.routes.architecture, ['claude', 'gemini']);
    assert.deepEqual(firstWrite.allocation.routes.implementation, ['codex', 'gemini']);
    assert.deepEqual(firstWrite.allocation.routes.review, ['gemini', 'claude']);

    // Second write creates timestamped backup and round-trips cleanly
    const secondWrite = saveAllocationRoutes({
      implementation: ['gemini', 'codex'],
    }, { file });
    assert.ok(secondWrite.backupPath, 'Second write must create timestamped backup');
    const reloaded = loadAllocation({ file });
    assert.deepEqual(reloaded.routes.implementation, ['gemini', 'codex']);
    assert.deepEqual(reloaded.routes.review, ['gemini', 'claude']);
  });
});

test('computeWorkflowRequirements resolves each job to first READY agent from ordered list, keeps Reviewer != Builder, and lists first choices only', () => {
  const registry = loadTrustedRegistry();
  const workflow = {
    steps: [
      { id: 'plan', role: 'planner', task: 'architecture' },
      { id: 'build', role: 'builder', task: 'implementation' },
      { id: 'review', role: 'reviewer', task: 'review' },
    ],
  };

  // Case 1: first choices (codex for build, agy for plan/review) are ready; backup (claude) is NOT required to be open
  const req1 = computeWorkflowRequirements({
    workflow,
    registry,
    preferences: {
      routes: {
        architecture: ['gemini', 'codex'],
        implementation: ['codex', 'gemini'],
        review: ['gemini', 'codex'],
      },
    },
    readyAgentIds: new Set(['codex', 'agy']),
    openTerminals: [],
  });
  assert.equal(req1.roleAssignments.build, 'codex');
  assert.equal(req1.roleAssignments.review, 'agy');
  assert.notEqual(req1.roleAssignments.review, req1.roleAssignments.build);
  assert.deepEqual(req1.agents.map((a) => a.id).sort(), ['agy', 'codex']);

  // Case 2: first choice for build (codex) is NOT ready -> falls back to backup (agy)
  const req2 = computeWorkflowRequirements({
    workflow,
    registry,
    preferences: {
      routes: {
        implementation: ['codex', 'gemini'],
      },
    },
    readyAgentIds: new Set(['agy']),
    openTerminals: [],
  });
  assert.equal(req2.roleAssignments.build, 'agy', 'Must fall back to first ready backup');
  assert.deepEqual(req2.agents.map((a) => a.id), ['agy']);
});

test('Roles UI: separate Yes/No and suggestion screens, + Add a backup (max 3, no duplicates), live By-helper summary, Reviewer==Builder tip, and zero writes before Apply', { skip: process.platform !== 'win32' }, async () => {
  await withTempDir('jk-roles-ui-', async (dir) => {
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
      await cdp('Emulation.setDeviceMetricsOverride', { width: 960, height: 740, deviceScaleFactor: 1, mobile: false });
      await cdp('Page.addScriptToEvaluateOnNewDocument', {
        source: 'try { localStorage.setItem("jackalope-setup-choice","completed"); localStorage.setItem("jackalope-next-step-dismissed","1"); } catch {}',
      });
      await cdp('Page.navigate', { url: runtime.bootstrapUrl });
      await wait('document.readyState === "complete"', 'page loaded');

      const uiRes = await evaluate(`(async () => {
        const { createGuidedSetup } = await import('/guided-setup.mjs');
        const writes = [];
        const wizard = createGuidedSetup({
          loadHelpers: async () => [
            { id: 'claude', label: 'Claude Code', state: 'ready' },
            { id: 'codex', label: 'Codex', state: 'ready' },
            { id: 'agy', label: 'Antigravity', state: 'ready' },
          ],
          loadSkills: async () => [],
          getKeybindings: () => ({}),
          getCurrentThemeId: () => 'green-crt',
          previewTheme: () => {},
          saveTheme: async () => { writes.push('theme'); },
          onboardHelper: async () => { writes.push('onboard'); return { ok: true }; },
          addChatProfile: async () => { writes.push('chat'); },
          saveRouting: async (r) => { writes.push({ routing: r }); },
          installSkill: async () => { writes.push('skill'); },
          onOpenProject: () => {},
        });

        await wizard.open();
        // Project -> helpers -> chats (No) -> workflows (No) -> roles Yes/No
        document.querySelector('#guided-setup-dialog .guided-setup-foot .primary').click();
        document.querySelector('#guided-setup-dialog .guided-setup-foot .primary').click();
        document.querySelectorAll('#guided-setup-dialog .guided-setup-choice')[1].click();
        document.querySelector('#guided-setup-dialog .guided-setup-foot .primary').click();
        document.querySelectorAll('#guided-setup-dialog .guided-setup-choice')[1].click();
        document.querySelector('#guided-setup-dialog .guided-setup-foot .primary').click();

        // On Step 4a: no role dropdowns yet (separate screen!)
        const selectsOnYesNo = document.querySelectorAll('#guided-setup-dialog .guided-setup-role-row').length;
        document.querySelectorAll('#guided-setup-dialog .guided-setup-choice')[0].click(); // Yes
        const confirmOnYesNo = document.querySelector('#guided-setup-dialog .guided-setup-confirm')?.textContent || '';
        document.querySelector('#guided-setup-dialog .guided-setup-foot .primary').click(); // -> Step 4b (suggestions)

        const title4b = document.getElementById('guided-setup-title')?.textContent || '';
        const reasonCount = document.querySelectorAll('#guided-setup-dialog .guided-setup-reason').length;

        // Add 2 backups to Planner (total 3 choices, no duplicates, "+ Add a backup" hides at 3)
        const clickPlannerAddBackup = () => document.querySelector('#guided-setup-dialog .guided-setup-role-row .guided-setup-add-backup')?.click();
        clickPlannerAddBackup();
        clickPlannerAddBackup();
        const plannerRow = document.querySelector('#guided-setup-dialog .guided-setup-role-row');
        const plannerSelects = Array.from(plannerRow.querySelectorAll('select')).map((s) => s.value);
        const plannerAddStillShown = Boolean(plannerRow.querySelector('.guided-setup-add-backup'));

        // Set Reviewer first choice equal to Builder first choice (codex) -> tip appears (non-blocking)
        const reviewerSelect = document.querySelector('#guided-setup-dialog select[aria-label="Reviewer helper"]');
        reviewerSelect.value = 'codex';
        reviewerSelect.dispatchEvent(new Event('change', { bubbles: true }));
        const tipText = document.querySelector('#guided-setup-dialog .guided-setup-tip')?.textContent || '';
        const nextDisabledWithTip = document.querySelector('#guided-setup-dialog .guided-setup-foot .primary').disabled;
        const byHelperLines = Array.from(document.querySelectorAll('#guided-setup-dialog .guided-setup-by-helper p')).map((p) => p.textContent);

        // Back from 4b -> returns to 4a with Yes still selected
        document.querySelector('#guided-setup-dialog .guided-setup-foot button:not(.primary)').click();
        const yesStillPressedAfterBack = document.querySelectorAll('#guided-setup-dialog .guided-setup-choice')[0].getAttribute('aria-pressed');
        const writesBeforeApply = writes.length;
        document.querySelector('#guided-setup-dialog .guided-setup-close').click();

        return {
          selectsOnYesNo,
          confirmOnYesNo,
          title4b,
          reasonCount,
          plannerSelects,
          plannerAddStillShown,
          tipText,
          nextDisabledWithTip,
          byHelperLines,
          yesStillPressedAfterBack,
          writesBeforeApply,
        };
      })()`);

      assert.equal(uiRes.selectsOnYesNo, 0, 'Roles Yes/No and suggestions must be on separate screens');
      assert.equal(uiRes.confirmOnYesNo, "Next you'll see my suggestion for who does what.");
      assert.equal(uiRes.title4b, "Here's my suggestion");
      assert.equal(uiRes.reasonCount, 4, 'Each job shows a muted reason line');
      assert.equal(uiRes.plannerSelects.length, 3, 'Up to 3 ordered choices per job');
      assert.equal(new Set(uiRes.plannerSelects).size, 3, 'No duplicate helpers within a job');
      assert.equal(uiRes.plannerAddStillShown, false, '+ Add a backup hides at 3 choices');
      assert.equal(uiRes.tipText, 'A different helper checking the work catches more mistakes');
      assert.equal(uiRes.nextDisabledWithTip, false, 'Tip must not block Next');
      assert.ok(uiRes.byHelperLines.some((l) => l.startsWith('Codex:') && l.includes('Builder') && l.includes('Reviewer')));
      assert.equal(uiRes.yesStillPressedAfterBack, 'true');
      assert.equal(uiRes.writesBeforeApply, 0);
      assert.equal(browser.errors.length, 0);
    } finally {
      await browser?.close?.().catch(() => {});
      await runtime.close().catch(() => {});
      if (prevMuxHome === undefined) delete process.env.MUX_HOME;
      else process.env.MUX_HOME = prevMuxHome;
    }
  });
});
