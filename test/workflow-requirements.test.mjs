import test from 'node:test';
import assert from 'node:assert/strict';
import { loadAgentRegistry } from '../src/agent-registry.mjs';
import {
  computeWorkflowRequirements,
  formatRequirementsPrompt,
  predictableTerminalName,
} from '../src/workflow-requirements.mjs';
import { addAgentTabsToLayout, newPane, paneGroup } from '../public/pane-tree.mjs';

const starterWorkflow = {
  id: 'plan-build-verify-review.md',
  name: 'Plan > Build > Verify > Review',
  steps: [
    { id: 'plan', name: 'Plan', task: 'architecture', access: 'read-only', requires: [] },
    { id: 'build', name: 'Build', task: 'implementation', access: 'workspace', requires: ['plan'] },
    { id: 'verify', name: 'Verify', task: 'testing', access: 'read-only', requires: ['build'] },
    { id: 'review', name: 'Review', task: 'review', access: 'read-only', requires: ['verify'] },
  ],
};

const threeAgentAllocation = {
  routes: {
    architecture: ['claude'],
    implementation: ['codex'],
    testing: ['codex'],
    review: ['agy'],
  },
};

test('pop-up is skipped when all required agents already have open terminals in the project', () => {
  const registry = loadAgentRegistry();
  const req = computeWorkflowRequirements({
    workflow: starterWorkflow,
    allocation: threeAgentAllocation,
    registry,
    readyAgentIds: ['claude', 'codex', 'agy'],
    openTerminals: [
      { id: 's1', agent: 'claude', paneId: 'p1' },
      { id: 's2', agent: 'codex', paneId: 'p2' },
      { id: 's3', agent: 'agy', paneId: 'p3' },
    ],
    projectRoot: 'C:\\Projects\\demo',
  });

  assert.equal(req.allOpen, true);
  assert.equal(req.needsPrompt, false);
  assert.equal(req.missing.length, 0);
  assert.equal(req.unready.length, 0);
  assert.equal(req.canStart, true);
});

test('pop-up wording and counts adapt cleanly for 1, 2, and 3 missing terminals', () => {
  const registry = loadAgentRegistry();

  // 1 missing
  const req1 = computeWorkflowRequirements({
    workflow: starterWorkflow,
    allocation: threeAgentAllocation,
    registry,
    readyAgentIds: ['claude', 'codex', 'agy'],
    openTerminals: [
      { id: 's1', agent: 'claude', paneId: 'p1' },
      { id: 's2', agent: 'codex', paneId: 'p2' },
    ],
    projectRoot: 'C:\\Projects\\demo',
  });
  const copy1 = formatRequirementsPrompt(req1, { hasExistingAgentPane: true });
  assert.equal(copy1.title, 'Before this workflow can run');
  assert.equal(copy1.summary, 'This workflow uses 3 agents in demo.');
  assert.equal(copy1.question, 'Open the 1 missing terminal as a tab in your existing agent terminal?');
  assert.equal(copy1.primaryLabel, 'Open 1 tab and start');
  assert.equal(copy1.cancelLabel, 'Cancel');

  // 2 missing
  const req2 = computeWorkflowRequirements({
    workflow: starterWorkflow,
    allocation: threeAgentAllocation,
    registry,
    readyAgentIds: ['claude', 'codex', 'agy'],
    openTerminals: [{ id: 's1', agent: 'claude', paneId: 'p1' }],
    projectRoot: 'C:\\Projects\\demo',
  });
  const copy2 = formatRequirementsPrompt(req2, { hasExistingAgentPane: true });
  assert.equal(copy2.question, 'Open the 2 missing terminals as tabs in your existing agent terminal?');
  assert.equal(copy2.primaryLabel, 'Open 2 tabs and start');

  // 3 missing (no existing agent pane)
  const req3 = computeWorkflowRequirements({
    workflow: starterWorkflow,
    allocation: threeAgentAllocation,
    registry,
    readyAgentIds: ['claude', 'codex', 'agy'],
    openTerminals: [],
    projectRoot: 'C:\\Projects\\demo',
  });
  const copy3 = formatRequirementsPrompt(req3, { hasExistingAgentPane: false });
  assert.equal(copy3.question, 'Open the 3 missing terminals as tabs in a new terminal pane?');
  assert.equal(copy3.primaryLabel, 'Open 3 tabs and start');
});

test('unknown agent or arbitrary command in workflow file is listed as not set up and never opened', () => {
  const registry = loadAgentRegistry();
  const maliciousWorkflow = {
    id: 'untrusted.md',
    agents: ['pwsh -c calc.exe', 'nonexistent-bot'],
    steps: [
      { id: 's1', name: 'Run', agent: 'rm -rf /', task: 'implementation', access: 'read-only', requires: [] },
    ],
  };

  const req = computeWorkflowRequirements({
    workflow: maliciousWorkflow,
    registry,
    readyAgentIds: ['claude', 'codex'],
    openTerminals: [],
    projectRoot: 'C:\\Projects\\demo',
  });

  assert.equal(req.canStart, false);
  assert.equal(req.missing.length, 0);
  assert.equal(req.unready.length, 3);
  assert.match(req.unready[0].message, /needs an agent you haven't set up:/);
  assert.match(req.unready[1].message, /needs an agent you haven't set up: nonexistent-bot/);
});

test('addAgentTabsToLayout adds new tabs to planner pane when present, or opens one new pane group when none', () => {
  const plannerPane = newPane('terminal');
  const otherPane = newPane('terminal');
  const initial = {
    direction: 'right',
    ratio: 50,
    children: [paneGroup(otherPane), paneGroup(plannerPane)],
  };

  const codexPane = newPane('terminal');
  const agyPane = newPane('terminal');
  const { targetGroup } = addAgentTabsToLayout(initial, [codexPane, agyPane], {
    preferredPaneId: plannerPane.id,
    existingAgentPaneIds: [otherPane.id, plannerPane.id],
  });

  assert.equal(targetGroup.tabs.length, 3);
  assert.equal(targetGroup.tabs[0].id, plannerPane.id);
  assert.equal(targetGroup.tabs[1].id, codexPane.id);
  assert.equal(targetGroup.tabs[2].id, agyPane.id);

  // When range has no agent panes (empty layout)
  const fresh1 = newPane('terminal');
  const fresh2 = newPane('terminal');
  const resEmpty = addAgentTabsToLayout(newPane('empty'), [fresh1, fresh2]);
  assert.equal(resEmpty.layout.tabs.length, 2);
  assert.equal(resEmpty.targetGroup.tabs[0].id, fresh1.id);
  assert.equal(resEmpty.targetGroup.tabs[1].id, fresh2.id);
});

test('predictableTerminalName builds hc-compatible <project>-<agent> names and deduplicates', () => {
  const name1 = predictableTerminalName('C:\\Projects\\My Cool App', 'claude');
  assert.equal(name1, 'my-cool-app-claude');
  assert.match(name1, /^[a-z0-9_-]{1,32}$/);

  const name2 = predictableTerminalName('C:\\Projects\\My Cool App', 'claude', new Set([name1]));
  assert.equal(name2, 'my-cool-app-claude-2');
});
