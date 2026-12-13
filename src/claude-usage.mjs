import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';

export const CLAUDE_LOCAL_USAGE_NOTE = 'tokens used here (not your plan limit)';
export const CLAUDE_MANUAL_USAGE_HINT = 'Plan usage: type /usage inside Claude Code';
export const CLAUDE_FOREIGN_STATUSLINE_MSG = "You already have a status line, so Jackalope can't read plan usage without replacing it";
export const CLAUDE_STATUSLINE_WAITING_HINT = 'Plan usage appears after your next Claude Code reply.';

const DEFAULT_CLI_PATH = fileURLToPath(new URL('../bin/jackalope.mjs', import.meta.url));

const CREDENTIAL_NAME_PATTERN = /(?:^\.?credentials(?:\.json)?$|auth\.json$|token|secret|keychain)/i;
const MAX_DEPTH = 3;
const MAX_FILES = 500;
const MAX_FILE_BYTES = 50 * 1024 * 1024;
const CACHE_TTL_MS = 30_000;

let cachedReading = null;

export function defaultClaudeRateLimitsPath() {
  return join(process.env.MUX_HOME || join(homedir(), '.mux'), 'claude-rate-limits.json');
}

export function defaultClaudeSettingsPath() {
  return join(process.env.CLAUDE_CONFIG_DIR || join(homedir(), '.claude'), 'settings.json');
}

function quoteCommandPath(p) {
  return `"${String(p).replace(/"/g, '\\"')}"`;
}

export function buildJackalopeStatusLineCommand({ nodePath = process.execPath, cliPath = DEFAULT_CLI_PATH } = {}) {
  return `${quoteCommandPath(nodePath)} ${quoteCommandPath(cliPath)} claude-statusline`;
}

function normalizePathForCompare(p) {
  const norm = normalize(String(p));
  return process.platform === 'win32' ? norm.toLowerCase() : norm;
}

function extractCliPathFromStatusLineCommand(command) {
  if (typeof command !== 'string') return null;
  if (!/\bclaude-statusline\b/.test(command)) return null;
  // Match quoted or unquoted path ending in bin/jackalope.mjs or bin\jackalope.mjs
  const quoted = command.match(/"([^"]*[\\/]bin[\\/]jackalope\.mjs)"/i);
  if (quoted) return quoted[1];
  const unquoted = command.match(/(\S*[\\/]bin[\\/]jackalope\.mjs)/i);
  if (unquoted) return unquoted[1];
  return null;
}

/**
 * Classify an existing Claude Code settings.json `statusLine` entry.
 * Marks Jackalope's own entry by the `claude-statusline` subcommand plus `bin/jackalope.mjs` install path.
 */
export function classifyClaudeStatusLine(statusLine, { cliPath = DEFAULT_CLI_PATH } = {}) {
  if (statusLine === undefined || statusLine === null) {
    return { kind: 'none', stale: false, command: null };
  }
  if (typeof statusLine === 'object' && !Array.isArray(statusLine)
    && statusLine.type === 'command' && typeof statusLine.command === 'string') {
    const foundCli = extractCliPathFromStatusLineCommand(statusLine.command);
    if (foundCli) {
      const samePath = normalizePathForCompare(foundCli) === normalizePathForCompare(cliPath);
      return { kind: 'ours', stale: !samePath, command: statusLine.command, cliPath: foundCli };
    }
  }
  return {
    kind: 'foreign',
    stale: false,
    command: typeof statusLine?.command === 'string' ? statusLine.command : null,
  };
}

export function inspectClaudeStatusLine({
  settingsFile = defaultClaudeSettingsPath(),
  cliPath = DEFAULT_CLI_PATH,
  exists = existsSync,
  readFile = readFileSync,
} = {}) {
  if (!exists(settingsFile)) return { kind: 'none', stale: false, invalid: false, command: null };
  let parsed;
  try {
    parsed = JSON.parse(readFile(settingsFile, 'utf8'));
  } catch {
    return { kind: 'invalid', stale: false, invalid: true, command: null };
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return { kind: 'invalid', stale: false, invalid: true, command: null };
  }
  const classified = classifyClaudeStatusLine(parsed.statusLine, { cliPath });
  return { ...classified, invalid: false };
}

function formatBackupStamp(now) {
  const d = new Date(now);
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`;
}

function writeSettingsAtomicWithRollback(settingsFile, nextObj, {
  hadOriginal,
  backupPath,
  now,
  mkdir = mkdirSync,
  writeFile = writeFileSync,
  rename = renameSync,
  copyFile = copyFileSync,
  rm = rmSync,
}) {
  mkdir(dirname(settingsFile), { recursive: true });
  const tmp = `${settingsFile}.${process.pid}.${now}.tmp`;
  try {
    writeFile(tmp, JSON.stringify(nextObj, null, 2) + '\n', 'utf8');
    rename(tmp, settingsFile);
  } catch (error) {
    try { rm(tmp, { force: true }); } catch {}
    if (hadOriginal && backupPath) {
      try { copyFile(backupPath, settingsFile); } catch {}
    }
    throw error;
  }
}

/**
 * Add or repair Jackalope's statusLine entry in Claude Code settings.json.
 * Preserves all other keys, refuses foreign statusLine and invalid JSON,
 * backs up to settings.json.bak-YYYYMMDD-HHMMSS, writes atomically, and rolls back on error.
 */
export function enableClaudeStatusLine({
  settingsFile = defaultClaudeSettingsPath(),
  nodePath = process.execPath,
  cliPath = DEFAULT_CLI_PATH,
  now = Date.now(),
  exists = existsSync,
  readFile = readFileSync,
  mkdir = mkdirSync,
  writeFile = writeFileSync,
  rename = renameSync,
  copyFile = copyFileSync,
  rm = rmSync,
} = {}) {
  let current = {};
  const hadOriginal = exists(settingsFile);
  let backupPath = null;

  if (hadOriginal) {
    let parsed;
    try {
      parsed = JSON.parse(readFile(settingsFile, 'utf8'));
    } catch {
      const err = new Error('Claude Code settings.json contains invalid JSON; refusing to edit.');
      err.code = 'INVALID_JSON';
      throw err;
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      const err = new Error('Claude Code settings.json must be a JSON object; refusing to edit.');
      err.code = 'INVALID_JSON';
      throw err;
    }
    const existing = classifyClaudeStatusLine(parsed.statusLine, { cliPath });
    if (existing.kind === 'foreign') {
      return { ok: false, blocked: true, reason: CLAUDE_FOREIGN_STATUSLINE_MSG };
    }
    current = parsed;
    backupPath = `${settingsFile}.bak-${formatBackupStamp(now)}`;
    copyFile(settingsFile, backupPath);
  }

  const command = buildJackalopeStatusLineCommand({ nodePath, cliPath });
  const next = {
    ...current,
    statusLine: {
      type: 'command',
      command,
    },
  };

  writeSettingsAtomicWithRollback(settingsFile, next, {
    hadOriginal,
    backupPath,
    now,
    mkdir,
    writeFile,
    rename,
    copyFile,
    rm,
  });

  return { ok: true, blocked: false, command, backupPath };
}

/**
 * Remove ONLY Jackalope's own statusLine entry from Claude Code settings.json.
 * Never modifies a foreign statusLine; preserves all other keys with backup and atomic write.
 */
export function disableClaudeStatusLine({
  settingsFile = defaultClaudeSettingsPath(),
  cliPath = DEFAULT_CLI_PATH,
  now = Date.now(),
  exists = existsSync,
  readFile = readFileSync,
  mkdir = mkdirSync,
  writeFile = writeFileSync,
  rename = renameSync,
  copyFile = copyFileSync,
  rm = rmSync,
} = {}) {
  if (!exists(settingsFile)) {
    return { ok: true, removed: false, foreign: false, backupPath: null };
  }
  let parsed;
  try {
    parsed = JSON.parse(readFile(settingsFile, 'utf8'));
  } catch {
    const err = new Error('Claude Code settings.json contains invalid JSON; refusing to edit.');
    err.code = 'INVALID_JSON';
    throw err;
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    const err = new Error('Claude Code settings.json must be a JSON object; refusing to edit.');
    err.code = 'INVALID_JSON';
    throw err;
  }
  const existing = classifyClaudeStatusLine(parsed.statusLine, { cliPath });
  if (existing.kind !== 'ours') {
    return { ok: true, removed: false, foreign: existing.kind === 'foreign', backupPath: null };
  }

  const backupPath = `${settingsFile}.bak-${formatBackupStamp(now)}`;
  copyFile(settingsFile, backupPath);
  const next = { ...parsed };
  delete next.statusLine;

  writeSettingsAtomicWithRollback(settingsFile, next, {
    hadOriginal: true,
    backupPath,
    now,
    mkdir,
    writeFile,
    rename,
    copyFile,
    rm,
  });

  return { ok: true, removed: true, foreign: false, backupPath };
}

function parseRateLimitWindow(raw, { id, label, durationMinutes, now }) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const used = raw.used_percentage;
  if (typeof used !== 'number' || !Number.isFinite(used) || used < 0) return null;
  const resetsAtSec = raw.resets_at;
  let resetAt = null;
  if (resetsAtSec !== undefined && resetsAtSec !== null) {
    if (typeof resetsAtSec !== 'number' || !Number.isFinite(resetsAtSec) || resetsAtSec <= 0) return null;
    const resetMs = resetsAtSec * 1000;
    // Ignore windows whose resets_at is already in the past
    if (resetMs <= now) return null;
    resetAt = new Date(resetMs).toISOString();
  }
  const remainingPercent = Number(Math.max(0, Math.min(100, 100 - used)).toFixed(1));
  return {
    id,
    group: 'claude',
    label,
    durationMinutes,
    remainingPercent,
    resetAt,
  };
}

/**
 * Parse official Claude Code statusLine stdin JSON rate_limits fields:
 * - rate_limits.five_hour.{used_percentage, resets_at}
 * - rate_limits.seven_day.{used_percentage, resets_at}
 * resets_at is Unix epoch seconds. Every field is optional; expired windows are ignored.
 */
export function parseClaudeRateLimits(payload, { now = Date.now(), providerId = 'claude-code' } = {}) {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return null;
  const rateLimits = payload.rate_limits;
  if (!rateLimits || typeof rateLimits !== 'object' || Array.isArray(rateLimits)) return null;

  const windows = [];
  const fiveHour = parseRateLimitWindow(rateLimits.five_hour, {
    id: 'five_hour',
    label: '5-hour',
    durationMinutes: 300,
    now,
  });
  if (fiveHour) windows.push(fiveHour);

  const sevenDay = parseRateLimitWindow(rateLimits.seven_day, {
    id: 'seven_day',
    label: '7-day',
    durationMinutes: 10_080,
    now,
  });
  if (sevenDay) windows.push(sevenDay);

  if (!windows.length) return null;
  const remainingPercent = Math.min(...windows.map((w) => w.remainingPercent));
  return {
    providerId,
    status: 'known',
    remainingPercent,
    windows,
    checkedAt: typeof payload.observedAt === 'string' && Number.isFinite(Date.parse(payload.observedAt))
      ? payload.observedAt
      : new Date(now).toISOString(),
    limitReached: remainingPercent === 0,
  };
}

function sanitizeRateLimitWindow(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const used = raw.used_percentage;
  if (typeof used !== 'number' || !Number.isFinite(used) || used < 0) return null;
  const out = { used_percentage: used };
  if (typeof raw.resets_at === 'number' && Number.isFinite(raw.resets_at) && raw.resets_at > 0) {
    out.resets_at = raw.resets_at;
  }
  return out;
}

/**
 * Persist ONLY rate_limits.{five_hour, seven_day} from Claude Code statusLine stdin JSON
 * to an atomic snapshot file, and return a compact status line string for stdout.
 */
export function writeClaudeRateLimitsSnapshot(payload, { file = defaultClaudeRateLimitsPath(), now = Date.now() } = {}) {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return '';
  const fiveHour = sanitizeRateLimitWindow(payload.rate_limits?.five_hour);
  const sevenDay = sanitizeRateLimitWindow(payload.rate_limits?.seven_day);

  if (fiveHour || sevenDay) {
    const snapshot = {
      observedAt: new Date(now).toISOString(),
      rate_limits: {
        ...(fiveHour ? { five_hour: fiveHour } : {}),
        ...(sevenDay ? { seven_day: sevenDay } : {}),
      },
    };
    mkdirSync(dirname(file), { recursive: true });
    const tmp = `${file}.${process.pid}.${now}.tmp`;
    writeFileSync(tmp, JSON.stringify(snapshot, null, 2) + '\n', 'utf8');
    renameSync(tmp, file);
  }

  const model = typeof payload.model?.display_name === 'string' ? payload.model.display_name.trim() : '';
  const parts = [];
  if (fiveHour) parts.push(`5h used ${Math.round(fiveHour.used_percentage)}%`);
  if (sevenDay) parts.push(`7d used ${Math.round(sevenDay.used_percentage)}%`);
  if (model && parts.length) return `[${model}] | ${parts.join(' | ')}`;
  if (parts.length) return parts.join(' | ');
  return model ? `[${model}]` : '';
}

/**
 * Read cached Claude Code rate_limits snapshot written by the opt-in statusLine command.
 * Returns null silently if missing, corrupt, or all windows have expired resets_at.
 */
export function readClaudeRateLimits({
  file = defaultClaudeRateLimitsPath(),
  now = Date.now(),
  providerId = 'claude-code',
  readFile = readFileSync,
} = {}) {
  let raw;
  try {
    raw = readFile(file, 'utf8');
  } catch {
    return null;
  }
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  return parseClaudeRateLimits(parsed, { now, providerId });
}

export function isClaudeProviderId(providerId) {
  return providerId === 'claude-code' || providerId === 'claude';
}

export function clearClaudeLocalUsageCache() {
  cachedReading = null;
}

function defaultProjectsDir() {
  const root = process.env.CLAUDE_CONFIG_DIR || join(homedir(), '.claude');
  return join(root, 'projects');
}

function nonNegativeInt(value) {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? Math.floor(value) : 0;
}

function extractUsageTokens(usage) {
  if (!usage || typeof usage !== 'object' || Array.isArray(usage)) return null;
  const input = nonNegativeInt(usage.input_tokens);
  const output = nonNegativeInt(usage.output_tokens);
  const cacheCreate = nonNegativeInt(usage.cache_creation_input_tokens);
  const cacheRead = nonNegativeInt(usage.cache_read_input_tokens);
  const total = input + output + cacheCreate + cacheRead;
  if (total === 0 && usage.input_tokens === undefined && usage.output_tokens === undefined) return null;
  return total;
}

function isSafeTranscriptFile(fileName) {
  if (typeof fileName !== 'string' || !fileName.endsWith('.jsonl')) return false;
  if (CREDENTIAL_NAME_PATTERN.test(fileName)) return false;
  return true;
}

function collectJsonlFiles(dir, { readdir, stat, cutoffMs, maxFiles }, depth = 0, out = []) {
  if (depth > MAX_DEPTH || out.length >= maxFiles) return out;
  let entries;
  try {
    entries = readdir(dir, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const entry of entries) {
    if (out.length >= maxFiles) break;
    const name = entry?.name;
    if (!name || CREDENTIAL_NAME_PATTERN.test(name)) continue;
    const fullPath = join(dir, name);
    if (entry.isSymbolicLink?.()) continue;
    if (entry.isDirectory?.()) {
      collectJsonlFiles(fullPath, { readdir, stat, cutoffMs, maxFiles }, depth + 1, out);
      continue;
    }
    if (!entry.isFile?.() || !isSafeTranscriptFile(name)) continue;
    try {
      const info = stat(fullPath);
      if (!info || info.size <= 0 || info.size > MAX_FILE_BYTES) continue;
      if (Number.isFinite(info.mtimeMs) && info.mtimeMs < cutoffMs) continue;
      out.push(fullPath);
    } catch {
      // Ignore unreadable files silently
    }
  }
  return out;
}

/**
 * Parse only token-count and timestamp metadata from Claude Code's local
 * ~/.claude/projects/**\/*.jsonl transcripts.
 * Never opens credential/auth files and never retains message content.
 *
 * @param {{
 *   projectsDir?: string,
 *   now?: number,
 *   refresh?: boolean,
 *   readdir?: typeof readdirSync,
 *   readFile?: typeof readFileSync,
 *   stat?: typeof statSync,
 * }} [options]
 */
export function readClaudeLocalUsage({
  projectsDir,
  now = Date.now(),
  refresh = false,
  readdir = readdirSync,
  readFile = readFileSync,
  stat = statSync,
} = {}) {
  const customDir = typeof projectsDir === 'string' && projectsDir.length > 0;
  const dir = customDir ? projectsDir : defaultProjectsDir();

  if (!customDir && !refresh && cachedReading && now - cachedReading.at < CACHE_TTL_MS) {
    return cachedReading.result;
  }

  const dayStart = new Date(now);
  dayStart.setHours(0, 0, 0, 0);
  const todayMs = dayStart.getTime();
  const weekStart = new Date(dayStart);
  weekStart.setDate(weekStart.getDate() - 6);
  const weekMs = weekStart.getTime();
  // Small slack for mtime filtering so files written near midnight aren't missed
  const mtimeCutoff = weekMs - 60_000;

  const files = collectJsonlFiles(dir, { readdir, stat, cutoffMs: mtimeCutoff, maxFiles: MAX_FILES });
  if (!files.length) {
    const emptyResult = null;
    if (!customDir) cachedReading = { at: now, result: emptyResult };
    return emptyResult;
  }

  // Deduplicate streaming chunks by requestId / message.id, keeping highest token total
  /** @type {Map<string, { ts: number, tokens: number }>} */
  const byRequest = new Map();
  let anonIndex = 0;

  for (const filePath of files) {
    if (!isSafeTranscriptFile(basename(filePath))) continue;
    let raw;
    try {
      raw = readFile(filePath, 'utf8');
    } catch {
      continue;
    }
    if (typeof raw !== 'string' || !raw) continue;

    const lines = raw.split(/\r?\n/);
    for (const line of lines) {
      if (!line || !line.includes('"usage"')) continue;
      let parsed;
      try {
        parsed = JSON.parse(line);
      } catch {
        continue;
      }
      if (!parsed || typeof parsed !== 'object') continue;
      const ts = typeof parsed.timestamp === 'string' ? Date.parse(parsed.timestamp) : NaN;
      if (!Number.isFinite(ts) || ts < weekMs || ts > now + 60_000) continue;

      const tokens = extractUsageTokens(parsed.message?.usage);
      if (tokens === null) continue;

      const reqKey = typeof parsed.requestId === 'string' && parsed.requestId
        ? parsed.requestId
        : (typeof parsed.message?.id === 'string' && parsed.message.id ? parsed.message.id : `anon:${anonIndex++}`);

      const prev = byRequest.get(reqKey);
      if (!prev || tokens > prev.tokens) {
        byRequest.set(reqKey, { ts: prev ? Math.max(prev.ts, ts) : ts, tokens });
      }
    }
  }

  if (byRequest.size === 0) {
    const emptyResult = null;
    if (!customDir) cachedReading = { at: now, result: emptyResult };
    return emptyResult;
  }

  let todayTokens = 0;
  let weekTokens = 0;
  let todayTurns = 0;
  let weekTurns = 0;
  for (const { ts, tokens } of byRequest.values()) {
    weekTokens += tokens;
    weekTurns += 1;
    if (ts >= todayMs) {
      todayTokens += tokens;
      todayTurns += 1;
    }
  }

  const result = {
    kind: 'local-tokens',
    todayTokens,
    weekTokens,
    todayTurns,
    weekTurns,
    note: CLAUDE_LOCAL_USAGE_NOTE,
    checkedAt: new Date(now).toISOString(),
  };
  if (!customDir) cachedReading = { at: now, result };
  return result;
}
