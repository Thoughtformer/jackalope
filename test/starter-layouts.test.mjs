import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { listShippedStarterLayouts, STARTER_LAYOUT_ORDER } from '../src/starter-templates.mjs';
import { createWorkbench } from '../src/workbench.mjs';
import { assignAgentTerminalsToPlaceholders, cloneCleanLayout } from '../public/pane-tree.mjs';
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

test('all 8 shipped starter layouts pass workbench validation, have exact proportions, and flow-state is sanitized', async () => {
  await withTempDir('jk-starters-validate-', async (dir) => {
    const ws = path.join(dir, 'ws');
    const st = path.join(dir, 'st');
    await fs.mkdir(ws, { recursive: true });
    await fs.mkdir(st, { recursive: true });

    const flowRaw = await fs.readFile(new URL('../kit/layouts/flow-state.json', import.meta.url), 'utf8');
    assert.equal(/[A-Za-z]:\\/.test(flowRaw), false, 'No drive letters in flow-state.json');
    assert.equal(/C:\\/i.test(flowRaw), false, 'No C:\\ in flow-state.json');
    assert.equal(/\bUsers\b/i.test(flowRaw), false, 'No Users path in flow-state.json');
    assert.equal(/J\.A\.C\.K\.A\.L\.O\.P\.E|jackalope/i.test(flowRaw), false, 'No project name in flow-state.json');
    assert.equal(/mux-managed-|browser_profile|account/i.test(flowRaw), false, 'No account ids or profiles in flow-state.json');

    const wb = createWorkbench({ root: ws, stateDirectory: st });
    const listed = await wb.handle('tool.savedLayoutsList');
    assert.deepEqual(listed.starters.map((s) => s.name), [...STARTER_LAYOUT_ORDER]);
    assert.equal(listed.layouts.length, 0);

    // Built-ins never get written into saved-layouts.json
    const savedExists = await fs.access(path.join(st, 'saved-layouts.json')).then(() => true).catch(() => false);
    assert.equal(savedExists, false);

    const byName = Object.fromEntries(listed.starters.map((s) => [s.name, s]));
    for (const name of STARTER_LAYOUT_ORDER) {
      assert.ok(byName[name].description.length > 0, `${name} must have a one-line description`);
    }

    const quad = byName.quad;
    assert.equal(quad.description, 'Best for watching four agents at once');
    assert.equal(quad.layout.direction, 'below');
    assert.equal(quad.layout.ratio, 50);
    for (const row of quad.layout.children) {
      assert.equal(row.direction, 'right');
      assert.equal(row.ratio, 50);
      assert.equal(row.children.length, 2);
      for (const pane of row.children) {
        assert.equal(pane.tabs.length, 1);
        assert.deepEqual(Object.keys(pane.tabs[0]).sort(), ['id', 'kind', 'label']);
        assert.equal(pane.tabs[0].kind, 'terminal');
        assert.equal(pane.active, pane.tabs[0].id);
      }
    }
    assert.equal(quad.layout.children.length, 2);
    assert.deepEqual(await wb.handle('tool.terminalList'), []);

    // solo: Files 20% | Terminal 45% (56.25% of remaining 80%) | Editor 35%
    assert.equal(byName.solo.layout.direction, 'right');
    assert.equal(byName.solo.layout.ratio, 20);
    assert.equal(byName.solo.layout.children[0].kind, 'files');
    assert.equal(byName.solo.layout.children[1].direction, 'right');
    assert.equal(byName.solo.layout.children[1].ratio, 56.25);
    assert.equal(byName.solo.layout.children[1].children[0].tabs[0].label, 'Terminal');
    assert.equal(byName.solo.layout.children[1].children[1].kind, 'editor');

    // crew: Terminal group 60% (Planner active, Builder, Reviewer) | Changes 35% / Log Editor 65%
    assert.equal(byName.crew.layout.direction, 'right');
    assert.equal(byName.crew.layout.ratio, 60);
    assert.deepEqual(byName.crew.layout.children[0].tabs.map((t) => t.label), ['Planner', 'Builder', 'Reviewer']);
    assert.equal(byName.crew.layout.children[0].active, byName.crew.layout.children[0].tabs[0].id);
    assert.equal(byName.crew.layout.children[1].direction, 'below');
    assert.equal(byName.crew.layout.children[1].ratio, 35);
    assert.equal(byName.crew.layout.children[1].children[0].kind, 'changes');
    assert.equal(byName.crew.layout.children[1].children[1].kind, 'log-editor');

    // review-desk: Changes 35% | (Log Editor 60% / (Reviewer 55% | Chat 45% w/ 1 slot))
    assert.equal(byName['review-desk'].layout.ratio, 35);
    assert.equal(byName['review-desk'].layout.children[0].kind, 'changes');
    assert.equal(byName['review-desk'].layout.children[1].ratio, 60);
    assert.equal(byName['review-desk'].layout.children[1].children[0].kind, 'log-editor');
    assert.equal(byName['review-desk'].layout.children[1].children[1].ratio, 55);
    assert.equal(byName['review-desk'].layout.children[1].children[1].children[0].tabs[0].label, 'Reviewer');
    assert.equal(byName['review-desk'].layout.children[1].children[1].children[1].kind, 'chat');
    assert.equal(byName['review-desk'].layout.children[1].children[1].children[1].slotCount, 1);

    // face-off: Compare 65% / (Changes 40% | Log Editor 60%)
    assert.equal(byName['face-off'].layout.direction, 'below');
    assert.equal(byName['face-off'].layout.ratio, 65);
    assert.equal(byName['face-off'].layout.children[0].kind, 'compare');
    assert.equal(byName['face-off'].layout.children[1].ratio, 40);

    // think-tank: (Chat A 50% w/ 2 slots | Chat B 50% w/ 1 slot) 75% / Terminal 25%
    assert.equal(byName['think-tank'].layout.direction, 'below');
    assert.equal(byName['think-tank'].layout.ratio, 75);
    assert.equal(byName['think-tank'].layout.children[0].ratio, 50);
    assert.equal(byName['think-tank'].layout.children[0].children[0].slotCount, 2);
    assert.equal(byName['think-tank'].layout.children[0].children[1].slotCount, 1);
    assert.equal(byName['think-tank'].layout.children[1].tabs[0].label, 'Terminal');

    // focus: single Terminal 100%
    assert.equal(byName.focus.layout.tabs.length, 1);
    assert.equal(byName.focus.layout.tabs[0].kind, 'terminal');
    assert.equal(byName.focus.layout.tabs[0].label, 'Terminal');
  });
});

test('user layout with same name wins over starter, and placeholder labels + chat slots survive save and load', async () => {
  await withTempDir('jk-starters-override-', async (dir) => {
    const ws = path.join(dir, 'ws');
    const st = path.join(dir, 'st');
    await fs.mkdir(ws, { recursive: true });
    await fs.mkdir(st, { recursive: true });

    const wb = createWorkbench({ root: ws, stateDirectory: st });
    const crewStarter = listShippedStarterLayouts().find((s) => s.name === 'crew');
    assert.ok(crewStarter);

    const cleaned = cloneCleanLayout(crewStarter.layout);
    await wb.handle('tool.savedLayoutSave', { name: 'crew', layout: cleaned });

    const customChatLayout = {
      direction: 'right',
      ratio: 50,
      children: [
        {
          id: '00000000-0000-4000-8000-000000000901',
          tabs: [{ id: '00000000-0000-4000-8000-000000000902', kind: 'terminal', label: 'My Planner' }],
          active: '00000000-0000-4000-8000-000000000902',
        },
        { id: '00000000-0000-4000-8000-000000000903', kind: 'chat', slotCount: 3 },
      ],
    };
    await wb.handle('tool.savedLayoutSave', { name: 'my-custom', layout: customChatLayout });

    const listed = await wb.handle('tool.savedLayoutsList');
    assert.equal(listed.starters.some((s) => s.name === 'crew'), false, 'User layout named "crew" must shadow starter');
    assert.equal(listed.layouts.some((l) => l.name === 'crew'), true);

    const savedCustom = listed.layouts.find((l) => l.name === 'my-custom');
    assert.equal(savedCustom.layout.children[0].tabs[0].label, 'My Planner');
    assert.equal(savedCustom.layout.children[1].slotCount, 3);
  });
});

test('assignAgentTerminalsToPlaceholders fills matching placeholder tabs first, never replaces running terminals, and creates new tabs only when full', () => {
  const crew = listShippedStarterLayouts().find((s) => s.name === 'crew').layout;
  const [plannerTab, builderTab, reviewerTab] = crew.children[0].tabs;

  // Match routed roles to placeholder labels; plannerTab is already running so it must never be replaced
  const plan = assignAgentTerminalsToPlaceholders(
    crew,
    [
      { id: 'codex', label: 'Codex' },
      { id: 'agy', label: 'Antigravity' },
      { id: 'extra', label: 'Extra' },
    ],
    {
      activePaneIds: [plannerTab.id],
      roleByAgent: {
        codex: ['Builder'],
        agy: ['Reviewer'],
      },
    },
  );

  assert.equal(plan.assignments[0].pane.id, builderTab.id, 'Builder agent fills Builder placeholder');
  assert.equal(plan.assignments[0].reused, true);
  assert.equal(plan.assignments[1].pane.id, reviewerTab.id, 'Reviewer agent fills Reviewer placeholder');
  assert.equal(plan.assignments[1].reused, true);
  assert.equal(plan.assignments[2].reused, false, 'Third agent creates new tab only after placeholders are full');
  assert.equal(plan.created.length, 1);
  assert.ok(plan.assignments.every((a) => a.pane.id !== plannerTab.id), 'Running terminal must never be replaced');
});

test('all 7 starter layouts render without errors or horizontal overflow at 900px, and Reset to flow-state + Clear all panes work', { skip: process.platform !== 'win32' }, async () => {
  await withTempDir('jk-starters-ui-', async (dir) => {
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
      await cdp('Emulation.setDeviceMetricsOverride', { width: 900, height: 700, deviceScaleFactor: 1, mobile: false });
      await cdp('Page.navigate', { url: runtime.bootstrapUrl });
      await wait('document.getElementById("guided-setup-dialog")?.open === true', 'welcome opened');
      await evaluate('document.querySelector("#guided-setup-dialog .guided-setup-skip")?.click()');
      await wait('!document.getElementById("guided-setup-dialog")?.open', 'welcome closed');
      await wait('Boolean(document.querySelector(".workbench-pane[data-kind=chat]"))', 'flow-state mounted');

      const openLoadSubmenu = async () => {
        await evaluate(`(() => {
          const pane = document.querySelector('#workbench-panes .workbench-pane');
          pane.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: 2, clientX: 200, clientY: 200 }));
        })()`);
        await wait('!document.querySelector(".pane-menu")?.hidden', 'pane menu open');
        await evaluate(`Array.from(document.querySelectorAll('.pane-menu button')).find((b) => b.textContent.includes('Load Layout')).click()`);
        await wait('!document.querySelector(".pane-submenu")?.hidden', 'load layout submenu open');
      };

      // Load every starter layout and verify zero overflow and expected placeholders
      for (const name of STARTER_LAYOUT_ORDER) {
        await openLoadSubmenu();
        const hasHeader = await evaluate(`Array.from(document.querySelectorAll('.pane-submenu .pane-menu-label')).some((l) => l.textContent === 'Starter layouts')`);
        assert.equal(hasHeader, true, 'Starter layouts section header shown');
        await evaluate(`document.querySelector('.pane-submenu [data-starter-layout="${name}"]').click()`);
        await new Promise((r) => setTimeout(r, 120));

        const check = await evaluate(`(() => ({
          overflowX: document.documentElement.scrollWidth > window.innerWidth,
          panes: document.querySelectorAll('.workbench-pane').length,
          tabLabels: Array.from(document.querySelectorAll('.group-tab-title')).map((t) => t.textContent),
          chatSlots: Array.from(document.querySelectorAll('.pane-chat-slot')).map((s) => s.textContent),
        }))()`);

        assert.equal(check.overflowX, false, `Starter "${name}" must not overflow at 900px`);
        assert.ok(check.panes >= 1, `Starter "${name}" must render panes`);
        if (name === 'crew') {
          assert.ok(check.tabLabels.some((t) => t.includes('Planner')));
          assert.ok(check.tabLabels.some((t) => t.includes('Builder')));
          assert.ok(check.tabLabels.some((t) => t.includes('Reviewer')));
        }
        if (name === 'think-tank') {
          assert.equal(check.chatSlots.length, 3, 'think-tank should render 2 + 1 = 3 "Add a chat" slots');
          assert.ok(check.chatSlots.every((s) => s === 'Add a chat'));
        }
      }

      // Clear all panes -> single empty pane
      await evaluate(`(() => {
        const pane = document.querySelector('#workbench-panes .workbench-pane');
        pane.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: 2, clientX: 200, clientY: 200 }));
      })()`);
      await wait('!document.querySelector(".pane-menu")?.hidden', 'pane menu for clear');
      await evaluate(`Array.from(document.querySelectorAll('.pane-menu button')).find((b) => b.textContent === 'Clear all panes').click()`);
      // A running shell is kept, so what is left is an empty pane or the kept terminals and nothing else.
      await wait(`(() => { const kinds = Array.from(document.querySelectorAll('#workbench-panes .workbench-pane')).map((p) => p.dataset.kind);
        return kinds.length > 0 && kinds.every((kind) => kind === 'empty' || kind === 'terminal'); })()`, 'cleared to an empty pane or running terminals');

      // Reset to flow-state -> restores flow-state panes
      await evaluate(`(() => {
        const pane = document.querySelector('#workbench-panes .workbench-pane');
        pane.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: 2, clientX: 200, clientY: 200 }));
      })()`);
      await wait('!document.querySelector(".pane-menu")?.hidden', 'pane menu for reset');
      await evaluate(`Array.from(document.querySelectorAll('.pane-menu button')).find((b) => b.textContent === 'Reset to flow-state').click()`);
      await wait('Boolean(document.querySelector(".workbench-pane[data-kind=chat]"))', 'reset to flow-state restored chat pane');

      assert.equal(browser.errors.length, 0, `Expected 0 browser errors, got: ${JSON.stringify(browser.errors)}`);
    } finally {
      await browser?.close?.().catch(() => {});
      await runtime.close().catch(() => {});
      if (prevMuxHome === undefined) delete process.env.MUX_HOME;
      else process.env.MUX_HOME = prevMuxHome;
    }
  });
});

test('restoring agents after a reboot fills the panes already open, each agent back in its own', () => {
  const quad = listShippedStarterLayouts().find((s) => s.name === 'quad').layout;
  const layout = cloneCleanLayout(quad);
  const panes = layout.children.flatMap((row) => row.children.map((group) => group.tabs[0]));
  const ids = ['claude', 'codex', 'grok', 'agy'];
  // Saved in a different order than restored; three kept a conversation, one could not capture it.
  ['grok', 'agy', 'claude', 'codex'].forEach((agent, i) => {
    panes[i].startedAgent = agent;
    if (agent !== 'agy') panes[i].conversation = { agentId: agent, id: `conv-${agent}` };
  });

  const plan = assignAgentTerminalsToPlaceholders(layout, ids.map((id) => ({ id })));

  assert.equal(plan.created.length, 0);
  for (const { agent, pane } of plan.assignments) assert.equal(pane.startedAgent, agent.id);
});

test('restoring agents uses empty panes first and adds only the shortfall', () => {
  const layout = { direction: 'right', children: [
    { id: 'g', tabs: [{ id: 't', kind: 'terminal' }], active: 't' },
    { id: 'e', kind: 'empty' },
  ] };

  const plan = assignAgentTerminalsToPlaceholders(layout, [{ id: 'claude' }, { id: 'codex' }, { id: 'grok' }]);

  assert.equal(plan.assignments[0].pane.id, 't');
  assert.equal(plan.assignments[1].replaces.id, 'e');
  assert.equal(plan.created.length, 1);
});
