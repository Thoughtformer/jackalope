import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { test } from 'node:test';
import { createControl } from '../src/control.mjs';
import { runCli } from '../src/mux/cli.mjs';
import {
  defaultRepoKitDir,
  doctorProjects,
  initProject,
  installKit,
  prelaunchCheck,
  readKnownProjects,
  readLock,
  registerProject,
} from '../src/mux/kit.mjs';
import { openStore } from '../src/store.mjs';
import { removeTemp } from './remove-temp.mjs';

async function withTempEnv(fn) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'mux-phase2-test-'));
  const kitDir = path.join(root, 'kit');
  const projectDir = path.join(root, 'project');
  await fs.mkdir(projectDir, { recursive: true });
  try {
    await fn({ root, kitDir, projectDir });
  } finally {
    await removeTemp(root);
  }
}

async function waitForJob(control, id, status) {
  for (let i = 0; i < 120; i += 1) {
    const job = control.snapshot().jobs.find((item) => item.id === id);
    if (job?.status === status) return job;
    await delay(15);
  }
  const seen = control.snapshot().jobs.find((item) => item.id === id)?.status;
  throw new Error(`Expected job ${id} to reach ${status}, saw ${seen}`);
}

test('prelaunchCheck writes missing files, passes clean files, and skips safely when kit is missing', async () => {
  await withTempEnv(async ({ kitDir, projectDir }) => {
    // Missing kit store warns and does not block or write
    const skipped = await prelaunchCheck(projectDir, { kitDir });
    assert.equal(skipped.ok, true);
    assert.equal(skipped.blocked, false);
    assert.equal(skipped.skipped, true);
    assert.equal(skipped.warnings.length, 1);

    await installKit({ sourceDir: defaultRepoKitDir(), kitDir });

    // Missing project files are written and locked
    const first = await prelaunchCheck(projectDir, { kitDir });
    assert.equal(first.ok, true);
    assert.equal(first.blocked, false);
    assert.deepEqual(
      first.files.map((f) => [f.file, f.state, f.action, f.changed]),
      [
        ['AGENTS.md', 'missing', 'written', true],
        ['GEMINI.md', 'missing', 'written', true],
      ],
    );
    const lock = await readLock(projectDir);
    assert.ok(lock.files['AGENTS.md']?.block_sha256);
    assert.ok(lock.files['GEMINI.md']?.block_sha256);

    // Clean files produce no writes and no warnings
    const second = await prelaunchCheck(projectDir, { kitDir });
    assert.equal(second.ok, true);
    assert.equal(second.blocked, false);
    assert.equal(second.warnings.length, 0);
    assert.deepEqual(
      second.files.map((f) => [f.file, f.state, f.action, f.changed]),
      [
        ['AGENTS.md', 'clean', 'ok', false],
        ['GEMINI.md', 'clean', 'ok', false],
      ],
    );
  });
});

test('prelaunchCheck never silently overwrites drifted, unmanaged, or outdated files (warn vs prompt)', async () => {
  await withTempEnv(async ({ kitDir, projectDir }) => {
    await installKit({ sourceDir: defaultRepoKitDir(), kitDir });
    await initProject(projectDir, { kitDir, excludeFromGit: false });

    const agentsPath = path.join(projectDir, 'AGENTS.md');
    const geminiPath = path.join(projectDir, 'GEMINI.md');

    // Make GEMINI.md drifted and AGENTS.md unmanaged
    const unmanagedAgents = '# Hand-written AGENTS\nKeep untouched.\n';
    await fs.writeFile(agentsPath, unmanagedAgents, 'utf8');
    const driftedGemini = (await fs.readFile(geminiPath, 'utf8')).replace('Effort: Medium', 'Effort: Custom');
    await fs.writeFile(geminiPath, driftedGemini, 'utf8');

    // Non-interactive: warns only, never modifies, never blocks launch
    const warnings = [];
    const nonInteractive = await prelaunchCheck(projectDir, {
      kitDir,
      warn: (msg) => warnings.push(msg),
    });
    assert.equal(nonInteractive.ok, true);
    assert.equal(nonInteractive.blocked, false);
    assert.equal(warnings.length, 2);
    assert.equal(await fs.readFile(agentsPath, 'utf8'), unmanagedAgents);
    assert.equal(await fs.readFile(geminiPath, 'utf8'), driftedGemini);

    // Interactive with unanswered prompt: blocks launch, leaves files untouched, passes diff for drifted
    const seenPrompts = [];
    const blocked = await prelaunchCheck(projectDir, {
      kitDir,
      prompt: async (req) => {
        seenPrompts.push(req);
        return '';
      },
    });
    assert.equal(blocked.ok, false);
    assert.equal(blocked.blocked, true);
    assert.equal(seenPrompts.length, 2);
    assert.deepEqual(seenPrompts[0].choices, ['keep', 'append']);
    assert.deepEqual(seenPrompts[1].choices, ['keep', 'overwrite', 'merge']);
    assert.ok(seenPrompts[1].diff.includes('+ - Effort: Custom'));
    assert.equal(await fs.readFile(agentsPath, 'utf8'), unmanagedAgents);
    assert.equal(await fs.readFile(geminiPath, 'utf8'), driftedGemini);

    // Interactive with explicit choices: append unmanaged, keep drifted
    const answered = await prelaunchCheck(projectDir, {
      kitDir,
      prompt: async (req) => (req.state === 'unmanaged' ? 'append' : 'keep'),
    });
    assert.equal(answered.ok, true);
    assert.equal(answered.blocked, false);
    const agentsAfter = await fs.readFile(agentsPath, 'utf8');
    assert.ok(agentsAfter.startsWith('# Hand-written AGENTS'));
    assert.ok(agentsAfter.includes('<!-- mux:managed v1 -->'));
    assert.equal(await fs.readFile(geminiPath, 'utf8'), driftedGemini);

    // Bump kit AGENTS.md to v2 -> clean+outdated
    const kitAgentsPath = path.join(kitDir, 'AGENTS.md');
    const kitAgentsV1 = await fs.readFile(kitAgentsPath, 'utf8');
    await fs.writeFile(
      kitAgentsPath,
      kitAgentsV1.replace('<!-- mux:managed v1 -->', '<!-- mux:managed v2 -->\n- Added v2 rule.'),
      'utf8',
    );
    await fs.writeFile(path.join(kitDir, 'VERSION'), '2\n', 'utf8');

    // Non-interactive on outdated: warns, does not overwrite, does not block
    const outdatedWarn = await prelaunchCheck(projectDir, { kitDir });
    assert.equal(outdatedWarn.ok, true);
    assert.equal(outdatedWarn.blocked, false);
    assert.ok(outdatedWarn.warnings.some((w) => w.includes('AGENTS.md is outdated')));
    assert.ok(!(await fs.readFile(agentsPath, 'utf8')).includes('<!-- mux:managed v2 -->'));

    // Interactive on outdated: user picks 'update' for AGENTS.md and 'overwrite' for drifted GEMINI.md
    const outdatedUpdated = await prelaunchCheck(projectDir, {
      kitDir,
      prompt: async (req) => (req.outdated ? 'update' : 'overwrite'),
    });
    assert.equal(outdatedUpdated.ok, true);
    assert.equal(outdatedUpdated.blocked, false);
    assert.ok((await fs.readFile(agentsPath, 'utf8')).includes('<!-- mux:managed v2 -->'));
    assert.ok((await fs.readFile(geminiPath, 'utf8')).includes('Effort: Medium'));
  });
});

test('doctorProjects and mux doctor CLI report missing, drifted, unmanaged, outdated, and clean across known projects', async () => {
  await withTempEnv(async ({ root, kitDir }) => {
    await installKit({ sourceDir: defaultRepoKitDir(), kitDir });

    const cleanProj = path.join(root, 'proj-clean');
    const issueProj = path.join(root, 'proj-issues');
    const outdatedProj = path.join(root, 'proj-outdated');
    const vanishedProj = path.join(root, 'proj-vanished');
    await fs.mkdir(cleanProj, { recursive: true });
    await fs.mkdir(issueProj, { recursive: true });
    await fs.mkdir(outdatedProj, { recursive: true });

    await initProject(cleanProj, { kitDir, excludeFromGit: false });
    await initProject(outdatedProj, { kitDir, excludeFromGit: false });

    // issueProj: AGENTS.md missing, GEMINI.md unmanaged
    await fs.writeFile(path.join(issueProj, 'GEMINI.md'), '# Unmanaged\n', 'utf8');
    await registerProject(issueProj, { kitDir });
    await registerProject(vanishedProj, { kitDir });

    // Bump kit AGENTS.md to v2, then update cleanProj AGENTS.md to v2 and drift cleanProj GEMINI.md
    const kitAgentsPath = path.join(kitDir, 'AGENTS.md');
    const kitAgentsV1 = await fs.readFile(kitAgentsPath, 'utf8');
    await fs.writeFile(
      kitAgentsPath,
      kitAgentsV1.replace('<!-- mux:managed v1 -->', '<!-- mux:managed v2 -->\n- v2 check.'),
      'utf8',
    );
    await fs.writeFile(path.join(kitDir, 'VERSION'), '2\n', 'utf8');

    // Update cleanProj AGENTS.md via prelaunchCheck prompt, drift cleanProj GEMINI.md
    await prelaunchCheck(cleanProj, {
      kitDir,
      prompt: async () => 'update',
    });
    const cleanGeminiPath = path.join(cleanProj, 'GEMINI.md');
    await fs.writeFile(
      cleanGeminiPath,
      (await fs.readFile(cleanGeminiPath, 'utf8')).replace('Effort: Medium', 'Effort: Drifted'),
      'utf8',
    );

    const known = await readKnownProjects({ kitDir });
    assert.equal(known.length, 4);

    const report = await doctorProjects({ kitDir });
    assert.equal(report.kitVersion, '2');
    assert.equal(report.summary.projects, 4);
    assert.equal(report.summary.clean, 2); // cleanProj AGENTS.md + outdatedProj GEMINI.md
    assert.equal(report.summary.missing, 1); // issueProj AGENTS.md
    assert.equal(report.summary.drifted, 1); // cleanProj GEMINI.md
    assert.equal(report.summary.unmanaged, 1); // issueProj GEMINI.md
    assert.equal(report.summary.outdated, 1); // outdatedProj AGENTS.md

    const vanished = report.projects.find((p) => p.projectDir === vanishedProj);
    assert.equal(vanished.exists, false);

    // Run CLI `mux doctor`
    const out = [];
    const err = [];
    const code = await runCli(['doctor', '--kit-dir', kitDir], {
      stdout: (line) => out.push(line),
      stderr: (line) => err.push(line),
      cwd: root,
    });
    assert.equal(code, 0);
    assert.equal(err.length, 0);
    const joined = out.join('\n');
    assert.ok(joined.includes('mux doctor (kit v2)'));
    assert.ok(joined.includes('AGENTS.md: missing'));
    assert.ok(joined.includes('GEMINI.md: drifted'));
    assert.ok(joined.includes('GEMINI.md: unmanaged'));
    assert.ok(joined.includes('AGENTS.md: outdated (v1 -> v2)'));
    assert.ok(joined.includes('[missing directory]'));
    assert.ok(joined.includes('1 missing, 1 drifted, 1 unmanaged, 1 outdated'));
  });
});

test('control.mjs dispatch runs prelaunchCheck before spawning provider and blocks on unanswered prompt', async () => {
  await withTempEnv(async ({ root, kitDir, projectDir }) => {
    await installKit({ sourceDir: defaultRepoKitDir(), kitDir });
    await initProject(projectDir, { kitDir, excludeFromGit: false });

    // Drift GEMINI.md so pre-launch check triggers
    const geminiPath = path.join(projectDir, 'GEMINI.md');
    const driftedText = (await fs.readFile(geminiPath, 'utf8')).replace('Effort: Medium', 'Effort: Drifted');
    await fs.writeFile(geminiPath, driftedText, 'utf8');

    const providers = [
      { id: 'codex', mode: 'cli', available: true, label: 'Codex', models: ['gpt-6.2-sol'], supportsWorkspaceWrite: true },
    ];

    // Case 1: non-interactive (warn only) -> warns in events, still launches provider, never overwrites file
    let spawned = 0;
    const base1 = openStore(':memory:');
    await fs.mkdir(path.join(root, 'state1'), { recursive: true });
    const control1 = createControl({
      root: projectDir,
      stateDirectory: path.join(root, 'state1'),
      base: base1,
      prelaunch: { kitDir },
      adapters: {
        discoverProviders: async () => providers,
        runProvider: async () => {
          spawned += 1;
          return { ok: true, text: 'ok', exitCode: 0, usage: {} };
        },
      },
    });
    try {
      await control1.refresh();
      const note1 = await control1.handle('note.add', { text: 'Test prelaunch warning' });
      const job1 = await control1.handle('job.create', { noteId: note1.id, task: 'testing', requireSignoff: false });
      await control1.handle('job.run', { jobId: job1.id });
      await waitForJob(control1, job1.id, 'completed');
      assert.equal(spawned, 1);
      assert.ok(control1.snapshot().events.some((e) => e.kind === 'prelaunch' && e.text.includes('drifted')));
      assert.equal(await fs.readFile(geminiPath, 'utf8'), driftedText);
    } finally {
      await control1.close();
      base1.close();
    }

    // Case 2: interactive prompt unanswered -> blocks launch (runProvider not called), job awaits input, file untouched
    let spawnedBlocked = 0;
    const base2 = openStore(':memory:');
    await fs.mkdir(path.join(root, 'state2'), { recursive: true });
    const control2 = createControl({
      root: projectDir,
      stateDirectory: path.join(root, 'state2'),
      base: base2,
      prelaunch: { kitDir, prompt: async () => '' },
      adapters: {
        discoverProviders: async () => providers,
        runProvider: async () => {
          spawnedBlocked += 1;
          return { ok: true, text: 'should not run', exitCode: 0, usage: {} };
        },
      },
    });
    try {
      await control2.refresh();
      const note2 = await control2.handle('note.add', { text: 'Test prelaunch block' });
      const job2 = await control2.handle('job.create', { noteId: note2.id, task: 'testing', requireSignoff: false });
      await control2.handle('job.run', { jobId: job2.id });
      await waitForJob(control2, job2.id, 'awaiting-input');
      assert.equal(spawnedBlocked, 0);
      assert.equal(await fs.readFile(geminiPath, 'utf8'), driftedText);
    } finally {
      await control2.close();
      base2.close();
    }
  });
});
