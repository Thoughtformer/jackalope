import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { loadAgentRegistry } from '../src/agent-registry.mjs';
import { seedStarterTemplates } from '../src/starter-templates.mjs';
import { computeWorkflowRequirements, formatRequirementsPrompt } from '../src/workflow-requirements.mjs';

const starterV2Workflow = {
  id: 'plan-build-verify-review.md',
  name: 'Plan > Explore > Build > Verify > Review > Accept',
  steps: [
    { id: 'plan', name: 'Plan', task: 'architecture', access: 'read-only', requires: [] },
    { id: 'explore', name: 'Explore', task: 'analysis', access: 'read-only', requires: ['plan'] },
    { id: 'build', name: 'Build', task: 'implementation', access: 'workspace', requires: ['explore'] },
    { id: 'verify', name: 'Verify', task: 'testing', access: 'read-only', requires: ['build'] },
    { id: 'review', name: 'Review', task: 'review', access: 'read-only', requires: ['verify'] },
    { id: 'accept', name: 'Accept', task: 'architecture', access: 'read-only', requires: ['review'] },
  ],
};

async function withTempDir(prefix, fn) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
  try {
    return await fn(dir);
  } finally {
    await fs.rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
}

test('3-agent stack resolves Planner=claude, Builder=codex, Explorer+Reviewer=agy and lists all 3 once each', () => {
  const registry = loadAgentRegistry();
  const allocation = {
    routes: {
      architecture: ['claude-code', 'gemini', 'codex'],
      analysis: ['gemini', 'codex', 'claude-code'],
      implementation: ['codex', 'gemini', 'claude-code'],
      testing: ['codex', 'gemini', 'claude-code'],
      review: ['gemini', 'claude-code', 'codex'],
    },
  };

  const req = computeWorkflowRequirements({
    workflow: starterV2Workflow,
    allocation,
    registry,
    readyAgentIds: ['claude', 'codex', 'agy'],
    openTerminals: [{ id: 's1', agent: 'claude', paneId: 'p1' }],
    projectRoot: 'C:\\Projects\\demo',
  });

  assert.equal(req.roleAssignments.plan, 'claude');
  assert.equal(req.roleAssignments.explore, 'agy');
  assert.equal(req.roleAssignments.build, 'codex');
  assert.equal(req.roleAssignments.review, 'agy');
  assert.equal(req.roleAssignments.accept, 'claude');
  assert.notEqual(req.reviewerAgentId, req.builderAgentId);

  const ids = req.agents.map((a) => a.id);
  assert.deepEqual(ids, ['claude', 'agy', 'codex']);
  assert.equal(new Set(ids).size, 3);

  const prompt = formatRequirementsPrompt(req, { hasExistingAgentPane: true });
  assert.equal(prompt.summary, 'This workflow uses 3 agents in demo.');
  assert.equal(prompt.primaryLabel, 'Open 2 tabs and start');
});

test('2-agent stack enforces independent Reviewer != Builder even if review route lists Builder first', () => {
  const registry = loadAgentRegistry();
  const allocation = {
    routes: {
      architecture: ['claude', 'codex'],
      analysis: ['codex', 'claude'],
      implementation: ['codex', 'claude'],
      testing: ['codex', 'claude'],
      review: ['codex', 'claude'], // intentionally puts Builder first
    },
  };

  const req = computeWorkflowRequirements({
    workflow: starterV2Workflow,
    allocation,
    registry,
    readyAgentIds: ['claude', 'codex'],
    openTerminals: [],
    projectRoot: 'C:\\Projects\\demo',
  });

  assert.equal(req.builderAgentId, 'codex');
  assert.equal(req.reviewerAgentId, 'claude', 'Reviewer must differ from Builder when 2 agents exist');
  assert.equal(req.roleAssignments.explore, 'codex', 'With 2 agents, Explorer and Builder may share one');
  assert.deepEqual(req.agents.map((a) => a.id).sort(), ['claude', 'codex']);

  const prompt = formatRequirementsPrompt(req, { hasExistingAgentPane: false });
  assert.equal(prompt.summary, 'This workflow uses 2 agents in demo.');
  assert.equal(prompt.primaryLabel, 'Open 2 tabs and start');
});

test('1-agent stack resolves all roles to the single agent and workflow still runs', () => {
  const registry = loadAgentRegistry();
  const allocation = {
    routes: {
      architecture: ['codex'],
      analysis: ['codex'],
      implementation: ['codex'],
      testing: ['codex'],
      review: ['codex'],
    },
  };

  const req = computeWorkflowRequirements({
    workflow: starterV2Workflow,
    allocation,
    registry,
    readyAgentIds: ['codex'],
    openTerminals: [],
    projectRoot: 'C:\\Projects\\demo',
  });

  assert.equal(req.canStart, true);
  assert.equal(req.builderAgentId, 'codex');
  assert.equal(req.reviewerAgentId, 'codex');
  assert.deepEqual(req.agents.map((a) => a.id), ['codex']);

  const prompt = formatRequirementsPrompt(req, { hasExistingAgentPane: false });
  assert.equal(prompt.summary, 'This workflow uses 1 agent in demo.');
  assert.equal(prompt.primaryLabel, 'Open 1 tab and start');
});

test('starter workflow upgrade: upgrades in place when unmodified, adds Recommended v2 copy when user-edited', async () => {
  const v1Workflow = [
    '---',
    'name: "Plan > Build > Verify > Review"',
    'description: "Original v1 starter."',
    'format: "jackalope-steps-v2"',
    'version: 1',
    '---',
    '## Steps',
    '',
    '```toml',
    'step = { id = "plan", name = "Plan", description = "Plan", task = "architecture", access = "read-only", requires = [] }',
    '```',
    '',
  ].join('\n');

  // Case A: unmodified v1 copy upgrades in place to shipped v2
  await withTempDir('jk-upgrade-unmod-', async (dir) => {
    const v1Src = path.join(dir, 'v1-wf');
    await fs.mkdir(v1Src, { recursive: true });
    await fs.writeFile(path.join(v1Src, 'plan-build-verify-review.md'), v1Workflow, 'utf8');

    seedStarterTemplates({ stateDirectory: dir, rolesSource: path.join(dir, 'no-roles'), workflowsSource: v1Src });
    const upgraded = seedStarterTemplates({ stateDirectory: dir, rolesSource: path.join(dir, 'no-roles') });

    assert.equal(upgraded.results.find((r) => r.key === 'workflows/plan-build-verify-review.md')?.action, 'upgraded');
    const content = await fs.readFile(path.join(dir, 'workflows', 'plan-build-verify-review.md'), 'utf8');
    assert.match(content, /Plan > Explore > Build > Verify > Review > Accept/);
    assert.match(content, /version: 2/);
    await assert.rejects(fs.access(path.join(dir, 'workflows', 'plan-build-verify-review-v2.md')));
  });

  // Case B: user-edited v1 copy is left untouched and Recommended v2 copy is added beside it
  await withTempDir('jk-upgrade-edited-', async (dir) => {
    const v1Src = path.join(dir, 'v1-wf');
    await fs.mkdir(v1Src, { recursive: true });
    await fs.writeFile(path.join(v1Src, 'plan-build-verify-review.md'), v1Workflow, 'utf8');

    seedStarterTemplates({ stateDirectory: dir, rolesSource: path.join(dir, 'no-roles'), workflowsSource: v1Src });
    const userEdited = v1Workflow.replace('Original v1 starter.', 'My custom workflow edits.');
    await fs.writeFile(path.join(dir, 'workflows', 'plan-build-verify-review.md'), userEdited, 'utf8');

    const upgraded = seedStarterTemplates({ stateDirectory: dir, rolesSource: path.join(dir, 'no-roles') });
    assert.equal(upgraded.results.find((r) => r.key === 'workflows/plan-build-verify-review.md')?.action, 'kept');
    assert.equal(upgraded.results.find((r) => r.key === 'workflows/plan-build-verify-review-v2.md')?.action, 'added-versioned');

    // User's edited copy is preserved verbatim
    assert.equal(await fs.readFile(path.join(dir, 'workflows', 'plan-build-verify-review.md'), 'utf8'), userEdited);
    // New v2 copy has "Recommended v2:" name and one-line note
    const v2Copy = await fs.readFile(path.join(dir, 'workflows', 'plan-build-verify-review-v2.md'), 'utf8');
    assert.match(v2Copy, /name: "Recommended v2: Plan > Explore > Build > Verify > Review > Accept"/);
    assert.match(v2Copy, /Updated starter v2 added beside your edited copy\./);
  });
});
