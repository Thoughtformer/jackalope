// Says when the orchestrating model should change, whichever model is running now.
// It looks only at what Jackalope already knows (job history, the queue, plan usage) and returns
// a recommendation with the reasons, so the person can switch with confidence or ignore it.
export const TIERS = ['fast', 'balanced', 'deep'];
const DEEP_TASKS = new Set(['architecture', 'analysis', 'defensive', 'design', 'review', 'strategy']);
const LIGHT_TASKS = new Set(['scaffold', 'testing', 'conversation', 'writing', 'launch']);
const OPEN = new Set(['queued', 'running', 'awaiting-approval', 'awaiting-input', 'awaiting-signoff', 'awaiting-handoff']);
const RECENT_JOBS = 12;
const LOW_HEADROOM = 20;

/** Maps a model name to a capability tier. Unknown names return null rather than a guess. */
export function modelTier(name) {
  const text = String(name ?? '').toLowerCase();
  if (/opus|fable|astra|neon|\bpro\b|ultra/.test(text)) return 'deep';
  if (/haiku|hydrogen|flash|mini|lite/.test(text)) return 'fast';
  if (/sonnet|\bsol\b|carbon/.test(text)) return 'balanced';
  return null;
}

export function adviseModel({ jobs = [], current = null, headroom = 100 } = {}) {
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
  return {
    current: current ?? null,
    currentTier,
    recommended,
    switch: switchNow,
    direction: !switchNow ? null : TIERS.indexOf(recommended) > TIERS.indexOf(currentTier) ? 'up' : 'down',
    reasons: why,
    note,
  };
}
