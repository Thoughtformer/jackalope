// Learns which agent does which kind of task best, from the jobs this project has already run.
// Pure functions only: the router passes in the job list and gets plain numbers back.
import { median } from './mux/ledger.mjs';

export const LEARN_WINDOW = 30;      // most recent outcomes kept per task and agent
export const LEARN_MIN_SAMPLES = 5;  // below this, an agent has no track record yet
export const LEARN_MARGIN = 0.8;     // a challenger must cost 20% less to displace the current first choice
const MIN_MINUTES = 0.1;

/** 'pass', 'fail', or null when the job says nothing about how well the agent did. */
export function jobOutcome(job) {
  if (job?.status === 'failed') return 'fail';
  if (job?.verification?.passed === false) return 'fail';
  if (job?.status === 'verified' || (job?.status === 'completed' && job.verification?.passed !== false)) return 'pass';
  return null;
}

function attemptMinutes(job) {
  const attempt = job.attempts?.at(-1);
  const start = Date.parse(attempt?.startedAt ?? '');
  const end = Date.parse(attempt?.endedAt ?? '');
  return Number.isFinite(start) && Number.isFinite(end) && end >= start ? Math.max((end - start) / 60_000, MIN_MINUTES) : null;
}

/** Map of "task|provider" to { n, passes, successRate, medianMinutes, ecs } over recent outcomes. */
export function learnStats(jobs, { window = LEARN_WINDOW, minSamples = LEARN_MIN_SAMPLES } = {}) {
  const groups = new Map();
  for (const job of Array.isArray(jobs) ? jobs : []) {
    const outcome = jobOutcome(job);
    const provider = job?.attempts?.at(-1)?.providerId;
    if (!outcome || !provider || job.type === 'chat') continue;
    const key = `${job.task}|${provider}`;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push({ pass: outcome === 'pass', minutes: attemptMinutes(job) });
  }
  const stats = new Map();
  for (const [key, rows] of groups) {
    const recent = rows.slice(-window);
    const passes = recent.filter((row) => row.pass).length;
    const successRate = passes / recent.length;
    const medianMinutes = median(recent.map((row) => row.minutes));
    stats.set(key, {
      n: recent.length, passes, successRate, medianMinutes,
      // Expected cost to success: what a typical run costs, divided by how often it works.
      ecs: recent.length >= minSamples && medianMinutes !== null ? medianMinutes / Math.max(successRate, 0.2) : null,
    });
  }
  return stats;
}

/**
 * Of agents that are otherwise equal, the one with the clearly lowest expected cost to success.
 * Returns { id, note } or null to keep the existing order. Agents without enough history never
 * lose their place, and a challenger must beat the current first choice by LEARN_MARGIN.
 */
export function learnedPick(group, task, stats, { margin = LEARN_MARGIN } = {}) {
  if (!stats || group.length < 2) return null;
  const known = group.map((entry) => ({ id: entry.id, stat: stats.get(`${task}|${entry.id}`) }))
    .filter((entry) => entry.stat?.ecs != null);
  const first = known.find((entry) => entry.id === group[0].id);
  if (!first) return null;
  const best = known.reduce((a, b) => (b.stat.ecs < a.stat.ecs ? b : a));
  if (best.id === first.id || best.stat.ecs >= first.stat.ecs * margin) return null;
  const percent = (stat) => `${Math.round(stat.successRate * 100)}%`;
  const minutes = (stat) => `${stat.medianMinutes < 10 ? stat.medianMinutes.toFixed(1) : Math.round(stat.medianMinutes)} min`;
  return {
    id: best.id,
    note: `${best.id} has done ${task} work better here (${percent(best.stat)} succeeded, about ${minutes(best.stat)}, over ${best.stat.n} jobs) than ${first.id} (${percent(first.stat)}, about ${minutes(first.stat)}, over ${first.stat.n})`,
  };
}
