import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createWorkbench } from '../src/workbench.mjs';
import { createControl } from '../src/control.mjs';
import { openStore } from '../src/store.mjs';
import { readActivity } from '../src/activity-record.mjs';

async function withTempWorkspace(fn) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'jk-vis-term-'));
  const stateDir = path.join(root, '.jackalope');
  fs.mkdirSync(stateDir, { recursive: true });
  try {
    return await fn({ root, stateDir });
  } finally {
    await fs.promises.rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }).catch(() => {});
  }
}

test('approval mode requires confirmation, rejects unverified CLIs, persists per project, and logs activity', async () => {
  await withTempWorkspace(async ({ root, stateDir }) => {
    const wb = createWorkbench({ root, stateDirectory: stateDir });
    const rangeId = '11111111-1111-4111-8111-111111111111';
    await wb.handle('tool.rangeSave', { id: rangeId, name: 'demo', root });

    // Refuses auto-approve without explicit confirmation
    await assert.rejects(
      () => wb.handle('tool.projectApprovalSet', { rangeId, agentId: 'codex', mode: 'auto', confirmed: false }),
      /confirmation/i,
    );

    // Refuses auto-approve for unverified CLI (aider / grok)
    await assert.rejects(
      () => wb.handle('tool.projectApprovalSet', { rangeId, agentId: 'aider', mode: 'auto', confirmed: true }),
      /not installed|verified|not available/i,
    );

    // Succeeds for verified CLI with explicit confirmation
    const saved = await wb.handle('tool.projectApprovalSet', { rangeId, agentId: 'codex', mode: 'auto', confirmed: true });
    assert.equal(saved.approvalModes.codex, 'auto');

    // Stored in Jackalope's project-settings.json
    const settings = await wb.handle('tool.projectSettingsGet', { rangeId });
    assert.equal(settings.approvalModes.codex, 'auto');
    assert.equal(settings.dontAskOpenTerminals, false);

    // Dont-ask-again preference persists
    const updated = await wb.handle('tool.projectSettingsSave', { rangeId, dontAskOpenTerminals: true });
    assert.equal(updated.dontAskOpenTerminals, true);

    // Logged to project activity record
    const events = readActivity(root);
    assert.ok(events.some((e) => e.eventType === 'approval.changed' && e.agentId === 'codex'));

    // needs_you activity never stores prompt text
    await wb.handle('tool.activityRecord', {
      rangeId,
      agentId: 'claude',
      paneName: 'demo-claude',
      eventType: 'needs_you.shown',
      detail: 'DO NOT STORE THIS PROMPT',
    });
    const list = await wb.handle('tool.activityList', { rangeId, agentId: 'claude' });
    assert.equal(list.entries.length, 1);
    assert.ok(!list.entries[0].detail.includes('DO NOT STORE'));
  });
});

test('in-app project setup via workbench requires consent:true, preserves AGENTS.md, and is idempotent', async () => {
  await withTempWorkspace(async ({ root, stateDir }) => {
    const wb = createWorkbench({ root, stateDirectory: stateDir });
    const rangeId = '22222222-2222-4222-8222-222222222222';
    await wb.handle('tool.rangeSave', { id: rangeId, name: 'demo', root });

    fs.writeFileSync(path.join(root, 'AGENTS.md'), '# Existing\nCustom note.\n', 'utf8');
    const statusBefore = await wb.handle('tool.projectSetupStatus', { rangeId });
    assert.equal(statusBefore.setUp, false);

    await assert.rejects(() => wb.handle('tool.projectSetupRun', { rangeId, consent: false }), /consent/i);

    const run1 = await wb.handle('tool.projectSetupRun', { rangeId, consent: true });
    assert.equal(run1.setUp, true);
    const content1 = fs.readFileSync(path.join(root, 'AGENTS.md'), 'utf8');
    assert.ok(content1.includes('Custom note.'));
    assert.ok(content1.includes('counts as planned'));
    assert.ok(content1.includes('NEEDS PANE: <agent>'));
    assert.ok(content1.includes('Agent: <builder agent id>'));
    assert.ok(!content1.includes('docs/TEAM.md'));

    const run2 = await wb.handle('tool.projectSetupRun', { rangeId, consent: true });
    assert.equal(run2.setUp, true);
    assert.equal(fs.readFileSync(path.join(root, 'AGENTS.md'), 'utf8'), content1);
  });
});

test('workflow.requirements computes missing agents and workflow.save preserves shipped starter', async () => {
  await withTempWorkspace(async ({ root, stateDir }) => {
    const prevMuxHome = process.env.MUX_HOME;
    process.env.MUX_HOME = stateDir;
    const store = openStore(':memory:');
    const fakeAdapters = {
      discoverProviders: async () => [
        { id: 'codex', label: 'Codex', mode: 'cli', available: true, supportsWorkspaceWrite: true, models: ['sol'] },
        { id: 'claude', label: 'Claude', mode: 'cli', available: true, supportsWorkspaceWrite: true, models: ['sonnet'] },
        { id: 'gemini', label: 'Google Antigravity', mode: 'cli', available: true, supportsWorkspaceWrite: true, models: ['neon-medium'] },
      ],
      runProvider: async () => ({ ok: true, text: 'ok' }),
    };
    const control = createControl({ root, stateDirectory: stateDir, base: store, prelaunch: false, adapters: fakeAdapters });
    try {
      await control.refresh();
      const req = await control.handle('workflow.requirements', {
        workflowId: 'plan-build-verify-review.md',
        openTerminals: [],
        projectRoot: root,
        hasExistingAgentPane: false,
      });
      assert.equal(req.prompt.title, 'Before this workflow can run');
      assert.ok(req.agents.length >= 1);

      // Saving an edit from shipped starter saves a personal copy without overwriting shipped kit
      const saved = await control.handle('workflow.save', {
        name: 'Plan > Build > Verify > Review',
        description: 'My edited copy',
        fromShippedStarter: true,
        steps: [
          { id: 'plan', name: 'Plan', description: 'Plan work', task: 'architecture', access: 'read-only', requires: [] },
        ],
      });
      assert.equal(saved.id, 'plan-build-verify-review-copy.md');
    } finally {
      await control.close();
      store.close();
      if (prevMuxHome === undefined) delete process.env.MUX_HOME;
      else process.env.MUX_HOME = prevMuxHome;
    }
  });
});
