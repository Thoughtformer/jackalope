import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';
import { acquireInstanceLock } from '../src/instance-lock.mjs';
import { applyWizardPlan, createInitialWizardState, suggestRoleAssignments } from '../public/guided-setup-logic.mjs';
import { removeTempSync } from './remove-temp.mjs';

test('setup reports route and team save failures instead of success', async () => {
  const source = readFileSync(new URL('../public/app-setup.mjs', import.meta.url), 'utf8');
  const start = source.indexOf('  async saveRouting(routes) {');
  const end = source.indexOf('  async installSkillPacks(', start);
  assert.ok(start >= 0 && end > start);
  for (const [failedAction, failedCall] of [['preference.save', 1], ['allocation.routesSave', 1], ['agents.change', 1], ['agents.change', 2]]) {
    let calls = 0;
    const { saveRouting } = runInNewContext(`({${source.slice(start, end)}})`, {
      post: async (action) => {
        if (action === failedAction && ++calls === failedCall) throw new Error('server error');
        return {};
      },
    });
    const state = createInitialWizardState({ helpers: [{ id: 'codex', state: 'ready' }, { id: 'claude', state: 'ready' }] });
    state.selectedHelpers = ['codex', 'claude'];
    state.roleAssignments = suggestRoleAssignments(state.selectedHelpers);
    state.roleLists = { planner: ['claude'], explorer: ['claude'], builder: ['codex'], reviewer: ['claude'] };
    state.useRouting = true;
    const updates = [];
    const summary = await applyWizardPlan(state, {
      saveRouting,
      onboardHelper: async () => ({ ok: true }),
      addChatProfile: async () => {},
      installSkill: async () => ({}),
      saveTheme: async () => {},
      onStepUpdate: (update) => updates.push(update),
    });
    const routing = summary.find((entry) => entry.key === 'routing');
    assert.equal(routing?.status, 'failed', `${failedAction} call ${failedCall}`);
    assert.match(routing.message, /could not save.*routing/i);
    assert.equal(updates.filter((update) => update.key === 'routing').at(-1)?.status, 'failed');
  }
});

test('a reused PID is stale, while a live Jackalope lock is respected', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'jk-reused-pid-'));
  t.after(() => removeTempSync(dir));
  const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' });
  t.after(() => child.kill());
  await once(child, 'spawn');
  writeFileSync(join(dir, 'instance.lock'), JSON.stringify({ pid: child.pid, startedAt: '2001-01-01T00:00:00.000Z' }));
  const primary = acquireInstanceLock(dir);
  t.after(() => primary.release());
  assert.equal(primary.primary, true);
  assert.equal(acquireInstanceLock(dir).primary, false);
});
