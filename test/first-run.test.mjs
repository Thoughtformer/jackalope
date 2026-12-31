import assert from 'node:assert/strict';
import test from 'node:test';

test('setup lists agents only the registry knows, without listing one twice', async () => {
  const { createAppSetup } = await import('../public/app-setup.mjs');
  const { setupActions } = createAppSetup(/** @type {any} */ ({
    $: () => null,
    post: async (action) => (action === 'agents.list'
      ? { agents: [{ id: 'grok', label: 'Grok Build', state: 'installed' }, { id: 'claude', label: 'Claude' }] }
      : { entries: [{ id: 'claude-code', label: 'Claude Code', state: 'installed' }] }),
  }));
  const helpers = await setupActions.loadHelpers();
  assert.deepEqual(helpers.map((entry) => entry.label), ['Grok Build', 'Claude Code']);
});

import { createAppSetup } from '../public/app-setup.mjs';
import { buildTeam } from '../public/team-logic.mjs';
import { recommendTeam } from '../src/project-team.mjs';

test('setup cannot write after switching projects before or during a status check', async () => {
  for (const start of ['B', 'A']) {
    let active = start;
    const calls = [];
    const { setupActions } = createAppSetup({
      workbenchPanes: { activeRangeId: () => active },
      post: async (action, args) => { calls.push([action, args.rangeId]); active = 'B'; return {}; },
    });
    const team = buildTeam(['codex'], recommendTeam(['codex']));
    await assert.rejects(setupActions.startTeam({ project: { rangeId: 'A' }, team }, () => {}));
    assert.deepEqual(calls, start === 'A' ? [['tool.projectSetupStatus', 'A']] : []);
  }
});

test('suggested team changes only the four shown jobs and clears just a conflicting backup', async () => {
  const team = buildTeam(['codex','claude'], recommendTeam(['codex','claude']));
  const current = { hasTeam: true, roles: { builder: { backup: team.builder }, reviewer: { backup: 'agy' } } };
  const saved = [];
  const { setupActions } = createAppSetup({
    workbenchPanes: { activeRangeId: () => 'A' },
    post: async (action, data) => {
      if (action === 'tool.teamGet') return current;
      if (action === 'tool.teamSave') { saved.push(data.edits.team); throw Error('saved'); }
      return {};
    },
  });
  const project = await setupActions.loadProject();
  await assert.rejects(setupActions.startTeam({ project, team }, () => {}), /saved/);
  assert.deepEqual(saved, [{ orchestrator: team.lead, builder: team.builder, reviewer: team.reviewer, explorer: team.explorer, backup: { builder: null } }]);
});

test('a failed catalog or agent check cannot replace a complete result with a partial one', async () => {
  let failure;
  const { setupActions } = createAppSetup({ post: async (action) => {
    if (failure === action) throw new Error('offline');
    return action === 'agents.list' ? { agents: [] } : { entries: [] };
  } });
  for (failure of ['agents.catalog', 'agents.list']) await assert.rejects(setupActions.loadHelpers(), /offline/);
  failure = null;
  assert.deepEqual(await setupActions.loadHelpers(), []);
});

test('late skill installation reports success and dismisses the offer after switching projects', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const banner = { hidden: false };
  globalThis.document = { getElementById: () => banner };
  t.after(() => { delete globalThis.document; });
  let active = 'A';
  const install = Promise.withResolvers();
  const messages = [], calls = [];
  const { setupActions } = createAppSetup({
    tell: (message, error) => messages.push({ message, error }),
    workbenchPanes: { activeRangeId: () => active, getOpenAgentTerminals: () => [], openAgentTabs: async () => ({ ok: true }) },
    post: async action => {
      calls.push(action);
      return action === 'tool.skillsInstall' ? install.promise : {};
    },
  });
  const team = buildTeam(['codex'], recommendTeam(['codex']));
  const done = setupActions.startTeam({ team, project: { rangeId: active }, tools: { hc: true }, picks: {}, ready: ['codex'] }, () => {});
  await new Promise(setImmediate);
  t.mock.timers.tick(60_000);
  await done;
  active = 'B';
  install.resolve({ results: [{ agent: 'codex', status: 'installed' }] });
  await new Promise(setImmediate);
  assert.equal(messages.at(-1).error, false, messages.at(-1).message);
  assert.match(messages.at(-1).message, /Skills installed/);
  assert.ok(banner.hidden);
  assert.equal(calls.at(-1), 'tool.skillsDismiss');
});
