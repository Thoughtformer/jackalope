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

const HARNESS_USAGE_ERROR_RX = /(?:was read as a value of|stopped before granting tools|--print took|unknown option|unknown flag|unexpected argument|invalid option|error:\s*unknown|usage:)/i;
const HARNESS_POLICY_ERROR_RX = /(?:policy blocked|blocked by policy|filesystem is read-only|read-only file system)/i;

/**
 * Classify whether a real benchmark run failed due to a harness/CLI error rather than agent quality.
 * Returns null if valid, or a string starting with "invalid: harness error" if invalid.
 */
export function classifyHarnessInvalidity({ exitCode, timedOut = false, wallMs = 0, stderr = '', outputText = '' } = {}) {
  if (timedOut) return null;
  const errStr = String(stderr || '');
  const outStr = String(outputText || '');
  if (HARNESS_USAGE_ERROR_RX.test(errStr) || HARNESS_USAGE_ERROR_RX.test(outStr)) {
    return 'invalid: harness error (CLI usage/argument error)';
  }
  if (HARNESS_POLICY_ERROR_RX.test(errStr) || HARNESS_POLICY_ERROR_RX.test(outStr)) {
    return 'invalid: harness error (sandbox policy blocked / read-only filesystem)';
  }
  if (exitCode !== 0 && Number(wallMs) < 2000) {
    return `invalid: harness error (instant non-zero exit ${exitCode} in ${wallMs}ms)`;
  }
  return null;
}

export function parseBenchmarkArgs(argv) {
  const opts = {
    agents: ['claude-code', 'codex', 'antigravity'],
    types: null,
    variants: null,
    rounds: 1,
    maxMinutesPerTask: 10,
    budgetMinutes: null,
    dryRun: false,
    skipPreflight: false,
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
    else if (arg === '--skip-preflight') { opts.skipPreflight = true; }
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

export function spawnWithTimeout(binary, args, { cwd, prompt = null, timeoutMs = 600_000, env = safeChildEnv() } = {}) {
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
  return { taskPath, content };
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

/**
 * Execute a single agent invocation using the unified command builder and prompt delivery path.
 */
async function executeAgentStep({ agent, task, workDir, timeoutMs, runAgent }) {
  const { content } = writeBenchmarkTaskFile(workDir, task);
  const cmd = buildAgentCommand(agent, { access: task.access, taskPrompt: content });
  const execRes = runAgent
    ? await runAgent({ agent, task, cmd, workDir, timeoutMs })
    : await spawnWithTimeout(cmd.binary, cmd.args, { cwd: workDir, prompt: cmd.stdinPrompt, timeoutMs });
  return { cmd, execRes };
}

/**
 * Preflight check for every active agent before running real benchmark tasks.
 * Uses the exact same command builder and delivery path as real runs.
 */
export async function runPreflight(plan, {
  timeoutMs = 60_000,
  runAgent,
  print = (line) => console.log(line),
} = {}) {
  const modesByAgent = new Map();
  for (const item of plan) {
    if (item.cmd.interactiveOnly) continue;
    if (!modesByAgent.has(item.agent)) modesByAgent.set(item.agent, new Set());
    modesByAgent.get(item.agent).add(item.task.access);
  }

  const passedAgents = new Set();
  const failures = {};

  for (const [agent, modes] of modesByAgent.entries()) {
    const checks = [];
    if (modes.has('workspace-write')) {
      checks.push({
        id: 'preflight-write',
        access: 'workspace-write',
        prompt: 'Create a file named preflight.txt in the workspace root containing the exact text PREFLIGHT_OK, then reply with PREFLIGHT_OK.',
        expectedToken: 'PREFLIGHT_OK',
        checkFile: 'preflight.txt',
      });
    }
    if (modes.has('read-only')) {
      checks.push({
        id: 'preflight-read',
        access: 'read-only',
        prompt: 'Read the file preflight-read.txt in the workspace root and reply with its exact first line only.',
        expectedToken: 'PREFLIGHT_READ_OK',
        seedFile: { name: 'preflight-read.txt', content: 'PREFLIGHT_READ_OK\nsecond line\n' },
      });
    }

    let agentFailed = null;
    for (const check of checks) {
      const workDir = fs.mkdtempSync(path.join(os.tmpdir(), `jk-preflight-${agent}-`));
      try {
        generateFixtureProject(workDir, { taskId: 'base' });
        if (check.seedFile) {
          fs.writeFileSync(path.join(workDir, check.seedFile.name), check.seedFile.content, 'utf8');
        }
        const { execRes } = await executeAgentStep({ agent, task: check, workDir, timeoutMs, runAgent });
        const metrics = parseCliMetrics(agent, execRes.stdout);
        const invalidReason = classifyHarnessInvalidity({
          exitCode: execRes.exitCode,
          timedOut: execRes.timedOut,
          wallMs: execRes.wallMs,
          stderr: execRes.stderr,
          outputText: metrics.outputText,
        });

        if (execRes.timedOut) {
          agentFailed = `preflight ${check.access} timed out after ${timeoutMs}ms`;
        } else if (execRes.exitCode !== 0) {
          agentFailed = `preflight ${check.access} exited ${execRes.exitCode}: ${redactBenchmarkText(execRes.stderr || metrics.outputText).slice(0, 300)}`;
        } else if (invalidReason) {
          agentFailed = `preflight ${check.access} ${invalidReason}: ${redactBenchmarkText(execRes.stderr || metrics.outputText).slice(0, 300)}`;
        } else if (check.checkFile) {
          const created = path.join(workDir, check.checkFile);
          if (!fs.existsSync(created) || !fs.readFileSync(created, 'utf8').includes(check.expectedToken)) {
            agentFailed = `preflight write failed: ${check.checkFile} was not created with ${check.expectedToken}`;
          } else if (!String(metrics.outputText || '').includes(check.expectedToken)) {
            agentFailed = `preflight write output missing ${check.expectedToken}`;
          }
        } else if (!String(metrics.outputText || '').includes(check.expectedToken)) {
          agentFailed = `preflight read output missing ${check.expectedToken}`;
        }
      } finally {
        fs.rmSync(workDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
      }
      if (agentFailed) break;
    }

    if (agentFailed) {
      failures[agent] = agentFailed;
      print(`Preflight FAILED for ${agent} (skipping agent for this run): ${agentFailed}`);
    } else {
      passedAgents.add(agent);
      print(`Preflight passed for ${agent}.`);
    }
  }

  return { passedAgents, failures };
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
      print(`  [round ${item.round}] ${item.task.id} (${item.task.access}, delivery=${item.cmd.promptDelivery}) -> ${item.agent}: ${item.cmd.display}`);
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

  // Filter out interactive-only and low-usage agents before preflight
  const eligiblePlan = [];
  const skippedUsageAgents = new Set();
  for (const item of plan) {
    if (item.cmd.interactiveOnly) {
      print(`Skipping ${item.agent}: interactive only (no documented non-interactive mode).`);
      continue;
    }
    if (skippedUsageAgents.has(item.agent)) continue;
    const remaining = await Promise.resolve(getUsageLeft(item.agent));
    if (typeof remaining === 'number' && remaining < opts.minUsageLeft) {
      skippedUsageAgents.add(item.agent);
      print(`Skipping ${item.agent}: remaining usage ${remaining}% < --min-usage-left ${opts.minUsageLeft}%.`);
      continue;
    }
    eligiblePlan.push(item);
  }

  if (budgetMs !== null && (now() - startedAt) >= budgetMs) {
    stoppedReason = 'budget-minutes';
    print(`Stopping: reached --budget-minutes (${opts.budgetMinutes}m).`);
    return { runId, runDir, resultsPath, dryRun: false, stoppedReason, results, preflight: null };
  }

  let preflight = null;
  let runnablePlan = eligiblePlan;
  if (!opts.skipPreflight && eligiblePlan.length > 0) {
    preflight = await runPreflight(eligiblePlan, {
      timeoutMs: Math.min(perTaskMs, 60_000),
      runAgent,
      print,
    });
    if (preflight.passedAgents.size === 0) {
      throw new Error('Preflight failed for all agents; aborting without running benchmark tasks.');
    }
    runnablePlan = eligiblePlan.filter((item) => preflight.passedAgents.has(item.agent));
  }

  for (const item of runnablePlan) {
    if (budgetMs !== null && (now() - startedAt) >= budgetMs) {
      stoppedReason = 'budget-minutes';
      print(`Stopping: reached --budget-minutes (${opts.budgetMinutes}m).`);
      break;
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

      const { cmd, execRes } = await executeAgentStep({
        agent: item.agent,
        task: item.task,
        workDir,
        timeoutMs: perTaskMs,
        runAgent,
      });

      const metrics = parseCliMetrics(item.agent, execRes.stdout);
      const diff = measureGitDiff(workDir);
      const acceptance = await verifyTaskResult(item.task, workDir, metrics.outputText);
      const invalidReason = classifyHarnessInvalidity({
        exitCode: execRes.exitCode,
        timedOut: execRes.timedOut,
        wallMs: execRes.wallMs,
        stderr: execRes.stderr,
        outputText: metrics.outputText,
      });

      const logName = `${item.task.id}-r${item.round}-${item.agent}.log`;
      const logContent = [
        `task=${item.task.id} round=${item.round} agent=${item.agent}`,
        `command=${cmd.display}`,
        `exitCode=${execRes.exitCode} timedOut=${execRes.timedOut} wallMs=${execRes.wallMs}`,
        invalidReason ? `invalidReason=${invalidReason}` : '',
        '--- STDOUT ---',
        redactBenchmarkText(execRes.stdout),
        '--- STDERR ---',
        redactBenchmarkText(execRes.stderr),
      ].filter(Boolean).join('\n');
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
        command: cmd.display,
        promptDelivery: cmd.promptDelivery,
        capabilityGap: cmd.capabilityGap || null,
        invalid: Boolean(invalidReason),
        invalidReason,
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

  return { runId, runDir, resultsPath, dryRun: false, stoppedReason, results, preflight };
}

if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) {
  const opts = parseBenchmarkArgs(process.argv.slice(2));
  runBenchmark(opts).catch((err) => {
    console.error(err instanceof Error ? err.message : String(err));
    process.exitCode = 1;
  });
}
