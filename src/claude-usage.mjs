import { readdirSync, readFileSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, join } from 'node:path';

export const CLAUDE_LOCAL_USAGE_NOTE = 'tokens used here (not your plan limit)';
export const CLAUDE_MANUAL_USAGE_HINT = 'Plan usage: type /usage inside Claude Code';

const CREDENTIAL_NAME_PATTERN = /(?:^\.?credentials(?:\.json)?$|auth\.json$|token|secret|keychain)/i;
const MAX_DEPTH = 3;
const MAX_FILES = 500;
const MAX_FILE_BYTES = 50 * 1024 * 1024;
const CACHE_TTL_MS = 30_000;

let cachedReading = null;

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
