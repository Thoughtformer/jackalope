#!/usr/bin/env node
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { BENCHMARK_TASK_RELPATH, buildAgentCommand, normalizeAgentName } from './agents.mjs';
import { spawnWithTimeout } from './run.mjs';

const REPO_ROOT = fileURLToPath(new URL('../../', import.meta.url));
const RUBRICS_DIR = path.join(REPO_ROOT, 'kit', 'benchmark', 'rubrics');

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
 * Build a blind scoring packet + secret key + manual Markdown scoring sheet
 * for all subjective runs in `runDir/results.jsonl`.
 */
export function prepareBlindScoringPacket(runDir, { randomBytes = crypto.randomBytes } = {}) {
  const resultsPath = path.join(runDir, 'results.jsonl');
  const records = fs.readFileSync(resultsPath, 'utf8')
    .split(/\r?\n/)
    .filter((l) => l.trim())
    .map((l) => JSON.parse(l))
    .filter((r) => r.subjective);

  const items = records.map((rec, idx) => {
    const label = `Candidate-${randomBytes(3).toString('hex').toUpperCase()}-${idx + 1}`;
    const rubricFile = rec.rubric ? path.join(RUBRICS_DIR, `${rec.rubric}.md`) : null;
    const rubricText = rubricFile && fs.existsSync(rubricFile) ? fs.readFileSync(rubricFile, 'utf8') : 'Score 1 (worst) to 5 (best).';
    return {
      label,
      taskId: rec.taskId,
      type: rec.type,
      round: rec.round,
      rubric: rec.rubric,
      rubricText,
      anonymizedOutput: anonymizeOutputText(rec.outputText),
      _author: rec.agent,
    };
  });

  // Deterministic-safe shuffle using random hex labels
  items.sort((a, b) => a.label.localeCompare(b.label));

  const packet = items.map(({ _author, ...pub }) => pub);
  const key = Object.fromEntries(items.map((it) => [it.label, { agent: it._author, taskId: it.taskId, type: it.type, round: it.round }]));

  fs.writeFileSync(path.join(runDir, 'scoring-packet.json'), JSON.stringify(packet, null, 2) + '\n', 'utf8');
  fs.writeFileSync(path.join(runDir, 'blind-key.json'), JSON.stringify(key, null, 2) + '\n', 'utf8');

  const mdLines = [
    '# Manual Blind Scoring Sheet',
    '',
    'Fill in a score from `1` to `5` for each candidate, then save as `scores.json` (`{ "<label>": { "score": 4, "notes": "..." } }`).',
    '',
  ];
  for (const item of packet) {
    mdLines.push(`## ${item.label} (${item.taskId} / ${item.type})`);
    mdLines.push('');
    mdLines.push(item.rubricText.trim());
    mdLines.push('');
    mdLines.push('```text');
    mdLines.push(item.anonymizedOutput);
    mdLines.push('```');
    mdLines.push('');
    mdLines.push('- **Score (1-5):** ');
    mdLines.push('- **Notes:** ');
    mdLines.push('');
  }
  fs.writeFileSync(path.join(runDir, 'manual-scoring-sheet.md'), mdLines.join('\n'), 'utf8');

  return { packet, key, manualSheetPath: path.join(runDir, 'manual-scoring-sheet.md') };
}

/**
 * Score blind candidates using ONE judge agent that is NEVER the author of the output.
 * Throws or skips if `judgeAgent === author`.
 */
export async function scoreBlindPacket(runDir, { judgeAgent, runJudge } = {}) {
  const judge = normalizeAgentName(judgeAgent);
  const packet = JSON.parse(fs.readFileSync(path.join(runDir, 'scoring-packet.json'), 'utf8'));
  const key = JSON.parse(fs.readFileSync(path.join(runDir, 'blind-key.json'), 'utf8'));
  const scores = {};

  for (const item of packet) {
    const meta = key[item.label];
    if (!meta) continue;
    if (normalizeAgentName(meta.agent) === judge) {
      throw new Error(`Refusing self-scoring: judge "${judge}" authored ${item.label}. Pick a different judge or score manually.`);
    }
    const prompt = [
      `Score ${item.label} on a 1-5 scale using this rubric. Reply with JSON: {"score": <1-5>, "reason": "<one sentence>"}.`,
      '',
      item.rubricText,
      '',
      'Candidate output:',
      item.anonymizedOutput,
    ].join('\n');

    let raw;
    if (typeof runJudge === 'function') {
      raw = await runJudge({ judge, item, prompt });
    } else {
      const cmd = buildAgentCommand(judge, { access: 'read-only', taskPrompt: prompt });
      if (cmd.interactiveOnly) throw new Error(`Judge "${judge}" is interactive only.`);
      const judgeDir = fs.mkdtempSync(path.join(os.tmpdir(), 'jk-bench-judge-'));
      try {
        const taskFile = path.join(judgeDir, BENCHMARK_TASK_RELPATH);
        fs.mkdirSync(path.dirname(taskFile), { recursive: true });
        fs.writeFileSync(taskFile, prompt, 'utf8');
        const res = await spawnWithTimeout(cmd.binary, cmd.args, { cwd: judgeDir, prompt: cmd.stdinPrompt, timeoutMs: 120_000 });
        raw = res.stdout;
      } finally {
        fs.rmSync(judgeDir, { recursive: true, force: true });
      }
    }

    let parsed = { score: 3, reason: '' };
    const m = /\{[\s\S]*?"score"\s*:\s*([1-5])[\s\S]*?\}/.exec(String(raw || ''));
    if (m) {
      try { parsed = JSON.parse(m[0]); } catch { parsed = { score: Number(m[1]), reason: '' }; }
    }
    scores[item.label] = {
      score: Math.max(1, Math.min(5, Number(parsed.score) || 3)),
      reason: String(parsed.reason || '').slice(0, 300),
      judge,
      agent: meta.agent,
      taskId: meta.taskId,
      type: meta.type,
      round: meta.round,
    };
  }

  const outPath = path.join(runDir, 'scores.json');
  fs.writeFileSync(outPath, JSON.stringify(scores, null, 2) + '\n', 'utf8');
  return { scores, outPath };
}

if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) {
  const args = process.argv.slice(2);
  const runDir = path.resolve(args[0] || '.');
  const judgeIdx = args.indexOf('--judge');
  const judge = judgeIdx >= 0 ? args[judgeIdx + 1] : null;
  prepareBlindScoringPacket(runDir);
  if (judge) {
    scoreBlindPacket(runDir, { judgeAgent: judge }).catch((err) => {
      console.error(err instanceof Error ? err.message : String(err));
      process.exitCode = 1;
    });
  } else {
    console.log(`Prepared blind scoring packet and manual-scoring-sheet.md in ${runDir}`);
  }
}
