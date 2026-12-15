import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { redactSecrets } from '../../src/guards.mjs';
import { redactUserProfile } from '../../src/version.mjs';

export const BENCHMARK_TASK_RELPATH = '.benchmark/TASK.md';
export const BENCHMARK_SHORT_PROMPT = 'Follow the instructions in .benchmark/TASK.md and then stop.';

const CODEX_WRITE_DEV_INSTRUCTIONS = 'developer_instructions="Single-turn automated benchmark. Ignore any global plan-first or fresh-session rules; apply requested file edits directly in this turn."';
const CODEX_RO_DEV_INSTRUCTIONS = 'developer_instructions="Single-turn automated benchmark. Ignore any global plan-first or fresh-session rules; answer directly in this turn."';

export const CAPABILITY_SETS = Object.freeze({
  'workspace-write': 'read files, edit files inside worktree, run only node --test',
  'read-only': 'read files only (no edits, no shell commands)',
});

function quoteArgForDisplay(arg) {
  const str = String(arg);
  if (!/[\s"'=]/.test(str)) return str;
  if (str.startsWith('--print=')) {
    const val = str.slice('--print='.length);
    return `--print="${val.replace(/"/g, '\\"')}"`;
  }
  return `"${str.replace(/"/g, '\\"')}"`;
}

export function formatCommandDisplay(binary, args) {
  return [binary, ...args.map(quoteArgForDisplay)].join(' ');
}

/**
 * Pure argument builder for Claude Code (`claude --help`).
 * Passes each tool list as ONE comma-separated value and delivers the prompt on stdin
 * (never places a positional prompt after variadic `--allowedTools`/`--tools`).
 * Never uses `--bare` or permission-bypass flags.
 */
export function buildClaudeCodeArgs(access = 'read-only') {
  if (access === 'workspace-write') {
    return [
      '--print',
      '--output-format', 'json',
      '--safe-mode',
      '--no-session-persistence',
      '--permission-mode', 'acceptEdits',
      '--permission-prompts', 'none',
      '--tools', 'Read,Edit,Write,Glob,Grep,Bash',
      '--allowedTools', 'Read,Edit,Write,Glob,Grep,Bash(node --test *)',
    ];
  }
  return [
    '--print',
    '--output-format', 'json',
    '--safe-mode',
    '--no-session-persistence',
    '--permission-mode', 'plan',
    '--permission-prompts', 'none',
    '--tools', 'Read,Glob,Grep',
    '--allowedTools', 'Read,Glob,Grep',
  ];
}

/**
 * Pure argument builder for Codex (`codex exec --help`).
 * Keeps user Windows sandbox config intact (does NOT pass `--ignore-user-config`),
 * uses `--ephemeral --ignore-rules` plus `-c developer_instructions=...` to prevent
 * global plan-first instructions from blocking single-turn edits, and reads the prompt on stdin (`-`).
 */
export function buildCodexArgs(access = 'read-only') {
  const isWrite = access === 'workspace-write';
  return [
    'exec',
    '--sandbox', isWrite ? 'workspace-write' : 'read-only',
    '--ephemeral',
    '--ignore-rules',
    '-c', isWrite ? CODEX_WRITE_DEV_INSTRUCTIONS : CODEX_RO_DEV_INSTRUCTIONS,
    '--json',
    '-',
  ];
}

/**
 * Pure argument builder for Antigravity (`agy --help`).
 * Attaches the short prompt directly to `--print=<prompt>` and places `--output-format json`
 * before it so `--print` never consumes another flag as its prompt.
 */
export function buildAntigravityArgs(access = 'read-only', shortPrompt = BENCHMARK_SHORT_PROMPT) {
  const mode = access === 'workspace-write' ? 'accept-edits' : 'plan';
  return [
    '--output-format', 'json',
    '--mode', mode,
    '--sandbox',
    '--disable-slash-commands',
    `--print=${shortPrompt}`,
  ];
}

/**
 * Documented non-interactive CLI adapters for benchmarking.
 * Uses the least-permissive documented setting for each capability set.
 */
export const AGENT_SPECS = Object.freeze({
  'claude-code': Object.freeze({
    id: 'claude-code',
    surfaceId: 'claude-code',
    binary: 'claude',
    interactiveOnly: false,
    promptDelivery: 'stdin',
    buildArgs: buildClaudeCodeArgs,
    capabilityGap() {
      return null;
    },
  }),
  codex: Object.freeze({
    id: 'codex',
    surfaceId: 'codex',
    binary: 'codex',
    interactiveOnly: false,
    promptDelivery: 'stdin',
    buildArgs: buildCodexArgs,
    capabilityGap(access) {
      if (access === 'workspace-write') {
        return 'Codex --sandbox workspace-write allows general local shell commands inside the workspace (cannot restrict shell execution strictly to node --test *)';
      }
      return 'Codex --sandbox read-only allows read-only shell commands (not strictly file-read tools only)';
    },
  }),
  antigravity: Object.freeze({
    id: 'antigravity',
    surfaceId: 'gemini',
    binary: 'agy',
    interactiveOnly: false,
    promptDelivery: 'arg-file',
    buildArgs: buildAntigravityArgs,
    capabilityGap(access) {
      if (access === 'workspace-write') {
        return 'Antigravity has no documented per-command tool allowlist flag (cannot allow only node --test * without broader shell permissions)';
      }
      return null;
    },
  }),
});

export function normalizeAgentName(name) {
  const clean = String(name || '').trim().toLowerCase();
  if (clean === 'claude' || clean === 'claude-code') return 'claude-code';
  if (clean === 'agy' || clean === 'antigravity') return 'antigravity';
  return clean;
}

export function getAgentSpec(name) {
  const id = normalizeAgentName(name);
  return AGENT_SPECS[id] || {
    id,
    surfaceId: id,
    binary: id,
    interactiveOnly: true,
    promptDelivery: 'none',
    buildArgs: () => [],
    capabilityGap: () => 'Agent is interactive only (no documented non-interactive mode)',
  };
}

export function buildAgentCommand(agentName, { access = 'read-only', taskPrompt = null, shortPrompt = BENCHMARK_SHORT_PROMPT } = {}) {
  const spec = getAgentSpec(agentName);
  const capabilitySet = CAPABILITY_SETS[access] || CAPABILITY_SETS['read-only'];
  if (spec.interactiveOnly) {
    return {
      interactiveOnly: true,
      id: spec.id,
      binary: spec.binary,
      args: [],
      promptDelivery: 'none',
      stdinPrompt: null,
      capabilitySet,
      capabilityGap: spec.capabilityGap(access),
      display: `${spec.binary} (interactive only)`,
    };
  }
  const args = spec.buildArgs(access, shortPrompt);
  const stdinPrompt = spec.promptDelivery === 'stdin' ? (taskPrompt ?? shortPrompt) : null;
  return {
    interactiveOnly: false,
    id: spec.id,
    binary: spec.binary,
    args,
    promptDelivery: spec.promptDelivery,
    stdinPrompt,
    capabilitySet,
    capabilityGap: spec.capabilityGap(access),
    display: formatCommandDisplay(spec.binary, args),
  };
}

export function safeChildEnv(baseEnv = process.env) {
  const env = { ...baseEnv };
  for (const key of [
    'OPENAI_API_KEY', 'OPENAI_BASE_URL', 'CODEX_API_KEY', 'ANTHROPIC_API_KEY',
    'ANTIGRAVITY_API_KEY', 'GEMINI_API_KEY', 'GOOGLE_API_KEY', 'GOOGLE_APPLICATION_CREDENTIALS',
    'XAI_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'CLAUDE_CODE_OAUTH_TOKEN',
  ]) {
    delete env[key];
  }
  env.AGY_CLI_DISABLE_AUTO_UPDATE = 'true';
  env.DISABLE_AUTOUPDATER = '1';
  env.NO_UPDATE_NOTIFIER = '1';
  return env;
}

export function redactBenchmarkText(text, { userProfile = homedir(), platform = process.platform } = {}) {
  return redactSecrets(redactUserProfile(String(text || ''), userProfile, platform));
}

export function probeAgentVersion(binary) {
  try {
    const out = execFileSync(binary, ['--version'], {
      timeout: 5000,
      windowsHide: true,
      encoding: 'utf8',
      env: safeChildEnv(),
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    return String(out || '').split(/\r?\n/).find((l) => l.trim())?.trim().slice(0, 120) || null;
  } catch {
    return null;
  }
}

/**
 * Extract tokens/cost ONLY when the CLI reports them in its own documented JSON output.
 * Never estimates; returns null when absent.
 */
export function parseCliMetrics(agentId, stdout) {
  const raw = String(stdout || '').trim();
  if (!raw) return { outputText: '', tokens: null, costUsd: null };

  // Try single JSON object (Claude Code --output-format json, Antigravity --output-format json)
  if (raw.startsWith('{')) {
    try {
      const obj = JSON.parse(raw);
      const usage = obj.usage || obj.stats?.usage || null;
      const tokens = usage && (typeof usage.input_tokens === 'number' || typeof usage.output_tokens === 'number')
        ? {
            input: typeof usage.input_tokens === 'number' ? usage.input_tokens : null,
            output: typeof usage.output_tokens === 'number' ? usage.output_tokens : null,
          }
        : null;
      const costUsd = typeof obj.total_cost_usd === 'number' ? obj.total_cost_usd : (typeof obj.cost_usd === 'number' ? obj.cost_usd : null);
      const outputText = typeof obj.result === 'string'
        ? obj.result
        : (typeof obj.response === 'string' ? obj.response : (typeof obj.text === 'string' ? obj.text : raw));
      return { outputText, tokens, costUsd };
    } catch {}
  }

  // Try NDJSON stream (Codex exec --json)
  let lastText = '';
  let tokens = null;
  let costUsd = null;
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed.startsWith('{')) continue;
    try {
      const ev = JSON.parse(trimmed);
      if (typeof ev.text === 'string') lastText = ev.text;
      else if (typeof ev.item?.text === 'string') lastText = ev.item.text;
      else if (typeof ev.message?.content === 'string') lastText = ev.message.content;
      const u = ev.usage || ev.turn?.usage;
      if (u && (typeof u.input_tokens === 'number' || typeof u.output_tokens === 'number')) {
        tokens = {
          input: typeof u.input_tokens === 'number' ? u.input_tokens : null,
          output: typeof u.output_tokens === 'number' ? u.output_tokens : null,
        };
      }
      if (typeof ev.total_cost_usd === 'number') costUsd = ev.total_cost_usd;
    } catch {}
  }
  return { outputText: lastText || raw, tokens, costUsd };
}

/**
 * Read remaining usage percentage ONLY from Jackalope's own local usage snapshot file
 * (never from any agent credential file). Returns null if no snapshot is present.
 */
export function readAgentRemainingUsage(agentName, { usageSnapshotPath } = {}) {
  const id = normalizeAgentName(agentName);
  const muxHome = process.env.MUX_HOME || join(homedir(), '.mux');
  const file = usageSnapshotPath || (id === 'claude-code' ? join(muxHome, 'claude-rate-limits.json') : null);
  if (!file || !existsSync(file)) return null;
  try {
    const parsed = JSON.parse(readFileSync(file, 'utf8'));
    const nowSec = Math.floor(Date.now() / 1000);
    const windows = [];
    for (const key of ['five_hour', 'seven_day']) {
      const w = parsed?.rate_limits?.[key] || parsed?.[key];
      if (!w || typeof w.used_percentage !== 'number') continue;
      if (typeof w.resets_at === 'number' && w.resets_at <= nowSec) continue;
      windows.push(Math.max(0, Math.min(100, 100 - w.used_percentage)));
    }
    if (typeof parsed?.remainingPercent === 'number') windows.push(parsed.remainingPercent);
    return windows.length ? Math.min(...windows) : null;
  } catch {
    return null;
  }
}
