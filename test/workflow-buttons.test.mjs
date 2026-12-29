import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { createWorkflowUi } from '../public/app-helpers.mjs';
import { runCli } from '../src/mux/cli.mjs';
import { defaultRepoKitDir } from '../src/mux/kit.mjs';
import { removeTempSync } from './remove-temp.mjs';

class Element {
  children = [];
  dataset = {};
  classList = { add() {} };
  value = '';
  textContent = '';
  constructor(tag) { this.tag = tag; }
  append(...nodes) { this.children.push(...nodes); }
  after(node) { this.sibling = node; }
  closest() { return this.parent; }
  setAttribute() {}
  addEventListener(event, handler) { this[event] = handler; }
  set innerHTML(_) { assert.fail('Job fields must use textContent'); }
}

function mount({ jobs = [], approve = true } = {}) {
  const nodes = new Map(['workflows', 'workflow-create', 'workflow-preview', 'workflow-library-list', 'workflow-folder-form', 'library-roles']
    .map((id) => [id, new Element(id)]));
  const select = nodes.get('workflows');
  const controls = new Element('controls');
  const section = new Element('section');
  select.parent = controls;
  controls.parent = section;
  controls.append(select);
  section.append(controls);
  const calls = [];
  const context = {
    $: (id) => nodes.get(id),
    document: { createElement: (tag) => new Element(tag) },
    state: { jobs, tasks: { implementation: 'Implementation' } },
    list: (value) => value,
    getProviders: () => [{ id: 'codex', label: 'Codex' }],
    setContent: (element, children) => { element.children = children; },
    perform: async (action, fields) => {
      calls.push([action, { ...fields }]);
      return action !== 'job.approve' || approve;
    },
  };
  const item = (tag, value, className) => {
    const result = context.document.createElement(tag);
    if (value !== undefined && value !== null) result.textContent = value;
    if (className) result.className = className;
    return result;
  };
  const button = (label, handle, { variant, key, disabled = false } = {}) => {
    const result = item('button', label, variant);
    result.type = 'button';
    result.disabled = disabled;
    if (key) result.dataset.focusKey = key;
    result.addEventListener('click', handle);
    return result;
  };
  const result = createWorkflowUi({ ...context, item, button });
  return { ...result, select, controls, calls };
}

test('the selected workflow Start button stays in the selector row and submits the selected id', async () => {
  const { workflowStart, syncWorkflowStart, select, controls, calls } = mount();
  assert.equal(workflowStart.textContent, 'Start');
  assert.equal(controls.children.at(-1), workflowStart);
  assert.equal(workflowStart.disabled, true);
  select.value = 'my-workflow.md';
  syncWorkflowStart();
  assert.equal(workflowStart.disabled, false);
  await workflowStart.click();
  assert.deepEqual(calls, [['workflow.start', { workflowId: 'my-workflow.md' }]]);
  select.value = '';
  syncWorkflowStart();
  assert.equal(workflowStart.disabled, true);
});

test('workflow start stays disabled with no selected workflow', () => {
  const { workflowStart, syncWorkflowStart, select } = mount();
  select.value = '';
  syncWorkflowStart();
  assert.equal(workflowStart.disabled, true);
});

test('Jobs show newest managed steps first, keep text literal, and approve before running', async () => {
  const literal = '<img src=x onerror=alert(1)>';
  const base = { type: 'managed', task: 'implementation', access: 'workspace', isolate: true, providerId: 'codex' };
  const jobs = [
    { ...base, id: 'old', status: 'queued', approvedAt: 'approved', createdAt: '2026-01-01' },
    { ...base, id: 'pending', status: 'awaiting-approval', createdAt: '2026-01-02',
      stepId: 'fix', stepDescription: literal, worktree: { path: literal } },
    { ...base, type: 'baseline', id: 'ignored' },
  ];
  const { renderJobs, jobList, calls } = mount({ jobs });
  renderJobs();
  assert.equal(jobList.children.length, 2);
  const [pending, approved] = jobList.children;
  assert.equal(pending.children[0].children[0].textContent, 'fix · Implementation');
  assert.equal(pending.children[1].textContent, 'Agent: Codex · Access: workspace · Isolated worktree · Target: ' + literal);
  assert.equal(pending.children[2].textContent, literal);
  assert.equal(pending.children[2].children.length, 0);
  assert.equal(approved.children[0].children.length, 2);
  assert.equal(approved.children[0].children[1].textContent, 'queued · approved');
  const approve = pending.children[0].children[2];
  assert.equal(approve.textContent, 'Approve');
  await approve.click();
  assert.deepEqual(calls, [['job.approve', { jobId: 'pending' }], ['job.run', { jobId: 'pending' }]]);

  const rejection = mount({ jobs, approve: false });
  rejection.renderJobs();
  await rejection.jobList.children[0].children[0].children[2].click();
  assert.deepEqual(rejection.calls, [['job.approve', { jobId: 'pending' }]]);
});

test('mux init prints the ownership hint as its last line', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'jackalope-init-hint-'));
  t.after(() => removeTempSync(root));
  const project = join(root, 'project');
  const kit = join(root, 'kit');
  mkdirSync(project);
  const output = [];
  const io = { cwd: project, stdout: (line) => output.push(line), stderr: (line) => assert.fail(line) };
  assert.equal(await runCli(['install', '--source', defaultRepoKitDir(), '--kit-dir', kit], io), 0);
  assert.equal(await runCli(['init', '--project', project, '--kit-dir', kit, '--no-exclude'], io), 0);
  assert.equal(output.at(-1), 'Note: agents following AGENTS.md write .agent/plan.md and .agent/checkpoint.md. If this project uses jackalope.toml, include .agent/** in owned_paths so those writes are not flagged by the merge guards.');
});
