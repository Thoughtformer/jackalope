import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { loadAllocation, saveAllocationRoutes } from '../src/allocation-config.mjs';
import { computeWorkflowRequirements } from '../src/workflow-requirements.mjs';
import { loadTrustedRegistry } from '../src/agent-registry.mjs';
import { removeTemp } from './remove-temp.mjs';

async function withTempDir(prefix, fn) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
  try {
    return await fn(dir);
  } finally {
    await removeTemp(dir);
  }
}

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
