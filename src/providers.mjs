import { spawn, spawnSync } from 'node:child_process';
import { accessSync, constants, existsSync, readFileSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { delimiter, dirname, isAbsolute, join, normalize } from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';
import { loadTrustedRegistry, isHeadlessActive } from './agent-registry.mjs';
import { loadAllocation } from './allocation-config.mjs';
import { isClaudeProviderId, readClaudeRateLimits } from './claude-usage.mjs';
import { redactSecrets } from './guards.mjs';
import { APP_VERSION } from './version.mjs';

const SHIPPED_CATALOG_PATH = fileURLToPath(new URL('../kit/AGENT_CATALOG.json', import.meta.url));
let shippedCatalogCache = null;

const outputLimit = 64 * 1024;
const lineLimit = 1024 * 1024;
const selectedId = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}$/;
const efforts = new Set(['minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra']);
const excludedEnvironment = new Set([
  'OPENAI_API_KEY', 'OPENAI_BASE_URL', 'CODEX_API_KEY', 'ANTHROPIC_API_KEY',
  'ANTIGRAVITY_API_KEY', 'GEMINI_API_KEY', 'GOOGLE_API_KEY', 'GOOGLE_APPLICATION_CREDENTIALS',
  'GOOGLE_CLOUD_PROJECT', 'GOOGLE_CLOUD_QUOTA_PROJECT', 'JACKALOPE_API_TOKEN',
  'XAI_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'ANTHROPIC_BASE_URL', 'CLAUDE_CODE_OAUTH_TOKEN',
  'CLAUDE_CODE_USE_BEDROCK', 'CLAUDE_CODE_USE_VERTEX', 'OPENROUTER_API_KEY', 'OPENAI_API_BASE',
  'AZURE_OPENAI_API_KEY', 'AWS_ACCESS_KEY_ID', 'AWS_SECRET_ACCESS_KEY', 'AWS_SESSION_TOKEN', 'AWS_BEARER_TOKEN_BEDROCK',
]);
const cliEntries = [
  { id: 'codex', label: 'Codex', mode: 'cli', url: 'https://chatgpt.com/codex' },
  { id: 'gemini', label: 'Google Antigravity', mode: 'cli', url: 'https://antigravity.google/' },
];

function executable(path) {
  try {
    accessSync(path, constants.X_OK);
    return statSync(path).isFile();
  } catch {
    return false;
  }
}

export function resolveWindowsNpmShim(shimPath, content, { exists = existsSync } = {}) {
  if (typeof shimPath !== 'string' || typeof content !== 'string') return null;
  const match = /"(?:%dp0%|%~dp0)[\\/]([^"\r\n]+\.(?:m?c?js))"/i.exec(content);
  if (!match) return null;
  const normalizedShim = shimPath.replace(/\\/g, '/');
  const lastSlash = normalizedShim.lastIndexOf('/');
  const dir = lastSlash >= 0 ? normalizedShim.slice(0, lastSlash) : '.';
  const relParts = match[1].split(/[\\/]+/).filter(Boolean);
  if (!relParts.length || relParts.some((part) => part === '..')) return null;
  const scriptPath = join(dir, ...relParts);
  if (!exists(scriptPath)) return null;
  return { command: process.execPath, prefixArgs: [scriptPath], scriptPath };
}

export function resolveWindowsExeShim(shimPath, content, { exists = existsSync, platform = process.platform } = {}) {
  if (typeof shimPath !== 'string' || typeof content !== 'string') return null;
  const match = /^\s*@?"([^"\r\n]+\.exe)"\s+%\*\s*$/im.exec(content);
  if (!match) return null;
  const raw = match[1].trim();
  let exePath = null;
  if (/^(?:%dp0%|%~dp0)[\\/]/i.test(raw)) {
    const normalizedShim = shimPath.replace(/\\/g, '/');
    const lastSlash = normalizedShim.lastIndexOf('/');
    const dir = lastSlash >= 0 ? normalizedShim.slice(0, lastSlash) : '.';
    const relParts = raw.replace(/^(?:%dp0%|%~dp0)[\\/]+/i, '').split(/[\\/]+/).filter(Boolean);
    if (!relParts.length || relParts.some((part) => part === '..')) return null;
    exePath = join(dir, ...relParts);
  } else {
    exePath = expandKnownPath(raw, platform);
  }
  if (!exePath || /^\\\\/.test(exePath) || !exists(exePath)) return null;
  return { command: exePath, prefixArgs: [], exePath };
}

const KNOWN_AGENT_DIRS = {
  win32: {
    grok: ['%USERPROFILE%/.grok/bin'],
    muse: ['%LOCALAPPDATA%/Programs/muse', '%USERPROFILE%/.muse/bin', '%USERPROFILE%/.local/bin'],
    'muse-cli': ['%LOCALAPPDATA%/Programs/muse-cli/Scripts', '%USERPROFILE%/.local/bin'],
  },
  posix: {
    grok: ['~/.grok/bin'],
    muse: ['~/.muse/bin', '~/.local/bin'],
    'muse-cli': ['~/.local/share/muse-cli/bin', '~/.local/bin'],
  },
};

export function knownAgentBinDirectories(platform = process.platform) {
  const table = platform === 'win32' ? KNOWN_AGENT_DIRS.win32 : KNOWN_AGENT_DIRS.posix;
  const seen = new Set();
  const dirs = [];
  for (const raw of Object.values(table).flat()) {
    const expanded = expandKnownPath(raw, platform);
    if (!expanded || !existsSync(expanded)) continue;
    const key = platform === 'win32' ? expanded.toLowerCase() : expanded;
    if (seen.has(key)) continue;
    seen.add(key);
    dirs.push(expanded);
  }
  return dirs;
}

function readCatalogEntriesSync() {
  if (!shippedCatalogCache) {
    try {
      const parsed = JSON.parse(readFileSync(SHIPPED_CATALOG_PATH, 'utf8'));
      shippedCatalogCache = Array.isArray(parsed) ? parsed : [];
    } catch {
      shippedCatalogCache = [];
    }
  }
  const entries = [...shippedCatalogCache];
  const userCatalog = join(process.env.MUX_HOME || join(homedir(), '.mux'), 'agent-catalog.json');
  try {
    const parsed = JSON.parse(readFileSync(userCatalog, 'utf8'));
    if (Array.isArray(parsed)) entries.push(...parsed);
  } catch {
    // Missing or invalid user catalog is ignored during binary lookup.
  }
  return entries;
}

export function expandKnownPath(raw, platform = process.platform) {
  if (typeof raw !== 'string' || !raw.trim() || raw.length > 300) return null;
  let value = raw.trim();
  const home = platform === 'win32'
    ? (process.env.USERPROFILE || homedir())
    : (process.env.HOME || homedir());
  if (value === '~' || value.startsWith('~/') || value.startsWith('~\\')) {
    value = join(home, value.slice(2));
  } else if (platform === 'win32' && value.startsWith('%')) {
    const match = /^%([A-Za-z0-9_]+)%(?:[\\/](.*))?$/.exec(value);
    if (!match) return null;
    const varName = match[1].toUpperCase();
    const base = varName === 'USERPROFILE' ? home : process.env[varName];
    if (!base) return null;
    value = match[2] ? join(base, match[2]) : base;
  }
  const normalized = normalize(value);
  return isAbsolute(normalized) ? normalized : null;
}

function searchDirectoriesForProvider(providerId, name, platform = process.platform) {
  const pathDirs = (process.env.PATH ?? '')
    .split(delimiter)
    .map((value) => value.trim().replace(/^"|"$/g, ''))
    .filter(isAbsolute);
  const seen = new Set(pathDirs.map((dir) => (platform === 'win32' ? dir.toLowerCase() : dir)));
  const result = [...pathDirs];
  for (const entry of readCatalogEntriesSync()) {
    if (!entry || typeof entry !== 'object') continue;
    if (entry.providerId !== providerId && entry.id !== providerId && entry.binary !== name) continue;
    const rawPaths = entry.knownPaths?.[platform];
    if (!Array.isArray(rawPaths)) continue;
    for (const raw of rawPaths) {
      const expanded = expandKnownPath(raw, platform);
      if (!expanded) continue;
      const key = platform === 'win32' ? expanded.toLowerCase() : expanded;
      if (seen.has(key)) continue;
      seen.add(key);
      result.push(expanded);
    }
  }
  const table = platform === 'win32' ? KNOWN_AGENT_DIRS.win32 : KNOWN_AGENT_DIRS.posix;
  const extraRaw = [...(table[providerId] ?? []), ...(name !== providerId ? (table[name] ?? []) : [])];
  for (const raw of extraRaw) {
    const expanded = expandKnownPath(raw, platform);
    if (!expanded) continue;
    const key = platform === 'win32' ? expanded.toLowerCase() : expanded;
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(expanded);
  }
  return result;
}

export function findProviderBinary(providerId, registry = loadTrustedRegistry()) {
  const name = registry.binaryFor(providerId);
  const windows = process.platform === 'win32';
  const directories = searchDirectoriesForProvider(providerId, name);
  for (const directory of directories) {
    if (windows && providerId === 'codex' && executable(join(directory, 'codex.cmd'))) {
      const target = process.arch === 'arm64' ? 'aarch64-pc-windows-msvc' : 'x86_64-pc-windows-msvc';
      const npmRoot = join(directory, 'node_modules', '@openai');
      const packageName = `codex-win32-${process.arch}`;
      for (const install of [join(npmRoot, 'codex', 'node_modules', '@openai'), npmRoot]) {
        const native = join(install, packageName, 'vendor', target, 'bin', 'codex.exe');
        if (executable(native)) return native;
      }
    }
    if (windows && (providerId === 'muse' || name === 'muse') && executable(join(directory, 'muse.cmd'))) {
      try {
        const ver = readFileSync(join(directory, '.muse-version'), 'utf8').trim();
        if (/^[0-9]+\.[0-9]+\.[0-9]+-R[0-9]+(?:\.[0-9]+)?$/.test(ver)) {
          const native = join(directory, `muse-bin-${ver}.exe`);
          if (executable(native)) return native;
        }
      } catch {}
    }
    const candidate = join(directory, windows ? `${name}.exe` : name);
    if (executable(candidate)) return candidate;
  }
  return null;
}

export function resolveProviderCommand(providerId, registry = loadTrustedRegistry()) {
  const direct = findProviderBinary(providerId, registry);
  if (direct) return { command: direct, prefixArgs: [], installed: true, error: null };
  if (process.platform === 'win32' && providerId !== 'codex' && providerId !== 'gemini') {
    const name = registry.binaryFor(providerId);
    const directories = searchDirectoriesForProvider(providerId, name);
    for (const directory of directories) {
      const cmdPath = join(directory, `${name}.cmd`);
      if (!executable(cmdPath)) continue;
      let content = '';
      try {
        content = readFileSync(cmdPath, 'utf8');
      } catch {
        return { command: null, prefixArgs: [], installed: true, error: 'npm shim could not be resolved' };
      }
      const resolved = resolveWindowsNpmShim(cmdPath, content) ?? resolveWindowsExeShim(cmdPath, content);
      if (resolved) {
        return { command: resolved.command, prefixArgs: resolved.prefixArgs, installed: true, error: null };
      }
      return { command: null, prefixArgs: [], installed: true, error: 'npm shim could not be resolved' };
    }
  }
  return { command: null, prefixArgs: [], installed: false, error: null };
}

/** How to run an agent, or no command when it (or the program it requires) is not on this machine. */
export function resolveAgentCommand(agentId, registry = loadTrustedRegistry()) {
  const manifest = registry.byId.get(agentId);
  const missing = { command: null, prefixArgs: [], installed: false, error: null };
  if (!manifest) return missing;
  // The local model agents run the Codex program.
  const resolved = resolveProviderCommand(manifest.binary === 'codex' ? 'codex' : manifest.providerId, registry);
  if (manifest.requires && !findProviderBinary(manifest.requires, registry)) return missing;
  return resolved;
}

export function filterProviderEnvironment(env) {
  return Object.fromEntries(Object.entries(env)
    .filter(([name]) => {
      const upper = name.toUpperCase();
      return upper.startsWith('OLLAMA_') || (!excludedEnvironment.has(upper) && !/(API_KEY|AUTH_TOKEN|ACCESS_TOKEN|OAUTH_TOKEN|SESSION_TOKEN|SECRET_ACCESS_KEY)$|BEARER_TOKEN/.test(upper));
    }));
}

export function providerEnvironment() {
  const env = filterProviderEnvironment(process.env);
  if (!env.AGY_CLI_DISABLE_AUTO_UPDATE) env.AGY_CLI_DISABLE_AUTO_UPDATE = 'true';
  if (!env.DISABLE_AUTOUPDATER) env.DISABLE_AUTOUPDATER = '1';
  if (!env.NO_UPDATE_NOTIFIER) env.NO_UPDATE_NOTIFIER = '1';
  return env;
}

function listenLines(stream, accept) {
  let partial = '';
  let discard = false;
  stream.setEncoding('utf8');
  stream.on('data', (chunk) => {
    const parts = chunk.split('\n');
    for (let index = 0; index < parts.length; index += 1) {
      const part = parts[index];
      if (!discard && partial.length + part.length <= lineLimit) partial += part;
      else discard = true;
      if (index !== parts.length - 1) {
        if (!discard && partial) accept(partial.replace(/\r$/, ''));
        partial = '';
        discard = false;
      }
    }
  });
  stream.on('end', () => {
    if (!discard && partial) accept(partial.replace(/\r$/, ''));
  });
}

function parseJson(value) {
  try {
    return JSON.parse(value);
  } catch {
    return null;
  }
}

function killTree(child) {
  if (child.pid && child.exitCode === null && child.signalCode === null) {
    try {
      if (process.platform === 'win32') {
        const system = process.env.SystemRoot ?? 'C:\\Windows';
        spawnSync(join(system, 'System32', 'taskkill.exe'), ['/PID', String(child.pid), '/T', '/F'],
          { windowsHide: true, stdio: 'ignore', timeout: 3000 });
      } else {
        process.kill(-child.pid, 'SIGKILL');
      }
      child.kill('SIGKILL');
    } catch {
      child.kill('SIGKILL');
    }
  }
}

export function launch(binary, args, { cwd, input, signal, timeout = 15000, onLine } = {}) {
  return new Promise((resolve) => {
    if (signal?.aborted) return resolve({ code: null, reason: 'Provider run was canceled' });
    const child = spawn(binary, args, {
      cwd, env: providerEnvironment(), windowsHide: true, detached: process.platform !== 'win32',
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    let reason;
    const cancel = (why) => {
      reason ??= why;
      killTree(child);
    };
    const abort = () => cancel('Provider run was canceled');
    const timer = setTimeout(() => cancel('Provider command timed out'), timeout);
    signal?.addEventListener('abort', abort, { once: true });
    if (signal?.aborted) abort();
    listenLines(child.stdout, (line) => {
      if (onLine) onLine(line);
      else stdout = `${stdout}${line}\n`.slice(-outputLimit);
    });
    child.stderr.setEncoding('utf8').on('data', (value) => { stderr = (stderr + value).slice(-outputLimit); });
    child.stdin.on('error', () => {});
    child.stdin.end(input);
    child.on('error', () => { reason ??= 'Could not start the provider command'; });
    child.once('close', (code) => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', abort);
      resolve({ code, stdout, stderr, reason });
    });
  });
}

function codexRead(binary, requests) {
  return new Promise((resolve) => {
    const args = ['app-server', '--listen', 'stdio://', '-c', 'model_provider="openai"',
      '--disable', 'plugins', '--disable', 'hooks', '--disable', 'apps'];
    const child = spawn(binary, args, {
      cwd: process.cwd(), env: providerEnvironment(), windowsHide: true, detached: process.platform !== 'win32',
      stdio: ['pipe', 'pipe', 'ignore'],
    });
    const results = {};
    let received = 0;
    let initialized = false;
    let done = false;
    const stop = () => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      child.stdin.end();
      killTree(child);
      resolve(results);
    };
    const timer = setTimeout(stop, 12000);
    const write = (value) => child.stdin.write(`${JSON.stringify(value)}\n`);
    child.stdin.on('error', () => {});
    child.once('error', stop);
    child.once('close', stop);
    listenLines(child.stdout, (line) => {
      const message = parseJson(line);
      if (done || !message) return;
      if (message.id === 0 && !initialized) {
        if (!message.result) return stop();
        initialized = true;
        write({ method: 'initialized' });
        requests.forEach(([method, params], index) => write({ id: index + 1, method, params }));
        return;
      }
      const request = requests[message.id - 1];
      if (!initialized || !request || message.method || Object.hasOwn(results, request[0])) return;
      results[request[0]] = message.result ?? null;
      received += 1;
      if (received === requests.length) stop();
    });
    write({ id: 0, method: 'initialize', params: {
      clientInfo: { name: 'jackalope', title: 'J.A.C.K.A.L.O.P.E.', version: APP_VERSION },
    } });
  });
}

function codexModels(payload) {
  return (Array.isArray(payload?.data) ? payload.data : []).filter((entry) => entry.hidden !== true)
    .map((entry) => ({
      id: entry.model ?? entry.id,
      label: entry.displayName ?? entry.model ?? entry.id,
      defaultEffort: entry.defaultReasoningEffort ?? null,
      efforts: (entry.supportedReasoningEfforts ?? []).map(({ reasoningEffort }) => reasoningEffort),
      isDefault: entry.isDefault === true,
    })).filter(({ id }) => typeof id === 'string' && selectedId.test(id));
}

function geminiModels(stdout) {
  return stdout.split('\n').flatMap((line) => {
    const match = /^([\w][\w.-]*)\t(.+)$/.exec(line.trim());
    if (!match) return [];
    const [, id, label] = match;
    const effort = id.split('-').at(-1);
    return [{ id, label, defaultEffort: efforts.has(effort) ? effort : null, efforts: [] }];
  });
}

async function discoverCli(entry, registry) {
  const command = findProviderBinary(entry.id, registry);
  const empty = { ...entry, available: false, installed: Boolean(command), version: null, models: [],
    modelDetails: [], plan: null };
  if (!command) return empty;
  const version = await launch(command, ['--version'], { timeout: 6000 });
  if (version.code !== 0) return empty;
  if (entry.id === 'gemini') {
    const result = await launch(command, ['models']);
    const modelDetails = result.code === 0 ? geminiModels(result.stdout) : [];
    return { ...empty, available: modelDetails.length > 0, version: version.stdout.trim(),
      models: modelDetails.map(({ id }) => id), modelDetails, signIn: modelDetails.length ? 'Google account' : null,
      supportsWorkspaceWrite: true };
  }
  const detail = await codexRead(command, [
    ['account/read', { refreshToken: false }], ['model/list', { limit: 100, includeHidden: false }],
  ]);
  const account = detail['account/read']?.account;
  const signedIn = account?.type === 'chatgpt';
  const modelDetails = signedIn ? codexModels(detail['model/list']) : [];
  return { ...empty, available: signedIn, version: version.stdout.trim(), modelDetails,
    models: modelDetails.map(({ id }) => id), plan: signedIn ? account.planType ?? null : null,
    signIn: signedIn ? 'ChatGPT' : null, supportsWorkspaceWrite: true };
}

async function discoverHeadlessCli(manifest, registry) {
  const resolved = resolveProviderCommand(manifest.providerId, registry);
  const models = Array.isArray(manifest.models) ? [...manifest.models] : [];
  const supportsWorkspaceWrite = Object.hasOwn(manifest.headless.access, 'workspace-write');
  const empty = {
    id: manifest.providerId,
    label: manifest.label,
    mode: 'cli',
    url: manifest.url ?? null,
    available: false,
    installed: resolved.installed,
    version: null,
    models,
    modelDetails: [],
    plan: null,
    supportsWorkspaceWrite,
    ...(resolved.error ? { reason: resolved.error } : {}),
  };
  if (!resolved.command) return empty;
  const version = await launch(resolved.command, [...resolved.prefixArgs, '--version'], { timeout: 6000 });
  if (version.code !== 0) return empty;
  return { ...empty, available: true, version: version.stdout.trim() };
}

async function discoverTerminalCli(manifest, registry) {
  const resolved = resolveProviderCommand(manifest.providerId, registry);
  if (!resolved.command) return null;
  const version = await launch(resolved.command, [...resolved.prefixArgs, '--version'], { timeout: 6000 });
  if (version.code !== 0) return null;
  const firstLine = version.stdout.split(/\r?\n/).find((line) => line.trim())?.trim() ?? null;
  return {
    id: manifest.providerId,
    label: manifest.label,
    url: manifest.url ?? null,
    mode: 'manual',
    terminalCli: true,
    usagePoll: true,
    installed: true,
    available: true,
    availability: 'terminal',
    version: firstLine,
    models: [],
    modelDetails: [],
    plan: null,
    supportsWorkspaceWrite: false,
  };
}

let discovery;
export function discoverProviders({ refresh = false, registry = null } = {}) {
  const useCache = !registry;
  registry ??= loadTrustedRegistry();
  if (!useCache || !discovery || refresh || Date.now() - discovery.at > 5 * 60 * 1000) {
    const manualSurfaces = loadAllocation().surfaces.filter((surface) => surface.kind === 'manual');
    const headlessManifests = (registry?.agents ?? []).filter(
      (manifest) => isHeadlessActive(manifest) && manifest.providerId !== 'codex' && manifest.providerId !== 'gemini',
    );
    const terminalManifests = (registry?.agents ?? []).filter(
      (manifest) => manifest.source === 'builtin'
        && (manifest.id === 'muse' || manifest.id === 'muse-cli')
        && !headlessManifests.some(({ providerId }) => providerId === manifest.providerId),
    );
    // Discovery for usage polling is separate from the headless adapter check.
    const grokInstalled = Boolean(findProviderBinary('grok', registry))
      && !headlessManifests.some(({ providerId }) => providerId === 'grok');
    const result = Promise.all([
      Promise.all([
        ...cliEntries.map((entry) => discoverCli(entry, registry)),
        ...headlessManifests.map((manifest) => discoverHeadlessCli(manifest, registry)),
      ]),
      Promise.all(terminalManifests.map((manifest) => discoverTerminalCli(manifest, registry))),
    ]).then(([cli, terminalOnly]) => [
      ...cli,
      ...terminalOnly.filter(Boolean),
      ...manualSurfaces.map(({ id, label, url }) => ({
        id, label, url, mode: 'manual', available: true, availability: 'handoff',
        version: null, models: [], modelDetails: [], plan: null, supportsWorkspaceWrite: false,
        // With the CLI installed this entry is Grok Build, not the free web chat.
        ...(id === 'grok' && grokInstalled ? { label: 'Grok Build', installed: true, usagePoll: true } : {}),
      })),
    ]);
    if (!useCache) return result;
    discovery = { at: Date.now(), result };
  }
  return discovery.result;
}

function validPercentage(percent) {
  return Number.isFinite(percent) && percent >= 0 && percent <= 100;
}

function isoReset(value) {
  const timestamp = typeof value === 'number' ? value * 1000 : Date.parse(value);
  return Number.isFinite(timestamp) && timestamp > 0 ? new Date(timestamp).toISOString() : null;
}

export function decodeCodexQuota(providerId, payload, usage, now = new Date()) {
  const buckets = { ...(payload?.rateLimitsByLimitId ?? {}) };
  if (payload?.rateLimits) buckets[payload.rateLimits.limitId ?? 'codex'] ??= payload.rateLimits;
  const windows = Object.entries(buckets).flatMap(([key, bucket]) =>
    ['primary', 'secondary'].flatMap((slot) => {
      const data = bucket?.[slot];
      if (!validPercentage(data?.usedPercent)) return [];
      return [{
        id: `${key}-${slot}`, group: key, label: bucket.limitName ?? key,
        durationMinutes: data.windowDurationMins ?? null, remainingPercent: 100 - data.usedPercent,
        resetAt: isoReset(data.resetsAt),
      }];
    }));
  const dailyBuckets = Array.isArray(usage?.dailyUsageBuckets) ? usage.dailyUsageBuckets
    .filter(({ startDate, tokens }) => /^\d{4}-\d{2}-\d{2}$/.test(startDate) && Number.isSafeInteger(tokens) && tokens >= 0)
    .map(({ startDate, tokens }) => ({ date: startDate, tokens })) : null;
  return quotaSummary(providerId, windows, now, 'codex', { dailyBuckets });
}

export function decodeGeminiQuota(providerId, payload, now = new Date(), model = '') {
  const groups = payload?.status === 'SUCCESS' && payload?.command?.name === 'usage'
    ? payload.command.data?.groups : null;
  const windows = (Array.isArray(groups) ? groups : []).flatMap(({ name, buckets }) =>
    (Array.isArray(buckets) ? buckets : []).flatMap((bucket) => {
      const remainingPercent = typeof bucket.remaining_fraction === 'number' ? 100 * bucket.remaining_fraction : null;
      if (!validPercentage(remainingPercent) || !/^(gemini|3p)-/.test(bucket.id)) return [];
      return [{
        id: bucket.id, group: bucket.id.startsWith('gemini-') ? 'gemini' : '3p',
        label: name, durationMinutes: ({ weekly: 10080, '5h': 300 })[bucket.window] ?? null,
        remainingPercent, resetAt: isoReset(bucket.reset_time),
      }];
    }));
  const group = /^(claude-|gpt-oss)/.test(model) ? '3p' : 'gemini';
  return quotaSummary(providerId, windows, now, group);
}

export function decodeGrokQuota(providerId, payload, now = new Date()) {
  const used = payload?.status === 'ok' ? payload.usedPercent : undefined;
  if (!validPercentage(used)) return quotaSummary(providerId, [], now, providerId);
  const plan = typeof payload.plan === 'string' ? payload.plan.trim() : '';
  const resetAt = isoReset(payload.resetsAt);
  const windows = resetAt && Date.parse(resetAt) <= +now ? [] : [{
    id: 'plan', group: providerId, label: plan || 'Grok', durationMinutes: payload.period == null || payload.period === 'weekly' ? 10080 : null,
    remainingPercent: 100 - used, resetAt,
  }];
  return quotaSummary(providerId, windows, now, providerId);
}

/** `muse usage --json`: the published SubscriptionUsage shape, a short window and a weekly one, in percent used. */
export function decodeMuseQuota(providerId, payload, now = new Date()) {
  const usage = payload?.usage ?? payload?.allowance ?? payload;
  const windows = [['window', 'Current', usage?.window?.windowDurationMins ?? null], ['weekly', 'Weekly', 10080]].flatMap(([id, label, durationMinutes]) => {
    const used = usage?.[id]?.usedPercent;
    if (!Number.isFinite(used) || used < 0) return [];
    const resetAt = Number.isFinite(usage[id].resetsAtMs) ? new Date(usage[id].resetsAtMs).toISOString() : null;
    return resetAt && Date.parse(resetAt) <= +now ? [] : [{ id, group: providerId, label, durationMinutes, remainingPercent: Math.max(0, 100 - used), resetAt }];
  });
  return quotaSummary(providerId, windows, now, providerId);
}

/** muse.ai's own usage bar, as src/muse-usage.py prints it. */
export function decodeMuseAiQuota(providerId, payload, now = new Date()) {
  const used = payload?.percentUsed;
  if (!validPercentage(used)) return quotaSummary(providerId, [], now, providerId);
  const resetAt = isoReset(payload.resetsAt);
  const windows = resetAt && Date.parse(resetAt) <= +now ? [] : [{
    id: 'plan', group: providerId, label: payload.plan || 'muse.ai',
    durationMinutes: /weekly/i.test(payload.note ?? '') ? 10080 : null, remainingPercent: 100 - used, resetAt,
  }];
  return quotaSummary(providerId, windows, now, providerId);
}

function quotaSummary(providerId, windows, now, selectedGroup, details = {}) {
  const relevant = windows.filter(({ group, resetAt }) => group === selectedGroup && (!resetAt || Date.parse(resetAt) > +now));
  const remainingPercent = relevant.length ? Math.min(...relevant.map((window) => window.remainingPercent)) : null;
  return { providerId, status: remainingPercent !== null ? 'known' : 'unknown', remainingPercent,
    windows, checkedAt: now.toISOString(), limitReached: remainingPercent === 0, ...details };
}

const quotaCache = new Map();
export async function readProviderQuota(providerId, { refresh = false, model = '', manifest: candidate, registry: candidateRegistry, launcher = launch, claudeRateLimitsFile } = {}) {
  const cacheKey = `${providerId}:${/^(claude-|gpt-oss)/.test(model)}`;
  const cached = quotaCache.get(cacheKey);
  const candidateRead = Boolean((candidate || claudeRateLimitsFile) && providerId !== 'codex' && providerId !== 'gemini');
  if (!candidateRead && !refresh && cached && Date.now() - cached.at < 30000) return cached.result;
  const read = async () => {
    const now = new Date();
    if (providerId === 'gemini') {
      const command = findProviderBinary(providerId);
      if (command) {
        const result = await launch(command, ['--print', '/usage', '--output-format', 'json']);
        if (result.code === 0) return decodeGeminiQuota(providerId, parseJson(result.stdout), now, model);
      }
    } else if (providerId === 'codex') {
      const command = findProviderBinary(providerId);
      if (command) {
        const data = await codexRead(command, [
          ['account/rateLimits/read', {}], ['account/usage/read', {}],
        ]);
        return decodeCodexQuota(providerId, data['account/rateLimits/read'], data['account/usage/read'], now);
      }
    } else if (providerId === 'muse-cli') {
      const resolved = resolveProviderCommand(providerId, candidateRegistry ?? loadTrustedRegistry());
      if (resolved.command) {
        const python = join(dirname(resolved.command), process.platform === 'win32' ? 'python.exe' : 'python');
        const script = fileURLToPath(new URL('./muse-usage.py', import.meta.url));
        const result = await launcher(python, ['-I', script], { timeout: 90000 });
        if (result?.code === 0) return decodeMuseAiQuota(providerId, parseJson(result.stdout), now);
      }
    } else if (providerId === 'muse') {
      const resolved = resolveProviderCommand(providerId, candidateRegistry ?? loadTrustedRegistry());
      if (resolved.command) {
        const result = await launcher(resolved.command, [...resolved.prefixArgs, 'usage', '--json'], { timeout: 15000 });
        if (result?.code === 0) return decodeMuseQuota(providerId, parseJson(result.stdout), now);
      }
    } else if (providerId === 'grok') {
      const command = findProviderBinary(providerId);
      if (command) {
        const result = await launcher(command, ['usage', '--json'], { timeout: 15000 });
        if (result?.code === 0) return decodeGrokQuota(providerId, parseJson(result.stdout), now);
      }
    } else {
      const registry = candidateRegistry ?? (candidate ? { binaryFor: () => candidate.binary } : loadTrustedRegistry());
      const manifest = candidate ?? registry.byProviderId.get(providerId);
      if (isClaudeProviderId(providerId) && manifest?.source !== 'project') {
        const rateLimits = readClaudeRateLimits({
          ...(claudeRateLimitsFile ? { file: claudeRateLimitsFile } : {}),
          now: now.getTime(),
          providerId,
        });
        if (rateLimits) return rateLimits;
      }
      if (manifest?.quota && manifest.source !== 'project') {
        const resolved = resolveProviderCommand(providerId, registry);
        if (resolved.command) {
          const result = await launcher(resolved.command, [...resolved.prefixArgs, ...manifest.quota.args], { timeout: 15000 });
          if (result.code === 0) {
            const { quotaPathValue } = await import('./agent-registry.mjs');
            const payload = parseJson(result.stdout);
            const remainingPercent = quotaPathValue(payload, manifest.quota.jsonPath);
            if (validPercentage(remainingPercent)) {
              const reset = manifest.quota.resetPath ? quotaPathValue(payload, manifest.quota.resetPath) : null;
              const resetAt = typeof reset === 'string' && Number.isFinite(Date.parse(reset)) ? new Date(reset).toISOString() : null;
              const windows = [{ id: providerId, group: providerId, label: manifest.label, durationMinutes: null, remainingPercent, resetAt }];
              return { providerId, status: 'known', remainingPercent, windows, checkedAt: now.toISOString(), limitReached: remainingPercent === 0 };
            }
          }
        }
      }
    }
    return quotaSummary(providerId, [], now, providerId);
  };
  const result = read();
  if (!candidateRead) quotaCache.set(cacheKey, { at: Date.now(), result });
  return result;
}

export function getProviderLauncher() { return launch; }

export function providerInvocation({ providerId, prompt, model, effort, sessionId, access = 'read-only', registry = loadTrustedRegistry(), platform = process.platform }) {
  if (typeof prompt !== 'string' || !prompt.trim() || prompt.length > 128 * 1024) {
    throw new Error('A provider prompt between 1 and 131072 characters is required');
  }
  if ((model && !selectedId.test(model)) || (sessionId && !selectedId.test(sessionId)) ||
      (effort && !efforts.has(effort)) || !['read-only', 'workspace-write'].includes(access)) {
    throw new Error('Invalid provider model, effort, session ID, or access scope');
  }
  if (providerId === 'codex') {
    const args = ['exec', '--ignore-user-config', '--disable', 'plugins', '--disable', 'hooks', '--disable',
      'apps', '-c', 'model_provider="openai"'];
    if (platform === 'win32') {
      const override = process.env.JACKALOPE_CODEX_WINDOWS_SANDBOX;
      if (override !== 'none') {
        const mode = override === 'elevated' ? 'elevated' : 'unelevated';
        args.push('-c', 'windows.sandbox="' + mode + '"');
      }
    }
    args.push('--sandbox', access, '--skip-git-repo-check', '--json');
    if (model) args.push('--model', model);
    if (effort) args.push('-c', `model_reasoning_effort="${effort}"`);
    if (sessionId) args.push('resume', sessionId);
    return { args: [...args, '-'], input: prompt };
  }
  if (providerId === 'gemini') {
    const deny = ['command(*)', 'mcp(*)', 'execute_url(*)'];
    if (access === 'read-only') deny.push('write_file(*)');
    else deny.push('write_file(.git)', 'write_file(.jackalope)', 'write_file(.env)');
    const settings = JSON.stringify({ allowNonWorkspaceAccess: false, toolPermission: 'request-review',
      permissions: { deny } });
    const args = ['--mode', access === 'read-only' ? 'default' : 'accept-edits', '--sandbox', '--settings', settings,
      '--input-format', 'stream-json', '--output-format', 'stream-json', '--print-timeout', '10m'];
    if (model) args.push('--model', model);
    if (effort && !efforts.has(model?.split('-').at(-1)) && ['low', 'medium', 'high', 'xhigh', 'max'].includes(effort)) {
      args.push('--effort', effort);
    }
    if (sessionId) args.push('--conversation', sessionId);
    return { args, input: `${JSON.stringify({ event: 'user', message: { content: prompt } })}\n` };
  }
  const manifest = registry?.byProviderId?.get(providerId);
  if (!isHeadlessActive(manifest)) {
    throw new Error('This provider uses a manual browser handoff');
  }
  const { headless } = manifest;
  if (access === 'workspace-write' && !Object.hasOwn(headless.access, 'workspace-write')) {
    throw new Error(`Provider "${providerId}" does not support workspace-write access`);
  }
  const args = [
    ...headless.args,
    ...(headless.access[access] ?? []),
  ];
  if (model && headless.model.length) {
    for (const token of headless.model) args.push(token === '{model}' ? model : token);
  }
  if (sessionId && headless.resume.length) {
    for (const token of headless.resume) args.push(token === '{session}' ? sessionId : token);
  }
  if (manifest.rulesDelivery === 'prompt') prompt = `Before anything else, read and follow AGENTS.md in the project root if it exists.\n\n${prompt}`;
  let input = prompt;
  if (headless.prompt === 'arg') {
    if (headless.promptFlag === '--') args.push('--', prompt);
    else args.push(`${headless.promptFlag}=${prompt}`);
    input = '';
  }
  return { args, input };
}

function truncate(value, limit = outputLimit) {
  return typeof value === 'string' ? value.slice(0, limit) : '';
}

function usageCounts(value) {
  if (!value || typeof value !== 'object') return null;
  const matches = ['input_tokens', 'cached_input_tokens', 'output_tokens', 'thinking_tokens',
    'cache_read_tokens', 'total_tokens'].filter((key) => Number.isSafeInteger(value[key]) && value[key] >= 0);
  return matches.length ? Object.fromEntries(matches.map((key) => [key, value[key]])) : null;
}

const quotaError = /\b(?:rate[_ -]?limit(?:ed|[_ -]exceeded)?|quota[_ -]?(?:limit|exceeded|exhausted)|usage[_ -]limit|resource[_ -]exhausted|http(?: status)?[: ]+429)\b/i;
const loginError = /\b(?:not logged in|not signed in|please sign in|authentication required|unauthori[sz]ed|re-?authenticate|error authenticating|IneligibleTierError|UNSUPPORTED_CLIENT)\b/i;
const approvalError = /\b(?:approval (?:required|needed)|needs? approval|permission denied|approval request|waiting on input|not running in a trusted directory)\b/i;

export function createProviderDecoder(providerId, onEvent = () => {}, { output } = {}) {
  const mode = output ?? (providerId === 'codex' ? 'codex-jsonl' : 'agy-jsonl');
  let text = '';
  let sessionId = null;
  let usage = null;
  let error = null;
  let completed = false;
  let quotaLimited = false;
  let needsInput = false;
  function emit(event) {
    onEvent(event);
  }
  function thread(value) {
    if (typeof value === 'string' && selectedId.test(value) && value !== sessionId) {
      sessionId = value;
      emit({ type: 'session', sessionId });
    }
  }
  function failure(value) {
    const message = truncate(value, 500);
    if (!message) return;
    quotaLimited ||= quotaError.test(message);
    needsInput ||= loginError.test(message) || approvalError.test(message);
    error = message;
  }
  function codex(event) {
    if (event.type === 'thread.started') thread(event.thread_id);
    if (event.type === 'item.completed' && event.item?.type === 'agent_message') {
      text = truncate(event.item.text);
      if (text) emit({ type: 'message', text });
    }
    if (event.type === 'turn.completed') {
      completed = true;
      usage = usageCounts(event.usage);
      error = null;
      quotaLimited = false;
      needsInput = false;
    } else if (event.type === 'turn.failed' || event.type === 'error') {
      failure(event.error?.message ?? event.message);
    }
    if (['item.started', 'item.completed'].includes(event.type) &&
        ['command_execution', 'file_change', 'web_search'].includes(event.item?.type)) {
      emit({ type: 'tool', tool: event.item.type, state: truncate(event.item.status, 50) || event.type });
    }
  }
  function gemini(event) {
    thread(event.conversation_id ?? event.result?.conversation_id);
    if (event.event === 'step_update') {
      const update = event.step_update ?? {};
      if (update.step_type === 'agent_response' && typeof update.text_delta === 'string') {
        const delta = truncate(update.text_delta, Math.max(0, outputLimit - text.length));
        if (delta) {
          text += delta;
          emit({ type: 'delta', text: delta });
        }
      }
      const tool = update.tool_name ?? update.tool_info?.name;
      if (typeof tool === 'string' && selectedId.test(tool)) {
        emit({ type: 'tool', tool, state: truncate(update.state, 50) });
      }
    } else if (event.event === 'result') {
      const result = event.result ?? {};
      text = typeof result.response === 'string' ? truncate(result.response) : text;
      usage = usageCounts(result.usage);
      completed = result.status === 'SUCCESS';
      needsInput = result.status === 'WAITING';
      if (!completed) failure(result.error);
      if (text && completed) emit({ type: 'message', text });
    }
  }
  return {
    accept(line) {
      if (mode === 'text') {
        const prefix = text ? '\n' : '';
        const delta = truncate(prefix + line, Math.max(0, outputLimit - text.length));
        if (delta) {
          text += delta;
          emit({ type: 'delta', text: delta });
        }
        return;
      }
      const event = parseJson(line);
      if (!event || typeof event !== 'object') return;
      if (mode === 'codex-jsonl') codex(event);
      else gemini(event);
    },
    finish(exitCode, diagnostics = '', reason = null) {
      const done = mode === 'text' ? (exitCode === 0 && text.length > 0) : completed;
      const ok = done && exitCode === 0 && !reason;
      if (!ok && !reason) {
        quotaLimited ||= quotaError.test(diagnostics);
        needsInput ||= !quotaLimited && (loginError.test(diagnostics) || approvalError.test(diagnostics));
      }
      const reasonFromState = quotaLimited ? 'The provider reported a usage limit'
        : needsInput ? 'The provider requires sign-in, input, or approval in its CLI'
          : 'The provider ended without reporting a completed turn';
      const textError = !ok && mode === 'text'
        ? redactSecrets(diagnostics.split(/\r?\n/).map((line) => line.trim()).filter(Boolean).join(' | ')).replace(/[A-Za-z0-9_-]{40,}/g, '[credential removed]').slice(-500)
        : '';
      return { text, sessionId, usage, quotaLimited, needsInput, ok, exitCode,
        error: ok ? null : textError || reason || error || reasonFromState };
    },
  };
}

export async function runProvider(options, onEvent = () => {}) {
  const { providerId, cwd, signal, registry = loadTrustedRegistry() } = options;
  const manifest = providerId !== 'codex' && providerId !== 'gemini' ? registry?.byProviderId?.get(providerId) : null;
  const headless = isHeadlessActive(manifest) ? manifest.headless : null;
  const decoder = createProviderDecoder(providerId, onEvent, headless ? { output: headless.output } : {});
  if (signal?.aborted) return decoder.finish(null, '', 'Provider run was canceled');
  let invocation;
  try {
    invocation = providerInvocation(options);
    if (typeof cwd !== 'string' || !isAbsolute(cwd) || !statSync(cwd).isDirectory()) throw new Error('A valid workspace is required');
  } catch (error) {
    return decoder.finish(null, '', error.message);
  }
  const resolved = resolveProviderCommand(providerId, registry);
  if (!resolved.command) return decoder.finish(null, '', resolved.error ?? 'The provider CLI is not installed on PATH');
  const catalog = await discoverProviders(options.registry ? { registry } : {});
  const provider = catalog.find(({ id }) => id === providerId);
  if (!provider?.available) {
    return { ...decoder.finish(null, '', 'Sign in to the provider CLI with the existing subscription account'), needsInput: true };
  }
  if (options.model && provider.models.length && !provider.models.includes(options.model)) {
    return decoder.finish(null, '', 'The selected model was not advertised by the installed provider');
  }
  const timeout = headless ? headless.timeoutMinutes * 60 * 1000 + 5000 : 10 * 60 * 1000 + 5000;
  const result = await launch(resolved.command, [...resolved.prefixArgs, ...invocation.args], {
    cwd, signal, input: invocation.input, timeout, onLine: decoder.accept,
  });
  return decoder.finish(result.code, result.stderr, result.reason);
}
