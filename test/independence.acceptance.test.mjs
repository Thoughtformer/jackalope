import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { createWorkbench } from '../src/workbench.mjs';
import { showStageViewDialog } from '../public/stage-view.mjs';

const BIN = join(process.cwd(), 'bin', 'jackalope.mjs');

function makeRepo(t) {
  const dir = mkdtempSync(join(tmpdir(), 'jk-indep-'));
  const root = join(dir, 'project');
  mkdirSync(join(root, 'src'), { recursive: true });
  mkdirSync(join(root, 'test'), { recursive: true });
  mkdirSync(join(root, '.agent', 'tasks'), { recursive: true });
  t.after(() => { try { rmSync(dir, { recursive: true, force: true, maxRetries: 5 }); } catch {} });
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

function writeLearnings(root, id) {
  writeFileSync(join(root, '.agent', 'learnings.md'), `- ${id}: none\n`);
}

function writeAskOnly(root, id, request) {
  writeFileSync(join(root, '.agent', 'tasks', `${id}.md`), [`# Task ${id}`, request, ''].join('\n'));
}

function writePlan(root, id, { risk = null, acceptance = null } = {}) {
  writeFileSync(join(root, '.agent', 'tasks', `${id}.md`), [
    `# Task ${id}`,
    ...(risk ? [`Risk: ${risk}`] : []),
    'Path: small',
    'Builder: codex',
    'Owned paths: src/**',
    ...(acceptance ? [`acceptance_paths: ${acceptance}`] : []),
    'Stage: scope | done | ok',
    'Stage: build | done | ok',
    'Stage: verify | done | ok',
    'Stage: review | done | ok',
    '',
  ].join('\n'));
  writeLearnings(root, id);
}

function cli(root, args) {
  const res = spawnSync(process.execPath, [BIN, ...args, '--cwd', root], { encoding: 'utf8', windowsHide: true });
  return { status: res.status, out: `${res.stdout ?? ''}${res.stderr ?? ''}` };
}

function finishOrdinary(root, id) {
  assert.equal(cli(root, ['gate', 'verify', id]).status, 0);
  assert.equal(cli(root, ['gate', 'review', id, '--by', 'agy', '--standards', 'pass', '--spec', 'pass']).status, 0);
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

test('an ordinary task with no Risk line still gates as today', (t) => {
  const { root } = makeRepo(t);
  writePlan(root, 't-plain');
  finishOrdinary(root, 't-plain');
  const shown = cli(root, ['gate', 't-plain']);
  assert.equal(shown.status, 0, shown.out);
  assert.match(shown.out, /ACCEPTED: t-plain/);
});

test('risky work is not accepted until the ask is settled and independent checks are frozen', (t) => {
  const { root } = makeRepo(t);
  writePlan(root, 't-risk', { risk: 'risky' });
  finishOrdinary(root, 't-risk');
  const shown = cli(root, ['gate', 't-risk']);
  assert.equal(shown.status, 1, shown.out);
  assert.match(shown.out, /ask|settle|checks/i);
});

test('a second agent records the ask before the plan, and the Tasks screen shows those words', async (t) => {
  const { root, stateDir, homeDir } = makeRepo(t);
  const asked = '<script>alert(1)</script> show each reviewer verdict';
  writeAskOnly(root, 't-ask', 'Show each reviewer verdict.');
  const recorded = cli(root, ['gate', 'ask', 't-ask', '--by', 'agy', '--asked', asked]);
  assert.equal(recorded.status, 0, recorded.out);

  writePlan(root, 't-ask', { risk: 'risky' });
  const wb = createWorkbench({ root, stateDirectory: stateDir, homeDir });
  t.after(() => wb.close());
  const task = (await wb.handle('tool.stageViewGet', {})).tasks.find((row) => row.id === 't-ask');
  assert.equal(task.ask.by, 'agy');
  assert.equal(task.ask.asked, asked);
  assert.equal(task.ask.settled, false);
  const rendered = await stageText(task);
  assert.match(rendered.text, /agy/);
  assert.match(rendered.text, /<script>alert\(1\)<\/script> show each reviewer verdict/);
  assert.equal(rendered.scripts.length, 0);
});

test('the ask is refused after the plan exists, and the orchestrator cannot record it', (t) => {
  const { root } = makeRepo(t);
  writePlan(root, 't-late', { risk: 'risky' });
  const late = cli(root, ['gate', 'ask', 't-late', '--by', 'agy', '--asked', 'Show the verdict.']);
  assert.notEqual(late.status, 0, late.out);
  assert.match(late.out, /plan|stage|owned/i);

  writeAskOnly(root, 't-orch', 'Show the verdict.');
  const orch = cli(root, ['gate', 'ask', 't-orch', '--by', 'claude', '--asked', 'Show the verdict.']);
  assert.notEqual(orch.status, 0, orch.out);
  assert.match(orch.out, /orchestrator/i);
});

test('the user settles the ask, and only someone other than the orchestrator or builder can record the checks', async (t) => {
  const { root, stateDir, homeDir } = makeRepo(t);
  writeAskOnly(root, 't-ok', 'Show each reviewer verdict.');
  assert.equal(cli(root, ['gate', 'ask', 't-ok', '--by', 'agy', '--asked', 'Show each reviewer verdict.']).status, 0);

  const checksFile = 'test/t-ok.acceptance.test.mjs';
  writeFileSync(join(root, checksFile), 'import test from "node:test";\ntest("ok", () => {});\n');
  writePlan(root, 't-ok', { risk: 'risky', acceptance: checksFile });

  const builderChecks = cli(root, ['gate', 'checks', 't-ok', '--by', 'codex']);
  assert.notEqual(builderChecks.status, 0, builderChecks.out);
  assert.match(builderChecks.out, /builder|orchestrator/i);
  const orchChecks = cli(root, ['gate', 'checks', 't-ok', '--by', 'claude']);
  assert.notEqual(orchChecks.status, 0, orchChecks.out);
  assert.match(orchChecks.out, /builder|orchestrator/i);

  const wb = createWorkbench({ root, stateDirectory: stateDir, homeDir });
  t.after(() => wb.close());
  await assert.rejects(() => wb.handle('tool.gateSettle', { id: 't-ok', confirmed: false }));
  await wb.handle('tool.gateSettle', { id: 't-ok', confirmed: true });

  assert.equal(cli(root, ['gate', 'checks', 't-ok', '--by', 'agy']).status, 0);
  assert.equal(cli(root, ['gate', 'freeze', 't-ok']).status, 0);
  finishOrdinary(root, 't-ok');
  const shown = cli(root, ['gate', 't-ok']);
  assert.equal(shown.status, 0, shown.out);

  const task = (await wb.handle('tool.stageViewGet', {})).tasks.find((row) => row.id === 't-ok');
  assert.equal(task.ask.settled, true);
  assert.equal(task.checks.by, 'agy');
  const rendered = await stageText(task);
  assert.match(rendered.text, /agy/);
  assert.match(rendered.text, /Show each reviewer verdict\./);
});
