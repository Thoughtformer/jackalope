// Says when the orchestrating model should change, whichever model is running now.
// It looks only at what Jackalope already knows (job history, the queue, plan usage) and returns
// a recommendation with the reasons, so the person can switch with confidence or ignore it.
export const TIERS = ['fast', 'balanced', 'deep'];
const DEEP_TASKS = new Set(['architecture', 'analysis', 'defensive', 'design', 'review', 'strategy']);
const LIGHT_TASKS = new Set(['scaffold', 'testing', 'conversation', 'writing', 'launch']);
const DEEP_DELEGATION_ROLES = new Set(['planner', 'reviewer', 'orchestrator']);
const DEEP_DELEGATION_KINDS = new Set(['plan', 'planning', 'review', 'architecture', 'design']);
const EXPLORE_DELEGATION_ROLES = new Set(['explorer']);
const EXPLORE_DELEGATION_KINDS = new Set(['explore', 'exploring', 'research', 'read']);
const OPEN = new Set(['queued', 'running', 'awaiting-approval', 'awaiting-input', 'awaiting-signoff', 'awaiting-handoff']);
const RECENT_JOBS = 12;
const LOW_HEADROOM = 20;
const DELEGATION_LOW_HEADROOM = 40;

/** Maps a model name to a capability tier. Unknown names return null rather than a guess. */
export function modelTier(name) {
  const text = String(name ?? '').toLowerCase();
  if (/opus|fable|astra|neon|\bpro\b|ultra/.test(text)) return 'deep';
  if (/haiku|hydrogen|flash|mini|lite/.test(text)) return 'fast';
  if (/sonnet|\bsol\b|carbon/.test(text)) return 'balanced';
  return null;
}

/**
 * Estimate percent quota burned per busy hour from remaining headroom and recent jobs.
 * Returns 0 when headroom is unknown/full or no recent jobs are recorded.
 */
export function estimateBurnRatePctPerHour({ headroomPct = 100, jobs = [], providerId = null, now = Date.now() } = {}) {
  if (!Number.isFinite(headroomPct) || headroomPct >= 100) return 0;
  const usedPct = Math.max(0, Math.min(100, 100 - headroomPct));
  const relevant = jobs.filter((job) => (!providerId || job.providerId === providerId) && job.type !== 'chat' && job.type !== 'baseline');
  let busyMs = 0;
  for (const job of relevant) {
    const start = Date.parse(job.startedAt ?? job.createdAt ?? '');
    const end = Date.parse(job.finishedAt ?? job.updatedAt ?? '') || now;
    if (Number.isFinite(start) && end > start) busyMs += Math.min(end - start, 4 * 60 * 60 * 1000);
  }
  if (busyMs <= 0) return 0;
  const busyHours = Math.max(0.25, busyMs / (60 * 60 * 1000));
  return Math.round((usedPct / busyHours) * 10) / 10;
}

function estimatedSavingForSwitch(fromTier, toTier) {
  const fromIdx = TIERS.indexOf(fromTier);
  const toIdx = TIERS.indexOf(toTier);
  if (fromIdx < 0 || toIdx < 0 || toIdx >= fromIdx) return null;
  if (fromTier === 'deep' && toTier === 'fast') return '~70-85% lower usage burn';
  return '~50-70% lower usage burn';
}

/**
 * Usage-aware model delegation advice for a role/task.
 * Never switches automatically; returns { tier, switch, reason, estimatedSaving, requiresApproval }.
 */
export function delegationAdvice({
  role = '',
  taskKind = '',
  agent = '',
  currentTier = null,
  headroomPct = 100,
  burnPctPerHour = 0,
  otherBurnPctPerHour = 0,
  failures = 0,
} = {}) {
  const normRole = String(role ?? '').trim().toLowerCase();
  const normKind = String(taskKind ?? '').trim().toLowerCase();
  const normalizedCurrent = TIERS.includes(currentTier) ? currentTier : modelTier(currentTier);
  const failureCount = Number.isFinite(failures) ? failures : 0;
  const deepAllowed = failureCount >= 2 || DEEP_DELEGATION_ROLES.has(normRole) || DEEP_DELEGATION_KINDS.has(normKind);
  const isExplore = EXPLORE_DELEGATION_ROLES.has(normRole) || EXPLORE_DELEGATION_KINDS.has(normKind);

  let tier = 'balanced';
  const reasons = [];
  if (failureCount >= 2) {
    tier = 'deep';
    reasons.push(`${failureCount} prior failures allow a deep-tier model`);
  } else if (deepAllowed) {
    tier = 'deep';
    reasons.push(`${normRole || normKind} justifies a deep-tier model`);
  } else if (isExplore) {
    tier = 'fast';
    reasons.push('exploring defaults to a fast-tier model');
  } else {
    tier = 'balanced';
    reasons.push('building defaults to a balanced (Sol-class) tier');
  }

  const lowHeadroom = Number.isFinite(headroomPct) && headroomPct < DELEGATION_LOW_HEADROOM;
  const highBurn = Number.isFinite(burnPctPerHour) && Number.isFinite(otherBurnPctPerHour)
    && otherBurnPctPerHour > 0 && burnPctPerHour > otherBurnPctPerHour * 2;

  if ((lowHeadroom || highBurn) && failureCount < 2) {
    if (tier === 'deep') {
      tier = 'balanced';
    } else if (tier === 'balanced' && normalizedCurrent !== 'deep') {
      tier = 'fast';
    }
    if (lowHeadroom) reasons.push(`headroom is low (${Math.round(headroomPct)}%)`);
    if (highBurn) reasons.push(`burn rate (${Math.round(burnPctPerHour)}%/hr) exceeds 2x peer average (${Math.round(otherBurnPctPerHour)}%/hr)`);
  }

  const shouldSwitch = normalizedCurrent !== null && normalizedCurrent !== tier;
  const reason = reasons.join('; ') || `${agent || 'agent'} is on the ${tier} tier`;
  return {
    tier,
    switch: shouldSwitch,
    reason,
    estimatedSaving: shouldSwitch ? estimatedSavingForSwitch(normalizedCurrent, tier) : null,
    requiresApproval: true,
  };
}

export function adviseModel({ jobs = [], current = null, headroom = 100, burnPctPerHour = 0, otherBurnPctPerHour = 0 } = {}) {
  const recent = jobs.filter((job) => job.type !== 'chat' && job.type !== 'baseline');
  const open = recent.filter((job) => OPEN.has(job.status));
  const last = recent.slice(-RECENT_JOBS);
  const reasons = { deep: [], fast: [] };

  const failuresByTask = new Map();
  for (const job of last) if (job.status === 'failed') failuresByTask.set(job.task, (failuresByTask.get(job.task) ?? 0) + 1);
  for (const [task, count] of failuresByTask) {
    if (count >= 2) reasons.deep.push(`${count} recent ${task} jobs failed, so the next attempt should get a stronger model`);
  }
  const hard = open.filter((job) => DEEP_TASKS.has(job.task) || job.priority === 'urgent');
  if (hard.length) reasons.deep.push(`${hard.length} open job${hard.length === 1 ? '' : 's'} need deeper reasoning (${[...new Set(hard.map((job) => job.task))].slice(0, 3).join(', ')})`);
  const swarms = open.filter((job) => Number(job.independentSubtasks) >= 3 && job.status !== 'running');
  if (swarms.length) reasons.deep.push('a swarm is about to start and needs a careful coordinator');
  const steps = new Set(open.filter((job) => job.workflowRunId).map((job) => job.workflowRunId + job.stepId)).size;
  if (steps >= 6) reasons.deep.push(`${steps} workflow steps are open, which is a large plan to keep coherent`);

  if (open.length >= 3 && open.every((job) => LIGHT_TASKS.has(job.task) || job.priority === 'low')
    && !failuresByTask.size) {
    reasons.fast.push(`${open.length} open jobs are routine (${[...new Set(open.map((job) => job.task))].slice(0, 3).join(', ')}), so a lighter model can drive them`);
  }
  if (headroom <= LOW_HEADROOM) reasons.fast.push(`only ${Math.round(headroom)}% of the orchestrator's usage is left`);
  if (Number.isFinite(burnPctPerHour) && Number.isFinite(otherBurnPctPerHour)
    && otherBurnPctPerHour > 0 && burnPctPerHour > otherBurnPctPerHour * 2) {
    reasons.fast.push(`burn rate (${Math.round(burnPctPerHour)}%/hr) is above 2x the other agents' average (${Math.round(otherBurnPctPerHour)}%/hr)`);
  }

  // Deep needs real evidence; low usage argues against it unless the work is failing outright.
  let recommended = 'balanced';
  let why = ['nothing in the queue needs more or less than a balanced model'];
  const failing = [...failuresByTask.values()].some((count) => count >= 2);
  if (reasons.deep.length && (headroom > LOW_HEADROOM || failing)) { recommended = 'deep'; why = reasons.deep; }
  else if (reasons.fast.length) { recommended = 'fast'; why = reasons.fast; }
  else if (!open.length && !last.length) why = ['no work yet'];

  const currentTier = modelTier(current);
  const switchNow = currentTier !== null && currentTier !== recommended;
  const note = reasons.deep.length && headroom <= LOW_HEADROOM && !failing
    ? 'A stronger model would help, but usage is low; consider waiting for the reset.' : null;
  const switchAdvice = switchNow ? {
    question: `Switch model to ${recommended} tier?`,
    reason: why.join('; '),
    estimatedSaving: estimatedSavingForSwitch(currentTier, recommended) ?? 'higher accuracy on complex or failing work',
    requiresApproval: true,
  } : null;
  return {
    current: current ?? null,
    currentTier,
    recommended,
    switch: switchNow,
    direction: !switchNow ? null : TIERS.indexOf(recommended) > TIERS.indexOf(currentTier) ? 'up' : 'down',
    reasons: why,
    note,
    switchAdvice,
  };
}
