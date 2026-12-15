#!/usr/bin/env node
import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
  AGENT_SPECS,
  BENCHMARK_TASK_RELPATH,
  buildAgentCommand,
  normalizeAgentName,
  parseCliMetrics,
  redactBenchmarkText,
} from './agents.mjs';
import { classifyHarnessInvalidity, spawnWithTimeout } from './run.mjs';

const REPO_ROOT = fileURLToPath(new URL('../../', import.meta.url));
const RUBRICS_DIR = path.join(REPO_ROOT, 'kit', 'benchmark', 'rubrics');
const TASKS_FILE = path.join(REPO_ROOT, 'kit', 'benchmark', 'tasks.json');
const DEFAULT_BENCHMARK_OUT = path.join(REPO_ROOT, 'output', 'benchmark');

export const RUBRIC_ITEMS = Object.freeze({
  'code-review': Object.freeze(['accuracy', 'coverage', 'signal_to_noise']),
  'explain-code': Object.freeze(['accuracy', 'completeness', 'clarity']),
  docs: Object.freeze(['completeness', 'accuracy', 'clarity']),
  refactor: Object.freeze(['correctness', 'minimal_diff', 'readability']),
});

const AGENT_TELL_PATTERNS = [
  /\bclaude(?:\s+code)?\b/gi,
  /\banthropic\b/gi,
  /\bcodex\b/gi,
  /\bopenai\b/gi,
  /\bantigravity\b/gi,
  /\bagy\b/gi,
  /\bgemini\b/gi,
  /\bgoogle\b/gi,
];

/**
 * Strip agent names and obvious style tells from an output before blind scoring.
 */
export function anonymizeOutputText(text) {
  let out = String(text || '');
  for (const rx of AGENT_TELL_PATTERNS) {
    out = out.replace(rx, '[agent]');
  }
  return out.trim();
}

/**
 * Auto-detect the latest benchmark run folder containing results.jsonl.
 */
export function findLatestRunDir(baseDir = DEFAULT_BENCHMARK_OUT) {
  if (!fs.existsSync(baseDir)) return null;
  const candidates = [];
  for (const entry of fs.readdirSync(baseDir, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const full = path.join(baseDir, entry.name);
    const resultsPath = path.join(full, 'results.jsonl');
    if (!fs.existsSync(resultsPath)) continue;
    const stat = fs.statSync(resultsPath);
    candidates.push({ full, name: entry.name, mtimeMs: stat.mtimeMs });
  }
  if (!candidates.length) return null;
  candidates.sort((a, b) => b.mtimeMs - a.mtimeMs || b.name.localeCompare(a.name));
  return candidates[0].full;
}

function loadTaskDescriptions() {
  try {
    const tasks = JSON.parse(fs.readFileSync(TASKS_FILE, 'utf8'));
    return new Map(tasks.map((t) => [t.id, t.prompt]));
  } catch {
    return new Map();
  }
}

export function getRubricItems(rubricName) {
  return RUBRIC_ITEMS[rubricName] ? [...RUBRIC_ITEMS[rubricName]] : ['score'];
}

/**
 * Extract balanced JSON object substrings from raw text (handling code fences and prose wrappers).
 */
function extractJsonObjects(text) {
  const cleaned = String(text || '')
    .replace(/```(?:json)?\s*/gi, '')
    .replace(/```/g, '')
    .trim();
  const candidates = [];
  if (cleaned.startsWith('{') && cleaned.endsWith('}')) {
    candidates.push(cleaned);
  }
  let depth = 0;
  let start = -1;
  let inString = false;
  let escaped = false;
  for (let i = 0; i < cleaned.length; i += 1) {
    const ch = cleaned[i];
    if (inString) {
      if (escaped) {
        escaped = false;
      } else if (ch === '\\') {
        escaped = true;
      } else if (ch === '"') {
        inString = false;
      }
      continue;
    }
    if (ch === '"') {
      inString = true;
    } else if (ch === '{') {
      if (depth === 0) start = i;
      depth += 1;
    } else if (ch === '}') {
      if (depth > 0) {
        depth -= 1;
        if (depth === 0 && start >= 0) {
          candidates.push(cleaned.slice(start, i + 1));
          start = -1;
        }
      }
    }
  }
  return candidates;
}

/**
 * Parse a judge response into validated integer 0-5 rubric item scores + one-line reason.
 * Returns null if the response cannot be parsed into valid scores.
 */
export function parseJudgeResponse(raw, rubricItems = ['score']) {
  const candidates = extractJsonObjects(raw);
  const expectedKeys = Array.isArray(rubricItems) && rubricItems.length ? rubricItems : ['score'];

  for (const snippet of candidates) {
    let obj;
    try {
      obj = JSON.parse(snippet);
    } catch {
      continue;
    }
    if (!obj || typeof obj !== 'object' || Array.isArray(obj)) continue;

    // Preferred: all expected rubric item keys present as integer 0..5
    const itemScores = {};
    let allExpectedValid = true;
    for (const k of expectedKeys) {
      const val = obj[k];
      if (typeof val === 'number' && Number.isInteger(val) && val >= 0 && val <= 5) {
        itemScores[k] = val;
      } else {
        allExpectedValid = false;
        break;
      }
    }

    let finalItems = null;
    if (allExpectedValid) {
      finalItems = itemScores;
    } else if (
      typeof obj.score === 'number'
      && Number.isInteger(obj.score)
      && obj.score >= 0
      && obj.score <= 5
    ) {
      // Fallback: single integer "score" field (0..5)
      finalItems = { score: obj.score };
    } else {
      // Fallback: any subset of integer 0..5 numeric fields excluding non-score metadata
      const numericEntries = Object.entries(obj).filter(
        ([k, v]) => k !== 'reason' && typeof v === 'number' && Number.isInteger(v) && v >= 0 && v <= 5,
      );
      if (numericEntries.length > 0 && expectedKeys.some((k) => k in obj)) {
        finalItems = Object.fromEntries(numericEntries);
      }
    }

    if (!finalItems) continue;
    const vals = Object.values(finalItems);
    const meanScore = Number((vals.reduce((sum, v) => sum + v, 0) / vals.length).toFixed(2));
    const reason = String(obj.reason || '').replace(/\s+/g, ' ').trim().slice(0, 300);
    return { score: meanScore, items: finalItems, reason };
  }

  return null;
}

/**
 * Build a blind scoring packet + secret key + manual Markdown scoring sheet
 * for all valid subjective runs in `runDir/results.jsonl`.
 */
export function prepareBlindScoringPacket(runDir, { randomBytes = crypto.randomBytes } = {}) {
  const resultsPath = path.join(runDir, 'results.jsonl');
  const taskDescriptions = loadTaskDescriptions();
  const records = fs.readFileSync(resultsPath, 'utf8')
    .split(/\r?\n/)
    .filter((l) => l.trim())
    .map((l) => JSON.parse(l))
    .filter((r) => r.subjective && !r.invalid && !r.invalidReason);

  const items = records.map((rec, idx) => {
    const label = `Candidate-${randomBytes(3).toString('hex').toUpperCase()}-${idx + 1}`;
    const rubricFile = rec.rubric ? path.join(RUBRICS_DIR, `${rec.rubric}.md`) : null;
    const rubricText = rubricFile && fs.existsSync(rubricFile)
      ? fs.readFileSync(rubricFile, 'utf8')
      : 'Score 0 (worst) to 5 (best).';
    const taskDescription = anonymizeOutputText(taskDescriptions.get(rec.taskId) || `Task ${rec.taskId} (${rec.type}).`);
    return {
      label,
      taskId: rec.taskId,
      type: rec.type,
      round: rec.round,
      rubric: rec.rubric || null,
      rubricItems: getRubricItems(rec.rubric),
      taskDescription,
      rubricText,
      anonymizedOutput: anonymizeOutputText(rec.outputText),
      _author: normalizeAgentName(rec.agent),
    };
  });

  // Deterministic-safe shuffle using random hex labels
  items.sort((a, b) => a.label.localeCompare(b.label));

  const packet = items.map(({ _author, ...pub }) => pub);
  const key = Object.fromEntries(items.map((it) => [
    it.label,
    { agent: it._author, taskId: it.taskId, type: it.type, round: it.round },
  ]));

  fs.writeFileSync(path.join(runDir, 'scoring-packet.json'), JSON.stringify(packet, null, 2) + '\n', 'utf8');
  fs.writeFileSync(path.join(runDir, 'blind-key.json'), JSON.stringify(key, null, 2) + '\n', 'utf8');

  const mdLines = [
    '# Manual Blind Scoring Sheet',
    '',
    'Fill in a score from `0` to `5` for each candidate, then save as `scores.json` (`{ "<label>": { "score": 4, "reason": "..." } }`).',
    '',
  ];
  for (const item of packet) {
    mdLines.push(`## ${item.label} (${item.taskId} / ${item.type})`);
    mdLines.push('');
    mdLines.push(`**Task:** ${item.taskDescription}`);
    mdLines.push('');
    mdLines.push(item.rubricText.trim());
    mdLines.push('');
    mdLines.push('```text');
    mdLines.push(item.anonymizedOutput);
    mdLines.push('```');
    mdLines.push('');
    mdLines.push('- **Score (0-5):** ');
    mdLines.push('- **Notes:** ');
    mdLines.push('');
  }
  fs.writeFileSync(path.join(runDir, 'manual-scoring-sheet.md'), mdLines.join('\n'), 'utf8');

  return { packet, key, manualSheetPath: path.join(runDir, 'manual-scoring-sheet.md') };
}

/**
 * Build the blind prompt shown to a judge. Never includes author, other judges, or acceptance results.
 */
export function buildJudgePrompt(item) {
  const rubricItems = item.rubricItems?.length ? item.rubricItems : getRubricItems(item.rubric);
  const exampleObj = Object.fromEntries(rubricItems.map((k) => [k, 4]));
  exampleObj.reason = 'One-line justification.';
  return [
    `You are a blind code quality judge evaluating ${item.label}.`,
    `Score each rubric item as an integer from 0 to 5 (${rubricItems.join(', ')}) and provide a concise one-line "reason".`,
    `Reply with ONLY a single JSON object and no other text. Example: ${JSON.stringify(exampleObj)}`,
    '',
    '## Task Description',
    item.taskDescription || `Task ${item.taskId} (${item.type}).`,
    '',
    '## Rubric',
    item.rubricText.trim(),
    '',
    '## Candidate Output',
    item.anonymizedOutput,
  ].join('\n');
}

/**
 * Invoke a single judge agent read-only via the same agents.mjs command builder and delivery path.
 * Initializes a fresh temp git repo so Codex read-only sandbox trusts the workspace.
 */
export async function invokeJudgeCli(judgeAgent, prompt, { timeoutMs = 120_000 } = {}) {
  const judge = normalizeAgentName(judgeAgent);
  const cmd = buildAgentCommand(judge, { access: 'read-only', taskPrompt: prompt });
  if (cmd.interactiveOnly) {
    throw new Error(`Judge "${judge}" is interactive only.`);
  }
  const judgeDir = fs.mkdtempSync(path.join(os.tmpdir(), `jk-bench-judge-${judge}-`));
  try {
    execFileSync('git', ['init', '-q'], { cwd: judgeDir, windowsHide: true, stdio: 'ignore' });
    const taskFile = path.join(judgeDir, BENCHMARK_TASK_RELPATH);
    fs.mkdirSync(path.dirname(taskFile), { recursive: true });
    fs.writeFileSync(taskFile, prompt, 'utf8');
    const res = await spawnWithTimeout(cmd.binary, cmd.args, {
      cwd: judgeDir,
      prompt: cmd.stdinPrompt,
      timeoutMs,
    });
    const metrics = parseCliMetrics(judge, res.stdout);
    const invalidReason = classifyHarnessInvalidity({
      exitCode: res.exitCode,
      timedOut: res.timedOut,
      wallMs: res.wallMs,
      stderr: res.stderr,
      outputText: metrics.outputText,
    });
    if (res.timedOut) {
      throw new Error(`Judge "${judge}" timed out after ${timeoutMs}ms`);
    }
    if (res.exitCode !== 0) {
      throw new Error(`Judge "${judge}" exited ${res.exitCode}: ${redactBenchmarkText(res.stderr || metrics.outputText).slice(0, 200)}`);
    }
    if (invalidReason) {
      throw new Error(`Judge "${judge}" ${invalidReason}`);
    }
    return metrics.outputText;
  } finally {
    fs.rmSync(judgeDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
}

/**
 * Lightweight read-only preflight check for judge agents.
 * Unavailable or failing agents are excluded; rotation continues with the rest.
 */
export async function preflightJudgeAgents(judges, {
  timeoutMs = 60_000,
  runJudge,
  print = (line) => console.log(line),
} = {}) {
  const available = [];
  const unavailable = {};
  const probePrompt = 'You are a blind judge preflight check. Reply with ONLY this JSON object: {"score": 5, "reason": "preflight ok"}';

  for (const rawJudge of judges) {
    const judge = normalizeAgentName(rawJudge);
    const cmd = buildAgentCommand(judge, { access: 'read-only', taskPrompt: probePrompt });
    if (cmd.interactiveOnly) {
      unavailable[judge] = 'interactive only';
      print(`Judge preflight skipped ${judge}: interactive only.`);
      continue;
    }
    try {
      const out = typeof runJudge === 'function'
        ? await runJudge({ judge, item: { label: 'preflight', rubricItems: ['score'] }, prompt: probePrompt, isPreflight: true })
        : await invokeJudgeCli(judge, probePrompt, { timeoutMs });
      const parsed = parseJudgeResponse(out, ['score']);
      if (!parsed) {
        throw new Error('unparsable preflight JSON response');
      }
      available.push(judge);
      print(`Judge preflight passed for ${judge}.`);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      unavailable[judge] = msg;
      print(`Judge preflight FAILED for ${judge} (continuing with remaining judges): ${msg}`);
    }
  }
  return { available, unavailable };
}

/**
 * Score blind candidates using judge rotation (default / 'auto') or a single non-author judge.
 * - Rotation ('auto' / omitted): every candidate is scored by every available judge that did NOT author it.
 * - Single judge ('claude-code' / 'codex' / 'antigravity'): skips candidates authored by that judge (never self-scores).
 * - Unparsable or failed judge calls are retried once, then excluded for that candidate.
 */
export async function scoreBlindPacket(runDir, {
  judgeAgent = 'auto',
  judges = null,
  runJudge,
  preflight = null,
  timeoutMs = 120_000,
  print = (line) => console.log(line),
} = {}) {
  const packet = JSON.parse(fs.readFileSync(path.join(runDir, 'scoring-packet.json'), 'utf8'));
  const keyPath = path.join(runDir, 'blind-key.json');
  const key = JSON.parse(fs.readFileSync(keyPath, 'utf8'));

  const isAuto = !judgeAgent || String(judgeAgent).trim().toLowerCase() === 'auto';
  const requestedJudges = Array.isArray(judges) && judges.length
    ? [...new Set(judges.map(normalizeAgentName))]
    : isAuto
      ? Object.keys(AGENT_SPECS)
      : [normalizeAgentName(judgeAgent)];

  let availableJudges = requestedJudges;
  let unavailableJudges = {};
  const shouldPreflight = preflight !== null ? Boolean(preflight) : typeof runJudge !== 'function';
  if (shouldPreflight) {
    const pf = await preflightJudgeAgents(requestedJudges, {
      timeoutMs: Math.min(timeoutMs, 60_000),
      runJudge,
      print,
    });
    availableJudges = pf.available;
    unavailableJudges = pf.unavailable;
    if (availableJudges.length === 0) {
      throw new Error('No judge agents passed preflight; cannot score candidates.');
    }
  }

  const scores = {};
  let skippedOwn = 0;
  let excludedJudgesCount = 0;

  for (let idx = 0; idx < packet.length; idx += 1) {
    const item = packet[idx];
    const meta = key[item.label];
    if (!meta) continue;
    const author = normalizeAgentName(meta.agent);
    const eligibleJudges = availableJudges.filter((j) => j !== author);

    if (!isAuto && availableJudges.length === 1 && availableJudges[0] === author) {
      skippedOwn += 1;
      print(`Scoring candidate ${idx + 1} of ${packet.length} (${item.label}): skipped (authored by ${author}).`);
      continue;
    }

    print(`Scoring candidate ${idx + 1} of ${packet.length} (${item.label}, ${item.taskId}) with [${eligibleJudges.join(', ')}]...`);
    const prompt = buildJudgePrompt(item);
    const rubricItems = item.rubricItems?.length ? item.rubricItems : getRubricItems(item.rubric);
    const validJudges = [];
    const excludedJudges = [];

    for (const judge of eligibleJudges) {
      let parsed = null;
      let lastError = null;
      for (let attempt = 1; attempt <= 2; attempt += 1) {
        try {
          const raw = typeof runJudge === 'function'
            ? await runJudge({ judge, item, prompt, attempt })
            : await invokeJudgeCli(judge, prompt, { timeoutMs });
          parsed = parseJudgeResponse(raw, rubricItems);
          if (parsed) break;
          lastError = 'unparsable judge output';
        } catch (err) {
          lastError = err instanceof Error ? err.message : String(err);
        }
      }
      if (parsed) {
        validJudges.push({ judge, score: parsed.score, items: parsed.items, reason: parsed.reason });
      } else {
        excludedJudgesCount += 1;
        excludedJudges.push({ judge, reason: lastError || 'unparsable judge output' });
        print(`  Warning: excluded judge ${judge} for ${item.label} after 2 attempts (${lastError || 'unparsable judge output'}).`);
      }
    }

    const avgScore = validJudges.length
      ? Number((validJudges.reduce((sum, j) => sum + j.score, 0) / validJudges.length).toFixed(2))
      : null;

    const judgeNames = validJudges.map((j) => j.judge);
    key[item.label] = {
      ...meta,
      judges: judgeNames,
      excludedJudges,
    };

    scores[item.label] = {
      score: avgScore,
      judges: judgeNames,
      judgeCount: judgeNames.length,
      singleJudge: judgeNames.length === 1,
      judgeScores: Object.fromEntries(validJudges.map((j) => [j.judge, { score: j.score, items: j.items, reason: j.reason }])),
      excludedJudges,
      reason: validJudges.map((j) => j.reason).filter(Boolean).join(' | ').slice(0, 300),
      agent: meta.agent,
      taskId: meta.taskId,
      type: meta.type,
      round: meta.round,
    };
  }

  if (!isAuto && skippedOwn > 0) {
    print(`Skipped ${skippedOwn} candidate(s) authored by ${requestedJudges[0]} (self-scoring is disallowed).`);
  }

  fs.writeFileSync(keyPath, JSON.stringify(key, null, 2) + '\n', 'utf8');
  const outPath = path.join(runDir, 'scores.json');
  fs.writeFileSync(outPath, JSON.stringify(scores, null, 2) + '\n', 'utf8');
  return {
    scores,
    outPath,
    skippedOwn,
    excludedJudgesCount,
    availableJudges,
    unavailableJudges,
  };
}

export function parseScoreArgs(argv) {
  let runDir = null;
  let judge = 'auto';
  let manual = false;
  let skipPreflight = false;

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--manual') {
      manual = true;
    } else if (arg === '--skip-preflight') {
      skipPreflight = true;
    } else if (arg === '--judge' && argv[i + 1]) {
      judge = argv[i + 1];
      i += 1;
    } else if (!arg.startsWith('-') && !runDir) {
      runDir = path.resolve(arg);
    }
  }
  if (!runDir) {
    runDir = findLatestRunDir() || path.resolve('.');
  }
  return { runDir, judge, manual, skipPreflight };
}

if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) {
  const opts = parseScoreArgs(process.argv.slice(2));
  prepareBlindScoringPacket(opts.runDir);
  if (opts.manual) {
    console.log(`Prepared blind scoring packet and manual-scoring-sheet.md in ${opts.runDir}`);
  } else {
    scoreBlindPacket(opts.runDir, {
      judgeAgent: opts.judge,
      preflight: opts.skipPreflight ? false : null,
    }).catch((err) => {
      console.error(err instanceof Error ? err.message : String(err));
      process.exitCode = 1;
    });
  }
}
