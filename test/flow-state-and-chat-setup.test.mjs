import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { seedStarterLayouts } from '../src/starter-templates.mjs';
import { listAccounts } from '../src/mux/accounts.mjs';
import {
  WIZARD_COPY,
  applyWizardPlan,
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

test('sanitized kit/layouts/flow-state.json has no personal data, drive letters, project names, or account ids', async () => {
  const raw = await fs.readFile(new URL('../kit/layouts/flow-state.json', import.meta.url), 'utf8');
  assert.equal(/[A-Za-z]:\\/.test(raw), false, 'Must not contain Windows drive letters like C:\\');
  assert.equal(/C:\\/i.test(raw), false, 'Must not contain C:\\');
  assert.equal(/\bUsers\b/i.test(raw), false, 'Must not contain Users path segment');
  assert.equal(/J\.A\.C\.K\.A\.L\.O\.P\.E|jackalope/i.test(raw), false, 'Must not contain a project name');
  assert.equal(/mux-managed-|browser_profile|account/i.test(raw), false, 'Must not contain account ids or profiles');
  assert.equal(/https?:\/\//i.test(raw), false, 'Must not contain personal URLs');

  const parsed = JSON.parse(raw);
  assert.equal(parsed.name, 'flow-state');
  const kinds = [];
  const visit = (node) => {
    if (!node) return;
    if (Array.isArray(node.children)) node.children.forEach(visit);
    else if (Array.isArray(node.tabs)) node.tabs.forEach(visit);
    else if (node.kind) kinds.push(node.kind);
  };
  visit(parsed.layout);
  assert.ok(kinds.includes('chat'), 'flow-state must include a chat pane');
  assert.ok(kinds.includes('terminal'), 'flow-state must include terminal tabs');
  assert.ok(kinds.includes('files'), 'flow-state must include files pane');
  assert.ok(kinds.includes('editor'), 'flow-state must include editor pane');
  assert.ok(kinds.includes('changes'), 'flow-state must include changes pane');
  assert.ok(kinds.includes('log-editor'), 'flow-state must include log-editor pane');
});

test('seedStarterLayouts applies flow-state once on first launch, never overwrites existing layouts, and skips existing users', async () => {
  // 1. Fresh user: applied once on first launch without writing saved-layouts.json
  await withTempDir('jk-layout-fresh-', async (dir) => {
    const first = seedStarterLayouts({ stateDirectory: dir });
    assert.equal(first.seeded, true);
    assert.equal(first.applyOnFirstLaunch, true);
    assert.ok(first.layout);

    const savedExists = await fs.access(path.join(dir, 'saved-layouts.json')).then(() => true).catch(() => false);
    assert.equal(savedExists, false, 'Built-in starter layouts must not be copied into saved-layouts.json');

    // Second run does not re-seed or re-apply
    const second = seedStarterLayouts({ stateDirectory: dir });
    assert.equal(second.seeded, false);
    assert.equal(second.applyOnFirstLaunch, false);
  });

  // 2. Existing user with layout.json: untouched
  await withTempDir('jk-layout-existing-state-', async (dir) => {
    await fs.writeFile(path.join(dir, 'layout.json'), JSON.stringify({ activeRange: 'r1', ranges: [] }), 'utf8');
    const res = seedStarterLayouts({ stateDirectory: dir });
    assert.equal(res.seeded, false);
    assert.equal(res.applyOnFirstLaunch, false);
  });

  // 3. Existing user with custom saved layout named flow-state: never overwritten
  await withTempDir('jk-layout-existing-saved-', async (dir) => {
    const custom = { schemaVersion: 1, layouts: [{ name: 'flow-state', layout: { id: 'mine', kind: 'editor' } }] };
    await fs.writeFile(path.join(dir, 'saved-layouts.json'), JSON.stringify(custom), 'utf8');
    const res = seedStarterLayouts({ stateDirectory: dir });
    assert.equal(res.seeded, false);
    const after = JSON.parse(await fs.readFile(path.join(dir, 'saved-layouts.json'), 'utf8'));
    assert.deepEqual(after, custom);
  });
});

test('banned jargon check passes on updated wizard copy and review checklist', () => {
  const strings = [];
  const collect = (val) => {
    if (typeof val === 'string') strings.push(val);
    else if (Array.isArray(val)) val.forEach(collect);
    else if (val && typeof val === 'object') Object.values(val).forEach(collect);
  };
  collect(WIZARD_COPY);

  const state = createInitialWizardState({ helpers: [], currentThemeId: 'green-crt' });
  state.useChats = true;
  state.selectedChats = ['claude', 'chatgpt'];
  state.chatTiers = { claude: 'free', chatgpt: 'paid' };
  collect(buildReviewChecklist(state));

  for (const text of strings) {
    assert.deepEqual(findBannedJargon(text), [], `Banned jargon in: "${text}"`);
  }
});

test('applyWizardPlan passes tier and default second-opinion (reviewer) role for each ticked chat', async () => {
  const state = createInitialWizardState({ helpers: [] });
  state.useChats = true;
  state.selectedChats = ['claude', 'chatgpt', 'other'];
  state.chatTiers = { claude: 'free', chatgpt: 'paid', other: 'free' };
  state.otherChatName = 'My Helper Chat';

  const added = [];
  await applyWizardPlan(state, {
    async onboardHelper() { return { ok: true }; },
    async addChatProfile(chat) { added.push(chat); return { docked: true }; },
    async saveRouting() {},
    async installSkill() {},
    async saveTheme() {},
  });

  assert.deepEqual(added, [
    { provider: 'claude', label: 'Claude', tier: 'free', role: 'reviewer' },
    { provider: 'chatgpt', label: 'ChatGPT', tier: 'paid', role: 'reviewer' },
    { provider: 'chatgpt', label: 'My Helper Chat', tier: 'free', role: 'reviewer' },
  ]);
});

test('New user gets flow-state when skipping wizard, and wizard chat setup writes tier/role and docks into chat pane (or notes when missing)', { skip: process.platform !== 'win32' }, async () => {
  await withTempDir('jk-flow-ui-', async (dir) => {
    const workspaceRoot = path.join(dir, 'workspace');
    const stateDirectory = path.join(dir, 'state');
    const muxHome = path.join(dir, 'mux');
    await fs.mkdir(workspaceRoot, { recursive: true });
    await fs.mkdir(stateDirectory, { recursive: true });
    await fs.mkdir(muxHome, { recursive: true });

    const prevMuxHome = process.env.MUX_HOME;
    process.env.MUX_HOME = muxHome;
    const accountsFile = path.join(muxHome, 'accounts.toml');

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
      await cdp('Emulation.setDeviceMetricsOverride', { width: 1100, height: 780, deviceScaleFactor: 1, mobile: false });
      await cdp('Page.navigate', { url: runtime.bootstrapUrl });
      await wait('document.getElementById("guided-setup-dialog")?.open === true', 'welcome opened');

      // 1. Skipping the wizard still gets flow-state layout with chat pane and zero errors
      await evaluate('document.querySelector("#guided-setup-dialog .guided-setup-skip")?.click()');
      await wait('!document.getElementById("guided-setup-dialog")?.open', 'welcome closed');
      await wait('Boolean(document.querySelector(".workbench-pane[data-kind=chat]"))', 'flow-state chat pane rendered');

      const paneKinds = await evaluate(`Array.from(document.querySelectorAll('.workbench-pane')).map((p) => p.dataset.kind).sort()`);
      const paneTitles = await evaluate(`Array.from(document.querySelectorAll('.workbench-pane .pane-header')).map((h) => h.textContent)`);
      assert.ok(paneKinds.includes('chat'));
      assert.ok(paneKinds.includes('files'));
      assert.ok(paneKinds.includes('editor'));
      assert.ok(paneKinds.includes('changes'));
      assert.ok(paneTitles.some((t) => t.includes('Log Editor')));
      assert.ok(paneKinds.includes('terminal'));

      // 2. Run guided setup from Settings, untick any detected machine helpers on S1, pick Claude (Free) + ChatGPT (Paid) on S2
      await evaluate('document.getElementById("run-setup-again-btn").click()');
      await wait('document.getElementById("guided-setup-dialog")?.open === true', 'wizard opened');
      for (let i = 0; i < 6; i += 1) {
        const title = await evaluate('document.getElementById("guided-setup-title")?.textContent || ""');
        if (title === 'Which AI helpers will you use?') break;
        await evaluate('document.querySelector("#guided-setup-dialog .guided-setup-foot .primary")?.click()');
      }
      await wait('document.getElementById("guided-setup-title")?.textContent === "Which AI helpers will you use?"', 'helpers step');
      await evaluate(`(() => {
        for (const box of document.querySelectorAll('#guided-setup-dialog .guided-setup-option input[type=checkbox]')) {
          if (box.checked) box.click();
        }
      })()`);
      await evaluate('document.querySelector("#guided-setup-dialog .guided-setup-foot .primary").click()'); // chats
      await wait('document.querySelector("#guided-setup-dialog .guided-setup-choice-row")', 'chats step');

      const s2Info = await evaluate(`(() => {
        const dlg = document.getElementById('guided-setup-dialog');
        const yes = Array.from(dlg.querySelectorAll('.guided-setup-choice-row button')).find((b) => b.textContent === 'Yes');
        yes.click();
        const rows = Array.from(document.querySelectorAll('#guided-setup-dialog .guided-setup-option'));
        const claudeBox = rows.find((r) => r.textContent.includes('Claude')).querySelector('input[type=checkbox]');
        claudeBox.click();
        const rows2 = Array.from(document.querySelectorAll('#guided-setup-dialog .guided-setup-option'));
        const chatgptBox = rows2.find((r) => r.textContent.includes('ChatGPT')).querySelector('input[type=checkbox]');
        chatgptBox.click();
        const rows3 = Array.from(document.querySelectorAll('#guided-setup-dialog .guided-setup-option'));
        const chatgptTier = rows3.find((r) => r.textContent.includes('ChatGPT')).querySelector('select.guided-setup-tier');
        chatgptTier.value = 'paid';
        chatgptTier.dispatchEvent(new Event('change', { bubbles: true }));
        const otherNote = document.querySelector('#guided-setup-dialog .guided-setup-note')?.textContent || '';
        return { otherNote };
      })()`);
      assert.match(s2Info.otherNote, /ChatGPT/i, 'Chats screen explains Other uses ChatGPT profile');

      // Advance to Step 11 (review), picking a choice on each question screen — nothing written to accounts.toml yet!
      for (let i = 0; i < 16; i++) {
        const atLast = await evaluate(`document.querySelector("#guided-setup-dialog .guided-setup-foot .primary")?.textContent === "Set it up"`);
        if (atLast) break;
        await evaluate(`(() => {
          const dlg = document.getElementById('guided-setup-dialog');
          const next = dlg.querySelector('.guided-setup-foot .primary');
          if (next?.disabled) dlg.querySelectorAll('.guided-setup-choice')[1]?.click();
          dlg.querySelector('.guided-setup-foot .primary').click();
        })()`);
      }
      await wait('document.querySelector("#guided-setup-dialog .guided-setup-foot .primary")?.textContent === "Set it up"', 'review step');
      const existsBeforeConfirm = await fs.access(accountsFile).then(() => true).catch(() => false);
      assert.equal(existsBeforeConfirm, false, 'Nothing written before final confirm');

      // Click Set it up
      await evaluate('document.querySelector("#guided-setup-dialog .guided-setup-foot .primary").click()');
      await wait('Boolean(document.querySelector("#guided-setup-dialog .guided-setup-done"))', 'wizard done');
      const noChatNoteWhenPresent = await evaluate('Boolean(document.querySelector("#guided-setup-dialog .guided-setup-no-chat-note"))');
      assert.equal(noChatNoteWhenPresent, false, 'No missing-chat-pane note when flow-state chat pane exists');
      await evaluate('document.querySelector("#guided-setup-dialog .guided-setup-close").click()');
      await wait('!document.getElementById("guided-setup-dialog")', 'wizard closed');

      // Verify accounts.toml has right tiers and default role = reviewer (second opinion)
      const savedAccounts = await listAccounts(accountsFile);
      const claudeAcc = savedAccounts.find((a) => a.provider === 'claude');
      const chatgptAcc = savedAccounts.find((a) => a.provider === 'chatgpt');
      assert.equal(claudeAcc?.tier, 'free');
      assert.equal(claudeAcc?.role, 'reviewer');
      assert.equal(chatgptAcc?.tier, 'paid');
      assert.equal(chatgptAcc?.role, 'reviewer');

      // Verify new chat accounts automatically appeared as tabs in the flow-state chat pane
      const chatTabTexts = await evaluate(`Array.from(document.querySelectorAll('.workbench-pane[data-kind=chat] [role=tab]')).map((t) => t.textContent)`);
      assert.ok(chatTabTexts.some((t) => t.includes('Claude')), `Expected Claude tab in chat pane, got ${JSON.stringify(chatTabTexts)}`);
      assert.ok(chatTabTexts.some((t) => t.includes('ChatGPT') && t.includes('PAID')), `Expected ChatGPT PAID tab in chat pane, got ${JSON.stringify(chatTabTexts)}`);

      // 3. When current layout has NO chat pane: skip docking and show plain note on finish screen
      const noChatRes = await evaluate(`(async () => {
        const { createGuidedSetup } = await import('/guided-setup.mjs');
        const wizard = createGuidedSetup({
          loadHelpers: async () => [],
          loadSkills: async () => [],
          getKeybindings: () => ({}),
          getCurrentThemeId: () => 'green-crt',
          previewTheme: () => {},
          saveTheme: async () => {},
          onboardHelper: async () => ({ ok: true }),
          addChatProfile: async () => ({ docked: false }),
          saveRouting: async () => {},
          installSkill: async () => {},
          onOpenProject: () => {},
        });
        await wizard.open();
        document.querySelector('#guided-setup-dialog .guided-setup-foot .primary').click(); // project -> helpers
        document.querySelector('#guided-setup-dialog .guided-setup-foot .primary').click(); // helpers -> chats
        Array.from(document.querySelectorAll('#guided-setup-dialog .guided-setup-choice-row button')).find((b) => b.textContent === 'Yes').click();
        document.querySelector('#guided-setup-dialog .guided-setup-option input[type=checkbox]').click();
        for (let i = 0; i < 12; i++) {
          const dlg = document.querySelector('#guided-setup-dialog');
          const next = dlg.querySelector('.guided-setup-foot .primary');
          if (next?.disabled) dlg.querySelectorAll('.guided-setup-choice')[1]?.click();
          dlg.querySelector('.guided-setup-foot .primary').click();
          if (dlg.querySelector('.guided-setup-progress')) break;
        }
        const end = Date.now() + 3000;
        while (Date.now() < end && !document.querySelector('#guided-setup-dialog .guided-setup-done')) {
          await new Promise((r) => setTimeout(r, 20));
        }
        const note = document.querySelector('#guided-setup-dialog .guided-setup-no-chat-note')?.textContent || '';
        document.querySelector('#guided-setup-dialog .guided-setup-close')?.click();
        return { note };
      })()`);
      assert.equal(noChatRes.note, WIZARD_COPY.noChatPaneNote);
      assert.equal(browser.errors.length, 0);
    } finally {
      await browser?.close?.().catch(() => {});
      await runtime.close().catch(() => {});
      if (prevMuxHome === undefined) delete process.env.MUX_HOME;
      else process.env.MUX_HOME = prevMuxHome;
    }
  });
});
