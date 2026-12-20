import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { providerInvocation, readProviderQuota, runProvider } from '../providers.mjs';
import { loadTrustedRegistry, isHeadlessActive } from '../agent-registry.mjs';
import {
  assertValidEnvelope,
  failureReportPath,
  renderEnvelopeMessage,
} from './envelope.mjs';
import {
  defaultKitStoreDir,
  defaultRepoKitDir,
  prelaunchCheck,
} from './kit.mjs';
import {
  appendLedgerRow,
  readFailureReport,
} from './ledger.mjs';

export { appendLedgerRow };

const SIGNALS = new Set(['trivial', 'normal', 'architectural', 'hardest_bug']);
const ARCH_GOAL_RE = /\b(cross-?cutting|architectur(?:e|al)|whole[- ]repo|system[- ]wide|multi[- ]module)\b/i;
const LINT_OR_FORMAT_RE = /\b(lint|format|fmt|prettier|eslint|biome|stylelint)\b/i;
const GLOB_CHAR_RE = /[*?[\]{}]/;

function stripTomlComment(line) {
  let quote = null;
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i];
    if (quote) {
      if (ch === '\\' && quote === '"') {
        i += 1;
        continue;
      }
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
    } else if (ch === '#') {
      return line.slice(0, i).trimEnd();
    }
  }
  return line.trimEnd();
}

function splitTopLevel(text, delimiter = ',') {
  const items = [];
  let current = '';
  let quote = null;
  let bracketDepth = 0;
  let braceDepth = 0;

  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (quote) {
      current += ch;
      if (ch === '\\' && quote === '"' && i + 1 < text.length) {
        current += text[i + 1];
        i += 1;
        continue;
      }
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      current += ch;
    } else if (ch === '[') {
      bracketDepth += 1;
      current += ch;
    } else if (ch === ']') {
      bracketDepth = Math.max(0, bracketDepth - 1);
      current += ch;
    } else if (ch === '{') {
      braceDepth += 1;
      current += ch;
    } else if (ch === '}') {
      braceDepth = Math.max(0, braceDepth - 1);
      current += ch;
    } else if (ch === delimiter && bracketDepth === 0 && braceDepth === 0) {
      if (current.trim()) items.push(current.trim());
      current = '';
    } else {
      current += ch;
    }
  }
  if (current.trim()) items.push(current.trim());
  return items;
}

function balanceDelta(text) {
  let quote = null;
  let delta = 0;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (quote) {
      if (ch === '\\' && quote === '"') {
        i += 1;
        continue;
      }
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === '"' || ch === "'") quote = ch;
    else if (ch === '[' || ch === '{') delta += 1;
    else if (ch === ']' || ch === '}') delta -= 1;
  }
  return delta;
}

function unquoteTomlKey(raw) {
  const key = raw.trim();
  if (key.startsWith('"') && key.endsWith('"') && key.length >= 2) {
    try { return JSON.parse(key); } catch { return key.slice(1, -1); }
  }
  if (key.startsWith("'") && key.endsWith("'") && key.length >= 2) {
    return key.slice(1, -1);
  }
  return key;
}

function parseTomlValue(raw) {
  const value = raw.trim();
  if (value === 'true') return true;
  if (value === 'false') return false;
  if (/^-?\d+(?:\.\d+)?$/.test(value)) return Number(value);

  if (value.startsWith('"') && value.endsWith('"') && value.length >= 2) {
    return JSON.parse(value);
  }
  if (value.startsWith("'") && value.endsWith("'") && value.length >= 2) {
    return value.slice(1, -1);
  }
  if (value.startsWith('[') && value.endsWith(']')) {
    const inner = value.slice(1, -1).trim();
    if (!inner) return [];
    return splitTopLevel(inner, ',').map((item) => parseTomlValue(item));
  }
  if (value.startsWith('{') && value.endsWith('}')) {
    const inner = value.slice(1, -1).trim();
    if (!inner) return {};
    const table = {};
    for (const pair of splitTopLevel(inner, ',')) {
      const eq = pair.indexOf('=');
      if (eq === -1) continue;
      const key = unquoteTomlKey(pair.slice(0, eq));
      const val = pair.slice(eq + 1).trim();
      table[key] = parseTomlValue(val);
    }
    return table;
  }
  return value;
}

function setSectionTarget(root, dottedSection) {
  let target = root;
  const parts = splitTopLevel(dottedSection, '.').map(unquoteTomlKey).filter(Boolean);
  for (const part of parts) {
    if (Array.isArray(target[part]) && target[part].length > 0) {
      target = target[part][target[part].length - 1];
      continue;
    }
    if (!target[part] || typeof target[part] !== 'object') {
      target[part] = {};
    }
    target = target[part];
  }
  return target;
}

export function parseRoutingToml(tomlText) {
  const lines = String(tomlText ?? '').replace(/\r\n/g, '\n').split('\n');
  const root = {};
  let currentTarget = root;
  let pendingKey = null;
  let pendingValue = '';
  let pendingBalance = 0;

  for (const rawLine of lines) {
    const line = stripTomlComment(rawLine).trim();
    if (!line) continue;

    if (pendingKey !== null) {
      pendingValue += ` ${line}`;
      pendingBalance += balanceDelta(line);
      if (pendingBalance <= 0) {
        currentTarget[pendingKey] = parseTomlValue(pendingValue);
        pendingKey = null;
        pendingValue = '';
        pendingBalance = 0;
      }
      continue;
    }

    if (line.startsWith('[[') && line.endsWith(']]')) {
      const name = line.slice(2, -2).trim();
      if (!Array.isArray(root[name])) root[name] = [];
      const item = {};
      root[name].push(item);
      currentTarget = item;
      continue;
    }

    if (line.startsWith('[') && line.endsWith(']')) {
      const section = line.slice(1, -1).trim();
      currentTarget = setSectionTarget(root, section);
      continue;
    }

    const eq = line.indexOf('=');
    if (eq === -1) continue;
    const key = unquoteTomlKey(line.slice(0, eq));
    const val = line.slice(eq + 1).trim();
    const delta = balanceDelta(val);
    if (delta > 0) {
      pendingKey = key;
      pendingValue = val;
      pendingBalance = delta;
    } else {
      currentTarget[key] = parseTomlValue(val);
    }
  }

  return root;
}

export function parseRoutingMarkdown(markdownText) {
  const normalized = String(markdownText ?? '').replace(/\r\n/g, '\n');
  const match = /```toml\s*\n([\s\S]*?)```/.exec(normalized);
  if (!match) {
    throw new Error('ROUTING.md does not contain a ```toml``` configuration block');
  }
  return parseRoutingToml(match[1]);
}

export async function loadRoutingConfig({
  kitDir = defaultKitStoreDir(),
  routingPath = null,
} = {}) {
  const candidates = routingPath
    ? [routingPath]
    : [path.join(kitDir, 'ROUTING.md'), path.join(defaultRepoKitDir(), 'ROUTING.md')];

  for (const candidate of candidates) {
    try {
      const content = await fs.readFile(candidate, 'utf8');
      return parseRoutingMarkdown(content);
    } catch (error) {
      if (error?.code !== 'ENOENT') throw error;
    }
  }
  throw new Error(`Could not find ROUTING.md in ${candidates.join(' or ')}`);
}

export function defaultAccountsFile() {
  const base = process.env.MUX_HOME || path.join(os.homedir(), '.mux');
  return path.join(base, 'accounts.toml');
}

function parseAccountsContent(content) {
  const trimmed = String(content ?? '').replace(/^\uFEFF/, '').trim();
  if (!trimmed) return [];
  let parsed;
  try {
    parsed = parseRoutingToml(trimmed);
  } catch (cause) {
    throw Object.assign(new Error('Malformed accounts.toml'), { code: 'EACCOUNT_PARSE', cause });
  }
  const hasNonCommentLines = trimmed.split(/\r?\n/).some((line) => {
    const clean = line.trim();
    return clean && !clean.startsWith('#');
  });
  if (hasNonCommentLines && (!Array.isArray(parsed.account) || parsed.account.some((entry) => typeof entry?.id !== 'string' || !/^[\w-]+$/.test(entry.id)))) {
    throw Object.assign(new Error('Malformed accounts.toml'), { code: 'EACCOUNT_PARSE' });
  }
  return Array.isArray(parsed.account) ? parsed.account : [];
}

export async function readAccountsSafe(accountsFile = defaultAccountsFile()) {
  let content;
  try {
    content = await fs.readFile(accountsFile, 'utf8');
  } catch (error) {
    if (error?.code === 'ENOENT') return [];
    throw error;
  }
  try {
    return parseAccountsContent(content);
  } catch (error) {
    if (error?.code !== 'EACCOUNT_PARSE') throw error;
    const corruptCopy = `${accountsFile}.corrupt-${Date.now()}`;
    try { await fs.rename(accountsFile, corruptCopy); } catch {}
    try {
      const backupText = await fs.readFile(`${accountsFile}.bak`, 'utf8');
      const recovered = parseAccountsContent(backupText);
      try { await fs.writeFile(accountsFile, backupText, 'utf8'); } catch {}
      return recovered;
    } catch {
      return [];
    }
  }
}

export function parseRouteSpec(spec) {
  if (spec && typeof spec === 'object') {
    if (!spec.engine || !spec.tier) {
      throw new Error('Route object must specify both engine and tier');
    }
    return {
      engine: String(spec.engine),
      tier: String(spec.tier),
      attempt: Number.isInteger(spec.attempt) && spec.attempt > 0 ? spec.attempt : 1,
    };
  }
  if (typeof spec === 'string' && spec.includes(':')) {
    const colon = spec.indexOf(':');
    const engine = spec.slice(0, colon).trim();
    const tier = spec.slice(colon + 1).trim();
    if (!engine || !tier) throw new Error(`Invalid route spec: ${spec}`);
    return { engine, tier, attempt: 1 };
  }
  throw new Error(`Invalid route spec: ${String(spec)}`);
}

export function resolveTierSpec(routingConfig, engine, tierName) {
  const engineCfg = routingConfig?.engines?.[engine];
  if (!engineCfg) {
    return {
      engine,
      tier: tierName,
      cmd: engine === 'chat' ? null : engine,
      model: null,
      effort: null,
    };
  }
  const tier = (engineCfg.tiers || []).find((item) => item.name === tierName);
  if (!tier) {
    throw new Error(`Unknown tier "${tierName}" for engine "${engine}"`);
  }
  return {
    engine,
    tier: tier.name,
    cmd: engineCfg.cmd || engine,
    model: tier.model || null,
    effort: tier.effort || null,
  };
}

function isConcreteSingleFile(ownOnly) {
  if (!Array.isArray(ownOnly) || ownOnly.length !== 1) return false;
  const entry = String(ownOnly[0] ?? '').trim();
  if (!entry) return false;
  if (GLOB_CHAR_RE.test(entry)) return false;
  if (entry.endsWith('/') || entry.endsWith('\\')) return false;
  return true;
}

function isOnlyLintOrFormat(acceptance) {
  if (!Array.isArray(acceptance) || acceptance.length === 0) return true;
  return acceptance.every((cmd) => LINT_OR_FORMAT_RE.test(String(cmd)));
}

function countDistinctRoots(ownOnly) {
  const dirs = new Set();
  for (const raw of ownOnly) {
    const normalized = String(raw).replace(/\\/g, '/').replace(/\/+$/, '');
    const parts = normalized.split('/').filter(Boolean);
    if (parts.length <= 1) {
      dirs.add(normalized);
    } else {
      dirs.add(parts.slice(0, -1).join('/'));
    }
  }
  return dirs.size;
}

export function classifyEnvelope(envelope) {
  if (typeof envelope.signal === 'string' && SIGNALS.has(envelope.signal)) {
    return { signal: envelope.signal, reason: `explicit signal "${envelope.signal}"` };
  }

  const tags = Array.isArray(envelope.tags) ? envelope.tags : [];
  if (tags.includes('hardest_bug') || envelope.hardest_bug === true || envelope.prior_tier_failed === true) {
    return { signal: 'hardest_bug', reason: 'tagged hardest_bug or prior tier failed' };
  }

  const ownOnly = Array.isArray(envelope.own_only) ? envelope.own_only : [];
  if (ownOnly.length > 3 || countDistinctRoots(ownOnly) > 3) {
    return { signal: 'architectural', reason: `own_only spans ${ownOnly.length} paths` };
  }
  if (typeof envelope.goal === 'string' && ARCH_GOAL_RE.test(envelope.goal)) {
    return { signal: 'architectural', reason: 'goal indicates cross-cutting/architectural change' };
  }

  if (isConcreteSingleFile(ownOnly) && isOnlyLintOrFormat(envelope.acceptance)) {
    return { signal: 'trivial', reason: 'single named file with no acceptance beyond lint/format' };
  }

  return { signal: 'normal', reason: 'default classification' };
}

function checkEngineCap(engine, {
  cappedEngines = null,
  exhaustedEngines = null,
  accounts = [],
  now = new Date(),
} = {}) {
  const nowMs = now instanceof Date ? now.getTime() : Date.parse(now);
  const cappedSet = cappedEngines instanceof Set
    ? cappedEngines
    : new Set(Array.isArray(cappedEngines) ? cappedEngines : []);
  const exhaustedSet = exhaustedEngines instanceof Set
    ? exhaustedEngines
    : new Set(Array.isArray(exhaustedEngines) ? exhaustedEngines : []);

  if (exhaustedSet.has(engine)) {
    return { capped: true, reason: 'quota marked exhausted' };
  }
  if (cappedSet.has(engine)) {
    return { capped: true, reason: 'marked capped' };
  }

  const matching = (Array.isArray(accounts) ? accounts : []).filter(
    (acct) => acct && acct.provider === engine,
  );
  if (matching.length > 0) {
    const uncapped = matching.some((acct) => {
      if (!acct.capped_until) return true;
      const untilMs = Date.parse(acct.capped_until);
      return !Number.isFinite(untilMs) || untilMs <= nowMs;
    });
    if (!uncapped) {
      const latest = matching
        .map((acct) => acct.capped_until)
        .filter(Boolean)
        .sort()
        .at(-1);
      return { capped: true, reason: `account capped_until ${latest}` };
    }
  }

  return { capped: false, reason: null };
}

/**
 * Chooses the engine and tier for an envelope. A swarm envelope goes to the configured coordinator
 * (agy:neon-high) only when a swarm would actually pay for itself: Build work, enough independent
 * owned paths, acceptance criteria to prove it, and a coordinator that has usage left. Otherwise
 * the normal route is used and the result says the swarm was dropped and why, so the prompt never
 * tells an engine to swarm when it cannot.
 */
export function selectRoute(envelope, routingConfig, options = {}) {
  assertValidEnvelope(envelope);
  if (envelope.swarm !== true) return { ...selectBaseRoute(envelope, routingConfig, options), swarm: false };
  const settings = routingConfig?.swarm ?? {};
  const minimum = Number(settings.min_independent_subtasks ?? 3);
  const ownOnly = Array.isArray(envelope.own_only) ? envelope.own_only : [];
  const acceptance = Array.isArray(envelope.acceptance) ? envelope.acceptance : [];
  let dropped = null;
  if (envelope.route) dropped = 'an explicit route was given';
  else if (envelope.type !== 'Build') dropped = `${envelope.type} work is never swarmed`;
  else if (!settings.coordinator) dropped = 'no swarm coordinator is configured';
  else if (ownOnly.length < minimum) dropped = `it owns ${ownOnly.length} path(s) and a swarm needs ${minimum} or more`;
  else if (settings.requires_verify_command !== false && acceptance.length === 0) dropped = 'there is no acceptance check to verify the result';
  if (!dropped) {
    const parsed = parseRouteSpec(settings.coordinator);
    const blocked = (() => {
      try { mapEngineToProviderId(parsed.engine, options.registry ?? loadTrustedRegistry()); } catch (error) { return error.message; }
      const cap = checkEngineCap(parsed.engine, options);
      return cap.capped ? `the coordinator is ${cap.reason}` : null;
    })();
    if (blocked) dropped = blocked;
    else {
      const resolved = resolveTierSpec(routingConfig, parsed.engine, parsed.tier);
      return {
        ...resolved,
        spec: `${resolved.engine}:${resolved.tier}`,
        attempt: 1,
        signal: 'swarm',
        switched: false,
        swarm: true,
        workerTier: settings.worker_tier ?? null,
        reason: `swarm: ${ownOnly.length} independent paths, coordinated by ${resolved.engine}:${resolved.tier}`,
      };
    }
  }
  const base = selectBaseRoute(envelope, routingConfig, options);
  return { ...base, swarm: false, swarmDropped: dropped, reason: `${base.reason}; swarm dropped because ${dropped}` };
}

function selectBaseRoute(envelope, routingConfig, options = {}) {
  assertValidEnvelope(envelope);
  const registry = options.registry ?? loadTrustedRegistry();
  const checked = (route) => {
    if (route.engine === 'chat') return route;
    try { mapEngineToProviderId(route.engine, registry); return route; }
    catch (error) { return { ...route, status: 'blocked', reason: error.message }; }
  };

  if (envelope.route) {
    const parsed = parseRouteSpec(envelope.route);
    const resolved = resolveTierSpec(routingConfig, parsed.engine, parsed.tier);
    return checked({
      ...resolved,
      spec: `${resolved.engine}:${resolved.tier}`,
      attempt: parsed.attempt,
      signal: null,
      switched: false,
      reason: 'explicit envelope.route',
    });
  }

  const { signal, reason: signalReason } = classifyEnvelope(envelope);
  const preRouteSpec = routingConfig?.pre_route?.[signal];
  if (preRouteSpec) {
    const parsed = parseRouteSpec(preRouteSpec);
    const resolved = resolveTierSpec(routingConfig, parsed.engine, parsed.tier);
    return checked({
      ...resolved,
      spec: `${resolved.engine}:${resolved.tier}`,
      attempt: 1,
      signal,
      switched: false,
      reason: `pre_route.${signal} (${signalReason})`,
    });
  }

  const candidates = routingConfig?.routes?.[envelope.type];
  if (!Array.isArray(candidates) || candidates.length === 0) {
    throw new Error(`No route configured for task type "${envelope.type}"`);
  }

  const primaryParsed = parseRouteSpec(candidates[0]);
  const primaryError = checked({ engine: primaryParsed.engine });
  if (primaryError.status === 'blocked') return primaryError;
  const capStatus = checkEngineCap(primaryParsed.engine, options);
  let skippedOverflow = '';
  if (capStatus.capped && candidates[1]) {
    const overflowParsed = parseRouteSpec(candidates[1]);
    const overflowCheck = checked({ engine: overflowParsed.engine });
    if (overflowCheck.status === 'blocked') skippedOverflow = `; skipped overflow: ${overflowCheck.reason}`;
    else {
      const resolved = resolveTierSpec(routingConfig, overflowParsed.engine, overflowParsed.tier);
      return {
        ...resolved,
        spec: `${resolved.engine}:${resolved.tier}`,
        attempt: 1,
        signal,
        switched: true,
        reason: `overflow to ${resolved.engine}:${resolved.tier} because ${primaryParsed.engine} is ${capStatus.reason}`,
      };
    }
  }

  const resolved = resolveTierSpec(routingConfig, primaryParsed.engine, primaryParsed.tier);
  return {
    ...resolved,
    spec: `${resolved.engine}:${resolved.tier}`,
    attempt: 1,
    signal,
    switched: false,
    reason: `routes.${envelope.type}[0] (signal: ${signal}, ${signalReason})${skippedOverflow}`,
  };
}

export function mapEngineToProviderId(engine, registry = loadTrustedRegistry()) {
  const manifest = registry.byId.get(engine);
  if (manifest && (engine === 'codex' || engine === 'agy' || isHeadlessActive(manifest))) return manifest.providerId;
  throw new Error(`Engine "${engine}" has no executable headless adapter; see GUIDE §5.2`);
}

// A swarm's tool calls and turns include its workers', so the default caps grow with the number of
// workers. A cap the envelope sets explicitly is respected exactly as written.
const SWARM_TURNS_PER_WORKER = 5;
const SWARM_TOOL_CALLS_PER_WORKER = 15;

export function resolveEffectiveCaps(envelope, routingConfig) {
  const defaults = routingConfig?.caps?.[envelope.type] || {};
  const workers = envelope.swarm === true && Array.isArray(envelope.own_only) ? envelope.own_only.length : 0;
  const grown = (value, extra) => (value === undefined || value === null ? null : value + extra * workers);
  return {
    max_turns: envelope.caps?.max_turns ?? grown(defaults.max_turns, SWARM_TURNS_PER_WORKER),
    max_tool_calls: envelope.caps?.max_tool_calls ?? grown(defaults.max_tool_calls, SWARM_TOOL_CALLS_PER_WORKER),
    max_minutes: envelope.caps?.max_minutes ?? defaults.max_minutes ?? null,
  };
}

export function buildEngineInvocation(route, envelope, renderedPrompt, registry = loadTrustedRegistry()) {
  const providerId = mapEngineToProviderId(route.engine, registry);
  const access = envelope.type === 'Explore' || envelope.type === 'Review'
    ? 'read-only'
    : 'workspace-write';
  const invocation = providerInvocation({
    providerId,
    prompt: renderedPrompt,
    model: route.model || undefined,
    effort: route.effort || undefined,
    access,
    registry,
  });
  return {
    providerId,
    engine: route.engine,
    tier: route.tier,
    cmd: route.cmd,
    model: route.model,
    effort: route.effort,
    access,
    args: invocation.args,
    input: invocation.input,
  };
}

export function computeCostUnits({
  turns = null,
  toolCalls = null,
  minutes = 0,
  quotaBefore = null,
  quotaAfter = null,
  engine = 'codex',
  routingConfig = null,
} = {}) {
  if (Number.isFinite(quotaBefore) && Number.isFinite(quotaAfter)) {
    return Number(Math.max(0, quotaBefore - quotaAfter).toFixed(2));
  }
  const weights = routingConfig?.defaults?.cost_unit_weights || {};
  const weight = Number.isFinite(weights[engine]) ? weights[engine] : 1.0;
  const raw = ((turns ?? 0) + (toolCalls ?? 0) / 2 + (minutes ?? 0) / 2) * weight;
  return Number(raw.toFixed(2));
}

async function readQuotaPercentSafe(providerId, model, quotaReader) {
  if (typeof quotaReader !== 'function') return null;
  try {
    const reading = await quotaReader(providerId, { refresh: true, model: model || '' });
    if (reading && reading.status === 'known' && Number.isFinite(reading.remainingPercent)) {
      return reading.remainingPercent;
    }
  } catch {
    // Fallback to null; interactive prompt can supply it.
  }
  return null;
}

export async function launchTask(envelope, {
  projectDir = process.cwd(),
  routingConfig = null,
  kitDir = defaultKitStoreDir(),
  accountsFile = defaultAccountsFile(),
  accounts = undefined,
  cappedEngines = null,
  exhaustedEngines = null,
  now = () => new Date(),
  prelaunch = {},
  runner = runProvider,
  quotaReader = readProviderQuota,
  onEvent = null,
  onHalt = null,
  askQuota = null,
  writeLedger = true,
  maxDurationMs = null,
  registry = loadTrustedRegistry({ stateDir: path.join(projectDir, '.jackalope') }),
} = {}) {
  assertValidEnvelope(envelope);
  const resolvedProjectDir = path.resolve(projectDir);
  const config = routingConfig || await loadRoutingConfig({ kitDir });
  const loadedAccounts = accounts !== undefined ? accounts : await readAccountsSafe(accountsFile);
  const currentNow = typeof now === 'function' ? now() : now;

  if (prelaunch !== false) {
    const check = typeof prelaunch === 'function'
      ? await prelaunch(resolvedProjectDir, envelope)
      : await prelaunchCheck(resolvedProjectDir, { kitDir, ...prelaunch });
    if (check?.blocked) {
      return {
        status: 'blocked',
        reason: check.reason || 'Pre-launch check blocked launch',
        prelaunch: check,
      };
    }
  }

  const route = selectRoute(envelope, config, {
    accounts: loadedAccounts,
    cappedEngines,
    exhaustedEngines,
    now: currentNow,
    registry,
  });
  if (route.status === 'blocked') return { status: 'blocked', reason: route.reason, route };

  const coldRetryAllowed = Boolean(config?.defaults?.cold_retry);
  if (!coldRetryAllowed && (envelope.parent || route.attempt > 1)) {
    const failureOwnerId = envelope.parent || envelope.id;
    const report = failureOwnerId
      ? await readFailureReport(resolvedProjectDir, failureOwnerId)
      : { exists: false, valid: false, path: null, missing: ['Tried', 'Error', 'Hypothesis', 'Suggest'] };
    if (!report.exists || !report.valid) {
      return {
        status: 'blocked',
        reason: report.exists
          ? `Incomplete failure report ${report.path}: missing ${report.missing.join(', ')} (cold retry is forbidden)`
          : `Missing failure report${report.path ? ` at ${report.path}` : ''}; retry/escalation requires failure.md`,
        failureReport: report,
        route,
      };
    }
  }

  const caps = resolveEffectiveCaps({ ...envelope, swarm: route.swarm === true }, config);
  const priorFailure = envelope.parent
    ? path.relative(resolvedProjectDir, failureReportPath(resolvedProjectDir, envelope.parent))
    : null;
  const prompt = renderEnvelopeMessage({ ...envelope, swarm: route.swarm === true }, { caps, priorFailurePath: priorFailure });

  if (route.engine === 'chat') {
    return {
      status: 'handoff-required',
      route,
      caps,
      prompt,
      reason: `Route ${route.spec} is a manual chat surface; build a packet with mux packet instead.`,
    };
  }

  const invocation = buildEngineInvocation(route, envelope, prompt, registry);
  const quotaBefore = await readQuotaPercentSafe(invocation.providerId, route.model, quotaReader);

  const controller = new AbortController();
  let haltedBy = null;
  let observedTurns = 0;
  let observedToolCalls = 0;

  const limitMs = Number.isFinite(maxDurationMs) && maxDurationMs > 0
    ? maxDurationMs
    : (Number.isFinite(caps.max_minutes) && caps.max_minutes > 0
      ? Math.max(1, Math.round(caps.max_minutes * 60 * 1000))
      : null);

  let timer = null;
  if (limitMs !== null) {
    timer = setTimeout(() => {
      if (!haltedBy) {
        haltedBy = `max_minutes (${caps.max_minutes}m)`;
        controller.abort();
      }
    }, limitMs);
  }

  const startedAt = Date.now();
  let runResult;
  try {
    runResult = await runner(
      {
        providerId: invocation.providerId,
        model: invocation.model || undefined,
        effort: invocation.effort || undefined,
        prompt,
        cwd: resolvedProjectDir,
        signal: controller.signal,
        access: invocation.access,
        args: invocation.args,
        input: invocation.input,
        registry,
      },
      (event) => {
        if (typeof onEvent === 'function') onEvent(event);
        if (event?.type === 'tool') {
          observedToolCalls += 1;
          if (caps.max_tool_calls && observedToolCalls > caps.max_tool_calls && !haltedBy) {
            haltedBy = `max_tool_calls (${caps.max_tool_calls})`;
            controller.abort();
          }
        } else if (event?.type === 'turn') {
          observedTurns += 1;
          if (caps.max_turns && observedTurns > caps.max_turns && !haltedBy) {
            haltedBy = `max_turns (${caps.max_turns})`;
            controller.abort();
          }
        }
      },
    );
  } finally {
    if (timer !== null) clearTimeout(timer);
  }

  const elapsedMs = Math.max(0, Date.now() - startedAt);
  const minutes = Number((elapsedMs / 60000).toFixed(3));
  const turns = Number.isFinite(runResult?.turns)
    ? runResult.turns
    : (observedTurns > 0 ? observedTurns : null);
  const toolCalls = Number.isFinite(runResult?.toolCalls)
    ? runResult.toolCalls
    : (observedToolCalls > 0 ? observedToolCalls : null);

  const status = haltedBy ? 'halted' : (runResult?.ok ? 'pass' : 'fail');

  let haltAction = null;
  if (status === 'halted' && typeof onHalt === 'function') {
    haltAction = await onHalt({
      reason: haltedBy,
      caps,
      minutes,
      route,
      choices: ['escalate', 'switch', 'abandon'],
    });
  }

  let quotaAfter = await readQuotaPercentSafe(invocation.providerId, route.model, quotaReader);
  if (quotaAfter === null && typeof askQuota === 'function') {
    const manualQuota = await askQuota('quota now? Enter to skip: ');
    if (manualQuota !== null && manualQuota !== undefined && String(manualQuota).trim() !== '') {
      const parsed = Number(String(manualQuota).trim().replace(/%$/, ''));
      if (Number.isFinite(parsed)) quotaAfter = parsed;
    }
  }

  const ledgerRow = {
    ts: new Date().toISOString(),
    task_id: envelope.id || null,
    type: envelope.type,
    engine: route.engine,
    tier: route.tier,
    attempt: route.attempt,
    turns,
    tool_calls: toolCalls,
    minutes,
    quota_before: quotaBefore,
    quota_after: quotaAfter,
    cost_units: computeCostUnits({
      turns,
      toolCalls,
      minutes,
      quotaBefore,
      quotaAfter,
      engine: route.engine,
      routingConfig: config,
    }),
    result: status,
    escalated_from: envelope.parent || null,
  };

  let ledgerPath = null;
  if (writeLedger) {
    ledgerPath = await appendLedgerRow(resolvedProjectDir, ledgerRow);
  }

  return {
    status,
    haltedBy,
    haltAction,
    route,
    caps,
    invocation,
    prompt,
    runResult,
    ledgerRow,
    ledgerPath,
  };
}
