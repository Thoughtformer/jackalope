import fs from 'node:fs/promises';
import path from 'node:path';
import {
  assertInsideProject,
  failureReportPath,
  generateTaskId,
  writeEnvelope,
} from './envelope.mjs';

export const REQUIRED_FAILURE_SECTIONS = ['Tried', 'Error', 'Hypothesis', 'Suggest'];

export function ledgerFilePath(projectDir) {
  return path.join(projectDir, '.agent', 'ledger.jsonl');
}

export function parseLedgerJsonl(content) {
  const rows = [];
  const lines = String(content ?? '').replace(/\r\n/g, '\n').split('\n');
  for (const raw of lines) {
    const trimmed = raw.trim();
    if (!trimmed) continue;
    rows.push(JSON.parse(trimmed));
  }
  return rows;
}

export async function readLedger(projectDir) {
  const filePath = ledgerFilePath(projectDir);
  try {
    const raw = await fs.readFile(filePath, 'utf8');
    return parseLedgerJsonl(raw);
  } catch (error) {
    if (error?.code === 'ENOENT') return [];
    throw error;
  }
}

export async function appendLedgerRow(projectDir, row) {
  const filePath = ledgerFilePath(projectDir);
  await fs.mkdir(path.dirname(filePath), { recursive: true });
  await fs.appendFile(filePath, `${JSON.stringify(row)}\n`, 'utf8');
  return filePath;
}

function escapeRegExp(str) {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export function validateFailureReport(markdownText) {
  const normalized = String(markdownText ?? '').replace(/\r\n/g, '\n');
  const lines = normalized.split('\n');
  const missing = [];

  for (const section of REQUIRED_FAILURE_SECTIONS) {
    const headingRe = new RegExp(`^#{1,6}\\s+${escapeRegExp(section)}\\b.*$`, 'i');
    const labelRe = new RegExp(`^(?:[-*]\\s+)?(?:\\*\\*)?${escapeRegExp(section)}(?:\\*\\*)?\\s*:\\s*(.*)$`, 'i');

    let found = false;
    for (let i = 0; i < lines.length; i += 1) {
      const line = lines[i].trim();
      const labelMatch = labelRe.exec(line);
      if (labelMatch) {
        if (labelMatch[1].trim().length > 0) {
          found = true;
          break;
        }
        for (let j = i + 1; j < lines.length; j += 1) {
          const next = lines[j].trim();
          if (!next) continue;
          if (/^#{1,6}\s+/.test(next) || /^(?:[-*]\s+)?(?:\*\*)?(?:Tried|Error|Hypothesis|Suggest)(?:\*\*)?\s*:/i.test(next)) {
            break;
          }
          found = true;
          break;
        }
        if (found) break;
      } else if (headingRe.test(line)) {
        for (let j = i + 1; j < lines.length; j += 1) {
          const next = lines[j].trim();
          if (!next) continue;
          if (/^#{1,6}\s+/.test(next)) break;
          found = true;
          break;
        }
        if (found) break;
      }
    }

    if (!found) missing.push(section);
  }

  return { valid: missing.length === 0, missing };
}

export async function readFailureReport(projectDir, taskId) {
  const filePath = failureReportPath(projectDir, String(taskId));
  await assertInsideProject(projectDir, filePath);
  try {
    const content = await fs.readFile(filePath, 'utf8');
    const validation = validateFailureReport(content);
    return {
      exists: true,
      valid: validation.valid,
      missing: validation.missing,
      path: filePath,
      content,
    };
  } catch (error) {
    if (error?.code === 'ENOENT') {
      return {
        exists: false,
        valid: false,
        missing: [...REQUIRED_FAILURE_SECTIONS],
        path: filePath,
        content: null,
      };
    }
    throw error;
  }
}

export async function requireFailureReport(projectDir, taskId) {
  const report = await readFailureReport(projectDir, taskId);
  if (!report.exists) {
    throw new Error(`Missing failure report: ${report.path} (cold retry is forbidden)`);
  }
  if (!report.valid) {
    throw new Error(
      `Incomplete failure report ${report.path}: missing section(s) ${report.missing.join(', ')}`,
    );
  }
  return report;
}

export function median(values) {
  const nums = values.filter((v) => typeof v === 'number' && Number.isFinite(v)).sort((a, b) => a - b);
  if (nums.length === 0) return null;
  const mid = Math.floor(nums.length / 2);
  if (nums.length % 2 === 1) return nums[mid];
  return (nums[mid - 1] + nums[mid]) / 2;
}

export function computeECS(rows, {
  type,
  engine = null,
  tier,
  ledgerWindow = 20,
  minLedgerRows = 5,
} = {}) {
  const filtered = (Array.isArray(rows) ? rows : []).filter((row) => {
    if (!row || row.type !== type || row.tier !== tier) return false;
    if (engine && row.engine !== engine) return false;
    return true;
  });

  const windowed = ledgerWindow > 0 ? filtered.slice(-ledgerWindow) : filtered;
  const count = windowed.length;
  let passes = 0;
  let fails = 0;
  let halted = 0;
  let totalCost = 0;
  const costs = [];

  for (const row of windowed) {
    if (row.result === 'pass') passes += 1;
    else if (row.result === 'halted') halted += 1;
    else fails += 1;

    if (typeof row.cost_units === 'number' && Number.isFinite(row.cost_units)) {
      costs.push(row.cost_units);
      totalCost += row.cost_units;
    }
  }

  const successRate = count > 0 ? passes / count : 0;
  const medianCost = median(costs);
  const sufficient = count >= minLedgerRows;
  const ecs = sufficient && medianCost !== null
    ? Number((medianCost / Math.max(successRate, 0.2)).toFixed(2))
    : null;

  return {
    type,
    engine: engine || (windowed[0]?.engine ?? null),
    tier,
    count,
    passes,
    fails,
    halted,
    total_cost_units: Number(totalCost.toFixed(2)),
    median_cost_units: medianCost !== null ? Number(medianCost.toFixed(2)) : null,
    success_rate: Number(successRate.toFixed(4)),
    ecs,
    sufficient,
  };
}

export function summarizeLedger(rows, routingConfig = null) {
  const list = Array.isArray(rows) ? rows : [];
  const ledgerWindow = routingConfig?.defaults?.ledger_window ?? 20;
  const minLedgerRows = routingConfig?.defaults?.min_ledger_rows ?? 5;

  const keys = new Map();
  let totalCost = 0;
  let totalPasses = 0;

  for (const row of list) {
    if (!row || !row.type || !row.tier) continue;
    const engine = row.engine || 'unknown';
    const key = `${row.type}\0${engine}\0${row.tier}`;
    if (!keys.has(key)) {
      keys.set(key, { type: row.type, engine, tier: row.tier });
    }
    if (typeof row.cost_units === 'number' && Number.isFinite(row.cost_units)) {
      totalCost += row.cost_units;
    }
    if (row.result === 'pass') totalPasses += 1;
  }

  const groups = [...keys.values()]
    .sort((a, b) => (
      a.type.localeCompare(b.type)
      || a.engine.localeCompare(b.engine)
      || a.tier.localeCompare(b.tier)
    ))
    .map(({ type, engine, tier }) => computeECS(list, {
      type,
      engine,
      tier,
      ledgerWindow,
      minLedgerRows,
    }));

  return {
    ledger_window: ledgerWindow,
    min_ledger_rows: minLedgerRows,
    total_rows: list.length,
    total_cost_units: Number(totalCost.toFixed(2)),
    overall_success_rate: list.length > 0 ? Number((totalPasses / list.length).toFixed(4)) : 0,
    groups,
  };
}

export function formatLedgerSummary(summary) {
  const lines = [
    `Ledger summary (${summary.total_rows} row(s), window=${summary.ledger_window}, min_rows=${summary.min_ledger_rows})`,
  ];
  if (summary.groups.length === 0) {
    lines.push('No ledger entries found.');
    return lines.join('\n');
  }
  lines.push('Type     | Engine:Tier          | Rows | Pass%  | Total Cost | Med Cost | ECS');
  lines.push('---------+----------------------+------+--------+------------+----------+-------');
  for (const g of summary.groups) {
    const typeCol = String(g.type).padEnd(8);
    const tierCol = `${g.engine}:${g.tier}`.padEnd(20);
    const rowsCol = String(g.count).padStart(4);
    const rateCol = `${(g.success_rate * 100).toFixed(0)}%`.padStart(6);
    const costCol = g.total_cost_units.toFixed(2).padStart(10);
    const medCol = (g.median_cost_units !== null ? g.median_cost_units.toFixed(2) : '-').padStart(8);
    const ecsCol = (g.ecs !== null ? g.ecs.toFixed(2) : 'n/a').padStart(6);
    lines.push(`${typeCol} | ${tierCol} | ${rowsCol} | ${rateCol} | ${costCol} | ${medCol} | ${ecsCol}`);
  }
  lines.push(
    `Totals: cost_units=${summary.total_cost_units.toFixed(2)}, overall_success=${(summary.overall_success_rate * 100).toFixed(0)}%`,
  );
  return lines.join('\n');
}

export function getNextTier(routingConfig, engine, tierName) {
  const tiers = routingConfig?.engines?.[engine]?.tiers;
  if (!Array.isArray(tiers)) return null;
  const idx = tiers.findIndex((item) => item.name === tierName);
  if (idx === -1 || idx + 1 >= tiers.length) return null;
  const next = tiers[idx + 1];
  return {
    engine,
    tier: next.name,
    model: next.model || null,
    effort: next.effort || null,
  };
}

function collectLineageIds(rows, taskId) {
  const ids = new Set();
  if (!taskId) return ids;
  ids.add(taskId);

  let changed = true;
  while (changed) {
    changed = false;
    for (const row of rows) {
      if (!row) continue;
      if (row.task_id && ids.has(row.task_id) && row.escalated_from && !ids.has(row.escalated_from)) {
        ids.add(row.escalated_from);
        changed = true;
      }
      if (row.escalated_from && ids.has(row.escalated_from) && row.task_id && !ids.has(row.task_id)) {
        ids.add(row.task_id);
        changed = true;
      }
    }
  }
  return ids;
}

export function computeSunkCost(rows, taskId) {
  const list = Array.isArray(rows) ? rows : [];
  const lineage = collectLineageIds(list, taskId);
  let total = 0;
  for (const row of list) {
    if (!row || !lineage.has(row.task_id)) continue;
    if (typeof row.cost_units === 'number' && Number.isFinite(row.cost_units)) {
      total += row.cost_units;
    }
  }
  return Number(total.toFixed(2));
}

export function countAttemptsAtTier(rows, taskId, engine, tier) {
  const list = Array.isArray(rows) ? rows : [];
  const lineage = collectLineageIds(list, taskId);
  let count = 0;
  for (const row of list) {
    if (!row || !lineage.has(row.task_id)) continue;
    if (row.engine === engine && row.tier === tier) count += 1;
  }
  return count;
}

export async function onFailure(task, {
  projectDir = process.cwd(),
  routingConfig,
  ledgerRows = null,
  attempt = null,
  currentRoute = null,
  attemptsAtTier = null,
  requestFailureReport = null,
  confirm = null,
  writeChild = true,
  childId = null,
} = {}) {
  if (!task || !task.id) {
    throw new Error('onFailure requires a task envelope with an id');
  }
  if (!routingConfig) {
    throw new Error('onFailure requires routingConfig');
  }

  const resolvedProjectDir = path.resolve(projectDir);
  const route = currentRoute || task.route;
  if (!route || !route.engine || !route.tier) {
    throw new Error('onFailure requires currentRoute or task.route with engine and tier');
  }

  const coldRetryAllowed = Boolean(routingConfig?.defaults?.cold_retry);
  let failureReport = await readFailureReport(resolvedProjectDir, task.id);
  if (!coldRetryAllowed && (!failureReport.exists || !failureReport.valid)) {
    if (typeof requestFailureReport === 'function') {
      await requestFailureReport({
        task,
        failurePath: failureReport.path,
        exists: failureReport.exists,
        missing: failureReport.missing,
      });
      failureReport = await readFailureReport(resolvedProjectDir, task.id);
    }
    if (!failureReport.exists || !failureReport.valid) {
      return {
        action: 'missing-failure-report',
        blocked: true,
        failurePath: failureReport.path,
        missing: failureReport.missing,
        reason: failureReport.exists
          ? `Incomplete failure report (${failureReport.missing.join(', ')}); cold retry is forbidden`
          : `Missing failure report at ${failureReport.path}; cold retry is forbidden`,
      };
    }
  }

  const rows = ledgerRows !== null ? ledgerRows : await readLedger(resolvedProjectDir);
  const ledgerWindow = routingConfig?.defaults?.ledger_window ?? 20;
  const minLedgerRows = routingConfig?.defaults?.min_ledger_rows ?? 5;
  const retryPerTier = routingConfig?.defaults?.retry_per_tier ?? 1;
  const autoEscalate = Boolean(routingConfig?.defaults?.auto_escalate);

  const nextTier = getNextTier(routingConfig, route.engine, route.tier);
  const ecsNowStats = computeECS(rows, {
    type: task.type,
    engine: route.engine,
    tier: route.tier,
    ledgerWindow,
    minLedgerRows,
  });
  const ecsNextStats = nextTier
    ? computeECS(rows, {
      type: task.type,
      engine: nextTier.engine,
      tier: nextTier.tier,
      ledgerWindow,
      minLedgerRows,
    })
    : null;

  const ecsNow = ecsNowStats.ecs;
  const ecsNext = ecsNextStats ? ecsNextStats.ecs : null;
  const sunkCost = computeSunkCost(rows, task.id);
  const observedTierAttempts = countAttemptsAtTier(rows, task.id, route.engine, route.tier);
  const tierAttempts = Number.isInteger(attemptsAtTier) && attemptsAtTier > 0
    ? attemptsAtTier
    : Math.max(1, observedTierAttempts);

  let candidate;
  let decision;
  if (ecsNow !== null && ecsNext !== null && ecsNext < ecsNow) {
    candidate = nextTier;
    decision = 'escalate-ecs';
  } else if (tierAttempts <= retryPerTier) {
    candidate = { engine: route.engine, tier: route.tier };
    decision = 'retry-static';
  } else {
    candidate = nextTier;
    decision = 'escalate-static';
  }

  if (!candidate) {
    return {
      action: 'halt',
      blocked: false,
      decision: 'halt-no-next-tier',
      candidate: null,
      ecsNow,
      ecsNext: null,
      sunkCost,
      failurePath: failureReport.path,
      reason: `No next tier after ${route.engine}:${route.tier}; halt and ask human`,
    };
  }

  const nextAttempt = (Number.isInteger(attempt) ? attempt : (route.attempt || 1)) + 1;
  const ecsNowLabel = ecsNow !== null ? ecsNow.toFixed(2) : 'n/a';
  const ecsNextLabel = ecsNext !== null ? ecsNext.toFixed(2) : 'n/a';
  const message = `Next candidate: ${candidate.engine}:${candidate.tier} (attempt ${nextAttempt}, ${decision}) | `
    + `ECS now=${ecsNowLabel}, ECS next=${ecsNextLabel} | sunk cost=${sunkCost.toFixed(2)}`;

  if (!autoEscalate && typeof confirm === 'function') {
    const approved = await confirm({
      candidate,
      decision,
      ecsNow,
      ecsNext,
      sunkCost,
      nextAttempt,
      message,
    });
    if (!approved) {
      return {
        action: 'declined',
        blocked: false,
        decision,
        candidate,
        ecsNow,
        ecsNext,
        sunkCost,
        message,
        failurePath: failureReport.path,
      };
    }
  }

  const nextId = childId || generateTaskId(`${task.goal || task.type || 'task'}-a${nextAttempt}`);
  const childEnvelope = {
    ...task,
    id: nextId,
    parent: task.id,
    route: {
      engine: candidate.engine,
      tier: candidate.tier,
      attempt: nextAttempt,
    },
  };

  let childPath = null;
  if (writeChild) {
    const written = await writeEnvelope(resolvedProjectDir, childEnvelope);
    childPath = written.path;
  }

  return {
    action: decision.startsWith('retry') ? 'retry' : 'escalate',
    blocked: false,
    decision,
    candidate,
    ecsNow,
    ecsNext,
    sunkCost,
    message,
    failurePath: failureReport.path,
    childEnvelope,
    childPath,
  };
}

export function globToRegExp(glob) {
  const normalized = String(glob ?? '').replace(/\\/g, '/');
  let regex = '^';
  for (let i = 0; i < normalized.length; i += 1) {
    const ch = normalized[i];
    if (ch === '*' && normalized[i + 1] === '*') {
      if (normalized[i + 2] === '/') {
        regex += '(?:.*/)?';
        i += 2;
      } else {
        regex += '.*';
        i += 1;
      }
    } else if (ch === '*') {
      regex += '[^/]*';
    } else if (ch === '?') {
      regex += '[^/]';
    } else {
      regex += escapeRegExp(ch);
    }
  }
  regex += '$';
  return new RegExp(regex, 'i');
}

export function matchesReviewRequired(changedFiles, routingConfig) {
  const globs = routingConfig?.review_required?.path_globs;
  if (!Array.isArray(globs) || globs.length === 0) return [];
  const regexes = globs.map((g) => globToRegExp(g));
  const matched = [];
  for (const file of Array.isArray(changedFiles) ? changedFiles : []) {
    const normalized = String(file ?? '').replace(/\\/g, '/').replace(/^\.\//, '');
    if (regexes.some((re) => re.test(normalized))) {
      matched.push(file);
    }
  }
  return matched;
}

export async function checkReviewRequired(changedFiles, routingConfig, { ask = null } = {}) {
  const matchedFiles = matchesReviewRequired(changedFiles, routingConfig);
  if (matchedFiles.length === 0) {
    return { required: false, matchedFiles: [], prompt: null, createPacket: false };
  }
  const prompt = 'create review packet?';
  const createPacket = typeof ask === 'function' ? Boolean(await ask(prompt, matchedFiles)) : false;
  return {
    required: true,
    matchedFiles,
    prompt,
    createPacket,
  };
}
