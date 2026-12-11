import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { createControl } from '../src/control.mjs';
import { openStore } from '../src/store.mjs';

const provider = { id: 'codex', mode: 'cli', available: true, label: 'Codex', models: ['gpt-sol'], supportsWorkspaceWrite: true };
const step = (id, extra = {}) => ({ id, name: id, description: `Do ${id}`, task: 'analysis', ...extra });

async function fixture(t, { writes = true, runner = async () => ({ ok: true, text: 'done' }), git = false, providers = [provider] } = {}) {
  const dir = await mkdtemp(join(tmpdir(), 'jackalope-v2-'));
  const previous = process.env.MUX_HOME;
  const config = await readFile(new URL('../kit/ALLOCATION.toml', import.meta.url), 'utf8');
  await writeFile(join(dir, 'allocation.toml'), config.replace('[routes]', `[tasks]\nwrite_tests = { label = "Write tests"${writes ? ', writes = true' : ''} }\n\n[routes]\nwrite_tests = ["codex"]`));
  process.env.MUX_HOME = dir;
  const root = join(dir, 'project'); await mkdir(root);
  if (git) {
    const run = (...args) => execFileSync('git', args, { cwd: root, stdio: 'pipe' });
    run('init'); run('config', 'user.email', 'fixture@example.test'); run('config', 'user.name', 'Fixture');
    await writeFile(join(root, 'README.md'), 'fixture'); run('add', 'README.md'); run('commit', '-m', 'fixture');
  }
  const base = openStore(':memory:');
  const control = createControl({ root, stateDirectory: dir, base, prelaunch: false, adapters: { discoverProviders: async () => providers, runProvider: runner } });
  t.after(async () => {
    await control.close(); base.close();
    if (previous === undefined) delete process.env.MUX_HOME; else process.env.MUX_HOME = previous;
    await rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  });
  await control.refresh();
  return { control, dir };
}

async function waitFor(check) {
  for (let i = 0; i < 200; i++) { if (check()) return; await delay(15); }
  assert.fail('Timed out waiting for workflow');
}

test('v2 parallel steps feed an isolated pinned writer', async (t) => {
  const calls = [], gates = [];
  const { control } = await fixture(t, { git: true, runner: async (request) => {
    calls.push(request);
    if (request.access === 'read-only') await new Promise((resolve) => gates.push(resolve));
    return { ok: true, text: 'done' };
  } });
  const saved = await control.handle('workflow.save', { name: 'Parallel', description: 'Parallel proof', steps: [
    step('one'), step('two'), step('write', { task: 'implementation', access: 'workspace', requires: ['one', 'two'], agent: 'codex' }),
  ] });
  const jobs = await control.handle('workflow.start', { workflowId: saved.id });
  assert.equal(jobs[2].providerPinned, true); assert.equal(jobs[2].providerId, 'codex'); assert.equal(jobs[2].isolate, true);
  await waitFor(() => gates.length === 2); assert.deepEqual(calls.map((call) => call.access), ['read-only', 'read-only']);
  gates.forEach((release) => release());
  await waitFor(() => jobs.slice(0, 2).every((job) => control.snapshot().jobs.find((item) => item.id === job.id)?.status === 'completed'));
  await control.handle('job.approve', { jobId: jobs[2].id });
  await control.handle('job.run', { jobId: jobs[2].id });
  await waitFor(() => calls.length === 3);
  assert.equal(calls[2].access, 'workspace-write'); assert.equal(calls[2].providerId, 'codex');
});

test('custom write opt-in permits workspace workflow and manual jobs', async (t) => {
  const calls = [];
  const { control } = await fixture(t, { git: true, runner: async (request) => { calls.push(request); return { ok: true, text: 'done' }; } });
  const saved = await control.handle('workflow.save', { name: 'Custom', description: 'Custom write', steps: [step('custom', { task: 'write_tests', access: 'workspace', agent: 'codex' })] });
  const [job] = await control.handle('workflow.start', { workflowId: saved.id });
  await control.handle('job.approve', { jobId: job.id }); await control.handle('job.run', { jobId: job.id });
  await waitFor(() => calls.length === 1); assert.equal(calls[0].access, 'workspace-write');
  const note = await control.handle('note.add', { text: 'manual' });
  const manual = await control.handle('job.create', { noteId: note.id, task: 'write_tests', access: 'workspace' });
  assert.equal(manual.access, 'workspace');
  await assert.rejects(control.handle('job.create', { noteId: note.id, task: 'analysis', access: 'workspace' }), /Workspace writes are for implementation tasks/);
});

test('custom task without write opt-in is refused by named step', async (t) => {
  const { control } = await fixture(t, { writes: false });
  await assert.rejects(control.handle('workflow.save', { steps: [step('custom', { task: 'write_tests', access: 'workspace' })] }), (e) => e.statusCode === 400 && /Step custom:.*writes = true/.test(e.message));
});

for (const [name, steps, pattern] of [
  ['unknown task', [step('bad', { task: 'missing' })], /Step bad: Unknown task/],
  ['unknown requires', [step('bad', { requires: ['missing'] })], /Step bad: Unknown requires/],
  ['cycle', [step('a', { requires: ['b'] }), step('b', { requires: ['a'] })], /Step .*: Dependency cycle/],
  ['duplicate', [step('a'), step('a')], /Step a: Duplicate id/],
  ['unknown agent', [step('bad', { agent: 'missing' })], /Step bad: Unknown pinned agent/],
  ['too many', Array.from({ length: 51 }, (_, i) => step(`step-${i}`)), /Step 51: More than 50/],
  ['agent without write support', [step('bad', { task: 'implementation', access: 'workspace', agent: 'codex' })], /Step bad: Pinned agent does not support/],
  ['later dependency', [step('a', { requires: ['b'] }), step('b')], /Step a: Requires must name an earlier step/],
]) test(`v2 validation: ${name}`, async (t) => {
  const { control } = await fixture(t, name === 'agent without write support' ? { providers: [{ ...provider, supportsWorkspaceWrite: false }] } : {});
  await assert.rejects(control.handle('workflow.save', { steps }), (error) => error.statusCode === 400 && pattern.test(error.message));
});

test('v1 and plain Markdown keep linear read-only analysis fallback', async (t) => {
  const { control, dir } = await fixture(t);
  await mkdir(join(dir, 'workflows'), { recursive: true });
  await writeFile(join(dir, 'workflows', 'old.md'), '---\nname: Old\nformat: jackalope-steps\n---\n## Steps\n1. unknown label\n   First\n2. testing\n   Second\n');
  await writeFile(join(dir, 'workflows', 'plain.md'), '# Just a note');
  const jobs = await control.handle('workflow.start', { workflowId: 'old.md' });
  assert.equal(jobs[0].task, 'analysis'); assert.equal(jobs[1].task, 'testing');
  assert.deepEqual(jobs[1].requires, ['0']); assert.ok(jobs.every((job) => job.access === 'read-only'));
  const [plain] = await control.handle('workflow.start', { workflowId: 'plain.md' });
  assert.equal(plain.task, 'analysis'); assert.equal(plain.access, 'read-only');
});
