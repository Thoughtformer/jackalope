// Decides how much model a delegated, role-based task deserves. It is the role-aware counterpart of
// the swarm decision: pure functions over the role, the priority, past failures and remaining usage,
// so the same inputs always give the same answer and every answer carries its reasons.
export const TIERS = ['fast', 'balanced', 'deep'];

/** Where each role starts, before the task and the usage left adjust it. */
export const ROLE_POLICY = Object.freeze({
  orchestrator: { tier: 'deep', effort: 'high', why: 'it coordinates every other role, so its mistakes are the most expensive' },
  planner: { tier: 'deep', effort: 'high', why: 'a wrong plan wastes every step built on it' },
  builder: { tier: 'balanced', effort: 'medium', why: 'well-specified implementation does not need the top tier' },
  explorer: { tier: 'fast', effort: 'low', why: 'reading and summarizing is cheap work' },
  scout: { tier: 'fast', effort: 'low', why: 'looking up and quoting sources is primarily retrieval' },
  researcher: { tier: 'fast', effort: 'low', why: 'fetching current data and X.com posts is primarily retrieval' },
  reviewer: { tier: 'deep', effort: 'high', why: 'a review is only worth what its judgment is worth' },
});

// Roles whose judgment is the point: usage pressure may lower them one step but never to the bottom.
const FLOOR = { orchestrator: 'balanced', planner: 'balanced', reviewer: 'balanced' };
const EFFORTS = ['low', 'medium', 'high'];
const MODE_TIGHT = { saver: 50, balanced: 30, max: 15 };

const step = (tier, by) => TIERS[Math.min(TIERS.length - 1, Math.max(0, TIERS.indexOf(tier) + by))];

/**
 * @param {string} role one of the team roles
 * @param {{ priority?: string, failures?: number, headroom?: number, mode?: string, burnPctPerHour?: number, otherBurnPctPerHour?: number }} [context]
 * @returns {{ tier: string, effort: string, reasons: string[] } | null} null for an unknown role
 */
export function roleModelPolicy(role, { priority = 'normal', failures = 0, headroom = 100, mode = 'balanced', burnPctPerHour = 0, otherBurnPctPerHour = 0 } = {}) {
  const base = ROLE_POLICY[role];
  if (!base) return null;
  let tier = base.tier;
  const reasons = [`${role} starts at ${tier}: ${base.why}`];
  if (priority === 'urgent' || failures >= 2) {
    tier = step(tier, 1);
    reasons.push(failures >= 2 ? `${failures} earlier attempts failed, so it moves up` : 'the work is urgent, so it moves up');
  } else if (priority === 'low') {
    tier = step(tier, -1);
    reasons.push('the work is low priority, so it moves down');
  }
  const tight = headroom <= (MODE_TIGHT[mode] ?? MODE_TIGHT.balanced);
  const highBurn = Number.isFinite(burnPctPerHour) && Number.isFinite(otherBurnPctPerHour)
    && otherBurnPctPerHour > 0 && burnPctPerHour > otherBurnPctPerHour * 2;
  if ((tight || highBurn) && failures < 2) {
    const floor = FLOOR[role] ?? 'fast';
    const lowered = TIERS.indexOf(step(tier, -1)) >= TIERS.indexOf(floor) ? step(tier, -1) : tier;
    if (lowered !== tier) {
      if (tight) reasons.push(`only ${Math.round(headroom)}% of this agent's usage is left, so it moves down`);
      if (highBurn) reasons.push(`burn rate (${Math.round(burnPctPerHour)}%/hr) exceeds 2x peer average (${Math.round(otherBurnPctPerHour)}%/hr), so it moves down`);
    }
    tier = lowered;
  }
  let effort = base.effort;
  if (tier !== base.tier) effort = EFFORTS[Math.min(EFFORTS.length - 1, Math.max(0, EFFORTS.indexOf(base.effort) + (TIERS.indexOf(tier) - TIERS.indexOf(base.tier))))];
  return { tier, effort, reasons };
}

/** Maps a tier to a concrete model for an agent, or null when this build does not know the agent. */
export function modelForTier(providerId, tier, models = []) {
  const find = (...patterns) => { for (const pattern of patterns) { const hit = models.find((name) => pattern.test(name)); if (hit) return hit; } return null; };
  if (providerId === 'gemini' || providerId === 'agy') {
    if (tier === 'deep') return find(/neon-high$/i, /neon-medium$/i);
    if (tier === 'balanced') return find(/neon-medium$/i, /carbon-(medium|low)$/i, /hydrogen-medium$/i);
    return find(/hydrogen-(low|medium)$/i, /carbon-(low|medium)$/i);
  }
  if (providerId === 'codex') return tier === 'deep' ? find(/astra/i, /sol/i) : tier === 'balanced' ? find(/sol/i) : find(/luna/i, /sol/i);
  return null;
}

/** The four jobs a team is split into, and the project roles each one covers. */
export const JOB_ROLES = Object.freeze({
  lead: ['orchestrator', 'planner'], builder: ['builder'], reviewer: ['reviewer'], explorer: ['explorer', 'scout', 'researcher'],
});

// Claude Code's own names for the newest model of each size, so a new release needs no change here.
const CLAUDE_TIERS = { deep: ['opus', 'Opus'], balanced: ['sonnet', 'Sonnet'], fast: ['haiku', 'Haiku'] };

/**
 * The model one job should run on in its own pane, or null when the agent chooses its model itself.
 * @param {string} agent @param {keyof typeof JOB_ROLES} job @param {Array<{ id: string, label: string }>} [models] what the account offers, newest first
 * @returns {{ model: string, label: string, effort: string } | null}
 */
export function jobModel(agent, job, models = []) {
  const { tier, effort } = roleModelPolicy(JOB_ROLES[job][0]);
  if (agent === 'claude') return { model: CLAUDE_TIERS[tier][0], label: CLAUDE_TIERS[tier][1], effort };
  const model = modelForTier(agent, tier, models.map((entry) => entry.id));
  return model ? { model, label: models.find((entry) => entry.id === model)?.label ?? model, effort } : null;
}

/** Launch arguments that select a model. Antigravity's model names already carry the effort. */
export function modelLaunchArgs(agent, { model, effort } = {}) {
  if (!model) return [];
  if (agent === 'claude') return ['--model', model, ...(effort ? ['--effort', effort] : [])];
  if (agent === 'codex') return ['-m', model, ...(effort ? ['-c', `model_reasoning_effort=${effort}`] : [])];
  return agent === 'agy' ? ['--model', model] : [];
}

/** A pane's job as saved or sent by the app; anything malformed is dropped. */
export function cleanJob(job) {
  if (!job || typeof job !== 'object') return null;
  const clean = {};
  if (Object.hasOwn(JOB_ROLES, job.role ?? '')) clean.role = job.role;
  if (typeof job.model === 'string' && /^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/.test(job.model)) {
    clean.model = job.model;
    if (EFFORTS.includes(job.effort)) clean.effort = job.effort;
  }
  return Object.keys(clean).length ? clean : null;
}
