import { execFile } from "node:child_process";
import { existsSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { isHeadlessActive } from "./agent-registry.mjs";
import { redactSecrets } from "./guards.mjs";
import { currentUsage, initialPreferences } from "./workflows.mjs";
const settled = new Set(['completed', 'verified']);
const terminal = new Set([...settled, 'failed', 'cancelled', 'interrupted']);
const timestamp = () => new Date().toISOString();
const makeError = (statusCode, message) => Object.assign(new Error(message), { statusCode });
const execute = promisify(execFile);
const baselineScript = fileURLToPath(new URL('./check-baseline.mjs', import.meta.url));

function isBuiltInNativeManifest(manifest) {
  return Boolean(manifest && manifest.source === 'builtin' && !manifest.headless);
}

function isManifestVerified(manifest) {
  if (!manifest) return false;
  if (isBuiltInNativeManifest(manifest)) return true;
  return isHeadlessActive(manifest);
}

// Reconcile a catalog entry against trusted manifests.
// Matches exact id, exact providerId, or the same CLI binary (e.g. catalog id
// "claude-code" and built-in/user id "claude" both use binary "claude").
// Prefers a verified manifest (user over built-in) so a merely present
// unverified built-in file never marks a card Ready.
function matchCatalogManifest(entry, registry) {
  const candidates = [];
  const seen = new Set();
  const add = (agent) => {
    if (!agent || seen.has(agent.id)) return;
    seen.add(agent.id);
    candidates.push(agent);
  };
  add(registry.byId.get(entry.id));
  add(registry.byProviderId.get(entry.providerId));
  for (const agent of registry.agents) {
    if (agent.binary && entry.binary && agent.binary === entry.binary) add(agent);
  }
  if (!candidates.length) return null;
  const rank = (agent) => (isManifestVerified(agent) ? 2 : 0) + (agent.source !== 'builtin' ? 1 : 0);
  candidates.sort((a, b) => rank(b) - rank(a));
  return candidates[0];
}

function hasDisabledManifest(entry) {
  const userAgentsDir = join(process.env.MUX_HOME || join(homedir(), '.mux'), 'agents');
  const ids = new Set(
    [entry.id, entry.providerId, entry.binary]
      .filter((value) => typeof value === 'string' && /^[a-z0-9][a-z0-9-]{0,47}$/.test(value)),
  );
  for (const candidateId of ids) {
    if (existsSync(join(userAgentsDir, `${candidateId}.json.disabled`))) return true;
  }
  return false;
}

function text(value, name, limit = 4000) {
  if (typeof value !== 'string' || !value.trim() || value.length > limit) {
    throw makeError(400, `${name} must contain 1–${limit} characters`);
  }
  return value.trim();
}

function redact(value) {
  return redactSecrets(value);
}

function localPath(root, path = '.') {
  if (typeof path !== 'string' || isAbsolute(path)) throw makeError(400, 'Use a workspace-relative path');
  const destination = resolve(root, path);
  const inside = (target) => {
    const fromRoot = relative(root, target);
    return !isAbsolute(fromRoot) && fromRoot !== '..' && !fromRoot.startsWith(`..${sep}`) &&
      !fromRoot.split(sep).some((part) => /^(?:\.git|\.jackalope|\.env(?:\..*)?)$/i.test(part));
  };
  if (!inside(destination) || !existsSync(destination)) throw makeError(400, 'Path is unavailable in the workspace');
  const real = realpathSync(destination);
  if (!inside(real)) throw makeError(400, 'Path leaves the workspace');
  return real;
}

function initialState() {
  return { notes: [], jobs: [], skills: [], events: [], observations: {}, preferences: { ...initialPreferences, chatBrowser: 'default' } };
}

function usageView(provider, jobs, observation, now) {
  const days = (length) => Array.from({ length }, (_, index) => {
    const day = new Date(now);
    day.setHours(0, 0, 0, 0);
    day.setDate(day.getDate() - (length - 1 - index));
    const next = new Date(day);
    next.setDate(day.getDate() + 1);
    const runs = jobs.flatMap((job) => job.attempts ?? []).filter((run) => {
      const when = Date.parse(run.startedAt);
      return run.providerId === provider.id && when >= +day && when < +next;
    });
    const tokens = runs.map((run) => run.tokens).filter(Number.isFinite);
    return { date: day.toISOString(), runs: runs.length, tokens: tokens.length ? tokens.reduce((a, b) => a + b, 0) : null };
  });
  const series = days(7);
  const current = currentUsage(observation, now);
  // An expired reading (for example after the app was closed for a while) must not blank the
  // meter: windows whose reset time is still ahead remain accurate, so keep showing them,
  // marked stale, until a fresh reading replaces them. Blocking logic still uses currentUsage().
  const survivingWindows = !current && observation
    ? (observation.windows ?? []).filter((window) => Date.parse(window.resetAt) > now)
    : [];
  const survivingRemaining = survivingWindows
    .map((window) => window.remainingPercent).filter(Number.isFinite);
  const recent = series.at(-1);
  const known = series.filter((item) => item.tokens !== null);
  return {
    providerId: provider.id, label: provider.label, day: recent, series,
    week: { runs: series.reduce((sum, item) => sum + item.runs, 0),
      tokens: known.length ? known.reduce((sum, item) => sum + item.tokens, 0) : null },
    remaining: current ? observation.remaining : (survivingRemaining.length ? Math.min(...survivingRemaining) : null),
    limited: current ? observation.limited : false,
    observedAt: observation?.observedAt ?? null, resetsAt: observation?.resetsAt ?? null,
    source: current ? observation.source : observation ? 'stale' : 'unknown',
    windows: current ? observation.windows ?? [] : survivingWindows,
  };
}

const CATALOG = [{ id: 'anthropic', label: 'Anthropic', repo: 'anthropics/skills', path: 'skills' }, { id: 'openai', label: 'OpenAI', repo: 'openai/skills', path: 'skills/.curated' }, { id: 'gemini', label: 'Google Gemini', repo: 'google-gemini/gemini-skills', path: 'auto' }];

export const CONTROL_SCHEMA_VERSION = 1;

export { settled, terminal, timestamp, makeError, execute, baselineScript, isBuiltInNativeManifest, isManifestVerified, matchCatalogManifest, hasDisabledManifest, text, redact, localPath, initialState, usageView, CATALOG };
