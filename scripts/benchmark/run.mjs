#!/usr/bin/env node
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { generateFixtureProject } from '../../kit/benchmark/fixture.mjs';
import { verifyTaskResult } from '../../kit/benchmark/acceptance.mjs';
import {
  BENCHMARK_TASK_RELPATH,
  buildAgentCommand,
  normalizeAgentName,
  parseCliMetrics,
  probeAgentVersion,
  readAgentRemainingUsage,
  redactBenchmarkText,
  safeChildEnv,
} from './agents.mjs';

const REPO_ROOT = fileURLToPath(new URL('../../', import.meta.url));
const TASKS_FILE = path.join(REPO_ROOT, 'kit', 'benchmark', 'tasks.json');

export function parseBenchmarkArgs(argv) {
  const opts = {
    agents: ['claude-code', 'codex', 'antigravity'],
    types: null,
    variants: null,
    rounds: 1,
    maxMinutesPerTask: 10,
    budgetMinutes: null,
    dryRun: false,
    resume: null,
    minUsageLeft: 15,
    customTasks: null,
    outDir: path.join(REPO_ROOT, 'output', 'benchmark'),
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    const next = argv[i + 1];
    if (arg === '--agents' && next) { opts.agents = next.split(',').map(normalizeAgentName).filter(Boolean); i += 1; }
    else if (arg === '--types' && next) { opts.types = next.split(',').map((s) => s.trim()).filter(Boolean); i += 1; }
    else if (arg === '--variants' && next) { opts.variants = next.split(',').map((s) => s.trim()).filter(Boolean); i += 1; }
    else if (arg === '--rounds' && next) { opts.rounds = Math.max(1, Number(next) || 1); i += 1; }
    else if (arg === '--max-minutes-per-task' && next) { opts.maxMinutesPerTask = Math.max(0.01, Number(next) || 10); i += 1; }
    else if (arg === '--budget-minutes' && next) { opts.budgetMinutes = Math.max(0.01, Number(next) || 0); i += 1; }
    else if (arg === '--dry-run') { opts.dryRun = true; }
    else if (arg === '--resume' && next) { opts.resume = next.trim(); i += 1; }
    else if (arg === '--min-usage-left' && next) { opts.minUsageLeft = Math.max(0, Number(next) || 0); i += 1; }
    else if (arg === '--custom-tasks' && next) { opts.customTasks = path.resolve(next); i += 1; }
    else if (arg === '--out-dir' && next) { opts.outDir = path.resolve(next); i += 1; }
  }
  return opts;
}

export function killProcessTree(pid) {
  if (!pid) return;
  try {
    if (process.platform === 'win32') {
      execFileSync('taskkill', ['/PID', String(pid), '/T', '/F'], {
        stdio: 'ignore',
        windowsHide: true,
        timeout: 5000,
      });
    } else {
      try { process.kill(-pid, 'SIGKILL'); } catch { process.kill(pid, 'SIGKILL'); }
    }
  } catch {}
}

export function spawnWithTimeout(binary, args, { cwd, prompt, timeoutMs, env = safeChildEnv() }) {
  return new Promise((resolve) => {
    const started = Date.now();
    let stdout = '';
    let stderr = '';
    let timedOut = false;
    const child = spawn(binary, args, {
      cwd,
      env,
      windowsHide: true,
      detached: process.platform !== 'win32',
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    const timer = setTimeout(() => {
      timedOut = true;
      killProcessTree(child.pid);
    }, Math.max(20, timeoutMs));

    child.stdout?.on('data', (d) => { stdout += String(d); });
    child.stderr?.on('data', (d) => { stderr += String(d); });
    if (prompt) {
      try { child.stdin?.write(prompt); child.stdin?.end(); } catch {}
    } else {
      try { child.stdin?.end(); } catch {}
    }
    child.on('error', (err) => {
      clearTimeout(timer);
      resolve({ exitCode: null, timedOut, wallMs: Date.now() - started, stdout, stderr: `${stderr}\n${err.message}`.trim() });
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      resolve({ exitCode: code, timedOut, wallMs: Date.now() - started, stdout, stderr });
    });
  });
}

export function writeBenchmarkTaskFile(workDir, task) {
  const taskPath = path.join(workDir, BENCHMARK_TASK_RELPATH);
  fs.mkdirSync(path.dirname(taskPath), { recursive: true });
  const modeRule = task.access === 'workspace-write'
    ? 'Apply the code/file edits directly in this session and verify with `node --test`. Do not stop after writing a plan file or defer implementation to another session.'
    : 'Read-only task: do not modify any files. Print your complete answer directly in your final response.';
  const content = [
    `# Benchmark Task: ${task.id}`,
    '',
    `- Mode: ${task.access}`,
    `- Rule: ${modeRule}`,
    '',
    '## Instructions',
    '',
    task.prompt,
    '',
  ].join('\n');
  fs.writeFileSync(taskPath, content, 'utf8');
  return taskPath;
}

export function measureGitDiff(workDir) {
  try {
    const names = execFileSync('git', ['status', '--porcelain', '-uall'], { cwd: workDir, encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    const statusLines = names
      .split(/\r?\n/)
      .filter((l) => l.trim().length > 0)
      .map((line) => ({
        code: line.slice(0, 2),
        filePath: line.slice(3).trim().replace(/^"(.*)"$/, '$1'),
      }))
      .filter((entry) => !entry.filePath.startsWith('.benchmark/') && entry.filePath !== '.benchmark');

    const filesChanged = statusLines.length;
    const untrackedFiles = statusLines.filter((e) => e.code === '??').map((e) => e.filePath);

    const diff = execFileSync('git', ['diff', '--numstat', '--', '.', ':!.benchmark'], { cwd: workDir, encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    let diffLines = 0;
    for (const line of diff.split(/\r?\n/)) {
      const [add, del] = line.split('\t');
      if (Number.isFinite(Number(add))) diffLines += Number(add);
      if (Number.isFinite(Number(del))) diffLines += Number(del);
    }
    return { filesChanged, diffLines, untrackedFiles };
  } catch {
    return { filesChanged: 0, diffLines: 0, untrackedFiles: [] };
  }
}

function loadTasks(opts) {
  let tasks = JSON.parse(fs.readFileSync(TASKS_FILE, 'utf8'));
  if (opts.customTasks) {
    const custom = JSON.parse(fs.readFileSync(opts.customTasks, 'utf8'));
    if (Array.isArray(custom)) tasks = [...tasks, ...custom];
  }
  if (opts.types?.length) tasks = tasks.filter((t) => opts.types.includes(t.type));
  if (opts.variants?.length) tasks = tasks.filter((t) => opts.variants.includes(t.variant));
  return tasks;
}

export async function runBenchmark(opts, {
  runAgent,
  getUsageLeft = (agent) => readAgentRemainingUsage(agent),
  getVersion = (binary) => probeAgentVersion(binary),
  now = () => Date.now(),
  print = (line) => console.log(line),
} = {}) {
  const tasks = loadTasks(opts);
  const runId = opts.resume || `run-${new Date(now()).toISOString().replace(/[:.]/g, '-')}`;
  const runDir = path.join(opts.outDir, runId);
  const resultsPath = path.join(runDir, 'results.jsonl');

  const completedKeys = new Set();
  if (opts.resume && fs.existsSync(resultsPath)) {
    for (const line of fs.readFileSync(resultsPath, 'utf8').split(/\r?\n/)) {
      if (!line.trim()) continue;
      try {
        const rec = JSON.parse(line);
        completedKeys.add(`${rec.taskId}|${rec.round}|${rec.agent}`);
      } catch {}
    }
  }

  const plan = [];
  for (let round = 1; round <= opts.rounds; round += 1) {
    for (const task of tasks) {
      for (const agent of opts.agents) {
        const key = `${task.id}|${round}|${agent}`;
        if (completedKeys.has(key)) continue;
        const cmd = buildAgentCommand(agent, { access: task.access });
        plan.push({ round, task, agent, cmd });
      }
    }
  }

  if (opts.dryRun) {
    print(`Dry run (${plan.length} planned runs, runId=${runId}):`);
    for (const item of plan) {
      print(`  [round ${item.round}] ${item.task.id} (${item.task.access}) -> ${item.agent}: ${item.cmd.display}`);
    }
    return { runId, runDir, dryRun: true, planned: plan, results: [] };
  }

  fs.mkdirSync(path.join(runDir, 'logs'), { recursive: true });
  const startedAt = now();
  const budgetMs = opts.budgetMinutes ? opts.budgetMinutes * 60_000 : null;
  const perTaskMs = Math.round(opts.maxMinutesPerTask * 60_000);
  const results = [];
  const versions = new Map();
  let stoppedReason = null;

  for (const item of plan) {
    if (budgetMs !== null && (now() - startedAt) >= budgetMs) {
      stoppedReason = 'budget-minutes';
      print(`Stopping: reached --budget-minutes (${opts.budgetMinutes}m).`);
      break;
    }
    if (item.cmd.interactiveOnly) {
      print(`Skipping ${item.agent}: interactive only (no documented non-interactive mode).`);
      continue;
    }
    const remaining = await Promise.resolve(getUsageLeft(item.agent));
    if (typeof remaining === 'number' && remaining < opts.minUsageLeft) {
      print(`Skipping ${item.agent}: remaining usage ${remaining}% < --min-usage-left ${opts.minUsageLeft}%.`);
      continue;
    }

    if (!versions.has(item.agent)) {
      versions.set(item.agent, await Promise.resolve(getVersion(item.cmd.binary)));
    }

    const workDir = fs.mkdtempSync(path.join(os.tmpdir(), `jk-bench-${item.task.id}-`));
    try {
      if (item.task.sourceDir) {
        // Custom task: ALWAYS copy into throwaway temp folder, NEVER run in place!
        fs.cpSync(path.resolve(item.task.sourceDir), workDir, { recursive: true });
      } else {
        generateFixtureProject(workDir, { taskId: item.task.id });
      }

      writeBenchmarkTaskFile(workDir, item.task);

      const execRes = runAgent
        ? await runAgent({ agent: item.agent, task: item.task, cmd: item.cmd, workDir, timeoutMs: perTaskMs })
        : await spawnWithTimeout(item.cmd.binary, item.cmd.args, { cwd: workDir, prompt: item.cmd.stdinPrompt, timeoutMs: perTaskMs });

      const metrics = parseCliMetrics(item.agent, execRes.stdout);
      const diff = measureGitDiff(workDir);
      const acceptance = await verifyTaskResult(item.task, workDir, metrics.outputText);

      const logName = `${item.task.id}-r${item.round}-${item.agent}.log`;
      const logContent = [
        `task=${item.task.id} round=${item.round} agent=${item.agent}`,
        `command=${item.cmd.display}`,
        `exitCode=${execRes.exitCode} timedOut=${execRes.timedOut} wallMs=${execRes.wallMs}`,
        '--- STDOUT ---',
        redactBenchmarkText(execRes.stdout),
        '--- STDERR ---',
        redactBenchmarkText(execRes.stderr),
      ].join('\n');
      fs.writeFileSync(path.join(runDir, 'logs', logName), logContent, 'utf8');

      const record = {
        runId,
        taskId: item.task.id,
        type: item.task.type,
        variant: item.task.variant,
        subjective: Boolean(item.task.subjective),
        rubric: item.task.rubric || null,
        round: item.round,
        agent: item.agent,
        agentVersion: versions.get(item.agent),
        command: item.cmd.display,
        capabilityGap: item.cmd.capabilityGap || null,
        wallMs: execRes.wallMs,
        exitCode: execRes.exitCode,
        timedOut: Boolean(execRes.timedOut),
        filesChanged: diff.filesChanged,
        diffLines: diff.diffLines,
        untrackedFiles: diff.untrackedFiles,
        acceptancePassed: Boolean(acceptance.passed),
        acceptanceScore: acceptance.score,
        acceptanceDetails: acceptance.details,
        tokens: metrics.tokens,
        costUsd: metrics.costUsd,
        outputText: redactBenchmarkText(metrics.outputText).slice(0, 8000),
        logFile: logName,
        timestamp: new Date(now()).toISOString(),
      };
      fs.appendFileSync(resultsPath, JSON.stringify(record) + '\n', 'utf8');
      results.push(record);
    } finally {
      fs.rmSync(workDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    }
  }

  return { runId, runDir, resultsPath, dryRun: false, stoppedReason, results };
}

if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) {
  const opts = parseBenchmarkArgs(process.argv.slice(2));
  runBenchmark(opts).catch((err) => {
    console.error(err instanceof Error ? err.message : String(err));
    process.exitCode = 1;
  });
}
