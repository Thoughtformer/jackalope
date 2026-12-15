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

const BENCH_TYPE_TO_ALLOC_TASK = Object.freeze({
  'bug-fix': 'implementation',
  'feature-with-tests': 'implementation',
  refactor: 'implementation',
  'debug-failing-test': 'implementation',
  'write-tests': 'testing',
  'explain-code': 'analysis',
  docs: 'research',
  'code-review': 'review',
});

function median(values) {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

/**
 * Compute rating tier from acceptance pass rate (0..1), optional rubric score (1..5), and sample size n.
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
  for (const entry of Object.values(scores || {})) {
    if (!entry || !entry.agent || !entry.type) continue;
    const k = `${entry.type}|${entry.agent}`;
    if (!scoresByKey.has(k)) scoresByKey.set(k, []);
    scoresByKey.get(k).push(Number(entry.score));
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
    const passRate = n > 0 ? passCount / n : 0;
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
      passRate: Number(passRate.toFixed(3)),
      medianWallMs: medianWallMs !== null ? Math.round(medianWallMs) : null,
      medianDiffLines: medianDiffLines !== null ? Math.round(medianDiffLines) : null,
      medianRubric: medianRubric !== null ? Number(medianRubric.toFixed(2)) : null,
      rating: rating.tier,
      provisional: rating.provisional,
      composite: rating.composite,
      capabilityGaps,
    });
  }
  rows.sort((a, b) => a.type.localeCompare(b.type) || b.composite - a.composite || (a.medianWallMs ?? 0) - (b.medianWallMs ?? 0));
  return rows;
}

export function buildProposedAllocationToml(rows, currentConfig) {
  const next = structuredClone(currentConfig);
  const bySurface = new Map();
  for (const r of rows) {
    if (!bySurface.has(r.surfaceId)) bySurface.set(r.surfaceId, new Map());
    const taskMap = bySurface.get(r.surfaceId);
    const prev = taskMap.get(r.allocTask);
    if (!prev || r.n > prev.n || (r.n === prev.n && r.composite > prev.composite)) {
      taskMap.set(r.allocTask, r);
    }
  }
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

export function simpleLineDiff(beforeText, afterText) {
  const a = String(beforeText || '').split(/\r?\n/);
  const b = String(afterText || '').split(/\r?\n/);
  const out = ['--- allocation.toml (current)', '+++ allocation.toml (proposed)'];
  const max = Math.max(a.length, b.length);
  for (let i = 0; i < max; i += 1) {
    if (a[i] !== b[i]) {
      if (a[i] !== undefined) out.push(`- ${a[i]}`);
      if (b[i] !== undefined) out.push(`+ ${b[i]}`);
    }
  }
  return out.join('\n') + '\n';
}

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
  const md = [
    '# Benchmark Ratings Proposal',
    '',
    'Rule: `composite = 0.7 * passRate + 0.3 * (rubric / 5)` (or `passRate` when no rubric applies). `>= 0.85` = `TOP`, `>= 0.70` = `STRONG`, `>= 0.50` = `FAIR`, else `WEAK`. Cells with `n < 3` stay **provisional** and are never promoted to `TOP`.',
    '',
    '| Task type | Agent | n | Pass rate | Median time | Median diff | Rubric | Proposed | Capability |',
    '|---|---|---:|---:|---:|---:|---:|---|---|',
  ];
  const gapNotes = [];
  for (const r of rows) {
    const label = r.provisional ? `${r.rating} (provisional)` : r.rating;
    const capLabel = r.capabilityGaps?.length ? 'Not like-for-like' : 'Matched';
    if (r.capabilityGaps?.length) {
      gapNotes.push(`- **${r.type} / ${r.agent}:** ${r.capabilityGaps.join('; ')}`);
    }
    md.push(`| ${r.type} | ${r.agent} | ${r.n} | ${Math.round(r.passRate * 100)}% | ${r.medianWallMs ?? '-'} ms | ${r.medianDiffLines ?? '-'} lines | ${r.medianRubric ?? '-'} | ${label} | ${capLabel} |`);
  }
  if (gapNotes.length) {
    md.push('', '## Capability Gaps (Not Like-for-Like)', '', ...gapNotes);
  }
  const invalidRecords = records.filter((r) => r.invalid || r.invalidReason);
  if (invalidRecords.length) {
    md.push('', '## Invalid Runs (Excluded from Ratings)', '');
    for (const r of invalidRecords) {
      md.push(`- **${r.taskId} / ${r.agent}** (round ${r.round ?? 1}, ${r.wallMs ?? 0} ms): ${r.invalidReason || 'invalid: harness error'}`);
    }
  }
  const proposalPath = path.join(runDir, 'ratings-proposal.md');
  fs.writeFileSync(proposalPath, md.join('\n') + '\n', 'utf8');

  const targetAllocFile = allocationFile || resolveAllocationPath();
  let diffText = '';
  let proposedToml = null;
  if (targetAllocFile && fs.existsSync(targetAllocFile)) {
    const currentToml = fs.readFileSync(targetAllocFile, 'utf8');
    const loaded = loadAllocation({ file: targetAllocFile });
    proposedToml = buildProposedAllocationToml(rows, loaded);
    diffText = simpleLineDiff(currentToml, proposedToml);
    fs.writeFileSync(path.join(runDir, 'allocation-ratings.diff'), diffText, 'utf8');
  }

  let applied = false;
  let backupPath = null;
  if (apply) {
    if (!proposedToml || !targetAllocFile) {
      throw new Error('Cannot apply ratings: no existing allocation.toml was found.');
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

  return { rows, proposalPath, diffText, applied, backupPath };
}

if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) {
  const args = process.argv.slice(2);
  const runDir = path.resolve(args[0] || '.');
  const apply = args.includes('--apply');
  const allocIdx = args.indexOf('--allocation');
  const allocationFile = allocIdx >= 0 ? path.resolve(args[allocIdx + 1]) : undefined;
  generateBenchmarkReport(runDir, { apply, allocationFile }).catch((err) => {
    console.error(err instanceof Error ? err.message : String(err));
    process.exitCode = 1;
  });
}
