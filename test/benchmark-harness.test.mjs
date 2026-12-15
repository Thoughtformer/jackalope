import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { generateFixtureProject } from '../kit/benchmark/fixture.mjs';
import { verifyTaskResult } from '../kit/benchmark/acceptance.mjs';
import {
  AGENT_SPECS,
  BENCHMARK_SHORT_PROMPT,
  BENCHMARK_TASK_RELPATH,
  buildAgentCommand,
  buildAntigravityArgs,
  buildClaudeCodeArgs,
  buildCodexArgs,
  parseCliMetrics,
  readAgentRemainingUsage,
  redactBenchmarkText,
} from '../scripts/benchmark/agents.mjs';
import {
  measureGitDiff,
  parseBenchmarkArgs,
  runBenchmark,
  spawnWithTimeout,
  writeBenchmarkTaskFile,
} from '../scripts/benchmark/run.mjs';
import {
  anonymizeOutputText,
  prepareBlindScoringPacket,
  scoreBlindPacket,
} from '../scripts/benchmark/score.mjs';
import {
  aggregateBenchmarkResults,
  buildProposedAllocationToml,
  computeRating,
  generateBenchmarkReport,
} from '../scripts/benchmark/report.mjs';
import { loadAllocation } from '../src/allocation-config.mjs';

const REPO_ROOT = fileURLToPath(new URL('..', import.meta.url));
const TASKS = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'kit', 'benchmark', 'tasks.json'), 'utf8'));

function makeTempDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function readTreeFiles(rootDir) {
  const out = {};
  const walk = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (entry.name === '.git') continue;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else out[path.relative(rootDir, full).replace(/\\/g, '/')] = fs.readFileSync(full, 'utf8');
    }
  };
  walk(rootDir);
  return out;
}

function stripJsComments(source) {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/^\s*\/\/.*$/gm, '');
}

test('fixture generation is deterministic for identical taskId', () => {
  const d1 = makeTempDir('jackalope-bench-det1-');
  const d2 = makeTempDir('jackalope-bench-det2-');
  try {
    generateFixtureProject(d1, { taskId: 'bug-fix-v1' });
    generateFixtureProject(d2, { taskId: 'bug-fix-v1' });
    assert.deepEqual(readTreeFiles(d1), readTreeFiles(d2));
    assert.ok(fs.existsSync(path.join(d1, '.git')));
  } finally {
    fs.rmSync(d1, { recursive: true, force: true });
    fs.rmSync(d2, { recursive: true, force: true });
  }
});

test('hidden acceptance tests fail on seeded bug and pass when stub applies known fix', async () => {
  const dir = makeTempDir('jackalope-bench-fix-');
  try {
    const task = TASKS.find((t) => t.id === 'bug-fix-v1');
    generateFixtureProject(dir, { taskId: task.id });

    const before = await verifyTaskResult(task, dir, '');
    assert.equal(before.passed, false, 'seeded off-by-one bug should fail hidden acceptance');

    const ledgerPath = path.join(dir, 'src', 'ledger.mjs');
    const fixed = fs.readFileSync(ledgerPath, 'utf8').replace(
      'const start = page * pageSize;',
      'const start = (page - 1) * pageSize;',
    );
    fs.writeFileSync(ledgerPath, fixed, 'utf8');

    const after = await verifyTaskResult(task, dir, '');
    assert.equal(after.passed, true, `known fix should pass hidden acceptance: ${after.details}`);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('timeout kills a stub child process that hangs', async () => {
  const start = Date.now();
  const result = await spawnWithTimeout(
    process.execPath,
    ['-e', 'setInterval(() => {}, 1000);'],
    { cwd: os.tmpdir(), timeoutMs: 250 },
  );
  const elapsed = Date.now() - start;
  assert.equal(result.timedOut, true);
  assert.ok(elapsed < 8000, `hung stub should be killed promptly, took ${elapsed}ms`);
});

test('--dry-run runs nothing and prints exact documented commands', async () => {
  const outDir = makeTempDir('jackalope-bench-dry-');
  try {
    const printed = [];
    let spawnCalled = false;
    const res = await runBenchmark(
      {
        agents: ['claude-code', 'codex', 'antigravity'],
        types: ['bug-fix', 'code-review'],
        variants: ['v1'],
        rounds: 1,
        maxMinutesPerTask: 10,
        minUsageLeft: 15,
        dryRun: true,
        outDir,
      },
      {
        print: (line) => printed.push(line),
        runAgent: async () => {
          spawnCalled = true;
          return { exitCode: 0, stdout: '', stderr: '', timedOut: false, wallMs: 1 };
        },
      },
    );
    assert.equal(res.dryRun, true);
    assert.equal(spawnCalled, false);
    assert.equal(res.planned.length, 6);
    const joined = printed.join('\n');
    assert.match(joined, /claude --print --output-format json --safe-mode --no-session-persistence --permission-mode acceptEdits --permission-prompts none --tools Read,Edit,Write,Glob,Grep,Bash --allowedTools Read Edit Write Glob Grep "Bash\(node --test \*\)"/);
    assert.match(joined, /codex exec --sandbox workspace-write --ephemeral --ignore-user-config --ignore-rules --json -/);
    assert.match(joined, /agy --output-format json --mode accept-edits --sandbox --disable-slash-commands --print="Follow the instructions in \.benchmark\/TASK\.md and then stop\."/);
    assert.match(joined, /--permission-mode plan/);
    assert.match(joined, /--sandbox read-only/);
    assert.match(joined, /--mode plan --sandbox --disable-slash-commands --print=/);
  } finally {
    fs.rmSync(outDir, { recursive: true, force: true });
  }
});

test('--resume skips already-completed (taskId, round, agent) runs', async () => {
  const outDir = makeTempDir('jackalope-bench-resume-');
  try {
    const executed = [];
    const stubAgent = async ({ workDir }) => {
      executed.push(workDir);
      const ledgerPath = path.join(workDir, 'src', 'ledger.mjs');
      if (fs.existsSync(ledgerPath)) {
        const text = fs.readFileSync(ledgerPath, 'utf8')
          .replace('const start = page * pageSize;', 'const start = (page - 1) * pageSize;');
        fs.writeFileSync(ledgerPath, text, 'utf8');
      }
      return { exitCode: 0, stdout: JSON.stringify({ result: 'fixed', total_cost_usd: 0.01 }), stderr: '', timedOut: false, wallMs: 50 };
    };

    const first = await runBenchmark(
      {
        agents: ['codex'],
        types: ['bug-fix'],
        variants: ['v1'],
        rounds: 1,
        maxMinutesPerTask: 10,
        minUsageLeft: 15,
        outDir,
      },
      {
        print: () => {},
        runAgent: stubAgent,
        getVersion: () => 'codex-stub 1.0.0',
        getUsageLeft: () => null,
      },
    );
    assert.equal(first.results.length, 1);
    assert.equal(first.results[0].acceptancePassed, true);
    assert.equal(executed.length, 1);

    const second = await runBenchmark(
      {
        agents: ['codex'],
        types: ['bug-fix'],
        variants: ['v1'],
        rounds: 1,
        maxMinutesPerTask: 10,
        minUsageLeft: 15,
        outDir,
        resume: first.runId,
      },
      {
        print: () => {},
        runAgent: stubAgent,
        getVersion: () => 'codex-stub 1.0.0',
        getUsageLeft: () => null,
      },
    );
    assert.equal(second.results.length, 0, 'resumed run should skip already-completed task');
    assert.equal(executed.length, 1, 'stub agent should not be called again');
  } finally {
    fs.rmSync(outDir, { recursive: true, force: true });
  }
});

test('--budget-minutes and --min-usage-left caps stop or skip runs cleanly', async () => {
  const outDir = makeTempDir('jackalope-bench-caps-');
  const muxDir = makeTempDir('jackalope-bench-mux-');
  try {
    const snapPath = path.join(muxDir, 'claude-rate-limits.json');
    fs.writeFileSync(snapPath, JSON.stringify({ five_hour: { used_percentage: 92 } }), 'utf8');
    assert.equal(readAgentRemainingUsage('claude-code', { usageSnapshotPath: snapPath }), 8);

    let spawnCount = 0;
    const usageLogs = [];
    const lowUsage = await runBenchmark(
      {
        agents: ['claude-code'],
        types: ['bug-fix'],
        variants: ['v1'],
        rounds: 1,
        maxMinutesPerTask: 10,
        minUsageLeft: 15,
        outDir,
      },
      {
        print: (line) => usageLogs.push(line),
        getUsageLeft: (agent) => readAgentRemainingUsage(agent, { usageSnapshotPath: snapPath }),
        getVersion: () => 'claude-stub 1.0.0',
        runAgent: async () => {
          spawnCount += 1;
          return { exitCode: 0, stdout: '', stderr: '', timedOut: false, wallMs: 10 };
        },
      },
    );
    assert.equal(spawnCount, 0);
    assert.equal(lowUsage.results.length, 0);
    assert.match(usageLogs.join('\n'), /remaining usage 8% < --min-usage-left 15%/);

    // Budget cap: advance fake clock past budgetMinutes (0.01 min = 600ms)
    let nowMs = 1_000_000;
    const budgeted = await runBenchmark(
      {
        agents: ['codex'],
        types: ['bug-fix'],
        variants: ['v1', 'v2'],
        rounds: 1,
        maxMinutesPerTask: 10,
        budgetMinutes: 0.01,
        minUsageLeft: 15,
        outDir,
      },
      {
        print: () => {},
        now: () => {
          nowMs += 2000;
          return nowMs;
        },
        getUsageLeft: () => null,
        getVersion: () => 'codex-stub 1.0.0',
        runAgent: async () => {
          spawnCount += 1;
          return { exitCode: 0, stdout: '', stderr: '', timedOut: false, wallMs: 10 };
        },
      },
    );
    assert.equal(spawnCount, 0);
    assert.equal(budgeted.stoppedReason, 'budget-minutes');
  } finally {
    fs.rmSync(outDir, { recursive: true, force: true });
    fs.rmSync(muxDir, { recursive: true, force: true });
  }
});

test('anonymization strips agent names and scorer refuses self-scoring', async () => {
  const raw = 'As Claude Code from Anthropic, I compared this with Codex (OpenAI) and Antigravity agy by Google Gemini.';
  const clean = anonymizeOutputText(raw);
  assert.doesNotMatch(clean, /claude|anthropic|codex|openai|antigravity|\bagy\b|google|gemini/i);

  const runDir = makeTempDir('jackalope-bench-blind-');
  try {
    const rec = {
      taskId: 'code-review-v1',
      type: 'code-review',
      round: 1,
      agent: 'claude-code',
      subjective: true,
      rubric: 'code-review',
      outputText: 'Claude Code found divide-by-100 and mutation bugs.',
    };
    fs.writeFileSync(path.join(runDir, 'results.jsonl'), JSON.stringify(rec) + '\n', 'utf8');

    const { packet, manualSheetPath } = prepareBlindScoringPacket(runDir);
    assert.equal(packet.length, 1);
    assert.doesNotMatch(packet[0].anonymizedOutput, /claude/i);
    assert.ok(fs.existsSync(manualSheetPath));

    await assert.rejects(
      () => scoreBlindPacket(runDir, {
        judgeAgent: 'claude-code',
        runJudge: async () => '{"score": 5, "reason": "self"}',
      }),
      /Refusing self-scoring/,
    );

    const { scores } = await scoreBlindPacket(runDir, {
      judgeAgent: 'codex',
      runJudge: async () => '{"score": 4, "reason": "Found key issues clearly."}',
    });
    const entry = Object.values(scores)[0];
    assert.equal(entry.score, 4);
    assert.equal(entry.judge, 'codex');
    assert.equal(entry.agent, 'claude-code');
  } finally {
    fs.rmSync(runDir, { recursive: true, force: true });
  }
});

test('ratings aggregation enforces n < 3 provisional rule, generates valid TOML diff, and --apply requires confirmation', async () => {
  assert.deepEqual(computeRating({ passRate: 1.0, n: 2 }), { tier: 'STRONG', provisional: true, composite: 1 });
  assert.deepEqual(computeRating({ passRate: 1.0, n: 3 }), { tier: 'TOP', provisional: false, composite: 1 });
  assert.deepEqual(computeRating({ passRate: 0.5, rubricScore: 3, n: 4 }), { tier: 'FAIR', provisional: false, composite: 0.53 });

  const runDir = makeTempDir('jackalope-bench-report-');
  const allocDir = makeTempDir('jackalope-bench-alloc-');
  try {
    const allocFile = path.join(allocDir, 'allocation.toml');
    fs.writeFileSync(allocFile, [
      '[[subscription]]',
      'id = "claude"',
      'label = "Claude"',
      'tier = "paid"',
      'headroom = "STRONG"',
      '',
      '[[subscription]]',
      'id = "codex"',
      'label = "Codex"',
      'tier = "paid"',
      'headroom = "STRONG"',
      '',
      '[[surface]]',
      'id = "claude-code"',
      'subscription = "claude"',
      'kind = "cli"',
      'label = "Claude Code"',
      'ratings = { implementation = "FAIR", review = "FAIR" }',
      '',
      '[[surface]]',
      'id = "codex"',
      'subscription = "codex"',
      'kind = "cli"',
      'label = "Codex"',
      'ratings = { implementation = "FAIR", review = "FAIR" }',
      '',
    ].join('\n'), 'utf8');

    const records = [
      // claude-code has n=3 (100% pass) -> TOP (non-provisional)
      { taskId: 'bug-fix-v1', type: 'bug-fix', agent: 'claude-code', acceptancePassed: true, wallMs: 1200, diffLines: 4 },
      { taskId: 'bug-fix-v2', type: 'bug-fix', agent: 'claude-code', acceptancePassed: true, wallMs: 1400, diffLines: 6 },
      { taskId: 'bug-fix-v1', type: 'bug-fix', agent: 'claude-code', acceptancePassed: true, wallMs: 1100, diffLines: 4 },
      // codex has n=2 (100% pass) -> STRONG (provisional, capped below TOP)
      { taskId: 'bug-fix-v1', type: 'bug-fix', agent: 'codex', acceptancePassed: true, wallMs: 900, diffLines: 4 },
      { taskId: 'bug-fix-v2', type: 'bug-fix', agent: 'codex', acceptancePassed: true, wallMs: 950, diffLines: 4 },
    ];
    fs.writeFileSync(path.join(runDir, 'results.jsonl'), records.map((r) => JSON.stringify(r)).join('\n') + '\n', 'utf8');

    const rows = aggregateBenchmarkResults(records);
    const claudeRow = rows.find((r) => r.agent === 'claude-code');
    const codexRow = rows.find((r) => r.agent === 'codex');
    assert.equal(claudeRow.rating, 'TOP');
    assert.equal(claudeRow.provisional, false);
    assert.equal(codexRow.rating, 'STRONG');
    assert.equal(codexRow.provisional, true);

    const loadedBefore = loadAllocation({ file: allocFile });
    const proposedToml = buildProposedAllocationToml(rows, loadedBefore);
    assert.match(proposedToml, /implementation = "TOP"/);
    assert.match(proposedToml, /implementation = "STRONG"/);

    // Without --apply, allocation.toml is untouched and proposal/diff files are written
    const dryReport = await generateBenchmarkReport(runDir, { allocationFile: allocFile, apply: false, print: () => {} });
    assert.equal(dryReport.applied, false);
    assert.ok(fs.existsSync(path.join(runDir, 'ratings-proposal.md')));
    assert.ok(fs.existsSync(path.join(runDir, 'allocation-ratings.diff')));
    assert.match(fs.readFileSync(allocFile, 'utf8'), /implementation = "FAIR"/);

    // --apply refuses without confirmation
    await assert.rejects(
      () => generateBenchmarkReport(runDir, {
        allocationFile: allocFile,
        apply: true,
        confirmApply: async () => false,
        print: () => {},
      }),
      /requires explicit confirmation/,
    );
    assert.match(fs.readFileSync(allocFile, 'utf8'), /implementation = "FAIR"/);

    // --apply with confirmation writes valid TOML and creates a backup
    const printed = [];
    const applied = await generateBenchmarkReport(runDir, {
      allocationFile: allocFile,
      apply: true,
      confirmApply: async () => true,
      print: (line) => printed.push(line),
    });
    assert.equal(applied.applied, true);
    assert.ok(applied.backupPath && fs.existsSync(applied.backupPath));
    assert.match(printed.join('\n'), /Backup saved at:/);

    const reloaded = loadAllocation({ file: allocFile });
    assert.equal(reloaded.surfaces.find((s) => s.id === 'claude-code').ratings.implementation, 'TOP');
    assert.equal(reloaded.surfaces.find((s) => s.id === 'codex').ratings.implementation, 'STRONG');
  } finally {
    fs.rmSync(runDir, { recursive: true, force: true });
    fs.rmSync(allocDir, { recursive: true, force: true });
  }
});

test('parseCliMetrics, parseBenchmarkArgs, and redactBenchmarkText behave safely', () => {
  assert.deepEqual(parseCliMetrics('claude-code', 'plain text output'), {
    outputText: 'plain text output',
    tokens: null,
    costUsd: null,
  });
  const m = parseCliMetrics('claude-code', JSON.stringify({
    result: 'done',
    usage: { input_tokens: 120, output_tokens: 45 },
    total_cost_usd: 0.002,
  }));
  assert.deepEqual(m, {
    outputText: 'done',
    tokens: { input: 120, output: 45 },
    costUsd: 0.002,
  });

  const home = os.homedir();
  const redacted = redactBenchmarkText(`path=${home}\\secret token=sk-ant-12345678901234567890`);
  assert.ok(redacted.includes('%USERPROFILE%'));
  assert.ok(!redacted.includes('sk-ant-12345678901234567890'));

  const parsed = parseBenchmarkArgs(['--agents', 'claude-code,codex', '--dry-run', '--budget-minutes', '25', '--min-usage-left', '20']);
  assert.deepEqual(parsed.agents, ['claude-code', 'codex']);
  assert.equal(parsed.dryRun, true);
  assert.equal(parsed.budgetMinutes, 25);
  assert.equal(parsed.minUsageLeft, 20);
});

test('static safety: no credential paths, no bypass flags, and every child spawn sets windowsHide: true', () => {
  const files = [
    path.join(REPO_ROOT, 'scripts', 'benchmark', 'agents.mjs'),
    path.join(REPO_ROOT, 'scripts', 'benchmark', 'run.mjs'),
    path.join(REPO_ROOT, 'scripts', 'benchmark', 'score.mjs'),
    path.join(REPO_ROOT, 'scripts', 'benchmark', 'report.mjs'),
    path.join(REPO_ROOT, 'kit', 'benchmark', 'fixture.mjs'),
    path.join(REPO_ROOT, 'kit', 'benchmark', 'acceptance.mjs'),
  ];

  const forbidden = [
    /auth\.json/i,
    /\.credentials\.json/i,
    /keychain/i,
    /keyring/i,
    /--bare\b/,
    /--dangerously-skip-permissions\b/,
    /--yolo\b/,
  ];

  for (const file of files) {
    const raw = fs.readFileSync(file, 'utf8');
    const codeOnly = stripJsComments(raw);
    const rel = path.relative(REPO_ROOT, file);
    for (const rx of forbidden) {
      assert.doesNotMatch(codeOnly, rx, `${rel} code must not contain forbidden pattern ${rx}`);
    }
    const calls = [...codeOnly.matchAll(/\b(?:spawn|execFileSync)\s*\(/g)];
    for (const match of calls) {
      const slice = codeOnly.slice(match.index, match.index + 320);
      if (/windowsHide\s*:\s*true/.test(slice)) continue;
      const optsRef = /,\s*(\w+)\s*\)/.exec(slice)?.[1];
      if (optsRef && new RegExp(`const\\s+${optsRef}\\s*=\\s*\\{[\\s\\S]{0,220}windowsHide\\s*:\\s*true`).test(codeOnly)) {
        continue;
      }
      assert.fail(`${rel} spawn/execFileSync at offset ${match.index} must pass windowsHide: true`);
    }
  }

  for (const id of Object.keys(AGENT_SPECS)) {
    for (const access of ['read-only', 'workspace-write']) {
      const cmd = buildAgentCommand(id, { access });
      assert.ok(!cmd.args.includes('--bare'));
      assert.ok(!cmd.args.includes('--dangerously-skip-permissions'));
      assert.ok(!cmd.args.includes('--dangerously-bypass-approvals-and-sandbox'));
    }
  }
});

test('pure per-agent argument builders produce valid shapes, capability gaps, and agy --print= placement', () => {
  const agyWrite = buildAntigravityArgs('workspace-write');
  const printIdx = agyWrite.findIndex((a) => a.startsWith('--print='));
  const fmtIdx = agyWrite.indexOf('--output-format');
  assert.ok(fmtIdx >= 0 && printIdx > fmtIdx, 'agy --output-format must precede --print=<prompt>');
  assert.equal(agyWrite[printIdx], `--print=${BENCHMARK_SHORT_PROMPT}`);
  assert.equal(buildAgentCommand('antigravity', { access: 'workspace-write' }).stdinPrompt, null);
  assert.ok(buildAgentCommand('antigravity', { access: 'workspace-write' }).capabilityGap);
  assert.equal(buildAgentCommand('antigravity', { access: 'read-only' }).capabilityGap, null);

  const claudeWrite = buildClaudeCodeArgs('workspace-write');
  assert.ok(claudeWrite.includes('--safe-mode'));
  assert.ok(claudeWrite.includes('Bash(node --test *)'));
  assert.equal(claudeWrite.at(-1), BENCHMARK_SHORT_PROMPT);
  assert.equal(buildAgentCommand('claude-code', { access: 'workspace-write' }).capabilityGap, null);
  assert.equal(buildAgentCommand('claude-code', { access: 'read-only' }).capabilityGap, null);

  const codexWrite = buildCodexArgs('workspace-write');
  assert.ok(codexWrite.includes('--ephemeral'));
  assert.ok(codexWrite.includes('--ignore-user-config'));
  assert.ok(codexWrite.includes('--ignore-rules'));
  assert.equal(buildAgentCommand('codex', { access: 'workspace-write' }).stdinPrompt, BENCHMARK_SHORT_PROMPT);
  assert.ok(buildAgentCommand('codex', { access: 'workspace-write' }).capabilityGap);
});

test('fixture seeds single-turn AGENTS.md and .benchmark/TASK.md is excluded from git diff metrics', () => {
  const dir = makeTempDir('jackalope-bench-taskfile-');
  try {
    generateFixtureProject(dir, { taskId: 'bug-fix-v1' });
    const agentsMd = fs.readFileSync(path.join(dir, 'AGENTS.md'), 'utf8');
    assert.match(agentsMd, /Do not stop after writing a plan file/i);

    const taskPath = writeBenchmarkTaskFile(dir, TASKS[0]);
    assert.ok(fs.existsSync(taskPath));
    assert.ok(taskPath.endsWith(path.normalize(BENCHMARK_TASK_RELPATH)));

    const cleanDiff = measureGitDiff(dir);
    assert.equal(cleanDiff.filesChanged, 0);
    assert.equal(cleanDiff.diffLines, 0);
    assert.deepEqual(cleanDiff.untrackedFiles, []);

    // Simulate an untracked .agent/plan.md (no source edits) -> tracked separately in untrackedFiles
    fs.mkdirSync(path.join(dir, '.agent'), { recursive: true });
    fs.writeFileSync(path.join(dir, '.agent', 'plan.md'), '# plan\n', 'utf8');
    const untrackedDiff = measureGitDiff(dir);
    assert.equal(untrackedDiff.filesChanged, 1);
    assert.equal(untrackedDiff.diffLines, 0);
    assert.deepEqual(untrackedDiff.untrackedFiles, ['.agent/plan.md']);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('ratings proposal flags capabilityGap as Not like-for-like', async () => {
  const runDir = makeTempDir('jackalope-bench-capgap-');
  try {
    const records = [
      { taskId: 'bug-fix-v1', type: 'bug-fix', agent: 'claude-code', acceptancePassed: true, wallMs: 1000, diffLines: 2, capabilityGap: null },
      { taskId: 'bug-fix-v1', type: 'bug-fix', agent: 'codex', acceptancePassed: true, wallMs: 1200, diffLines: 2, capabilityGap: 'Codex allows general local shell commands' },
    ];
    fs.writeFileSync(path.join(runDir, 'results.jsonl'), records.map((r) => JSON.stringify(r)).join('\n') + '\n', 'utf8');
    const res = await generateBenchmarkReport(runDir, { allocationFile: path.join(runDir, 'missing.toml'), apply: false, print: () => {} });
    const md = fs.readFileSync(res.proposalPath, 'utf8');
    assert.match(md, /\| Matched \|/);
    assert.match(md, /\| Not like-for-like \|/);
    assert.match(md, /## Capability Gaps \(Not Like-for-Like\)/);
  } finally {
    fs.rmSync(runDir, { recursive: true, force: true });
  }
});
