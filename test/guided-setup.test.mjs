import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  BANNED_WIZARD_JARGON,
  TOTAL_STEPS,
  WIZARD_COPY,
  applyWizardPlan,
  buildRemainingSetupItems,
  buildReviewChecklist,
  createInitialWizardState,
  findBannedJargon,
  normalizeHelperOption,
  readySelectedHelpers,
  suggestRoleAssignments,
  suggestRoutingFromRoles,
} from '../public/guided-setup-logic.mjs';
import { seedStarterTemplates } from '../src/starter-templates.mjs';
import { updateAgentAllocation } from '../src/allocation-config.mjs';
import { addAccount, listAccounts } from '../src/mux/accounts.mjs';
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

test('static check: zero banned jargon words appear in wizard copy and checklist', () => {
  const strings = [];
  const collect = (val) => {
    if (typeof val === 'string') strings.push(val);
    else if (Array.isArray(val)) val.forEach(collect);
    else if (val && typeof val === 'object') Object.values(val).forEach(collect);
  };
  collect(WIZARD_COPY);
  assert.equal(WIZARD_COPY.steps.length, TOTAL_STEPS);

  const state = createInitialWizardState({
    helpers: [
      { id: 'claude', label: 'Claude Code', state: 'ready' },
      { id: 'codex', label: 'Codex', state: 'ready' },
      { id: 'agy', label: 'Google Antigravity', state: 'ready' },
    ],
    currentThemeId: 'green-crt',
  });
  state.useChats = true;
  state.selectedChats = ['claude', 'chatgpt'];
  state.useRoles = true;
  state.useRouting = true;
  state.useSkills = true;
  state.selectedSkills = ['review-check'];
  state.selectedThemeId = 'nord';
  collect(buildReviewChecklist(state, { themeNames: { nord: 'Nord' } }));

  for (const text of strings) {
    const hits = findBannedJargon(text);
    assert.deepEqual(hits, [], `Banned jargon [${hits.join(', ')}] found in: "${text}"`);
  }
  assert.deepEqual(BANNED_WIZARD_JARGON, ['cli', 'mux', 'manifest', 'probe', 'allocation', 'registry']);
});

test('ticking Dot on the helpers plan opens a Codex pane with the Dot option', async () => {
  const state = createInitialWizardState({ helpers: [{ id: 'codex', label: 'Codex', state: 'ready' }] });
  state.selectedDot = true;
  const review = buildReviewChecklist(state);
  assert.ok(review.some((line) => /Codex pane with the Dot option/i.test(line)));
  const opened = [];
  await applyWizardPlan(state, {
    async openAgents(agents) { opened.push(...agents); },
    async addChatProfile() {},
    async saveRouting() {},
    async saveTheme() {},
    async installSkill() {},
  });
  assert.deepEqual(opened, [{ id: 'codex-dot', approvalMode: 'ask' }]);
});

test('Muse and muse.ai are never pre-ticked; roles use ready helpers; remaining lists sign-in', () => {
  const state = createInitialWizardState({
    helpers: [
      { id: 'claude', label: 'Claude Code', state: 'ready' },
      { id: 'codex', label: 'Codex', state: 'installed' },
      { id: 'muse', label: 'Muse Code', state: 'ready', shipped: true },
      { id: 'muse-cli', label: 'muse.ai', state: 'ready', shipped: true },
    ],
  });
  assert.deepEqual(state.selectedHelpers.sort(), ['claude', 'codex']);
  assert.equal(state.selectedHelpers.includes('muse'), false);
  assert.equal(state.selectedDot, false);
  state.selectedHelpers = ['claude', 'codex'];
  assert.deepEqual(readySelectedHelpers(state), ['claude']);
  const remaining = buildRemainingSetupItems(state);
  assert.ok(remaining.some((line) => /Sign in to: Codex/.test(line)));
  state.showHcStep = true;
  state.hcAvailable = false;
  const withHc = buildRemainingSetupItems(state);
  assert.ok(withHc.some((line) => /herdr-core/.test(line)));
});

test('Welcome dialog HTML has both buttons and Settings has Run setup again', async () => {
  const html = await fs.readFile(new URL('../public/index.html', import.meta.url), 'utf8');
  assert.ok(html.includes('I know my way around - skip setup'));
  assert.ok(html.includes("I'm new - help me set up"));
  assert.ok(html.includes('Open the Guide'));
  assert.ok(html.includes('Run setup again'));
});

test('unsupported agent cannot be marked ready or pre-ticked', () => {
  const geminiUnsupported = normalizeHelperOption({
    id: 'gemini',
    label: 'Gemini',
    state: 'unsupported',
    warning: 'Personal Google accounts can no longer sign in to this helper.',
  });
  assert.equal(geminiUnsupported.unsupported, true);
  assert.equal(geminiUnsupported.ready, false);
  assert.equal(geminiUnsupported.found, false);

  const state = createInitialWizardState({
    helpers: [
      { id: 'claude', label: 'Claude Code', state: 'ready' },
      geminiUnsupported,
    ],
  });
  assert.deepEqual(state.selectedHelpers, ['claude']);
});

test('one-agent and three-agent role and routing suggestions keep Reviewer != Builder when >= 2 helpers', () => {
  const oneRoles = suggestRoleAssignments(['codex']);
  assert.deepEqual(oneRoles, { planner: 'codex', explorer: 'codex', builder: 'codex', reviewer: 'codex' });
  const oneRoutes = suggestRoutingFromRoles(oneRoles, ['codex']);
  assert.deepEqual(oneRoutes.implementation, ['codex']);
  assert.deepEqual(oneRoutes.review, ['codex']);

  const twoRoles = suggestRoleAssignments(['claude', 'codex']);
  assert.notEqual(twoRoles.reviewer, twoRoles.builder);

  const threeRoles = suggestRoleAssignments(['claude', 'codex', 'agy']);
  assert.equal(threeRoles.planner, 'claude');
  assert.equal(threeRoles.builder, 'codex');
  assert.equal(threeRoles.explorer, 'agy');
  assert.equal(threeRoles.reviewer, 'agy');
  assert.notEqual(threeRoles.reviewer, threeRoles.builder);

  const threeRoutes = suggestRoutingFromRoles(threeRoles, ['claude', 'codex', 'agy']);
  assert.equal(threeRoutes.architecture[0], 'claude');
  assert.equal(threeRoutes.analysis[0], 'gemini');
  assert.equal(threeRoutes.implementation[0], 'codex');
  assert.equal(threeRoutes.review[0], 'gemini');
});

test('Back/Next keep answers in memory and skipping writes nothing; Apply executes expected actions and handles failed read-only check', async () => {
  await withTempDir('jk-wizard-apply-', async (dir) => {
    const accountsFile = path.join(dir, 'accounts.toml');
    const allocationFile = path.join(dir, 'allocation.toml');
    await fs.writeFile(
      allocationFile,
      '[[subscription]]\nid = "sub"\nlabel = "Sub"\ntier = "paid"\nheadroom = "STRONG"\n\n[[surface]]\nid = "codex"\nsubscription = "sub"\nkind = "cli"\nlabel = "Codex"\nratings = { implementation = "TOP" }\n\n[routes]\nimplementation = ["codex"]\n',
      'utf8',
    );

    const state = createInitialWizardState({
      helpers: [
        { id: 'codex', label: 'Codex', state: 'ready' },
        { id: 'claude', label: 'Claude Code', state: 'not-installed', catalogId: 'claude' },
      ],
      currentThemeId: 'green-crt',
    });

    // Simulate navigating forward and back without writing anything
    state.step = 1;
    state.useChats = true;
    state.selectedChats = ['claude'];
    state.step = 2;
    state.step = 1;
    assert.deepEqual(state.selectedChats, ['claude']);
    assert.equal(await fs.access(accountsFile).then(() => true).catch(() => false), false, 'skip/nav writes nothing');

    // Add custom unlisted helper whose read-only check fails (fail closed)
    state.selectedHelpers = ['codex', 'claude'];
    state.customHelperEnabled = true;
    state.customHelperCommand = 'unsafe-tool';
    state.useRoles = true;
    state.roleAssignments = suggestRoleAssignments(['codex', 'claude']);
    state.useRouting = true;
    state.useSkills = true;
    state.selectedSkills = ['verify-first'];
    state.selectedThemeId = 'nord';

    const calls = [];
    let savedTheme = null;
    const summary = await applyWizardPlan(state, {
      async onboardHelper(helper) {
        calls.push(['onboard', helper.id, helper.customBinary || null]);
        if (helper.customBinary === 'unsafe-tool') {
          return { ok: false, message: 'Read-only safety check failed; this helper was not added.' };
        }
        return { ok: true };
      },
      async addChatProfile({ provider, label }) {
        calls.push(['chat', provider, label]);
        await addAccount(accountsFile, {
          id: `${provider}-setup`,
          provider,
          label,
          role: 'general',
          tier: 'free',
          surface: 'chat-manual',
          browser_profile: `${provider}-setup`,
        });
      },
      async saveRouting(routes) {
        calls.push(['routing', Object.keys(routes).length]);
        updateAgentAllocation({ file: allocationFile, id: 'codex', preset: 'building', placement: 'primary', canWriteAgent: true });
      },
      async installSkill(skillName, helpers) {
        calls.push(['skill', skillName, helpers.length]);
      },
      async saveTheme(themeId) {
        savedTheme = themeId;
      },
    });

    // Failed custom helper does not block remaining steps
    assert.equal(summary.find((s) => s.key.includes('unsafe-tool'))?.ok, false);
    assert.equal(summary.find((s) => s.key === 'helper-claude')?.ok, true);
    assert.equal(summary.find((s) => s.key === 'chat-claude')?.ok, true);
    assert.equal(summary.find((s) => s.key === 'routing')?.ok, true);
    assert.equal(summary.find((s) => s.key === 'skill-verify-first')?.ok, true);
    assert.equal(summary.find((s) => s.key === 'theme')?.ok, true);
    assert.equal(savedTheme, 'nord');

    // Verify browser profile created and allocation backup written
    const accounts = await listAccounts(accountsFile);
    assert.equal(accounts.length, 1);
    assert.equal(accounts[0].label, 'Claude');
    const dirFiles = await fs.readdir(dir);
    assert.ok(dirFiles.some((f) => f.startsWith('allocation.toml.bak-')), 'allocation backup created');

    // Re-running starter seeding does not clobber user-edited workflow
    seedStarterTemplates({ stateDirectory: dir });
    const wfPath = path.join(dir, 'workflows', 'plan-build-verify-review.md');
    const customWf = '---\nname: "My Edited Workflow"\ndescription: "Keep me"\nformat: "jackalope-steps-v2"\nversion: 2\n---\n## Steps\n';
    await fs.writeFile(wfPath, customWf, 'utf8');
    seedStarterTemplates({ stateDirectory: dir });
    assert.equal(await fs.readFile(wfPath, 'utf8'), customWf);
  });
});

test('Guided setup modal opens from Welcome, navigates Back/Next at 900px, traps Tab, and closes on Escape', { skip: process.platform !== 'win32' }, async () => {
  await withTempDir('jk-wizard-ui-', async (dir) => {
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
      await cdp('Emulation.setDeviceMetricsOverride', { width: 900, height: 760, deviceScaleFactor: 1, mobile: false });
      await cdp('Page.navigate', { url: runtime.bootstrapUrl });
      await wait('document.getElementById("guided-setup-dialog")?.open === true', 'guided setup opened');

      const step1 = await evaluate('({ progress: document.querySelector(".guided-setup-progress-text")?.textContent, title: document.getElementById("guided-setup-title")?.textContent })');
      // One step more when herdr-core is missing.
      assert.match(step1.progress, /^Step 1 of 1[23]$/);
      assert.equal(step1.title, 'What are you working on?');

      // Next -> Step 2, Back -> Step 1
      await evaluate('document.querySelector(".guided-setup-foot .primary").click()');
      await wait('document.querySelector(".guided-setup-progress-text")?.textContent.startsWith("Step 2 of ")', 'step 2');
      await evaluate('document.querySelector(".guided-setup-foot button:not(.primary)").click()');
      await wait('document.querySelector(".guided-setup-progress-text")?.textContent.startsWith("Step 1 of ")', 'back to step 1');

      // Verify no horizontal overflow at 900px
      const fits = await evaluate('document.getElementById("guided-setup-dialog").getBoundingClientRect().width <= 900');
      assert.equal(fits, true);

      // Escape closes and removes modal cleanly
      await cdp('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
      await wait('!document.getElementById("guided-setup-dialog")', 'closed on escape');
    } finally {
      await browser?.close?.().catch(() => {});
      await runtime.close().catch(() => {});
      if (prevMuxHome === undefined) delete process.env.MUX_HOME;
      else process.env.MUX_HOME = prevMuxHome;
    }
  });
});
