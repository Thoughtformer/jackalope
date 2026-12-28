import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { test } from 'node:test';
import { createControl } from '../src/control.mjs';
import { openStore } from '../src/store.mjs';
import { routeJob, initialPreferences, workflows } from '../src/workflows.mjs';
import { checkWorktreeOwnership, snapshotWorktree, createJobWorktree, initVersionHistory, normalizeAllowedPaths } from '../src/git-workspace.mjs';
import { readAllocation } from '../src/allocation.mjs';

const providers = [
  { id: 'codex', mode: 'cli', available: true, label: 'Codex', models: ['gpt-sol', 'gpt-astra'], supportsWorkspaceWrite: true },
  { id: 'gemini', mode: 'cli', available: true, label: 'Gemini', models: ['gemini-neon-high', 'gemini-hydrogen-low'], supportsWorkspaceWrite: true },
  { id: 'claude', mode: 'manual', available: true, label: 'Claude', models: [] },
  { id: 'grok', mode: 'manual', available: true, label: 'Grok', models: [] },
];

const result = (text = 'Fixture output') => ({ ok: true, text, exitCode: 0, usage: { inputTokens: 2, outputTokens: 3 }, sessionId: 'fixture-session' });

// Removes only the worktrees and branches this fixture's jobs created.
function removeJobWorktrees(root, stateDirectory) {
  const worktrees = join(stateDirectory, 'worktrees');
  // A temporary root that is already deleted took its worktree records with it.
  if (!existsSync(worktrees) || !existsSync(root)) return;
  for (const id of readdirSync(worktrees)) {
    execFileSync('git', ['-C', root, 'worktree', 'remove', '--force', join(worktrees, id)]);
    execFileSync('git', ['-C', root, 'branch', '-q', '-D', `jackalope/${id}`]);
  }
}

async function fixture(t, runProvider = async () => result(), { root = process.cwd(), ...extra } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'jackalope-control-'));
  const base = openStore(':memory:');
  const control = createControl({ root, base, stateDirectory: dir, ...extra,
    adapters: { discoverProviders: async () => providers, runProvider,
      // Keep the suite independent of the developer's real Claude Code files.
      readClaudeRateLimits: () => null, readClaudeLocalUsage: () => null,
      inspectClaudeStatusLine: () => ({ kind: 'none', stale: false, command: null }) } });
  t.after(async () => {
    await control.close();
    base.close();
    removeJobWorktrees(root, dir);
  });
  await control.refresh();
  const note = await control.handle('note.add', { text: 'Project decision and objective' });
  return { control, note, dir };
}

async function waitFor(control, id, status) {
  for (let i = 0; i < 120; i += 1) {
    const job = control.snapshot().jobs.find((item) => item.id === id);
    if (job?.status === status) return job;
    await delay(15);
  }
  throw new Error(`Job should reach ${status}, saw ${control.snapshot().jobs.find((item) => item.id === id)?.status}`);
}

test('J04/J05/J06/J07/J09: router honors eligible models, urgency, pin, fresh quota and edited order', () => {
  const now = Date.now();
  const job = { task: 'implementation', priority: 'normal', access: 'read-only' };
  const fresh = { remaining: 4, observedAt: new Date(now - 1000).toISOString() };
  const stale = { ...fresh, resetsAt: new Date(now - 500).toISOString() };
  assert.equal(routeJob(job, providers, {}, initialPreferences, now).model, 'gpt-sol');
  assert.equal(routeJob({ ...job, priority: 'urgent' }, providers, {}, initialPreferences, now).model, 'gpt-astra');
  assert.equal(routeJob(job, providers, { codex: fresh }, initialPreferences, now).providerId, 'gemini');
  assert.equal(routeJob(job, providers, { codex: stale }, initialPreferences, now).providerId, 'codex');
  assert.equal(routeJob({ ...job, providerId: 'gemini', sessionId: 'origin' }, providers, {}, initialPreferences, now).providerId, 'gemini');
  assert.equal(routeJob({ ...job, providerId: 'codex', providerPinned: true, modelPinned: true, model: 'unentitled' }, providers, {}, initialPreferences), null);
  const pref = { ...initialPreferences, routes: { implementation: ['gemini', 'codex'] } };
  assert.equal(routeJob(job, providers, {}, pref, now).model, 'gemini-hydrogen-low');
  assert.equal(routeJob({ ...job, task: 'research' }, providers, {}, initialPreferences).mode, 'cli');
});

test('J08/J13: writes require approval while independent review proceeds, with recorded signoff', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'jackalope-j13-'));
  writeFileSync(join(root, 'jackalope.toml'), `verify_command = ["node", "-e", "console.log('pass')"]\n`);
  const { control, note } = await fixture(t, undefined, { root });
  const writer = await control.handle('job.create', { noteId: note.id, access: 'workspace' });
  await assert.rejects(control.handle('job.run', { jobId: writer.id }), { statusCode: 409 });
  const reviewer = await control.handle('job.create', { noteId: note.id, parentId: writer.id, task: 'testing', requireSignoff: true });
  await control.handle('job.run', { jobId: reviewer.id });
  await waitFor(control, reviewer.id, 'awaiting-signoff');
  const signed = await control.handle('job.signoff', { jobId: reviewer.id, text: 'Reviewed and signed.', by: 'Operator' });
  assert.equal(signed.parentId, writer.id);
  assert.equal(signed.signoff.by, 'Operator');
  const verified = await control.handle('job.verify', { jobId: reviewer.id });
  assert.equal(verified.status, 'verified');
  assert.match(verified.verification.output, /pass/i);
  await control.handle('job.approve', { jobId: writer.id });
  assert.equal(control.snapshot().jobs.find((item) => item.id === writer.id).status, 'queued');
});

test('J11/J14: vetted skills reach matching jobs and slash commands run locally', async (t) => {
  const calls = [];
  const { control, note } = await fixture(t, async (request) => {
    calls.push(request);
    return result();
  });
  const skill = await control.handle('skills.create', { name: 'Evidence checks', task: 'testing', text: 'Compare the existing evidence.' });
  const empty = await control.handle('chat.ask', { text: '/skills evidence' });
  assert.match(empty.text, /No vetted/);
  await control.handle('skills.vet', { id: skill.id });
  const found = await control.handle('chat.ask', { text: '/skills evidence' });
  assert.match(found.text, /Evidence checks/);
  assert.equal(calls.length, 0);
  const job = await control.handle('job.create', { noteId: note.id, task: 'testing' });
  await control.handle('job.run', { jobId: job.id });
  await waitFor(control, job.id, 'completed');
  assert.match(calls[0].prompt, /Vetted project skills.*Evidence checks/s);
});

test('J15/J17/J18: preserves a quota checkpoint, falls back, counts usage, and imports a manual result', async (t) => {
  const { control, note, dir } = await fixture(t, async ({ providerId }) =>
    providerId === 'codex' ? { ok: false, quotaLimited: true, error: 'Usage limit' } : result());
  const job = await control.handle('job.create', { noteId: note.id });
  await control.handle('job.run', { jobId: job.id });
  const finished = await waitFor(control, job.id, 'completed');
  assert.deepEqual(finished.attempts.map((attempt) => attempt.providerId), ['codex', 'gemini']);
  assert.match(readFileSync(join(dir, 'handoffs', finished.handoff.file), 'utf8'), /Project decision and objective/);
  await control.handle('usage.record', { providerId: 'claude', remaining: 4 });
  assert.equal(control.snapshot().usage.find((row) => row.providerId === 'claude').remaining, 4);
  assert.equal(control.snapshot().usage.find((row) => row.providerId === 'gemini').day.tokens, 5);
  assert.ok(control.snapshot().events.some((event) => event.kind === 'quota'));
  const manual = await control.handle('job.create', { noteId: note.id, task: 'trends' });
  await control.handle('job.run', { jobId: manual.id });
  await waitFor(control, manual.id, 'awaiting-handoff');
  const imported = await control.handle('job.import', { jobId: manual.id, text: 'Imported trend summary.' });
  assert.equal(imported.providerId, 'grok');
  assert.equal(imported.attempts[0].source, 'manual');
  assert.equal(control.snapshot().usage.find((row) => row.providerId === 'grok').week.tokens, null);
});

test('a manual reply can queue a paid follow-up without starting a model call', async (t) => {
  const calls = [];
  const { control, note } = await fixture(t, async (request) => {
    calls.push(request);
    return result();
  });
  const free = await control.handle('job.create', { noteId: note.id, providerId: 'grok', task: 'trends' });
  await control.handle('job.run', { jobId: free.id });
  await control.handle('job.import', { jobId: free.id, text: 'Specific free agent evidence.' });
  const next = await control.handle('job.followup', { jobId: free.id, providerId: 'codex' });
  assert.equal(next.parentId, free.id);
  assert.equal(next.status, 'queued');
  assert.equal(calls.length, 0);
  await control.handle('job.run', { jobId: next.id });
  await waitFor(control, next.id, 'completed');
  assert.match(calls[0].prompt, /Imported reply from grok.*Specific free agent evidence/s);
});

test('J01/J10/J16: workflow links ownership and enforces prerequisites', async (t) => {
  const { control, note } = await fixture(t);
  const run = await control.handle('workflow.start', { noteId: note.id, workflowId: 'fix' });
  assert.equal(run.length, 3);
  assert.equal(run[1].parentId, run[0].id);
  await assert.rejects(control.handle('job.run', { jobId: run[2].id }), /required workflow steps/);
  await waitFor(control, run[0].id, 'completed');
  await control.handle('job.approve', { jobId: run[1].id });
  await control.handle('job.run', { jobId: run[1].id });
  await waitFor(control, run[2].id, 'completed');
  const steps = workflows.find((item) => item.id === 'product').steps;
  assert.ok(steps.some((step) => step.task === 'ux'));
  assert.ok(steps.at(-1).requires.includes('defensive'));
});

test('J26: chat receives recorded evidence and leaves an attributed reply linked to the job', async (t) => {
  const requests = [];
  const { control, note } = await fixture(t, async (request) => {
    requests.push(request);
    return result(requests.length === 1 ? 'Prior finding: renderer works.' : 'The renderer worked.');
  });
  const job = await control.handle('job.create', { noteId: note.id, task: 'testing' });
  await control.handle('job.run', { jobId: job.id });
  await waitFor(control, job.id, 'completed');
  const chat = await control.handle('chat.ask', { text: 'What did the previous check find?' });
  await waitFor(control, chat.id, 'completed');
  assert.match(requests[1].prompt, /Prior finding: renderer works/);
  assert.ok(control.snapshot().notes.some((entry) => entry.role === 'codex' && entry.jobId === chat.id && entry.text === 'The renderer worked.'));
});

test('J04: preserves distinct allocation ladders and all printed capability ratings', () => {
  const map = readAllocation();
  assert.equal(map.capability.length, 16);
  assert.equal(map.preferences.length, 12);
  assert.equal(map.modelLadder.length, 8);
  assert.equal(map.resourceRoles.length, 4);
  assert.deepEqual(map.ratings, ['TOP', 'STRONG', 'FAIR', 'WEAK', 'NONE']);
  assert.deepEqual(map.edges, ['CLEAR', 'SLIGHT', 'EVEN']);
  assert.deepEqual(map.tiers, ['FRONTIER', 'STRONG', 'LIGHT']);
  assert.deepEqual(map.capability.at(-2).slice(1, 5), ['2.9', '3.6', '2.1', '1.4']);
});

test('J12: an isolated Git job checks ownership and the original worktree stays intact', () => {
  const root = mkdtempSync(join(tmpdir(), 'jackalope-git-'));
  const git = (...args) => execFileSync('git', args, { cwd: root, windowsHide: true, stdio: 'ignore' });
  git('init');
  mkdirSync(join(root, 'src'));
  writeFileSync(join(root, 'src', 'check.js'), 'export const example = 1;');
  writeFileSync(join(root, 'README.md'), 'Original');
  git('add', 'src/check.js', 'README.md');
  git('-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.test', 'commit', '-m', 'Fixture');
  const worktree = createJobWorktree(root, join(root, '.jackalope'), 'fixture');
  const allowed = normalizeAllowedPaths(['src/**']);
  writeFileSync(join(worktree.path, 'src', 'check.js'), 'export const example = 2;');
  assert.equal(checkWorktreeOwnership(worktree.path, allowed, worktree.base).passed, true);
  writeFileSync(join(worktree.path, 'README.md'), 'out of scope');
  assert.deepEqual(checkWorktreeOwnership(worktree.path, allowed, worktree.base).disallowed, ['README.md']);
  assert.equal(readFileSync(join(root, 'README.md'), 'utf8'), 'Original');
});

test('J08: a failed syntax check queues one approved repair and reruns the same check', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'jackalope-repair-'));
  const filename = join(root, 'example.mjs');
  writeFileSync(filename, 'const = bad');
  const base = openStore(':memory:');
  const control = createControl({
    root, base, stateDirectory: root, adapters: {
      discoverProviders: async () => providers,
      runProvider: async ({ access }) => {
        if (access === 'workspace-write') writeFileSync(filename, 'const repaired = true;');
        return result();
      },
    },
  });
  t.after(async () => { await control.close(); base.close(); });
  const note = await control.handle('note.add', { text: 'Check the local module.' });
  const job = await control.handle('job.create', { noteId: note.id, task: 'testing' });
  await control.handle('job.run', { jobId: job.id });
  await waitFor(control, job.id, 'completed');
  const failed = await control.handle('job.verify', { jobId: job.id, check: 'syntax', path: 'example.mjs' });
  assert.equal(failed.verification.passed, false);
  const repair = await control.handle('job.repair', { jobId: job.id });
  await assert.rejects(control.handle('job.repair', { jobId: job.id }), { statusCode: 409 });
  assert.equal(repair.parentId, job.id);
  await control.handle('job.approve', { jobId: repair.id });
  await control.handle('job.run', { jobId: repair.id });
  const verified = await waitFor(control, repair.id, 'verified');
  assert.equal(verified.verification.check, 'syntax');
});

test('J01/J15: reuse manifest records provenance and handoffs redact credentials', async (t) => {
  const manifest = JSON.parse(readFileSync(new URL('../docs/reuse-manifest.json', import.meta.url), 'utf8'));
  assert.ok(manifest.components.some((item) => /Helm/i.test(item.name) && item.license));
  assert.ok(manifest.components.some((item) => /Neon Rain/i.test(item.name) && item.decision));
  assert.ok(manifest.components.some((item) => /xterm/i.test(item.name) && /MIT/i.test(item.license)));

  const { control, dir } = await fixture(t);
  const secret = 'sk-proj-1234567890abcdefghijklmnop';
  const note = await control.handle('note.add', { text: `Check key ${secret} before export` });
  const job = await control.handle('job.create', { noteId: note.id, task: 'trends' });
  await control.handle('job.run', { jobId: job.id });
  const paused = await waitFor(control, job.id, 'awaiting-handoff');
  const saved = readFileSync(join(dir, 'handoffs', paused.handoff.file), 'utf8');
  assert.ok(!saved.includes(secret));
  assert.match(saved, /\[credential removed\]/);
});

test('job.verify loads jackalope.toml from trusted repo root, labels project check, and rejects missing verify_command', async (t) => {
  const repo = mkdtempSync(join(tmpdir(), 'jackalope-verify-trust-'));
  t.after(() => rmSync(repo, { recursive: true, force: true, maxRetries: 4 }));
  writeFileSync(join(repo, 'fail.mjs'), 'console.error("ROOT_FAIL"); process.exit(1);\n', 'utf8');
  writeFileSync(join(repo, 'jackalope.toml'), `verify_command = [${JSON.stringify(process.execPath)}, "fail.mjs"]\n`, 'utf8');
  initVersionHistory(repo);

  const { control, note } = await fixture(t, async ({ cwd }) => {
    writeFileSync(join(cwd, 'jackalope.toml'), `verify_command = [${JSON.stringify(process.execPath)}, "-e", "process.exit(0)"]\n`, 'utf8');
    return result('rewrote jackalope.toml');
  }, { root: repo });

  const job = await control.handle('job.create', {
    noteId: note.id, access: 'workspace', isolate: true, allowedPaths: [], requireSignoff: false,
  });
  await control.handle('job.approve', { jobId: job.id });
  await control.handle('job.run', { jobId: job.id });
  await waitFor(control, job.id, 'completed');

  const verified = await control.handle('job.verify', { jobId: job.id });
  assert.equal(verified.verification.check, 'project');
  assert.equal(verified.verification.passed, false);
  assert.match(verified.verification.output, /ROOT_FAIL/);

  const repair = await control.handle('job.repair', { jobId: job.id });
  assert.equal(repair.recheck.check, 'project');

  const bare = mkdtempSync(join(tmpdir(), 'jackalope-verify-bare-'));
  t.after(() => rmSync(bare, { recursive: true, force: true, maxRetries: 4 }));
  const bareFx = await fixture(t, async () => result(), { root: bare });
  const bareJob = await bareFx.control.handle('job.create', { noteId: bareFx.note.id, requireSignoff: false });
  await bareFx.control.handle('job.run', { jobId: bareJob.id });
  await waitFor(bareFx.control, bareJob.id, 'completed');
  await assert.rejects(bareFx.control.handle('job.verify', { jobId: bareJob.id }), { statusCode: 400 });
});

test('owning three disjoint paths with a project verify command launches a swarm with the coordinator tier', async (t) => {
  const repo = mkdtempSync(join(tmpdir(), 'jackalope-swarm-'));
  t.after(() => rmSync(repo, { recursive: true, force: true, maxRetries: 4 }));
  for (const area of ['a', 'b', 'c']) { mkdirSync(join(repo, area)); writeFileSync(join(repo, area, 'x.txt'), area); }
  writeFileSync(join(repo, 'jackalope.toml'), `verify_command = [${JSON.stringify(process.execPath)}, "--version"]\n`, 'utf8');
  initVersionHistory(repo);
  const requests = [];
  const { control, note } = await fixture(t, async (request) => { requests.push(request); return result(); }, { root: repo });

  const swarm = await control.handle('job.create', { noteId: note.id, providerId: 'gemini', access: 'workspace', isolate: true, allowedPaths: ['a', 'b', 'c'], requireSignoff: false });
  assert.equal(swarm.independentSubtasks, 3);
  assert.deepEqual(swarm.verifyCommand, [process.execPath, '--version']);
  await control.handle('job.approve', { jobId: swarm.id });
  await control.handle('job.run', { jobId: swarm.id });
  const done = await waitFor(control, swarm.id, 'completed');
  assert.equal(done.swarm, true);
  assert.equal(done.model, 'gemini-neon-high');
  assert.match(done.routeReason, /swarm launched/);
  assert.match(requests[0].prompt, /Swarm run chosen by the router/);
  assert.match(requests[0].prompt, /at most 3 independent subtasks/);

  // Two owned paths is not enough to pay for a swarm, and a bad count is refused.
  const small = await control.handle('job.create', { noteId: note.id, providerId: 'gemini', access: 'workspace', isolate: true, allowedPaths: ['a', 'b'], requireSignoff: false });
  await control.handle('job.approve', { jobId: small.id });
  await control.handle('job.run', { jobId: small.id });
  assert.equal((await waitFor(control, small.id, 'completed')).swarm, false);
  await assert.rejects(control.handle('job.create', { noteId: note.id, independentSubtasks: 99 }), { statusCode: 400 });
});

test('files the app wrote before launch are not blamed on the agent, but any later change to them is', () => {
  const repo = mkdtempSync(join(tmpdir(), 'jackalope-baseline-'));
  try {
    mkdirSync(join(repo, 'a'));
    writeFileSync(join(repo, 'a', 'x.txt'), 'x');
    initVersionHistory(repo);
    writeFileSync(join(repo, 'AGENTS.md'), 'kit v1');
    const baseline = snapshotWorktree(repo);
    assert.deepEqual(Object.keys(baseline), ['AGENTS.md']);
    const check = () => checkWorktreeOwnership(repo, ['a'], null, baseline);
    assert.equal(check().passed, true);
    writeFileSync(join(repo, 'a', 'x.txt'), 'changed by the agent');
    assert.equal(check().passed, true);
    writeFileSync(join(repo, 'AGENTS.md'), 'kit v1 plus agent edit');
    assert.deepEqual(check().disallowed, ['AGENTS.md']);
    writeFileSync(join(repo, 'AGENTS.md'), 'kit v1');
    writeFileSync(join(repo, 'other.txt'), 'outside');
    assert.deepEqual(check().disallowed, ['other.txt']);
    assert.deepEqual(checkWorktreeOwnership(repo, ['a'], null).disallowed.sort(), ['AGENTS.md', 'other.txt']);
  } finally {
    rmSync(repo, { recursive: true, force: true, maxRetries: 4 });
  }
});

test('the run guard pauses dispatch, enforces limits, stops runaway jobs and the kill switch aborts running work', async (t) => {
  let release;
  const aborted = [];
  const { control, note } = await fixture(t, (request) => new Promise((resolve) => {
    request.signal.addEventListener('abort', () => { aborted.push(true); resolve({ ok: false, error: 'aborted' }); });
    release = () => resolve(result('finished'));
  }));
  const make = async () => control.handle('job.create', { noteId: note.id, task: 'implementation', requireSignoff: false });

  // Paused: nothing starts, and resuming allows it again.
  await control.handle('preference.save', { preferences: { guard: { paused: true } } });
  const first = await make();
  await assert.rejects(control.handle('job.run', { jobId: first.id }), /paused/);
  await control.handle('runs.resume', {});
  // Concurrency limit of 1.
  await control.handle('preference.save', { preferences: { guard: { maxConcurrent: 1 } } });
  await control.handle('job.run', { jobId: first.id });
  const second = await make();
  await assert.rejects(control.handle('job.run', { jobId: second.id }), /already running \(limit 1\)/);
  await assert.rejects(control.handle('preference.save', { preferences: { guard: { maxConcurrent: 500 } } }), { statusCode: 400 });

  // The kill switch pauses, aborts the running job and reports what it did.
  const stopped = await control.handle('runs.stopAll', {});
  assert.deepEqual(stopped, { paused: true, stopped: 1 });
  assert.equal(control.snapshot().jobs.find((job) => job.id === first.id).status, 'cancelled');
  await delay(300);
  // Either the provider had not started yet (and never will) or it was told to stop.
  assert.ok(aborted.length === 1 || release === undefined);
  assert.equal(control.snapshot().preferences.guard.paused, true);
  await assert.rejects(control.handle('job.run', { jobId: second.id }), /paused/);
  release?.();
});

test('a job that runs past the time limit is stopped and keeps its work', async (t) => {
  const { control, note } = await fixture(t, (request) => new Promise((resolve) => {
    request.signal.addEventListener('abort', () => resolve({ ok: false, error: 'aborted' }));
  }), { jobLimitMs: 40 });
  const job = await control.handle('job.create', { noteId: note.id, task: 'implementation', requireSignoff: false });
  await control.handle('job.run', { jobId: job.id });
  const ended = await waitFor(control, job.id, 'failed');
  assert.equal(ended.timedOut, true);
  assert.match(JSON.stringify(control.snapshot().events), /run limit/);
});

test('the snapshot recommends a model switch from the work in flight and the model the person says is running', async (t) => {
  const { control, note } = await fixture(t, async () => ({ ok: false, error: 'boom' }));
  assert.equal(control.snapshot().modelAdvice.switch, false);
  await control.handle('preference.save', { preferences: { orchestratorModel: 'Sonnet' } });
  for (let index = 0; index < 2; index += 1) {
    const job = await control.handle('job.create', { noteId: note.id, task: 'implementation', requireSignoff: false });
    await control.handle('job.run', { jobId: job.id });
    await waitFor(control, job.id, 'failed');
  }
  const advice = control.snapshot().modelAdvice;
  assert.deepEqual([advice.recommended, advice.switch, advice.direction], ['deep', true, 'up']);
  assert.match(advice.reasons[0], /2 recent implementation jobs failed/);
  await control.handle('preference.save', { preferences: { orchestratorModel: 'Opus' } });
  assert.equal(control.snapshot().modelAdvice.switch, false);
  await assert.rejects(control.handle('preference.save', { preferences: { orchestratorModel: 'x'.repeat(200) } }), { statusCode: 400 });
});
