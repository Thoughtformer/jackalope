import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { getGitCapability, git } from './git-workspace.mjs';
import { redactSecrets } from './guards.mjs';

export const ACTIVITY_EVENT_TYPES = new Set([
  'terminal.opened',
  'terminal.closed',
  'approval.changed',
  'workflow.started',
  'task.sent',
  'result.received',
  'needs_you.shown',
  'needs_you.answered',
  'files.changed',
  'commit.recorded',
  'project.setup',
  'config.restored',
  'config.changed',
  'role.injected',
  'tool.installed',
]);

export const ACTIVITY_RECORD_NOTE =
  'Recorded: terminals opened/closed, approval mode changes, workflows started, tasks sent, results received, needs-you prompts shown/answered (event only, never prompt text or typed answers), owned-path file changes from git status snapshots, and commits carrying the Agent: <id> trailer. Role preambles sent to a pane and jackalope.toml changes are recorded as events only (never the preamble text). Not recorded: prompts, replies, secrets, file contents, or individual tool calls inside an agent unless that agent provides hooks. Watch live output in each agent terminal tab.';

export function activityFilePath(projectRoot) {
  return join(projectRoot, '.jackalope', 'activity.jsonl');
}

function cleanShortString(value, maxLen = 240) {
  if (typeof value !== 'string') return '';
  const singleLine = value.replace(/[\r\n\t]+/g, ' ').trim();
  const redacted = redactSecrets(singleLine);
  return redacted.length > maxLen ? redacted.slice(0, maxLen - 1) + '…' : redacted;
}

/**
 * Append one observable event to <projectRoot>/.jackalope/activity.jsonl.
 * Never stores prompts, replies, secrets, or file contents.
 */
export function appendActivity(projectRoot, {
  timestamp = new Date().toISOString(),
  agentId = '',
  paneName = '',
  eventType,
  detail = '',
  why = '',
} = {}) {
  if (!projectRoot || typeof projectRoot !== 'string') {
    throw new Error('projectRoot is required for activity logging.');
  }
  if (!ACTIVITY_EVENT_TYPES.has(eventType)) {
    throw new Error(`Unsupported activity eventType: ${eventType}`);
  }

  // Never allow prompt text or user answers to be stored for needs-you events.
  let safeDetail;
  if (eventType === 'needs_you.shown') {
    safeDetail = 'Needs-you prompt shown';
  } else if (eventType === 'needs_you.answered') {
    safeDetail = 'Needs-you prompt answered by user';
  } else {
    safeDetail = cleanShortString(String(detail ?? ''), 240);
  }

  const record = {
    timestamp: typeof timestamp === 'string' && timestamp ? timestamp : new Date().toISOString(),
    agentId: cleanShortString(String(agentId ?? ''), 64).toLowerCase(),
    paneName: cleanShortString(String(paneName ?? ''), 80),
    eventType,
    detail: safeDetail,
  };
  const safeWhy = cleanShortString(String(why ?? ''), 240);
  if (safeWhy) record.why = safeWhy;

  const filePath = activityFilePath(projectRoot);
  mkdirSync(join(projectRoot, '.jackalope'), { recursive: true });
  appendFileSync(filePath, `${JSON.stringify(record)}\n`, 'utf8');
  return record;
}

/**
 * Read activity records for a project, newest first, optionally filtered by agentId.
 */
export function readActivity(projectRoot, { agentId = '', limit = 200 } = {}) {
  const filePath = activityFilePath(projectRoot);
  if (!existsSync(filePath)) return [];
  const raw = readFileSync(filePath, 'utf8');
  const filterAgent = typeof agentId === 'string' ? agentId.trim().toLowerCase() : '';
  const max = Number.isInteger(limit) && limit > 0 ? Math.min(limit, 1000) : 200;
  const entries = [];
  for (const line of raw.split(/\r?\n/)) {
    if (!line.trim()) continue;
    try {
      const parsed = JSON.parse(line);
      if (!parsed || typeof parsed !== 'object') continue;
      if (filterAgent && String(parsed.agentId ?? '').toLowerCase() !== filterAgent) continue;
      entries.push({
        timestamp: String(parsed.timestamp ?? ''),
        agentId: String(parsed.agentId ?? ''),
        paneName: String(parsed.paneName ?? ''),
        eventType: String(parsed.eventType ?? ''),
        detail: String(parsed.detail ?? ''),
        ...(typeof parsed.why === 'string' && parsed.why ? { why: parsed.why } : {}),
      });
    } catch {
      // Skip malformed lines in append-only log.
    }
  }
  entries.reverse();
  return entries.slice(0, max);
}

/**
 * Capture a git status snapshot mapping normalized relative paths to their porcelain status.
 */
export function snapshotGitStatus(projectRoot) {
  const map = new Map();
  if (!getGitCapability().available) return map;
  const result = git(projectRoot, ['status', '--porcelain=v1', '-z', '--untracked-files=all']);
  if (result.status !== 0) return map;
  const rows = result.stdout.split('\0').filter(Boolean);
  for (let i = 0; i < rows.length; i += 1) {
    const row = rows[i];
    const status = row.slice(0, 2);
    const filePath = row.slice(3).replaceAll('\\', '/');
    if (/^[RC]|^.[RC]/.test(status)) i += 1;
    if (filePath) map.set(filePath, status);
  }
  return map;
}

function globToRegex(pattern) {
  const normalized = String(pattern).replaceAll('\\', '/').replace(/^\.\//, '');
  let re = '^';
  for (let i = 0; i < normalized.length; i += 1) {
    const ch = normalized[i];
    if (ch === '*' && normalized[i + 1] === '*') {
      re += '.*';
      i += 1;
      if (normalized[i + 1] === '/') i += 1;
    } else if (ch === '*') {
      re += '[^/]*';
    } else if (ch === '?') {
      re += '[^/]';
    } else if (/[.+^${}()|[\]\\]/.test(ch)) {
      re += '\\' + ch;
    } else {
      re += ch;
    }
  }
  re += '$';
  return new RegExp(re, process.platform === 'win32' ? 'i' : '');
}

/**
 * Compare two git status snapshots and attribute newly changed files that fall inside ownedPaths.
 */
export function attributeOwnedFileChanges(beforeMap, afterMap, ownedPaths = []) {
  const matchers = ownedPaths.filter((p) => typeof p === 'string' && p.trim()).map(globToRegex);
  if (!matchers.length) return [];
  const changed = [];
  for (const [filePath, status] of afterMap.entries()) {
    if (beforeMap.get(filePath) === status) continue;
    if (matchers.some((rx) => rx.test(filePath))) {
      changed.push(filePath);
    }
  }
  return changed.sort((a, b) => a.localeCompare(b));
}

/**
 * Scan recent git commits carrying Agent, Committed-by, and/or Reviewed-by-agent trailers.
 */
export function scanAgentCommits(projectRoot, { limit = 50 } = {}) {
  if (!getGitCapability().available) return [];
  const max = Number.isInteger(limit) && limit > 0 ? Math.min(limit, 200) : 50;
  const result = git(projectRoot, [
    'log',
    '-n', String(max),
    '--format=%H%x1f%aI%x1f%s%x1f%(trailers:key=Agent,valueonly)%x1f%(trailers:key=Committed-by,valueonly)%x1f%(trailers:key=Reviewed-by-agent,valueonly)%x1e',
  ]);
  if (result.status !== 0) return [];
  const firstVal = (raw) => (raw ?? '').trim().split(/\r?\n/)[0]?.trim().toLowerCase() ?? '';
  const commits = [];
  for (const raw of result.stdout.split('\x1e')) {
    const trimmed = raw.trim();
    if (!trimmed) continue;
    const [hash, timestamp, subject, agentRaw, committedRaw, reviewedRaw] = trimmed.split('\x1f');
    const agent = firstVal(agentRaw);
    const committedBy = firstVal(committedRaw) || null;
    const reviewedBy = firstVal(reviewedRaw) || null;
    const agentId = agent || committedBy || reviewedBy;
    if (!agentId) continue;
    commits.push({
      hash,
      timestamp,
      subject: cleanShortString(subject ?? '', 160),
      agentId,
      ...(committedBy ? { committedBy } : {}),
      ...(reviewedBy ? { reviewedBy } : {}),
    });
  }
  return commits;
}
