// Spend limits for autonomous routing. Everything here is a plain function so the rules can be
// tested without starting a job. The guard lives in preferences and is on by default.
export const GUARD_DEFAULTS = Object.freeze({
  paused: false,        // kill switch: nothing new starts while true
  maxConcurrent: 4,     // jobs running at the same time
  maxJobsPerHour: 60,   // job starts in any rolling hour
  maxJobMinutes: 90,    // a single job is stopped after this long
  swarm: true,          // false = never fan a job out as a swarm
});

const LIMITS = {
  maxConcurrent: [1, 16],
  maxJobsPerHour: [1, 500],
  maxJobMinutes: [1, 480],
};

export function readGuard(preferences) {
  const saved = preferences?.guard && typeof preferences.guard === 'object' ? preferences.guard : {};
  const guard = { ...GUARD_DEFAULTS };
  for (const [key, [low, high]] of Object.entries(LIMITS)) {
    if (Number.isInteger(saved[key]) && saved[key] >= low && saved[key] <= high) guard[key] = saved[key];
  }
  if (typeof saved.paused === 'boolean') guard.paused = saved.paused;
  if (typeof saved.swarm === 'boolean') guard.swarm = saved.swarm;
  return guard;
}

/** Validates a change from the UI or API. Unknown keys and out-of-range numbers are refused, not clamped. */
export function mergeGuard(preferences, values) {
  if (!values || typeof values !== 'object' || Array.isArray(values)) throw new RangeError('Invalid run limits');
  const next = readGuard(preferences);
  for (const [key, value] of Object.entries(values)) {
    if (key === 'paused' || key === 'swarm') {
      if (typeof value !== 'boolean') throw new RangeError(`${key} must be true or false`);
      next[key] = value;
    } else if (Object.hasOwn(LIMITS, key)) {
      const [low, high] = LIMITS[key];
      if (!Number.isInteger(value) || value < low || value > high) throw new RangeError(`${key} must be a whole number from ${low} to ${high}`);
      next[key] = value;
    } else {
      throw new RangeError(`Unknown run limit: ${key}`);
    }
  }
  return next;
}

/** Why a new job may not start right now, or null when it may. */
export function dispatchBlock(guard, { running, startsLastHour }) {
  if (guard.paused) return 'Runs are paused. Resume them to start new work.';
  if (running >= guard.maxConcurrent) return `${running} jobs are already running (limit ${guard.maxConcurrent}).`;
  if (startsLastHour >= guard.maxJobsPerHour) return `${startsLastHour} jobs started in the last hour (limit ${guard.maxJobsPerHour}).`;
  return null;
}

export function startsInLastHour(jobs, now) {
  const since = now - 3_600_000;
  let count = 0;
  for (const job of jobs) {
    for (const attempt of job.attempts ?? []) {
      if (Date.parse(attempt.startedAt) >= since) count += 1;
    }
  }
  return count;
}
