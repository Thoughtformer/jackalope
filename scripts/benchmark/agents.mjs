import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { redactSecrets } from '../../src/guards.mjs';
import { redactUserProfile } from '../../src/version.mjs';

/**
 * Documented non-interactive CLI adapters for benchmarking.
 * Uses the least-permissive documented setting that allows edits inside a throwaway worktree.
 * NEVER uses --bare, --dangerously-skip-permissions, or any permission-bypass flag.
 */
export const AGENT_SPECS = Object.freeze({
  'claude-code': Object.freeze({
    id: 'claude-code',
    surfaceId: 'claude-code',
    binary: 'claude',
    interactiveOnly: false,
    buildArgs(access) {
      const mode = access === 'workspace-write' ? 'acceptEdits' : 'plan';
      return ['--print', '--output-format', 'json', '--permission-mode', mode];
    },
  }),
  codex: Object.freeze({
    id: 'codex',
    surfaceId: 'codex',
    binary: 'codex',
    interactiveOnly: false,
    buildArgs(access) {
      const sandbox = access === 'workspace-write' ? 'workspace-write' : 'read-only';
      return ['exec', '--sandbox', sandbox, '--json', '-'];
    },
  }),
  antigravity: Object.freeze({
    id: 'antigravity',
    surfaceId: 'gemini',
    binary: 'agy',
    interactiveOnly: false,
    buildArgs(access) {
      const mode = access === 'workspace-write' ? 'accept-edits' : 'plan';
      return ['--print', '--output-format', 'json', '--mode', mode, '--sandbox'];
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
  return AGENT_SPECS[id] || { id, surfaceId: id, binary: id, interactiveOnly: true, buildArgs: () => [] };
}

export function buildAgentCommand(agentName, { access = 'read-only' } = {}) {
  const spec = getAgentSpec(agentName);
  if (spec.interactiveOnly) {
    return { interactiveOnly: true, id: spec.id, binary: spec.binary, args: [], display: `${spec.binary} (interactive only)` };
  }
  const args = spec.buildArgs(access);
  return {
    interactiveOnly: false,
    id: spec.id,
    binary: spec.binary,
    args,
    display: `${spec.binary} ${args.join(' ')}`,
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
