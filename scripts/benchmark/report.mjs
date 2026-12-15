#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline/promises';
import { pathToFileURL } from 'node:url';
import {
  loadAllocation,
  resolveAllocationPath,
  serializeAllocationToml,
  writeAllocationProfileAtomic,
} from '../../src/allocation-config.mjs';
import { getAgentSpec } from './agents.mjs';
import { findLatestRunDir } from './score.mjs';

export const BENCH_TYPE_TO_ALLOC_TASK = Object.freeze({
  'bug-fix': 'implementation',
  'feature-with-tests': 'implementation',
  refactor: 'implementation',
  'debug-failing-test': 'implementation',
  'write-tests': 'testing',
  'explain-code': 'analysis',
  docs: 'research',
  'code-review': 'review',
});

const GRADED_TASK_TYPES = new Set(['code-review', 'explain-code']);

function median(values) {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

function escapeRegExp(str) {
  return String(str).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Compute rating tier from acceptance pass rate (0..1), optional rubric score (0..5), and sample size n.
 * Rule:
 *   composite = rubricScore != null ? (0.7 * passRate + 0.3 * (rubricScore / 5)) : passRate
 *   >= 0.85 -> TOP, >= 0.70 -> STRONG, >= 0.50 -> FAIR, else WEAK
 *   Hard rule: n < 3 stays provisional and is NEVER promoted to TOP (capped at STRONG).
 */
export function computeRating({ passRate, rubricScore = null, n = 0 }) {
  const composite = rubricScore !== null && Number.isFinite(rubricScore)
    ? (0.7 * passRate + 0.3 * (rubricScore / 5))
    : passRate;
  let tier = composite >= 0.85 ? 'TOP' : composite >= 0.70 ? 'STRONG' : composite >= 0.50 ? 'FAIR' : 'WEAK';
  const provisional = n < 3;
  if (provisional && tier === 'TOP') tier = 'STRONG';
  return { tier, provisional, composite: Number(composite.toFixed(3)) };
}

export function aggregateBenchmarkResults(records, scores = {}) {
  const scoresByKey = new Map();
  const singleJudgeByKey = new Map();

  for (const entry of Object.values(scores || {})) {
    if (!entry || !entry.agent || !entry.type) continue;
    const k = `${entry.type}|${entry.agent}`;
    if (entry.score !== null && entry.score !== undefined && Number.isFinite(Number(entry.score))) {
      if (!scoresByKey.has(k)) scoresByKey.set(k, []);
      scoresByKey.get(k).push(Number(entry.score));
      const judgeCount = Array.isArray(entry.judges)
        ? entry.judges.length
        : (typeof entry.judgeCount === 'number' ? entry.judgeCount : (entry.judge ? 1 : null));
      if (entry.singleJudge === true || judgeCount === 1) {
        singleJudgeByKey.set(k, true);
      }
    }
  }

  const cells = new Map();
  for (const rec of records) {
    if (rec.invalid || rec.invalidReason) continue;
    const k = `${rec.type}|${rec.agent}`;
    if (!cells.has(k)) cells.set(k, []);
    cells.get(k).push(rec);
  }

  const rows = [];
  for (const [k, list] of cells.entries()) {
    const [type, agent] = k.split('|');
    const n = list.length;
    const passCount = list.filter((r) => r.acceptancePassed).length;
    const binaryPassRate = n > 0 ? passCount / n : 0;
    const accScores = list.map((r) => (
      typeof r.acceptanceScore === 'number' && Number.isFinite(r.acceptanceScore)
        ? Math.max(0, Math.min(1, r.acceptanceScore))
        : (r.acceptancePassed ? 1 : 0)
    ));
    const meanAcceptanceScore = accScores.length
      ? accScores.reduce((sum, v) => sum + v, 0) / accScores.length
      : 0;
    const isGraded = GRADED_TASK_TYPES.has(type)
      || list.some((r) => typeof r.acceptanceScore === 'number' && Number.isFinite(r.acceptanceScore) && r.acceptanceScore > 0 && r.acceptanceScore < 1);
    const passRate = isGraded ? meanAcceptanceScore : binaryPassRate;

    const medianWallMs = median(list.map((r) => Number(r.wallMs || 0)));
    const medianDiffLines = median(list.map((r) => Number(r.diffLines || 0)));
    const rubricList = scoresByKey.get(k) || [];
    const medianRubric = rubricList.length ? median(rubricList) : null;
    const rating = computeRating({ passRate, rubricScore: medianRubric, n });
    const capabilityGaps = [...new Set(list.map((r) => r.capabilityGap).filter(Boolean))];
    rows.push({
      type,
      allocTask: BENCH_TYPE_TO_ALLOC_TASK[type] || 'implementation',
      agent,
      surfaceId: getAgentSpec(agent).surfaceId,
      n,
      graded: isGraded,
      passRate: Number(passRate.toFixed(3)),
      binaryPassRate: Number(binaryPassRate.toFixed(3)),
      acceptanceScore: Number(meanAcceptanceScore.toFixed(3)),
      medianWallMs: medianWallMs !== null ? Math.round(medianWallMs) : null,
      medianDiffLines: medianDiffLines !== null ? Math.round(medianDiffLines) : null,
      medianRubric: medianRubric !== null ? Number(medianRubric.toFixed(2)) : null,
      singleJudge: Boolean(singleJudgeByKey.get(k)),
      rating: rating.tier,
      provisional: rating.provisional,
      composite: rating.composite,
      capabilityGaps,
    });
  }
  rows.sort((a, b) => a.type.localeCompare(b.type) || b.composite - a.composite || (a.medianWallMs ?? 0) - (b.medianWallMs ?? 0));
  return rows;
}

/**
 * Select qualifying (non-provisional, n >= 3) rating updates per (surfaceId, allocTask).
 * Provisional cells are NEVER included.
 */
export function selectQualifyingUpdates(rows) {
  const bySurface = new Map();
  for (const r of rows) {
    if (r.provisional || r.n < 3) continue;
    if (!bySurface.has(r.surfaceId)) bySurface.set(r.surfaceId, new Map());
    const taskMap = bySurface.get(r.surfaceId);
    const prev = taskMap.get(r.allocTask);
    if (!prev || r.n > prev.n || (r.n === prev.n && r.composite > prev.composite)) {
      taskMap.set(r.allocTask, r);
    }
  }
  return bySurface;
}

/**
 * Compute concrete rating changes against an existing loaded allocation config.
 * Only non-provisional rows whose tier differs from the existing rating are returned.
 */
export function computeRatingChanges(rows, currentConfig) {
  const bySurface = selectQualifyingUpdates(rows);
  const changes = [];
  for (const surface of currentConfig?.surfaces || []) {
    const updates = bySurface.get(surface.id);
    if (!updates) continue;
    for (const [allocTask, row] of updates.entries()) {
      const currentRating = surface.ratings?.[allocTask] || null;
      if (currentRating === row.rating) continue;
      changes.push({
        surfaceId: surface.id,
        agent: row.agent,
        allocTask,
        from: currentRating,
        to: row.rating,
        n: row.n,
        medianRubric: row.medianRubric,
        singleJudge: row.singleJudge,
      });
    }
  }
  return changes;
}

/**
 * Edit ONLY the specific rating values in place in existing allocation.toml text,
 * preserving all comments, blank lines, ordering, and inline-table formatting byte-for-byte.
 */
export function applyRatingsInPlace(currentToml, updatesBySurface) {
  if (!updatesBySurface || updatesBySurface.size === 0) return currentToml;
  const eol = currentToml.includes('\r\n') ? '\r\n' : '\n';
  const lines = currentToml.split(/\r?\n/);

  let inSurface = false;
  let inRatingsSubtable = false;
  let currentSurfaceId = null;
  let changed = false;

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    const trimmed = line.trim();

    if (/^\[\[surface\]\]\s*(?:#.*)?$/.test(trimmed)) {
      inSurface = true;
      inRatingsSubtable = false;
      currentSurfaceId = null;
      continue;
    }
    if (/^\[surface\.ratings\]\s*(?:#.*)?$/.test(trimmed) && inSurface) {
      inRatingsSubtable = true;
      continue;
    }
    if (/^\[/.test(trimmed)) {
      inSurface = false;
      inRatingsSubtable = false;
      currentSurfaceId = null;
      continue;
    }

    if (!inSurface) continue;

    if (!inRatingsSubtable) {
      const idMatch = /^\s*id\s*=\s*"([^"]+)"/.exec(line);
      if (idMatch) {
        currentSurfaceId = idMatch[1];
        continue;
      }

      if (currentSurfaceId && updatesBySurface.has(currentSurfaceId)) {
        const inlineMatch = /^(\s*ratings\s*=\s*\{)(.*)(\}\s*(?:#.*)?)$/.exec(line);
        if (inlineMatch) {
          const [, prefix, body, suffix] = inlineMatch;
          let nextBody = body;
          const surfaceUpdates = updatesBySurface.get(currentSurfaceId);
          for (const [taskKey, rowOrTier] of surfaceUpdates.entries()) {
            const newTier = typeof rowOrTier === 'string' ? rowOrTier : rowOrTier.rating;
            const keyEsc = escapeRegExp(taskKey);
            const entryRx = new RegExp(`(^|,\\s*)((?:"${keyEsc}"|${keyEsc})\\s*=\\s*)"([^"]*)"`);
            const m = entryRx.exec(nextBody);
            if (m) {
              if (m[3] !== newTier) {
                nextBody = nextBody.replace(entryRx, `$1$2"${newTier}"`);
                changed = true;
              }
            } else {
              const trimmedBody = nextBody.trim();
              if (!trimmedBody) {
                nextBody = ` ${taskKey} = "${newTier}" `;
              } else {
                const trailingSpace = /\s+$/.exec(nextBody)?.[0] || '';
                const withoutTrailing = nextBody.slice(0, nextBody.length - trailingSpace.length);
                nextBody = `${withoutTrailing}, ${taskKey} = "${newTier}"${trailingSpace}`;
              }
              changed = true;
            }
          }
          lines[i] = `${prefix}${nextBody}${suffix}`;
        }
      }
    } else if (currentSurfaceId && updatesBySurface.has(currentSurfaceId)) {
      const kvMatch = /^(\s*(?:"([^"]+)"|([A-Za-z0-9_-]+))\s*=\s*)"([^"]*)"(.*)$/.exec(line);
      if (kvMatch) {
        const [, prefix, quotedKey, bareKey, oldVal, suffix] = kvMatch;
        const key = quotedKey || bareKey;
        const surfaceUpdates = updatesBySurface.get(currentSurfaceId);
        if (surfaceUpdates.has(key)) {
          const rowOrTier = surfaceUpdates.get(key);
          const newTier = typeof rowOrTier === 'string' ? rowOrTier : rowOrTier.rating;
          if (oldVal !== newTier) {
            lines[i] = `${prefix}"${newTier}"${suffix}`;
            changed = true;
          }
        }
      }
    }
  }

  return changed ? lines.join(eol) : currentToml;
}

export function buildProposedAllocationToml(rows, currentConfig, currentToml = null) {
  const bySurface = selectQualifyingUpdates(rows);
  if (typeof currentToml === 'string') {
    return applyRatingsInPlace(currentToml, bySurface);
  }
  const next = structuredClone(currentConfig);
  for (const surface of next.surfaces || []) {
    const updates = bySurface.get(surface.id);
    if (!updates) continue;
    surface.ratings = { ...(surface.ratings || {}) };
    for (const [task, row] of updates.entries()) {
      surface.ratings[task] = row.rating;
    }
  }
  next.routes = next.explicitRoutes ?? {};
  return serializeAllocationToml(next);
}

/**
 * Produce a standard unified diff with `context` lines of surrounding context.
 * Returns an empty string when `beforeText === afterText`.
 */
export function unifiedDiff(beforeText, afterText, {
  context = 2,
  beforeLabel = 'allocation.toml (current)',
  afterLabel = 'allocation.toml (proposed)',
} = {}) {
  const beforeStr = String(beforeText ?? '');
  const afterStr = String(afterText ?? '');
  if (beforeStr === afterStr) return '';

  const splitLines = (s) => {
    if (!s) return [];
    const arr = s.split(/\r?\n/);
    if (arr.length && arr[arr.length - 1] === '') arr.pop();
    return arr;
  };
  const a = splitLines(beforeStr);
  const b = splitLines(afterStr);
  const m = a.length;
  const n = b.length;

  // LCS table for exact minimal line edits
  const dp = Array.from({ length: m + 1 }, () => new Int32Array(n + 1));
  for (let i = m - 1; i >= 0; i -= 1) {
    for (let j = n - 1; j >= 0; j -= 1) {
      if (a[i] === b[j]) dp[i][j] = dp[i + 1][j + 1] + 1;
      else dp[i][j] = dp[i + 1][j] >= dp[i][j + 1] ? dp[i + 1][j] : dp[i][j + 1];
    }
  }

  const ops = [];
  let i = 0;
  let j = 0;
  while (i < m && j < n) {
    if (a[i] === b[j]) {
      ops.push({ type: 'equal', line: a[i], oldLine: i + 1, newLine: j + 1 });
      i += 1;
      j += 1;
    } else if (dp[i + 1][j] >= dp[i][j + 1]) {
      ops.push({ type: 'delete', line: a[i], oldLine: i + 1, newLine: null });
      i += 1;
    } else {
      ops.push({ type: 'insert', line: b[j], oldLine: null, newLine: j + 1 });
      j += 1;
    }
  }
  while (i < m) {
    ops.push({ type: 'delete', line: a[i], oldLine: i + 1, newLine: null });
    i += 1;
  }
  while (j < n) {
    ops.push({ type: 'insert', line: b[j], oldLine: null, newLine: j + 1 });
    j += 1;
  }

  const changedIndices = [];
  for (let idx = 0; idx < ops.length; idx += 1) {
    if (ops[idx].type !== 'equal') changedIndices.push(idx);
  }
  if (!changedIndices.length) return '';

  // Group into hunks with `context` lines around each change
  const hunks = [];
  let start = Math.max(0, changedIndices[0] - context);
  let end = Math.min(ops.length - 1, changedIndices[0] + context);
  for (let k = 1; k < changedIndices.length; k += 1) {
    const nextStart = Math.max(0, changedIndices[k] - context);
    const nextEnd = Math.min(ops.length - 1, changedIndices[k] + context);
    if (nextStart <= end + 1) {
      end = Math.max(end, nextEnd);
    } else {
      hunks.push([start, end]);
      start = nextStart;
      end = nextEnd;
    }
  }
  hunks.push([start, end]);

  const out = [`--- ${beforeLabel}`, `+++ ${afterLabel}`];
  for (const [hStart, hEnd] of hunks) {
    const slice = ops.slice(hStart, hEnd + 1);
    const oldLines = slice.filter((o) => o.type !== 'insert');
    const newLines = slice.filter((o) => o.type !== 'delete');
    const oldStart = oldLines.length ? oldLines[0].oldLine : 0;
    const newStart = newLines.length ? newLines[0].newLine : 0;
    out.push(`@@ -${oldStart},${oldLines.length} +${newStart},${newLines.length} @@`);
    for (const op of slice) {
      if (op.type === 'equal') out.push(` ${op.line}`);
      else if (op.type === 'delete') out.push(`-${op.line}`);
      else out.push(`+${op.line}`);
    }
  }
  return out.join('\n') + '\n';
}

export const simpleLineDiff = unifiedDiff;

export async function generateBenchmarkReport(runDir, {
  allocationFile,
  apply = false,
  confirmApply,
  print = (line) => console.log(line),
} = {}) {
  const resultsPath = path.join(runDir, 'results.jsonl');
  const records = fs.readFileSync(resultsPath, 'utf8')
    .split(/\r?\n/)
    .filter((l) => l.trim())
    .map((l) => JSON.parse(l));
  const scoresPath = path.join(runDir, 'scores.json');
  const scores = fs.existsSync(scoresPath) ? JSON.parse(fs.readFileSync(scoresPath, 'utf8')) : {};

  const rows = aggregateBenchmarkResults(records, scores);

  const targetAllocFile = allocationFile || resolveAllocationPath();
  let currentToml = null;
  let loadedConfig = null;
  let proposedToml = null;
  let diffText = '';
  let changes = [];

  if (targetAllocFile && fs.existsSync(targetAllocFile)) {
    currentToml = fs.readFileSync(targetAllocFile, 'utf8');
    loadedConfig = loadAllocation({ file: targetAllocFile });
    changes = computeRatingChanges(rows, loadedConfig);
    proposedToml = buildProposedAllocationToml(rows, loadedConfig, currentToml);
    diffText = unifiedDiff(currentToml, proposedToml, { context: 2 });
    fs.writeFileSync(path.join(runDir, 'allocation-ratings.diff'), diffText, 'utf8');
  }

  const summaryLines = [];
  if (changes.length > 0) {
    for (const ch of changes) {
      const rubricPart = ch.medianRubric !== null ? `, rubric ${ch.medianRubric}` : '';
      const singleJudgePart = ch.singleJudge ? ', 1 judge' : '';
      summaryLines.push(`- ${ch.surfaceId} ${ch.allocTask}: ${ch.from || '(unset)'} -> ${ch.to} (n=${ch.n}${rubricPart}${singleJudgePart})`);
    }
  } else if (rows.length === 0 || rows.every((r) => r.provisional)) {
    summaryLines.push('- No changes: all cells provisional (n < 3).');
  } else if (loadedConfig) {
    summaryLines.push('- No changes: all non-provisional cells match current allocation.toml.');
  } else {
    const nonProv = rows.filter((r) => !r.provisional);
    for (const r of nonProv) {
      const rubricPart = r.medianRubric !== null ? `, rubric ${r.medianRubric}` : '';
      summaryLines.push(`- ${r.surfaceId} ${r.allocTask}: proposed ${r.rating} (n=${r.n}${rubricPart})`);
    }
  }

  const md = [
    '# Benchmark Ratings Proposal',
    '',
    '## Summary',
    '',
    ...summaryLines,
    '',
    'Rule: `composite = 0.7 * passRate + 0.3 * (rubric / 5)` (or `passRate` when no rubric applies). For graded tasks (`code-review`, `explain-code`, or any task with a fractional `acceptanceScore`), `passRate` uses the mean `acceptanceScore`; other tasks use binary `acceptancePassed`. `>= 0.85` = `TOP`, `>= 0.70` = `STRONG`, `>= 0.50` = `FAIR`, else `WEAK`. Cells with `n < 3` stay **provisional**, are never promoted to `TOP`, and are never included in `allocation-ratings.diff` or `--apply`.',
    '',
    '| Task type | Agent | n | Pass rate | Acceptance score | Median time | Median diff | Rubric | Proposed | Capability |',
    '|---|---|---:|---:|---:|---:|---:|---:|---|---|',
  ];

  const gapNotes = [];
  for (const r of rows) {
    const label = r.provisional ? `${r.rating} (provisional)` : r.rating;
    const capLabel = r.capabilityGaps?.length ? 'Not like-for-like' : 'Matched';
    if (r.capabilityGaps?.length) {
      gapNotes.push(`- **${r.type} / ${r.agent}:** ${r.capabilityGaps.join('; ')}`);
    }
    const rubricCell = r.medianRubric !== null
      ? `${r.medianRubric}${r.singleJudge ? ' (1 judge)' : ''}`
      : '-';
    md.push(`| ${r.type} | ${r.agent} | ${r.n} | ${Math.round(r.passRate * 100)}% | ${r.acceptanceScore.toFixed(2)} | ${r.medianWallMs ?? '-'} ms | ${r.medianDiffLines ?? '-'} lines | ${rubricCell} | ${label} | ${capLabel} |`);
  }

  md.push('', '## Task Type to Rating Key Mapping', '');
  for (const [benchType, allocTask] of Object.entries(BENCH_TYPE_TO_ALLOC_TASK)) {
    md.push(`- \`${benchType}\` -> \`${allocTask}\``);
  }

  if (gapNotes.length) {
    md.push('', '## Capability Gaps (Not Like-for-Like)', '', ...gapNotes);
  }

  const excludedJudgeNotes = [];
  for (const [label, entry] of Object.entries(scores || {})) {
    if (!entry || !Array.isArray(entry.excludedJudges) || !entry.excludedJudges.length) continue;
    for (const ex of entry.excludedJudges) {
      excludedJudgeNotes.push(`- **${label}** (${entry.taskId || entry.type} / ${entry.agent}): excluded judge \`${ex.judge}\` (${ex.reason || 'failed/unparsable'})`);
    }
  }
  if (excludedJudgeNotes.length) {
    md.push('', '## Excluded Judges', '', ...excludedJudgeNotes);
  }

  const invalidRecords = records.filter((r) => r.invalid || r.invalidReason);
  if (invalidRecords.length) {
    md.push('', '## Invalid Runs (Excluded from Ratings)', '');
    for (const r of invalidRecords) {
      md.push(`- **${r.taskId} / ${r.agent}** (round ${r.round ?? 1}, ${r.wallMs ?? 0} ms): ${r.invalidReason || 'invalid: harness error'}`);
    }
  }

  const timedOutRecords = records.filter((r) => r.timedOut);
  if (timedOutRecords.length) {
    md.push('', '## Timed-Out Runs', '');
    for (const r of timedOutRecords) {
      md.push(`- **${r.taskId} / ${r.agent}** (round ${r.round ?? 1}, ${r.wallMs ?? 0} ms): timed out`);
    }
  }

  const proposalPath = path.join(runDir, 'ratings-proposal.md');
  fs.writeFileSync(proposalPath, md.join('\n') + '\n', 'utf8');

  let applied = false;
  let backupPath = null;
  if (apply) {
    if (!proposedToml || !targetAllocFile) {
      throw new Error('Cannot apply ratings: no existing allocation.toml was found.');
    }
    if (proposedToml === currentToml) {
      print('No qualifying rating changes to apply (existing allocation.toml left unchanged).');
      return { rows, changes, proposalPath, diffText, applied: false, backupPath: null };
    }
    let confirmed = false;
    if (typeof confirmApply === 'function') {
      confirmed = Boolean(await confirmApply(diffText));
    } else if (process.stdin.isTTY) {
      const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
      try {
        const answer = await rl.question('Apply proposed ratings to allocation.toml? (yes/no): ');
        confirmed = answer.trim().toLowerCase() === 'yes';
      } finally {
        rl.close();
      }
    }
    if (!confirmed) {
      throw new Error('Aborted: applying ratings requires explicit confirmation ("yes").');
    }
    const written = writeAllocationProfileAtomic(targetAllocFile, proposedToml);
    backupPath = written.backupPath;
    applied = true;
    print(`Applied ratings to ${targetAllocFile}. Backup saved at: ${backupPath}`);
  }

  return { rows, changes, proposalPath, diffText, applied, backupPath };
}

export function parseReportArgs(argv) {
  let runDir = null;
  let apply = false;
  let allocationFile;

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--apply') {
      apply = true;
    } else if (arg === '--allocation' && argv[i + 1]) {
      allocationFile = path.resolve(argv[i + 1]);
      i += 1;
    } else if (!arg.startsWith('-') && !runDir) {
      runDir = path.resolve(arg);
    }
  }
  if (!runDir) {
    runDir = findLatestRunDir() || path.resolve('.');
  }
  return { runDir, apply, allocationFile };
}

if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) {
  const opts = parseReportArgs(process.argv.slice(2));
  generateBenchmarkReport(opts.runDir, { apply: opts.apply, allocationFile: opts.allocationFile }).catch((err) => {
    console.error(err instanceof Error ? err.message : String(err));
    process.exitCode = 1;
  });
}
