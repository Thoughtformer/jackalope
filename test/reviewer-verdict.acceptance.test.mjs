import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { reviewGate } from '../src/gate.mjs';
import { createWorkbench } from '../src/workbench.mjs';
import { showStageViewDialog } from '../public/stage-view.mjs';
import { removeTempSync } from './remove-temp.mjs';

const BIN = join(process.cwd(), 'bin', 'jackalope.mjs');
const DECLARED = { ancestors: [], runHc: () => JSON.stringify({ terminals: [] }) };

function makeRepo(t) {
  const dir = mkdtempSync(join(tmpdir(), 'jk-verdict-'));
  const root = join(dir, 'project');
  mkdirSync(join(root, 'src'), { recursive: true });
  mkdirSync(join(root, '.agent', 'tasks'), { recursive: true });
  t.after(() => { try { removeTempSync(dir); } catch {} });
  execFileSync('git', ['init', '-q'], { cwd: root, windowsHide: true });
  execFileSync('git', ['config', 'user.name', 'Test'], { cwd: root, windowsHide: true });
  execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: root, windowsHide: true });
  writeFileSync(join(root, 'src', 'app.mjs'), 'export const v = 1;\n');
  writeFileSync(join(root, 'jackalope.toml'), [
    'verify_command = ["node", "-e", "process.exit(0)"]',
    'agents = ["claude", "codex", "agy"]',
    '[team]',
    'enabled = true',
    'workflow = "engineering-loop"',
    'orchestrator = "claude"',
    'planner = "claude"',
    'builder = "codex"',
    'reviewer = "agy"',
    '',
  ].join('\n'));
  execFileSync('git', ['add', '.'], { cwd: root, windowsHide: true });
  execFileSync('git', ['commit', '-q', '-m', 'init'], { cwd: root, windowsHide: true });
  return { dir, root, stateDir: join(dir, 'state'), homeDir: join(dir, 'home') };
}

function writeTask(root, id) {
  writeFileSync(join(root, '.agent', 'tasks', `${id}.md`), [
    `# Task ${id}`,
    'Path: small',
    'Builder: codex',
    'Owned paths: src/**',
    'Stage: scope | done | ok',
    'Stage: build | done | ok',
    'Stage: verify | done | ok',
    'Stage: review | done | ok',
    '',
  ].join('\n'));
  writeFileSync(join(root, '.agent', 'learnings.md'), `- ${id}: none\n`);
}

function cli(root, args) {
  const res = spawnSync(process.execPath, [BIN, ...args, '--cwd', root], { encoding: 'utf8', windowsHide: true });
  return { status: res.status, out: `${res.stdout ?? ''}${res.stderr ?? ''}` };
}

function recordReview(root, id, { verdict, findings, standards = 'pass', spec = 'pass', by = 'agy' }) {
  const reviewed = reviewGate(root, id, { by, standards, spec, verdict, findings, ...DECLARED });
  return { status: reviewed.ok ? 0 : 1, out: (reviewed.reasons ?? []).join(' ') };
}

async function stageText(task) {
  class FakeEl {
    constructor(tag) { this.tagName = tag.toUpperCase(); this.children = []; this.disabled = false; this.textContent = ''; this.open = false; this.className = ''; this.id = ''; }
    append(...nodes) { this.children.push(...nodes); }
    replaceChildren(...nodes) { this.children = [...nodes]; }
    addEventListener() {}
    showModal() { this.open = true; }
    close() { this.open = false; }
    findAll(pred, out = []) {
      if (pred(this)) out.push(this);
      for (const child of this.children) if (child instanceof FakeEl) child.findAll(pred, out);
      return out;
    }
    text() { return [this.textContent, ...this.children.map((child) => child.text?.() ?? '')].join('\n'); }
  }
  const orig = globalThis.document;
  const body = new FakeEl('body');
  globalThis.document = { body, createElement: (tag) => new FakeEl(tag), getElementById: (id) => body.findAll((node) => node.id === id)[0] ?? null };
  try {
    await showStageViewDialog({
      folderName: 'demo',
      rangeId: 'r1',
      tell: () => {},
      post: async () => ({
        enabled: true,
        workflow: 'engineering-loop',
        skillVersions: {},
        stageSkills: [],
        planner: { agent: 'claude', paneId: null, state: null, canSend: false },
        tasks: [task],
      }),
    });
    const dialog = globalThis.document.getElementById('jackalope-stage-dialog');
    return { text: dialog.text(), scripts: dialog.findAll((node) => node.tagName === 'SCRIPT') };
  } finally {
    globalThis.document = orig;
  }
}

test('gate verdict shows the reviewer accept verdict and findings, not only a gate summary', async (t) => {
  const { root, stateDir, homeDir } = makeRepo(t);
  writeTask(root, 't-accept');
  assert.equal(cli(root, ['gate', 'verify', 't-accept']).status, 0);
  const recorded = recordReview(root, 't-accept', { verdict: 'accept', findings: 'Checks match the diff.' });
  assert.equal(recorded.status, 0, recorded.out);

  const shown = cli(root, ['gate', 'verdict', 't-accept']);
  assert.equal(shown.status, 0, shown.out);
  assert.match(shown.out, /agy/);
  assert.match(shown.out, /accept/);
  assert.match(shown.out, /Checks match the diff\./);

  const json = cli(root, ['gate', 'verdict', 't-accept', '--json']);
  const parsed = JSON.parse(json.out);
  assert.equal(parsed.review.by, 'agy');
  assert.equal(parsed.review.verdict, 'accept');
  assert.equal(parsed.review.findings, 'Checks match the diff.');
  assert.equal(parsed.review.stale, false);

  const wb = createWorkbench({ root, stateDirectory: stateDir, homeDir });
  t.after(() => wb.close());
  const view = await wb.handle('tool.stageViewGet', {});
  const task = view.tasks.find((row) => row.id === 't-accept');
  assert.equal(task.review.by, 'agy');
  assert.equal(task.review.verdict, 'accept');
  assert.equal(task.review.findings, 'Checks match the diff.');
  const rendered = await stageText(task);
  assert.match(rendered.text, /agy/);
  assert.match(rendered.text, /accept/);
  assert.match(rendered.text, /Checks match the diff\./);
});

test('a send-back stays a send-back, and hostile findings render as text', async (t) => {
  const { root, stateDir, homeDir } = makeRepo(t);
  writeTask(root, 't-back');
  assert.equal(cli(root, ['gate', 'verify', 't-back']).status, 0);
  const hostile = '<script>alert(1)</script> **not html**';
  const recorded = recordReview(root, 't-back', { verdict: 'send-back', standards: 'fail', spec: 'fail', findings: hostile });
  assert.equal(recorded.status, 0, recorded.out);

  const shown = cli(root, ['gate', 'verdict', 't-back']);
  assert.match(shown.out, /send-back/);
  assert.match(shown.out, /<script>alert\(1\)<\/script>/);
  assert.equal(cli(root, ['gate', 't-back']).status, 1);

  const wb = createWorkbench({ root, stateDirectory: stateDir, homeDir });
  t.after(() => wb.close());
  const task = (await wb.handle('tool.stageViewGet', {})).tasks.find((row) => row.id === 't-back');
  assert.equal(task.review.verdict, 'send-back');
  assert.equal(task.review.findings, hostile);
  const rendered = await stageText(task);
  assert.match(rendered.text, /send-back/);
  assert.match(rendered.text, /<script>alert\(1\)<\/script>/);
  assert.equal(rendered.scripts.length, 0);
});

test('a stale review is marked stale after the diff changes', async (t) => {
  const { root, stateDir, homeDir } = makeRepo(t);
  writeTask(root, 't-stale');
  assert.equal(cli(root, ['gate', 'verify', 't-stale']).status, 0);
  assert.equal(recordReview(root, 't-stale', { verdict: 'accept', findings: 'Looked current.' }).status, 0);
  writeFileSync(join(root, 'src', 'app.mjs'), 'export const v = 2;\n');

  const shown = cli(root, ['gate', 'verdict', 't-stale', '--json']);
  const parsed = JSON.parse(shown.out);
  assert.equal(parsed.review.stale, true);
  assert.equal(parsed.review.verdict, 'accept');

  const wb = createWorkbench({ root, stateDirectory: stateDir, homeDir });
  t.after(() => wb.close());
  const task = (await wb.handle('tool.stageViewGet', {})).tasks.find((row) => row.id === 't-stale');
  assert.equal(task.review.stale, true);
  const rendered = await stageText(task);
  assert.match(rendered.text, /stale/i);
});

test('the verdict names the recorded reviewer, and an old record with no new fields still opens', async (t) => {
  const { root, stateDir, homeDir } = makeRepo(t);
  writeTask(root, 't-who');
  assert.equal(cli(root, ['gate', 'verify', 't-who']).status, 0);
  assert.equal(recordReview(root, 't-who', { verdict: 'accept', findings: 'agy wrote this.', by: 'agy' }).status, 0);
  const shown = cli(root, ['gate', 'verdict', 't-who']);
  assert.match(shown.out, /\bagy\b/);
  assert.doesNotMatch(shown.out, /reviewer:\s*claude/i);

  writeTask(root, 't-old');
  mkdirSync(join(root, '.jackalope', 'gate'), { recursive: true });
  writeFileSync(join(root, '.jackalope', 'gate', 't-old.json'), `${JSON.stringify({
    id: 't-old',
    approvals: {},
    review: { by: 'agy', standards: 'pass', spec: 'pass', diffHash: 'old', at: '2026-01-01T00:00:00.000Z' },
  }, null, 2)}\n`);
  const old = cli(root, ['gate', 'verdict', 't-old']);
  assert.equal(old.status, 0, old.out);
  assert.match(old.out, /agy/);
  assert.match(old.out, /findings were not recorded/i);

  const wb = createWorkbench({ root, stateDirectory: stateDir, homeDir });
  t.after(() => wb.close());
  const tasks = (await wb.handle('tool.stageViewGet', {})).tasks;
  const who = tasks.find((row) => row.id === 't-who');
  assert.equal(who.review.by, 'agy');
  const oldTask = tasks.find((row) => row.id === 't-old');
  assert.equal(oldTask.review.by, 'agy');
  assert.equal(oldTask.review.findings, '');
  const rendered = await stageText(oldTask);
  assert.match(rendered.text, /findings were not recorded/i);
  assert.equal(readFileSync(join(root, '.jackalope', 'gate', 't-old.json'), 'utf8').includes('"findings"'), false);
});
