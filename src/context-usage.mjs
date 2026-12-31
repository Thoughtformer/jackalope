// How full each agent's context window is, from the agent's own numbers only.
// Claude Code, Antigravity and Grok send them to a status line command; Codex logs them.
import { closeSync, fstatSync, mkdirSync, openSync, readdirSync, readFileSync, readSync, renameSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { classifyClaudeStatusLine } from './claude-usage.mjs';

export const CONTEXT_AGENTS = new Set(['claude', 'codex', 'agy', 'grok']);
export const CONTEXT_FILE_ENV = 'JACKALOPE_CONTEXT_FILE';
const DEFAULT_CLI_PATH = fileURLToPath(new URL('../bin/jackalope.mjs', import.meta.url));

const count = (value) => (typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null);

/** Status line JSON from Claude Code, Antigravity or Grok. Null when it carries no real number. */
export function parseContextPayload(payload) {
  const window = payload?.context_window;
  if (!window || typeof window !== 'object') return null;
  // Claude Code sends null or all zeros after /compact until the next reply, whatever the other fields say.
  const usage = window.current_usage;
  if (usage === null || (typeof usage === 'object' && Object.values(usage).every((v) => !v))) return null;
  // Grok names the live window context_tokens; its total_* fields do not exist.
  const tokens = count(window.context_tokens) ?? count(window.total_input_tokens);
  const size = count(window.context_window_size) || null;
  const percent = count(window.used_percentage) ?? (tokens !== null && size ? (tokens / size) * 100 : null);
  if (percent === null || (!tokens && !percent)) return null;
  return { tokens, windowSize: size, percent };
}

export function writeContextSnapshot(file, payload) {
  const context = parseContextPayload(payload);
  // An empty report after a real one means the window was cleared or compacted: the old number must go.
  if (!context && !(payload?.context_window && readContextSnapshot(file))) return null;
  mkdirSync(dirname(file), { recursive: true });
  const temporary = `${file}.${process.pid}.tmp`;
  writeFileSync(temporary, JSON.stringify(context ?? { reset: true }), 'utf8');
  renameSync(temporary, file);
  return context;
}

export function readContextSnapshot(file) {
  try {
    const value = JSON.parse(readFileSync(file, 'utf8'));
    return value?.reset === true || count(value?.percent) !== null ? value : null;
  } catch { return null; }
}

const rollouts = new Map();

function findRollout(directory, suffix, depth = 0) {
  let entries;
  try { entries = readdirSync(directory, { withFileTypes: true }); } catch { return null; }
  // Year, month and day folders: the newest is almost always the one wanted.
  entries.sort((a, b) => b.name.localeCompare(a.name, 'en', { numeric: true }));
  for (const entry of entries) {
    if (entry.isFile() && entry.name.endsWith(suffix)) return join(directory, entry.name);
    if (entry.isDirectory() && depth < 3) {
      const found = findRollout(join(directory, entry.name), suffix, depth + 1);
      if (found) return found;
    }
  }
  return null;
}

/** The last token count in a Codex session log. */
export function readCodexContext(conversationId, { env = process.env } = {}) {
  if (!/^[0-9a-f-]{36}$/i.test(conversationId ?? '')) return null;
  const root = join(env.CODEX_HOME || join(env.USERPROFILE || env.HOME || homedir(), '.codex'), 'sessions');
  const key = `${root}|${conversationId}`;
  const file = rollouts.get(key) ?? findRollout(root, `-${conversationId}.jsonl`);
  if (!file) return null;
  rollouts.set(key, file);
  let text;
  try {
    const handle = openSync(file, 'r');
    try {
      const size = fstatSync(handle).size;
      const length = Math.min(size, 256 * 1024);
      const buffer = Buffer.alloc(length);
      readSync(handle, buffer, 0, length, size - length);
      text = buffer.toString('utf8');
    } finally { closeSync(handle); }
  } catch { return null; }
  const lines = text.split('\n');
  for (let index = lines.length - 1; index >= 0; index--) {
    if (lines[index].includes('"type":"compacted"')) return { reset: true };
    if (!lines[index].includes('"token_count"')) continue;
    try {
      const info = JSON.parse(lines[index]).payload?.info;
      const tokens = count(info?.last_token_usage?.input_tokens);
      const windowSize = count(info?.model_context_window);
      if (tokens !== null && windowSize) return { tokens, windowSize, percent: (tokens / windowSize) * 100 };
    } catch {}
  }
  return null;
}

/** Runs under Git Bash, cmd or PowerShell, so the program name is never a quoted path. */
export function buildContextStatusCommand({ nodePath = process.execPath, cliPath = DEFAULT_CLI_PATH, usage = false } = {}) {
  const node = /\s/.test(nodePath) ? 'node' : nodePath.replace(/\\/g, '/');
  return `${node} "${cliPath.replace(/\\/g, '/')}" context-status${usage ? ' --usage' : ''}`;
}

function readStatusLine(file) {
  try { return JSON.parse(readFileSync(file, 'utf8'))?.statusLine; } catch { return undefined; }
}

/**
 * Extra launch arguments that make this one session report its context. Nothing saved is changed.
 * Returns null when the person has a status line of their own, which is never replaced.
 */
export function contextLaunchArgs(binary, { directory, projectRoot, env = process.env, nodePath, cliPath } = {}) {
  if (binary !== 'claude' && binary !== 'agy') return [];
  const home = env.USERPROFILE || env.HOME || homedir();
  let usage = false;
  if (binary === 'claude') {
    const userDir = env.CLAUDE_CONFIG_DIR || join(home, '.claude');
    const files = [join(userDir, 'settings.json'), join(projectRoot, '.claude', 'settings.json'), join(projectRoot, '.claude', 'settings.local.json')];
    const kinds = files.map((file) => classifyClaudeStatusLine(readStatusLine(file), { cliPath }).kind);
    if (kinds.includes('foreign')) return null;
    usage = kinds[0] === 'ours';
  } else {
    const own = readStatusLine(join(home, '.gemini', 'antigravity-cli', 'settings.json'));
    if (own?.command && own.enabled !== false) return null;
  }
  const statusLine = { type: 'command', command: buildContextStatusCommand({ nodePath, cliPath, usage }), ...(binary === 'agy' ? { enabled: true } : {}) };
  mkdirSync(directory, { recursive: true });
  const file = join(directory, `settings-${binary}${usage ? '-usage' : ''}.json`);
  writeFileSync(file, JSON.stringify({ statusLine }), 'utf8');
  return ['--settings', file];
}

const GROK_MARK = '# Added by Jackalope: context window meter';

export function grokConfigPath(env = process.env) {
  return join(env.GROK_HOME || join(env.USERPROFILE || env.HOME || homedir(), '.grok'), 'config.toml');
}

/** 'ours', 'foreign' (the person's own status line) or 'off'. */
export function inspectGrokStatusLine({ env = process.env } = {}) {
  let text = '';
  try { text = readFileSync(grokConfigPath(env), 'utf8'); } catch { return 'off'; }
  if (text.includes(GROK_MARK)) return 'ours';
  return /^\s*\[\s*ui\s*\.\s*status_line\b|^\s*(ui\.)?status_line\s*[.=]/m.test(text) ? 'foreign' : 'off';
}

/** Grok has no per-session setting, so this is written only when the person asks for it. */
export function setGrokStatusLine(on, { env = process.env, nodePath, cliPath } = {}) {
  const file = grokConfigPath(env);
  const state = inspectGrokStatusLine({ env });
  if (state === 'foreign') return { ok: false, state, reason: 'Your Grok config already has a status line, so it was left alone.' };
  // Grok on Windows reads a command holding quotes or arguments as a file name and cannot start it.
  const wrapper = process.platform === 'win32' ? join(dirname(file), 'jackalope-context.cmd') : null;
  const command = wrapper ? wrapper.replace(/\\/g, '/') : buildContextStatusCommand({ nodePath, cliPath });
  if (on && wrapper) {
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(wrapper, `@"${nodePath ?? process.execPath}" "${cliPath ?? DEFAULT_CLI_PATH}" context-status\r\n`, 'utf8');
  }
  const current = state === 'ours' && readFileSync(file, 'utf8').includes(`command = '${command}'`);
  if (on ? current : state === 'off') return { ok: true, state };
  let text = '';
  try {
    text = readFileSync(file, 'utf8');
    writeFileSync(`${file}.jackalope-backup`, text, 'utf8');
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
  const block = `${GROK_MARK}\n[ui.status_line]\ntype = "command"\ncommand = '${command}'\n`;
  const without = text.replace(new RegExp(`\\n?${GROK_MARK}\\r?\\n\\[ui\\.status_line\\]\\r?\\ntype = "command"\\r?\\ncommand = .*\\r?\\n?`), '');
  const next = on
    ? `${without}${without && !without.endsWith('\n') ? '\n' : ''}${without ? '\n' : ''}${block}`
    : without;
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, next, 'utf8');
  return { ok: true, state: on ? 'ours' : 'off' };
}
