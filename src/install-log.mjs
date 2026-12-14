import { existsSync, mkdirSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { redactSecrets } from './guards.mjs';
import { redactUserProfile, userDataDir } from './version.mjs';

export const MAX_INSTALL_LOGS = 20;

export function getLogsDir(env = process.env, platform = process.platform, home = homedir()) {
  return join(userDataDir(env, platform, home), 'logs');
}

function sanitizeAgentSlug(agentId) {
  const cleaned = String(agentId || 'agent').toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/^-+|-+$/g, '');
  return (cleaned || 'agent').slice(0, 48);
}

function formatLogTimestamp(date = new Date()) {
  const d = date instanceof Date ? date : new Date(date);
  const pad = (n, len = 2) => String(n).padStart(len, '0');
  return [
    d.getUTCFullYear(),
    pad(d.getUTCMonth() + 1),
    pad(d.getUTCDate()),
    '-',
    pad(d.getUTCHours()),
    pad(d.getUTCMinutes()),
    pad(d.getUTCSeconds()),
    '-',
    pad(d.getUTCMilliseconds(), 3),
  ].join('');
}

export function redactLogText(text, { userProfile = homedir(), platform = process.platform } = {}) {
  if (!text) return '';
  return redactUserProfile(redactSecrets(String(text)), userProfile, platform);
}

export function pruneInstallLogs(logsDir, maxFiles = MAX_INSTALL_LOGS) {
  if (!logsDir || !existsSync(logsDir)) return [];
  const entries = readdirSync(logsDir, { withFileTypes: true })
    .filter((entry) => entry.isFile() && /^install-.+\.log$/i.test(entry.name))
    .map((entry) => entry.name)
    .sort((a, b) => b.localeCompare(a)); // newest timestamp first
  const removed = [];
  for (const name of entries.slice(Math.max(0, maxFiles))) {
    try {
      rmSync(join(logsDir, name), { force: true });
      removed.push(name);
    } catch {}
  }
  return removed;
}

/**
 * Write a redacted install/connect log file under %LOCALAPPDATA%\Jackalope\logs
 * (or custom logsDir), keeping only the last 20 install-*.log files.
 */
export function writeInstallLog({
  agentId,
  mode = 'install',
  command = '',
  exitCode = null,
  output = '',
  error = '',
  logsDir = getLogsDir(),
  now = new Date(),
  userProfile = homedir(),
  platform = process.platform,
  maxFiles = MAX_INSTALL_LOGS,
} = {}) {
  mkdirSync(logsDir, { recursive: true });
  const slug = sanitizeAgentSlug(agentId);
  const stamp = formatLogTimestamp(now);
  const filename = `install-${slug}-${stamp}.log`;
  const logFile = join(logsDir, filename);

  const redact = (val) => redactLogText(val, { userProfile, platform });
  const header = [
    `# Jackalope ${mode} log`,
    `Timestamp: ${(now instanceof Date ? now : new Date(now)).toISOString()}`,
    `Agent: ${slug}`,
    `Mode: ${mode}`,
    `Command: ${redact(command || '(none)')}`,
    `Exit code: ${exitCode === null || exitCode === undefined ? 'null' : String(exitCode)}`,
    ...(error ? [`Error: ${redact(error)}`] : []),
    '',
    '--- Output ---',
    redact(output || '(no output captured)'),
    '',
  ].join('\n');

  writeFileSync(logFile, header, 'utf8');
  pruneInstallLogs(logsDir, maxFiles);

  const lines = header.trim().split(/\r?\n/);
  const tail = lines.slice(-30).join('\n');
  return { logFile, filename, tail };
}
