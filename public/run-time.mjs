// @ts-check

export const MAX_TICK_DELTA_MS = 5000;
export const AGENT_HOURS_KEEP_DAYS = 14;
const HOURS_STORAGE_KEY = 'jackalope-agent-hours';

/**
 * Compact duration formatting: s / m / h m.
 * @param {number} ms
 * @returns {string}
 */
export function formatDuration(ms) {
  const totalSec = Math.max(0, Math.floor((Number.isFinite(ms) ? ms : 0) / 1000));
  if (totalSec < 60) return `${totalSec}s`;
  const totalMin = Math.floor(totalSec / 60);
  if (totalMin < 60) return `${totalMin}m`;
  const hrs = Math.floor(totalMin / 60);
  const remMin = totalMin % 60;
  return remMin ? `${hrs}h ${remMin}m` : `${hrs}h`;
}

/**
 * Local calendar day key (YYYY-MM-DD).
 * @param {Date | number} [date]
 * @returns {string}
 */
export function localDayKey(date = new Date()) {
  const d = date instanceof Date ? date : new Date(date);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

/**
 * Keep only the most recent `keepDays` local days.
 * @param {Record<string, number>} daysMap
 * @param {number} [now]
 * @param {number} [keepDays]
 * @returns {Record<string, number>}
 */
export function pruneAgentDays(daysMap, now = Date.now(), keepDays = AGENT_HOURS_KEEP_DAYS) {
  const allowed = new Set();
  const base = new Date(now);
  for (let i = 0; i < keepDays; i += 1) {
    const d = new Date(base.getFullYear(), base.getMonth(), base.getDate() - i);
    allowed.add(localDayKey(d));
  }
  /** @type {Record<string, number>} */
  const pruned = {};
  for (const [k, v] of Object.entries(daysMap ?? {})) {
    if (allowed.has(k) && Number.isFinite(v) && v >= 0) pruned[k] = v;
  }
  return pruned;
}

/**
 * Accumulate busy agent time into local-day buckets with a 5s tick cap (sleep/hibernate safe).
 * Concurrent busy agents add up (`delta * busyCount`).
 * @param {Record<string, number>} daysMap
 * @param {{ now: number, lastTickAt: number, busyCount: number, maxDeltaMs?: number }} params
 * @returns {Record<string, number>}
 */
export function accumulateAgentTime(daysMap, { now, lastTickAt, busyCount, maxDeltaMs = MAX_TICK_DELTA_MS }) {
  const next = pruneAgentDays(daysMap, now);
  if (busyCount <= 0 || !Number.isFinite(now) || !Number.isFinite(lastTickAt) || now <= lastTickAt) {
    return next;
  }
  const delta = Math.min(maxDeltaMs, now - lastTickAt);
  const key = localDayKey(now);
  next[key] = (next[key] ?? 0) + delta * busyCount;
  return next;
}

/**
 * Summarize today + last 7 local days for tooltip display.
 * @param {Record<string, number>} daysMap
 * @param {number} [now]
 */
export function summarizeLast7Days(daysMap, now = Date.now()) {
  const base = new Date(now);
  const todayKey = localDayKey(base);
  const todayMs = daysMap?.[todayKey] ?? 0;
  const rows = [];
  for (let i = 0; i < 7; i += 1) {
    const d = new Date(base.getFullYear(), base.getMonth(), base.getDate() - i);
    const key = localDayKey(d);
    const ms = daysMap?.[key] ?? 0;
    rows.push({ day: key, ms });
  }
  const tooltip = 'Last 7 days:\n' + rows.map(({ day, ms }) => `${day}: ${formatDuration(ms)}`).join('\n');
  return { todayMs, rows, tooltip };
}

/** @returns {boolean} */
export function showDogieRunTime() {
  return localStorage.getItem('jackalope-show-dogie-runtime') === 'true';
}

/** @returns {boolean} */
export function showAgentHoursCounter() {
  return localStorage.getItem('jackalope-show-agent-hours') === 'true';
}

/** @returns {Record<string, number>} */
export function readAgentHours() {
  try {
    const parsed = JSON.parse(localStorage.getItem(HOURS_STORAGE_KEY) || '{}');
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? pruneAgentDays(parsed) : {};
  } catch {
    return {};
  }
}

/** @param {Record<string, number>} daysMap */
export function writeAgentHours(daysMap) {
  try { localStorage.setItem(HOURS_STORAGE_KEY, JSON.stringify(daysMap)); } catch {}
}
