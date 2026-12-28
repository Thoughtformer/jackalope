import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { constants, existsSync, mkdirSync, realpathSync, statSync, writeFileSync, readdirSync, readFileSync, rmSync, lstatSync, cpSync, copyFileSync, openSync, fstatSync, closeSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, extname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { DatabaseSync } from 'node:sqlite';
import { checkWorktreeOwnership, snapshotWorktree, commitWorkspaceFiles, createJobWorktree, getGitCapability, hasOwnRepository, normalizeAllowedPaths, recheckGitCapability, requireGitAvailable } from './git-workspace.mjs';
import { getGitInstallPlan, installGitWithWinget } from './git-install.mjs';
import { isHeadlessActive, loadTrustedRegistry } from './agent-registry.mjs';
import { launch, resolveProviderCommand } from './providers.mjs';
import { createRaceManager } from './race.mjs';
import { loadProjectProfile } from './project-profile.mjs';
import { redactSecrets } from './guards.mjs';
import { buildTimeline, summarizeTimeline } from './ledger-timeline.mjs';
import { learnStats } from './learning.mjs';
import { assertThemeFile } from './theme-file.mjs';
import { adviseModel, estimateBurnRatePctPerHour } from './model-advice.mjs';
import { dispatchBlock, mergeGuard, readGuard, startsInLastHour } from './run-guard.mjs';
import { runVerifyCommand } from './verify.mjs';
import { prelaunchCheck } from './mux/kit.mjs';
import { canWrite, listConfigBackups, loadAllocation, restoreConfigBackup, saveAllocationRoutes, updateAgentAllocation } from './allocation-config.mjs';
import { disableAgent, isPrerequisiteAvailable, loadAgentCatalog, onboardAgent, probeAgentSignInStatus, redactAndCap } from './onboard.mjs';
import { writeInstallLog } from './install-log.mjs';
import { parseRoutingToml } from './mux/router.mjs';
import { buildRoutingExplanation, usageHeadroom, currentUsage, explainRouteChoice, initialPreferences, providerUsageBlocked, resolveTaskRoute, routeJob, isKnownTask, taskLabelFor, taskLabels, taskRoutes, ROUTING_MODES, usageBlocked, workflows } from './workflows.mjs';
import { seedStarterTemplates } from './starter-templates.mjs';
import { computeWorkflowRequirements, formatRequirementsPrompt } from './workflow-requirements.mjs';
import { appendActivity } from './activity-record.mjs';
import { writeThemedIcon } from './themed-icon.mjs';
import {
  CLAUDE_FOREIGN_STATUSLINE_MSG,
  CLAUDE_LOCAL_USAGE_NOTE,
  CLAUDE_MANUAL_USAGE_HINT,
  CLAUDE_STATUSLINE_WAITING_HINT,
  disableClaudeStatusLine,
  enableClaudeStatusLine,
  inspectClaudeStatusLine,
  isClaudeProviderId,
  readClaudeLocalUsage,
  readClaudeRateLimits,
} from './claude-usage.mjs';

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

const AGENT_SKILL_DIRS = {
  codex: ['%USERPROFILE%/.codex/skills', '%USERPROFILE%/.agents/skills', '<range root>/.agents/skills'],
  claude: ['%USERPROFILE%/.claude/skills', '<range root>/.claude/skills'],
  grok: ['%USERPROFILE%/.agents/skills', '<range root>/.agents/skills'],
  gemini: ['%USERPROFILE%/.gemini/skills', '<range root>/.gemini/skills'],
  agy: ['<range root>/.agents/skills', '%USERPROFILE%/.gemini/antigravity-cli/skills', '%USERPROFILE%/.gemini/config/skills'],
};

const CATALOG = [{ id: 'anthropic', label: 'Anthropic', repo: 'anthropics/skills', path: 'skills' }, { id: 'openai', label: 'OpenAI', repo: 'openai/skills', path: 'skills/.curated' }, { id: 'gemini', label: 'Google Gemini', repo: 'google-gemini/gemini-skills', path: 'auto' }];

const SKILL_AGENT_ALIASES = {
  'claude-code': 'claude',
  antigravity: 'agy',
};

function normalizeSkillAgent(agent) {
  if (typeof agent !== 'string') return '';
  const clean = agent.trim().toLowerCase();
  return SKILL_AGENT_ALIASES[clean] || clean;
}

export function detectedSkillAgents(root, running) {
  const directories = (agent) => AGENT_SKILL_DIRS[agent].map((path) =>
    path.replace('%USERPROFILE%', () => process.env.USERPROFILE ?? '').replace('<range root>', () => root));
  const available = Object.keys(AGENT_SKILL_DIRS).filter((agent) => {
    const paths = agent === 'grok' ? [...directories(agent), ...directories('claude'), ...directories('codex')] : directories(agent);
    const names = agent === 'agy' ? ['agy', 'antigravity'] : [agent];
    const extensions = process.platform === 'win32' ? (process.env.PATHEXT || '.EXE;.CMD;.BAT;.COM').split(';') : [''];
    return paths.some((path) => statSync(path, { throwIfNoEntry: false })?.isDirectory()) || (process.env.PATH || '').split(process.platform === 'win32' ? ';' : ':').some((folder) => names.some((name) => extensions.some((ext) => statSync(join(folder, name + ext), { throwIfNoEntry: false })?.isFile())));
  });
  return [...new Set([...running, ...available])];
}

export const CONTROL_SCHEMA_VERSION = 1;

const SIGN_IN_DEBOUNCE_MS = 15_000;

export function createControl({ root, stateDirectory, base, adapters, clock = Date.now, prelaunch = {}, terminalHandoff, openSignInTerminal, quotaPollMs = 120_000, jobLimitMs = null }) {
  const db = new DatabaseSync(join(stateDirectory, 'control.db'), { timeout: 10_000 });
  const currentVersion = db.prepare('PRAGMA user_version').get()?.user_version ?? 0;
  if (currentVersion > CONTROL_SCHEMA_VERSION) {
    db.close();
    throw new Error(`Unsupported control.db schema version ${currentVersion} (max supported: ${CONTROL_SCHEMA_VERSION}).`);
  }
  db.exec(`PRAGMA journal_mode = WAL;
    CREATE TABLE IF NOT EXISTS control_state (id INTEGER PRIMARY KEY CHECK (id = 1), data TEXT NOT NULL) STRICT;
    PRAGMA user_version = ${CONTROL_SCHEMA_VERSION};`);
  db.prepare('INSERT OR IGNORE INTO control_state VALUES (1, ?)').run(JSON.stringify(initialState()));
  const read = db.prepare('SELECT data FROM control_state WHERE id = 1');
  const write = db.prepare('UPDATE control_state SET data = ? WHERE id = 1');
  const state = () => JSON.parse(read.get().data);
  const active = new Map();
  let providers = [];
  let discoveredProviders = [];
  const terminalProviders = new Map();
  const detectedProviders = new Map();
  let agentRegistry = loadTrustedRegistry({ stateDir: stateDirectory });
  let allocation = loadAllocation();
  let detectedLabels = agentRegistry.labels;
  const onboardingRuns = new Map();
  /** @type {Map<string, { runId: string, agentId: string, label: string, pid: number, startedAt: number, lastHeartbeatAt: number }>} */
  const activeInstallLocks = new Map();
  /** @type {Map<string, { runId: string, agentId: string, label: string, pid: number, startedAt: number, lastHeartbeatAt: number }>} */
  const activeConnectRuns = new Map();
  const onboardingLockMaxAgeMs = Number.isFinite(adapters?.onboardingLockMaxAgeMs)
    ? adapters.onboardingLockMaxAgeMs
    : 10 * 60 * 1000;
  const onboardingLockAbsoluteMaxMs = Number.isFinite(adapters?.onboardingLockAbsoluteMaxMs)
    ? adapters.onboardingLockAbsoluteMaxMs
    : 35 * 60 * 1000;

  function isPidAlive(pid) {
    if (!Number.isInteger(pid) || pid <= 0) return false;
    if (pid === process.pid) return true;
    try {
      process.kill(pid, 0);
      return true;
    } catch (error) {
      return error?.code === 'EPERM';
    }
  }

  function inspectLockEntry(lockMap, key) {
    const lock = lockMap.get(key);
    if (!lock) return null;
    const run = onboardingRuns.get(lock.runId);
    const now = clock();
    const isWaitingForUser = Boolean(run?.state?.waitingForUser);
    const idleExpired = !isWaitingForUser && (now - lock.lastHeartbeatAt) > onboardingLockMaxAgeMs;
    const absoluteExpired = (now - lock.startedAt) > onboardingLockAbsoluteMaxMs;
    const deadOwner = !isPidAlive(lock.pid);
    const finished = !run || run.state.status !== 'running';
    if (finished || deadOwner || idleExpired || absoluteExpired) {
      if (run && run.state.status === 'running') {
        try { run.controller.abort(); } catch {}
        try { run.confirmSignedIn?.(); } catch {}
        run.state.status = 'failed';
        run.state.waitingForUser = false;
        run.state.needsUser = null;
        run.state.error = 'Previous setup run expired and was cleared automatically.';
        run.state.finishedAt = timestamp();
      }
      lockMap.delete(key);
      return null;
    }
    return {
      ...lock,
      phase: run.state.phase,
      phaseLabel: run.state.phaseLabel,
      waitingForUser: Boolean(run.state.waitingForUser),
    };
  }

  function getActiveInstallLock(agentId) {
    if (!agentId) return null;
    return inspectLockEntry(activeInstallLocks, String(agentId).toLowerCase());
  }

  function getActiveConnectLock(agentId) {
    if (!agentId) return null;
    return inspectLockEntry(activeConnectRuns, String(agentId).toLowerCase());
  }

  function listActiveOnboardingLocks() {
    const active = [];
    for (const key of [...activeInstallLocks.keys()]) {
      const entry = inspectLockEntry(activeInstallLocks, key);
      if (entry) active.push({ ...entry, lockKind: 'install' });
    }
    for (const key of [...activeConnectRuns.keys()]) {
      const entry = inspectLockEntry(activeConnectRuns, key);
      if (entry) active.push({ ...entry, lockKind: 'connect' });
    }
    return active;
  }

  function phaseLabelFor(phase, status, message = '', signInMode = 'browser') {
    if (status === 'completed' || status === 'done') return 'Done';
    if (status === 'failed') return 'Needs attention';
    if (status === 'canceled') return 'Canceled';
    if (phase === 'detect') return 'Checking';
    if (phase === 'install') return /download/i.test(message) ? 'Downloading' : 'Installing';
    if (phase === 'sign-in') {
      if (status === 'waiting') {
        return signInMode === 'terminal' ? 'Sign in in a terminal pane' : 'Waiting for you to sign in in your browser';
      }
      return 'Checking sign-in';
    }
    if (phase === 'verify') return 'Checking';
    if (phase === 'save') return 'Saving';
    return 'Working';
  }

  function reloadAgentsAndAllocation() {
    agentRegistry = loadTrustedRegistry({ stateDir: stateDirectory });
    allocation = loadAllocation();
    detectedLabels = agentRegistry.labels;
  }

  async function detectBinaryVersion(binary, providerId) {
    const resolver = adapters?.resolveProviderCommand ?? resolveProviderCommand;
    const launcher = adapters?.launch ?? launch;
    const resolved = resolver(providerId, { binaryFor: () => binary });
    if (!resolved?.command) return { installed: false, version: null };
    const result = await launcher(resolved.command, [...(resolved.prefixArgs ?? []), '--version'], { timeout: 6000 }).catch(() => ({ code: 1, stdout: '' }));
    if (result?.code !== 0) return { installed: true, version: null };
    const version = (result.stdout || '').split(/\r?\n/).find((line) => line.trim())?.trim().slice(0, 120) || null;
    return { installed: true, version };
  }

  async function startOnboardingRun({ entry, preset, placement, force = false, mode = 'full', attachIfRunning = false, restartIfRunning = false }) {
    const agentKey = String(entry.id || entry.providerId || '').toLowerCase();
    const isConnectOnly = mode === 'connect-only';
    const isInstallOnly = mode === 'install-only';
    const lockMap = isConnectOnly ? activeConnectRuns : activeInstallLocks;
    const existingLock = isConnectOnly ? getActiveConnectLock(agentKey) : getActiveInstallLock(agentKey);

    // Before reporting "already running" for an install, check if the agent is already installed on disk.
    if (isInstallOnly) {
      const already = await detectBinaryVersion(entry.binary || agentKey, entry.providerId || agentKey);
      if (already.installed && already.version) {
        if (existingLock) {
          const oldRun = onboardingRuns.get(existingLock.runId);
          try { oldRun?.controller.abort(); } catch {}
          lockMap.delete(agentKey);
        }
        const doneId = randomUUID();
        const finishedAt = timestamp();
        const doneState = {
          runId: doneId,
          agentId: entry.id || entry.providerId,
          providerId: entry.providerId || entry.id,
          label: entry.label || entry.id,
          mode,
          status: 'completed',
          phase: 'install',
          phaseLabel: 'Done',
          phases: {
            detect: { status: 'passed', message: `Found ${entry.label || entry.id} (${already.version}).` },
            install: { status: 'skipped', message: `${entry.label || entry.id} is already installed.` },
            'sign-in': { status: 'pending', message: '' },
            verify: { status: 'pending', message: '' },
            save: { status: 'pending', message: '' },
          },
          message: `${entry.label || entry.id} is already installed.`,
          needsUser: null,
          waitingForUser: false,
          details: '',
          logFile: null,
          logTail: '',
          error: null,
          note: null,
          readOnlyEnforcement: null,
          startedAt: finishedAt,
          finishedAt,
        };
        onboardingRuns.set(doneId, {
          state: doneState,
          controller: new AbortController(),
          promise: Promise.resolve({ ok: true, alreadyInstalled: true }),
          confirmSignedIn: () => {},
          reopenSignIn: () => false,
        });
        return { runId: doneId, alreadyInstalled: true };
      }
    }

    if (existingLock) {
      if (isConnectOnly && restartIfRunning) {
        const oldRun = onboardingRuns.get(existingLock.runId);
        try {
          oldRun?.controller.abort();
          oldRun?.confirmSignedIn?.();
        } catch {}
        lockMap.delete(agentKey);
      } else if (attachIfRunning) {
        return { runId: existingLock.runId, attached: true };
      } else {
        throw Object.assign(
          new Error(`Another setup is already running for ${existingLock.label}.`),
          {
            statusCode: 409,
            code: 'onboarding-busy',
            activeRun: {
              runId: existingLock.runId,
              agentId: existingLock.agentId,
              label: existingLock.label,
              phase: existingLock.phase,
              phaseLabel: existingLock.phaseLabel,
              startedAt: existingLock.startedAt,
            },
          },
        );
      }
    }

    const runId = randomUUID();
    const controller = new AbortController();
    let resolveConfirm = null;
    let reopenSignInFn = null;
    const confirmPromise = new Promise((resolve) => { resolveConfirm = resolve; });
    const startedMs = clock();
    const runState = {
      runId,
      agentId: entry.id || entry.providerId,
      providerId: entry.providerId || entry.id,
      label: entry.label || entry.id,
      mode,
      status: 'running',
      phase: 'detect',
      phaseLabel: 'Checking',
      phases: {
        detect: { status: 'pending', message: '' },
        install: { status: 'pending', message: '' },
        'sign-in': { status: 'pending', message: '' },
        verify: { status: 'pending', message: '' },
        save: { status: 'pending', message: '' },
      },
      message: `Starting setup for ${entry.label || entry.id}...`,
      needsUser: null,
      waitingForUser: false,
      signInMode: Array.isArray(entry.signIn?.login) && entry.signIn.login.length ? 'browser' : 'terminal',
      details: '',
      logFile: null,
      logTail: '',
      error: null,
      note: null,
      readOnlyEnforcement: null,
      startedAt: timestamp(),
      finishedAt: null,
    };
    const lockRecord = {
      runId,
      agentId: runState.agentId,
      label: runState.label,
      pid: process.pid,
      startedAt: startedMs,
      lastHeartbeatAt: startedMs,
    };
    lockMap.set(agentKey, lockRecord);

    const recordRunLog = ({ command = '', exitCode = null, output = '', error = '' }) => {
      try {
        const written = writeInstallLog({
          agentId: runState.agentId,
          mode,
          command,
          exitCode,
          output,
          error,
          ...(adapters?.logsDir ? { logsDir: adapters.logsDir } : {}),
          now: new Date(clock()),
        });
        runState.logFile = written.logFile;
        runState.logTail = written.tail;
      } catch {}
    };

    const promise = onboardAgent({
      entry,
      preset,
      placement,
      force,
      mode,
      signal: controller.signal,
      onRegisterReopenSignIn: (fn) => { reopenSignInFn = fn; },
      onProgress: (event) => {
        const currentLock = lockMap.get(agentKey);
        if (currentLock?.runId === runId) {
          currentLock.lastHeartbeatAt = clock();
        }
        if (event.signInMode) runState.signInMode = event.signInMode;
        runState.phase = event.phase;
        runState.phaseLabel = phaseLabelFor(event.phase, event.status, event.message, runState.signInMode);
        if (Object.hasOwn(runState.phases, event.phase)) {
          runState.phases[event.phase] = { status: event.status, message: redactAndCap(event.message, 500) };
        }
        runState.message = redactAndCap(event.message, 500);
        runState.needsUser = event.needsUser ? redactAndCap(event.needsUser, 500) : null;
        runState.waitingForUser = Boolean(event.needsUser || (event.phase === 'sign-in' && event.status === 'waiting'));
        if (event.details) runState.details = redactAndCap(event.details, 1000);
      },
      waitForConfirmation: () => confirmPromise,
      terminalFallback: openSignInTerminal,
      launcher: adapters?.launch,
      resolver: adapters?.resolveProviderCommand,
      runner: adapters?.runProvider,
      installer: adapters?.installer,
      quotaReader: adapters?.readProviderQuota,
      pollIntervalMs: adapters?.pollIntervalMs,
      installTimeoutMs: adapters?.installTimeoutMs,
      signInTimeoutMs: adapters?.signInTimeoutMs,
      ttyFallbackDelayMs: adapters?.ttyFallbackDelayMs,
      validateAllocationAfterWrite: adapters?.validateAllocationAfterWrite,
    }).then((result) => {
      const cmdStr = result.installCommand || entry.install?.[process.platform] || (entry.signIn?.login ? `${entry.binary} ${entry.signIn.login.join(' ')}` : entry.binary);
      recordRunLog({
        command: cmdStr,
        exitCode: result.exitCode ?? (result.ok ? 0 : 1),
        output: result.rawOutput || result.details || runState.details || runState.message,
        error: result.ok ? '' : (result.error || ''),
      });
      if (result.ok) {
        reloadAgentsAndAllocation();
        if (!closing) void refresh().catch(() => {});
        runState.status = 'completed';
        runState.phaseLabel = 'Done';
        runState.needsUser = null;
        runState.waitingForUser = false;
        runState.note = result.note ?? null;
        runState.readOnlyEnforcement = result.readOnlyEnforcement ?? null;
      } else if (result.canceled) {
        runState.status = 'canceled';
        runState.phaseLabel = 'Canceled';
        runState.needsUser = null;
        runState.waitingForUser = false;
        runState.error = redactAndCap(result.error, 500);
      } else {
        runState.status = 'failed';
        runState.phaseLabel = 'Needs attention';
        runState.needsUser = null;
        runState.waitingForUser = false;
        runState.error = redactAndCap(result.error, 500);
        if (result.details) runState.details = redactAndCap(result.details, 1000);
      }
      runState.finishedAt = timestamp();
      return result;
    }).catch((error) => {
      const msg = redactAndCap(error?.message || 'Onboarding failed', 500);
      recordRunLog({
        command: entry.install?.[process.platform] || entry.binary || '',
        exitCode: null,
        output: runState.details || runState.message,
        error: msg,
      });
      runState.status = controller.signal.aborted ? 'canceled' : 'failed';
      runState.phaseLabel = controller.signal.aborted ? 'Canceled' : 'Needs attention';
      runState.needsUser = null;
      runState.waitingForUser = false;
      runState.error = msg;
      runState.finishedAt = timestamp();
      return { ok: false, error: runState.error };
    }).finally(() => {
      if (lockMap.get(agentKey)?.runId === runId) lockMap.delete(agentKey);
    });
    onboardingRuns.set(runId, {
      state: runState,
      controller,
      promise,
      confirmSignedIn: () => resolveConfirm?.(),
      reopenSignIn: () => Boolean(reopenSignInFn?.()),
    });
    return { runId };
  }
  function agentCapabilities(agent) {
    if (agent.id === 'codex' || agent.id === 'agy' || agent.providerId === 'codex' || agent.providerId === 'gemini') {
      return { executable: true, workspaceWrite: true };
    }
    if (!isHeadlessActive(agent)) {
      return { executable: false, workspaceWrite: false };
    }
    const workspaceWrite = Object.hasOwn(agent.headless.access, 'workspace-write');
    const discovered = discoveredProviders.find((provider) => provider.id === agent.providerId);
    const binaryFound = discovered
      ? Boolean(discovered.available || discovered.installed)
      : Boolean(resolveProviderCommand(agent.providerId, agentRegistry).command);
    return { executable: binaryFound, workspaceWrite };
  }
  const raceManager = createRaceManager({
    root,
    stateDirectory,
    runContender: async ({ contender, worktree, prompt }) => {
      if (!adapters?.runProvider) {
        return { ok: false, error: 'Provider execution adapter is unavailable.' };
      }
      const resolvedProviderId = agentRegistry.providerIdFor(contender.providerId);
      const agent = agentRegistry.byId.get(contender.providerId) ?? agentRegistry.byProviderId.get(resolvedProviderId);
      const isBuiltIn = resolvedProviderId === 'codex' || resolvedProviderId === 'gemini';
      if (!isBuiltIn) {
        if (!agent || !isHeadlessActive(agent)) {
          return {
            ok: false,
            error: `Agent "${contender.providerId}" is not executable for Compare (no enabled headless adapter). See GUIDE §5.2.`,
          };
        }
        if (!Object.hasOwn(agent.headless.access, 'workspace-write')) {
          return {
            ok: false,
            error: `Agent "${contender.providerId}" does not support workspace-write for Compare. See GUIDE §5.2.`,
          };
        }
      }
      const started = performance.now();
      const result = await adapters.runProvider({
        providerId: resolvedProviderId,
        prompt,
        cwd: worktree,
        access: 'workspace-write',
        root: worktree,
        registry: agentRegistry,
      });
      return result && { ...result, durationMs: result.durationMs ?? Math.round(performance.now() - started) };
    },
  });
  function mergeDetectedProviders() {
    const hasClaudeCode = discoveredProviders.some((provider) => provider.id === 'claude-code');
    providers = discoveredProviders.map((provider) => {
      const detected = detectedProviders.get(provider.id)
        ?? (provider.id === 'claude-code' ? detectedProviders.get('claude') : undefined);
      if (!detected) return provider;
      const running = [...terminalProviders.values()].some((tid) => tid === provider.id || (provider.id === 'claude-code' && tid === 'claude'));
      return { ...provider, mode: 'cli', installed: provider.installed || running,
        available: provider.mode === 'cli' ? provider.available : running };
    });
    for (const [id, provider] of detectedProviders) {
      if (id === 'claude' && (hasClaudeCode || providers.some((entry) => entry.id === 'claude-code'))) continue;
      if (!providers.some((entry) => entry.id === id)) {
        const label = id === 'claude' ? 'Claude Code' : provider.label;
        providers.push({ ...provider, label, installed: [...terminalProviders.values()].includes(id) });
      }
    }
  }
  let refreshPromise;
  let quotaPromise;
  const usageErrors = new Map();
  let closing = false;
  const signInStarted = new Map();
  // Observations expire at the provider's next reset, so keep re-reading them while running.
  // A sign-in check can time out while the machine is busy (for example right after reopening), which
  // leaves an installed agent marked unavailable and therefore never polled. Re-run discovery then,
  // instead of re-reading quotas for a stale provider list.
  const needsDiscovery = () => !providers.length
    || providers.some((entry) => entry.mode === 'cli' && entry.installed && !entry.available);
  const pollUsage = () => {
    if (closing) return;
    void (needsDiscovery() ? refresh() : readQuotas()).catch(() => {});
  };
  const quotaTimer = quotaPollMs > 0 ? setInterval(pollUsage, quotaPollMs) : null;
  quotaTimer?.unref?.();
  // Quick retries shortly after start, so a transient startup failure heals in seconds, not minutes.
  let startupRetries = 0;
  const startupRetryTimer = quotaPollMs > 0 ? setInterval(() => {
    startupRetries += 1;
    if (closing || startupRetries > 4) { clearInterval(startupRetryTimer); return; }
    if (needsDiscovery()) pollUsage(); else clearInterval(startupRetryTimer);
  }, Math.min(15_000, quotaPollMs)) : null;
  startupRetryTimer?.unref?.();
  const rolesFolder = join(stateDirectory, 'roles');
  const localSkillsFolder = join(stateDirectory, 'skills');
  const workflowsFolder = (current = state()) => current.preferences.workflowsFolder || join(stateDirectory, 'workflows');
  seedStarterTemplates({ stateDirectory, rolesFolder, workflowsFolder: workflowsFolder() });

  function markdownFiles(folder) {
    try {
      return readdirSync(folder, { withFileTypes: true })
        .filter((entry) => entry.isFile() && /\.md$/i.test(entry.name))
        .map((entry) => entry.name).sort((a, b) => a.localeCompare(b));
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
      return [];
    }
  }

  function readMarkdown(folder, id) {
    if (typeof id !== 'string' || basename(id) !== id || /[:\\/]/.test(id) || !/\.md$/i.test(id)) throw makeError(400, 'Invalid Markdown file name');
    const file = join(folder, id);
    if (!lstatSync(file, { throwIfNoEntry: false })?.isFile()) throw makeError(404, 'Markdown file not found');
    const content = readFileSync(file, 'utf8');
    const match = /^\uFEFF?---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(content);
    const field = (key) => {
      const value = match?.[1].match(new RegExp('^' + key + ':[ \\t]*(.*)$', 'm'))?.[1]?.trim() ?? '';
      if (value.startsWith('"')) {
        try { return JSON.parse(value); } catch { return value; }
      }
      return value.replace(/^'(.*)'$/, '$1');
    };
    return {
      name: field('name') || id.slice(0, -3), description: field('description'), format: field('format'),
      body: content.slice(match?.[0].length ?? 0).trim(), content,
    };
  }

  function skillDescription(content) {
    const frontmatter = /^\uFEFF?---[ \t]*\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(content)?.[1] || '';
    const match = /^([ \t]*)description:[ \t]*([^\r\n]*)/m.exec(frontmatter);
    if (!match) return '';
    const value = match[2].trim();
    if (value.startsWith('"') && value.endsWith('"')) {
      try { return JSON.parse(value); } catch { return value; }
    }
    if (value.startsWith("'") && value.endsWith("'")) return value.slice(1, -1).replace(/''/g, "'");
    const block = /^[>|][-+]?$/;
    const lines = block.test(value) ? [] : [value];
    const remaining = frontmatter.slice(match.index + match[0].length).split(/\r?\n/).slice(1);
    for (const line of remaining) {
      if (line.trim() && /^[ \t]*/.exec(line)[0].length <= match[1].length) break;
      lines.push(line.trim());
    }
    return lines.join(value.startsWith('|') && block.test(value) ? '\n' : ' ').trim();
  }

  function skillDetails(content, sourceUrl) {
    const links = new Map(sourceUrl ? [[sourceUrl, 'Official skill source']] : []);
    const markdownLinks = /\[([^\]\r\n]+)\]\(<?([^\s>)]+)>?(?:\s+"[^"]*")?\)/g;
    function addLink(label, value) {
      try {
        const url = new URL(value, sourceUrl);
        if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) return;
        if (!links.has(url.href)) links.set(url.href, label || url.href);
      } catch {}
    }
    const plain = content.replace(markdownLinks, (_, label, value) => { addLink(label, value); return ''; });
    for (const match of plain.matchAll(/https?:\/\/[^\s<>"`\])]+/g)) addLink('', match[0].replace(/[.,;]+$/, ''));
    return { description: skillDescription(content), links: [...links].map(([url, label]) => ({ url, label })) };
  }

  function slug(name) {
    const id = name.toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, 80).replace(/^-+|-+$/g, '');
    if (!id || /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])$/.test(id)) throw makeError(400, 'Choose a name usable as a file name');
    return id;
  }

  function oneLine(value, label, limit) {
    const line = text(value, label, limit);
    if (/[\r\n]/.test(line)) throw makeError(400, `${label} must be one line`);
    return line;
  }

  function saveMarkdown(folder, file, fields, body) {
    mkdirSync(folder, { recursive: true });
    const header = Object.entries(fields).map(([key, value]) => `${key}: ${JSON.stringify(value)}`);
    try { writeFileSync(join(folder, file), ['---', ...header, '---', body, ''].join('\n'), { encoding: 'utf8', flag: 'wx' }); }
    catch (error) {
      if (error.code === 'EEXIST') throw makeError(409, 'A file with that name already exists');
      throw error;
    }
  }

  function roleTarget({ target, rangeId }) {
    const valid = (id) => typeof id === 'string' && /^[\w-]{1,120}$/.test(id);
    if (target?.kind === 'terminal' && valid(rangeId) && valid(target.paneId)) return JSON.stringify(['terminal', rangeId, target.paneId]);
    if (target?.kind === 'account' && valid(target.accountId)) return JSON.stringify(['account', target.accountId]);
    throw makeError(400, 'Select a valid role target');
  }

  function mutate(fn) {
    db.exec('BEGIN IMMEDIATE');
    try {
      const current = state();
      const result = fn(current);
      write.run(JSON.stringify(current));
      db.exec('COMMIT');
      return result;
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  }

  mutate((current) => {
    for (const skill of current.skills) {
      if (skill.status === 'vetted') Object.assign(skill, { status: 'installed', path: null, source: 'local' });
    }
  });

  // One-time migration: blank-task routes and per-agent fallbacks were folded into per-task routes.
  mutate((current) => {
    const prefs = current.preferences;
    if (!('blankTaskRoutes' in prefs) && !('agentFallbacks' in prefs)) return;
    const defaults = allocation?.routes ?? taskRoutes;
    const fallbackFor = (agent) => prefs.agentFallbacks?.[agent]?.fallback || prefs.blankTaskRoutes?.[agent] || '';
    prefs.routes ??= {};
    for (const [task, order] of Object.entries(defaults)) {
      const first = order?.[0];
      const fallback = first && fallbackFor(first);
      if (fallback && fallback !== first && !prefs.routes[task]?.length) prefs.routes[task] = [first, fallback];
    }
    if (Object.values(prefs.agentFallbacks ?? {}).some((routine) => routine?.promptForApproval)) prefs.askBeforeSwitching = true;
    delete prefs.blankTaskRoutes;
    delete prefs.agentFallbacks;
  });

  const findJob = (current, id) => {
    const job = current.jobs.find((item) => item.id === id);
    if (!job) throw makeError(404, 'Job not found');
    return job;
  };
  const findNote = (current, id) => current.notes.find((note) => note.id === id) ?? base.snapshot().notes.find((note) => note.id === id);

  function record(current, kind, message, job) {
    current.events.push({ id: randomUUID(), kind, text: redact(message), jobId: job?.id ?? null, createdAt: timestamp() });
    if (current.events.length > 1500) current.events.splice(0, current.events.length - 1500);
  }

  function transition(current, job, status, message) {
    job.status = status;
    job.updatedAt = timestamp();
    record(current, status, message, job);
    return job;
  }

  function addNote(current, value, role = 'user', jobId = null) {
    const note = { id: randomUUID(), text: value, role, jobId, createdAt: timestamp() };
    current.notes.push(note);
    return note;
  }

  function newJob(current, input, extra = {}) {
    if (!findNote(current, input.noteId)) throw makeError(404, 'Source note not found');
    const task = input.task ?? 'implementation';
    if (!isKnownTask(task, allocation)) throw makeError(400, 'Unknown task');
    const priority = input.priority ?? current.preferences.defaultPriority;
    if (!['low', 'normal', 'high', 'urgent'].includes(priority)) throw makeError(400, 'Unknown priority');
    if (input.providerId && !providers.some((provider) => provider.id === input.providerId)) throw makeError(400, 'Unknown provider');
    const access = input.access ?? 'read-only';
    if (!['read-only', 'workspace'].includes(access)) throw makeError(400, 'Unknown workspace access');
    if (access === 'workspace' && !canWrite(task, allocation)) {
      throw makeError(400, 'Workspace writes are for implementation tasks');
    }
    const cwd = input.cwd || '.';
    if (!statSync(localPath(root, cwd)).isDirectory()) throw makeError(400, 'Use a workspace directory');
    const isolate = access === 'workspace' && (input.isolate === true || Boolean(extra.workflowRunId && hasOwnRepository(root)));
    if (input.isolate === true) requireGitAvailable();
    const allowedPaths = normalizeAllowedPaths(input.allowedPaths ?? []);
    if (allowedPaths.length && !isolate) throw makeError(400, 'File ownership paths require an isolated Git worktree');
    if (isolate && cwd !== '.') throw makeError(400, 'Start an isolated Git job from the project root');
    const attachments = input.attachments ?? [];
    if (!Array.isArray(attachments) || attachments.length > 20) throw makeError(400, 'Choose up to 20 workspace attachments');
    for (const attachment of attachments) {
      if (!statSync(localPath(root, attachment)).isFile()) throw makeError(400, 'Choose workspace files as attachments');
    }
    if (input.parentId) findJob(current, input.parentId);
    if (input.model && (!input.providerId || !providers.find((provider) => provider.id === input.providerId)?.models.includes(input.model))) {
      throw makeError(400, 'Choose a discovered model on a specific provider');
    }
    if (input.effort && !['low', 'medium', 'high', 'xhigh', 'max'].includes(input.effort)) throw makeError(400, 'Unknown effort');
    // Disjoint owned paths are independent subtasks. With a project verify command to prove the result,
    // that is what lets the router fan the job out as a swarm instead of one long single-agent run.
    const independentSubtasks = input.independentSubtasks === undefined ? (isolate ? allowedPaths.length : 0) : Number(input.independentSubtasks);
    if (!Number.isInteger(independentSubtasks) || independentSubtasks < 0 || independentSubtasks > 20) throw makeError(400, 'Independent subtasks must be a whole number from 0 to 20');
    const verifyCommand = independentSubtasks > 0 ? (() => { try { return loadProjectProfile(root).verifyCommand ?? null; } catch { return null; } })() : null;
    const createdAt = timestamp();
    const job = {
      id: randomUUID(), type: 'managed', independentSubtasks, verifyCommand, noteId: input.noteId, task, priority, access, cwd, attachments, isolate, allowedPaths,
      providerId: input.providerId || null, providerPinned: Boolean(input.providerId),
      model: input.model || null, modelPinned: Boolean(input.model), effort: input.effort || null,
      owner: input.owner ? text(input.owner, 'Owner', 80) : taskLabelFor(task, allocation),
      parentId: input.parentId || null, requireSignoff: input.requireSignoff ?? current.preferences.requireSignoff,
      createdAt, updatedAt: createdAt, status: access === 'workspace' ? 'awaiting-approval' : 'queued',
      output: '', verification: null, signoff: null, handoff: null, sessionId: null, attempts: [], ...extra,
    };
    if (input.skillIds !== undefined) {
      if (!Array.isArray(input.skillIds) || input.skillIds.length > 50 ||
          input.skillIds.some((id) => !current.skills.some((skill) => skill.id === id && ['installed', 'vetted'].includes(skill.status)))) {
        throw makeError(400, 'Select installed skills.');
      }
      job.skillIds = [...new Set(input.skillIds)];
    }
    current.jobs.push(job);
    record(current, job.status, `${job.owner} assigned to ${taskLabelFor(task, allocation)}`, job);
    return job;
  }

  function checkpoint(current, job, reason, target) {
    const note = findNote(current, job.noteId);
    const directory = join(stateDirectory, 'handoffs');
    mkdirSync(directory, { recursive: true });
    const name = `${job.id}-${job.attempts.length}-${randomUUID().slice(0, 8)}.md`;
    const file = join(directory, name);
    const markdown = redact([
      `# Handoff for ${taskLabelFor(job.task, allocation)}`, '',
      `Job ${job.id} · ${timestamp()}`, `Owner ${job.owner}`, `Workspace ${job.worktree?.path ?? job.cwd}`,
      job.worktree ? `Branch ${job.worktree.branch}` : '',
      `From ${job.providerId ?? 'unassigned'} · To ${target ?? 'awaiting a provider'}`,
      `Reason ${reason}`, '', '## Objective', '', note?.text ?? '(source note unavailable)',
      '', '## Output and evidence', '', job.output || '(no output yet)',
      job.verification?.output ?? '', '', '## Next action', '',
      'Review the recorded result, continue the remaining work within the job scope, and report how to verify it.',
    ].join('\n'));
    writeFileSync(file, markdown, { flag: 'wx' });
    job.handoff = { file: name, target: target ?? null, reason, text: markdown, createdAt: timestamp() };
    record(current, 'handoff', `Saved Markdown checkpoint ${name}${target ? ` for ${target}` : ''}`, job);
    return job.handoff;
  }

  function addAttempt(job, route) {
    const attempt = { providerId: route.providerId, startedAt: timestamp(), endedAt: null, tokens: null };
    job.attempts.push(attempt);
    return attempt;
  }

  // Reads plan usage for every available CLI provider. Failures are remembered per provider so
  // the UI can say why a row has no usage instead of going blank.
  async function readQuotas() {
    if (quotaPromise) return quotaPromise;
    quotaPromise = (async () => {
      const polled = providers.filter((p) => p.available && (p.mode === 'cli' || p.usagePoll));
      const readings = await Promise.allSettled(polled.map(async (p) => adapters.readProviderQuota?.(p.id, { refresh: true })));
      if (closing) return;
      mutate((current) => {
        readings.forEach((outcome, index) => {
          const id = polled[index].id;
          const result = outcome.status === 'fulfilled' ? outcome.value : null;
          if (outcome.status === 'rejected') usageErrors.set(id, `Usage check failed: ${outcome.reason?.message ?? outcome.reason}`);
          else if (!adapters.readProviderQuota) usageErrors.set(id, 'This build has no usage reader.');
          else if (!result || result.status !== 'known') usageErrors.set(id, 'The provider did not report usage on the last check.');
          else usageErrors.delete(id);
          if (!result || result.status !== 'known') return;
          const windows = Array.isArray(result.windows) ? result.windows : [];
          const resets = windows.map((window) => window.resetAt).filter((date) => Date.parse(date) > clock()).sort();
          observe(current, result.providerId, { remaining: result.remainingPercent ?? null,
            limited: Boolean(result.limitReached), resetsAt: resets[0] ?? null,
            observedAt: result.checkedAt ?? timestamp(), source: 'provider', windows });
        });
      });
    })().finally(() => { quotaPromise = null; });
    return quotaPromise;
  }

  async function refresh() {
    if (refreshPromise) return refreshPromise;
    refreshPromise = (async () => {
      discoveredProviders = await adapters.discoverProviders({ refresh: true });
      mergeDetectedProviders();
      await readQuotas();
      return providers;
    })().finally(() => { refreshPromise = null; });
    return refreshPromise;
  }

  function observe(current, providerId, observation) {
    const previous = current.observations[providerId];
    current.observations[providerId] = observation;
    const settings = current.preferences.usageSettings?.[providerId];
    if (settings) settings.alertedThresholds = (settings.alertedThresholds ?? []).filter((threshold) => usageBlocked(observation, [threshold], clock()));
    const low = observation.limited || (observation.remaining !== null && observation.remaining <= 5);
    const previouslyLow = currentUsage(previous, clock()) && (previous.limited || (previous.remaining !== null && previous.remaining <= 5));
    if (low && !previouslyLow) {
      const affected = current.jobs.filter((job) => job.providerId === providerId && !terminal.has(job.status));
      for (const job of affected) {
        const handoff = checkpoint(current, job, 'Provider quota at or below 5%');
        addNote(current, `Low quota for ${providerId}. Handoff saved: ${handoff.file}`, 'system', job.id);
      }
      if (!affected.length) addNote(current, `Low quota for ${providerId}; no active job requires a handoff.`, 'system');
      record(current, 'quota', `${providerId}: ${observation.limited ? 'limit reached' : `${observation.remaining}% remaining`}. ${affected.length} handoff(s) saved.`);
    }
  }

  function ready(current, job) {
    return (job.requires ?? []).every((key) => current.jobs.some((candidate) =>
      candidate.workflowRunId === job.workflowRunId && candidate.stepId === key && settled.has(candidate.status)));
  }

  function swarmDirective(job) {
    const command = Array.isArray(job.verifyCommand) ? job.verifyCommand.join(' ') : String(job.verifyCommand ?? '');
    return [
      'Swarm run chosen by the router to save time and usage.',
      `You coordinate. Split the work into at most ${job.independentSubtasks} independent subtasks, one per owned path, and give each to a lightweight worker that touches only its own files.`,
      `When the workers finish, confirm each owned path by reading it, and report what you saw. Jackalope runs the project verify command (${command}) after you finish, so do not run it yourself, and do not retry a command that is refused. If the subtasks turn out not to be independent, say so and do the work alone instead.`,
    ].join(' ');
  }

  function promptFor(current, job) {
    const note = findNote(current, job.noteId);
    const reply = job.type === 'chat' && job.parentId
      ? current.jobs.find((item) => item.id === job.parentId) : null;
    const history = [...base.snapshot().notes, ...current.notes]
      .filter((entry) => entry.id !== note.id).slice(-8)
      .map((entry) => `${entry.role ?? 'user'}: ${redact(entry.text).slice(0, 1300)}`).join('\n');
    const inputs = current.jobs.filter((item) => item.workflowRunId && item.workflowRunId === job.workflowRunId &&
      job.requires?.includes(item.stepId)).map((item) => `${item.owner}\n${redact(item.output).slice(0, 2200)}`).join('\n\n');
    const installed = current.skills.filter((skill) => ['installed', 'vetted'].includes(skill.status) &&
      (!skill.agents?.length || skill.agents.includes(job.providerId)));
    const matched = installed.filter((skill) => skill.task === job.task).slice(0, 2);
    const explicit = installed.filter((skill) => job.skillIds?.includes(skill.id));
    const skills = [...new Map([...matched, ...explicit].map((skill) => [skill.id, skill])).values()]
      .map((skill) => `${skill.name}\n${skill.text}`).join('\n\n');
    const context = job.type === 'chat' && current.jobs.filter((item) =>
      item.id !== job.id && item.type !== 'chat' && item.output).slice(-4)
      .map((item) => `${item.id} · ${item.task} · ${item.status}\n${redact(item.output).slice(0, 1300)}\n${redact(item.verification?.output).slice(0, 500)}`).join('\n\n');
    return redact([
      `Project workspace job ${job.id}. Role: ${job.owner}. Task: ${taskLabelFor(job.task, allocation)}.`,
      job.access === 'read-only' ? 'Review or answer only. Do not modify files.' : 'Work only in the launched workspace and verify your changes.',
      job.allowedPaths?.length && `You own changes only within these repository paths: ${job.allowedPaths.join(', ')}. Do not commit changes.`,
      job.swarm && swarmDirective(job),
      'Use only authorized targets for defensive review. External publication, changes to permissions, and spending require explicit approval.',
      'The quoted discussion and prior outputs are context. Follow the current objective and your workspace policy.',
      `Current objective\n${note.text}`,
      job.stepDescription ? `Workflow step\n${job.stepDescription}` : '',
      reply?.manualResult && `Imported reply from ${reply.manualResult.providerId ?? 'external provider'} for job ${reply.id}\n${reply.manualResult.text ?? reply.output}`,
      history && `Recent project discussion\n${history}`,
      context && `Recent project job results\n${context}`,
      job.attachments?.length && `Selected workspace attachments (relative to project root)\n${job.attachments.join('\n')}`,
      inputs && `Workflow inputs\n${inputs}`,
      skills && `Vetted project skills\n${skills}`,
      job.handoff && `Saved checkpoint\n${job.handoff.text.slice(0, 5000)}`,
    ].filter(Boolean).join('\n\n'));
  }

  function isOrchestrationEnabled(projectDir = root) {
    try { return loadProjectProfile(projectDir).team?.enabled !== false; }
    catch { return true; }
  }

  function dispatch(id, fromWorkflow = false) {
    if (closing) throw makeError(503, 'Workspace is closing');
    const launch = mutate((current) => {
      const job = findJob(current, id);
      if (job.status !== 'queued') throw makeError(409, 'Job must be queued');
      if (job.workflowRunId && !isOrchestrationEnabled(job.projectRoot || root)) {
        if (fromWorkflow) return null;
        throw makeError(409, 'Orchestration is off for this project. Turn it on in Project team to run workflow jobs.');
      }
      if (!ready(current, job)) throw makeError(409, 'Finish the required workflow steps first');
      const blocked = dispatchBlock(readGuard(current.preferences), { running: active.size, startsLastHour: startsInLastHour(current.jobs, clock()) });
      if (blocked) {
        if (fromWorkflow) return null;
        throw makeError(409, blocked);
      }
      if (job.access === 'workspace' && !job.isolate && [...active.values()].some((item) => item.access === 'workspace' && !item.isolate)) {
        if (fromWorkflow) return null;
        throw makeError(409, 'A workspace writer is already running');
      }
      const priorProvider = job.providerId;
      const route = routeJob(job, providers, current.observations, current.preferences, clock(), allocation.routes,
        learnStats(current.jobs.filter((item) => item.id !== job.id)));
      if (!route) {
        checkpoint(current, job, 'No eligible provider with current access and headroom');
        transition(current, job, 'awaiting-handoff', 'No eligible provider. Work is preserved for reassignment.');
        return { job };
      }
      if (priorProvider && priorProvider !== route.providerId) {
        checkpoint(current, job, 'Switched to an eligible provider at a checkpoint', route.providerId);
        job.sessionId = null;
      }
      Object.assign(job, route);
      if (route.swarm) record(current, 'swarm', `Swarm launched: ${route.model ?? route.providerId} coordinates ${job.independentSubtasks} independent subtasks`, job);
      try {
        const why = explainRouteChoice(job, route, allocation, current.preferences);
        appendActivity(root, {
          agentId: route.providerId,
          eventType: 'task.sent',
          detail: `${job.title || job.task || 'Task'} routed to ${route.providerId}`,
          why,
        });
      } catch {}
      if (route.mode === 'manual') {
        checkpoint(current, job, 'User-assisted provider handoff', route.providerId);
        transition(current, job, 'awaiting-handoff', `Open ${route.providerId}, submit the ready brief, and import the result`);
        return { job };
      }
      if (job.isolate && !job.worktree) job.worktree = createJobWorktree(root, stateDirectory, job.id);
      const cwd = job.worktree?.path ?? localPath(root, job.cwd);
      addAttempt(job, route);
      transition(current, job, 'running', `Running on ${route.providerId}${route.model ? ` · ${route.model}` : ''}`);
      return { job, prompt: promptFor(current, job), cwd };
    });
    if (!launch?.prompt) return launch?.job ?? null;

    const controller = new AbortController();
    const { job } = launch;
    const limitMs = jobLimitMs ?? readGuard(state().preferences).maxJobMinutes * 60_000;
    const timer = setTimeout(() => {
      if (closing) return;
      mutate((current) => {
        const live = findJob(current, id);
        if (live.status !== 'running') return;
        live.timedOut = true;
        checkpoint(current, live, 'Time limit reached');
        transition(current, live, 'failed', `Stopped after ${limitMs < 60_000 ? `${Math.round(limitMs / 1000)} seconds` : `${Math.round(limitMs / 60_000)} minutes`} (the run limit). Work was preserved.`);
      });
      controller.abort();
    }, limitMs);
    timer.unref?.();
    const promise = Promise.resolve().then(async () => {
      if (prelaunch !== false) {
        const check = typeof prelaunch === 'function'
          ? await prelaunch(launch.cwd, job)
          : await prelaunchCheck(launch.cwd, prelaunch);
        if (check?.warnings?.length && !closing) {
          mutate((current) => {
            const currentJob = findJob(current, id);
            for (const warning of check.warnings) {
              record(current, 'prelaunch', warning, currentJob);
            }
          });
        }
        if (check?.blocked) {
          return { ok: false, needsInput: true, error: check.reason || 'Pre-launch check requires user decision' };
        }
      }
      if (job.worktree) {
        const baseline = snapshotWorktree(launch.cwd);
        mutate((current) => { const live = findJob(current, id); if (live.worktree) live.worktree.baseline = baseline; });
      }
      if (controller.signal.aborted) return { ok: false, error: 'Run was stopped before the provider started' };
      return adapters.runProvider({
        providerId: job.providerId, model: job.model, effort: job.effort, sessionId: job.sessionId,
        prompt: launch.prompt, cwd: launch.cwd, signal: controller.signal,
        access: job.access === 'workspace' ? 'workspace-write' : 'read-only',
      }, (event) => {
        if (closing || !['tool', 'approval', 'input', 'session'].includes(event?.type)) return;
        mutate((current) => {
          const currentJob = findJob(current, id);
          if (currentJob.status !== 'running') return;
          if (event.sessionId) currentJob.sessionId = event.sessionId;
          if (event.type !== 'session') record(current, event.type, event.tool ?? event.text ?? event.type, currentJob);
        });
      });
    }).catch((error) => ({ ok: false, error: error.message })).then((result) => {
      if (closing) return;
      const fallback = mutate((current) => {
        const changed = findJob(current, id);
        const attempt = changed.attempts.at(-1);
        attempt.endedAt = timestamp();
        const counts = result.usage ?? {};
        const input = counts.inputTokens ?? counts.input_tokens;
        const output = counts.outputTokens ?? counts.output_tokens;
        const total = counts.totalTokens ?? counts.total_tokens;
        attempt.tokens = total ?? (Number.isFinite(input) && Number.isFinite(output) ? input + output : null);
        if (changed.status === 'cancelled' || changed.timedOut) return false;
        changed.output = redact(result.text || result.error).slice(-30000);
        changed.exitCode = result.exitCode ?? null;
        changed.sessionId = result.sessionId ?? changed.sessionId;
        if (result.quotaLimited) {
          observe(current, changed.providerId, { remaining: null, limited: true, source: 'provider',
            observedAt: timestamp(), resetsAt: null });
          checkpoint(current, changed, 'Provider reported a usage limit');
          const route = resolveTaskRoute(changed.task, current.preferences, changed.providerId);
          const focusHandoff = current.preferences.usageSettings?.[changed.providerId]?.autoFocusFallback && route?.order[1];
          const retry = current.preferences.autoSwitch && !focusHandoff && !changed.providerPinned &&
            changed.access === 'read-only' && changed.attempts.length < 3;
          if (retry) changed.excludedProviders = [...new Set([...(changed.excludedProviders ?? []), changed.providerId])];
          transition(current, changed, retry ? 'queued' : 'awaiting-handoff', 'Provider limit reached. Work was preserved.');
          return retry;
        }
        if (result.needsInput) {
          checkpoint(current, changed, 'Provider requires input or approval');
          transition(current, changed, 'awaiting-input', 'Finish the pending action in the provider window and import the result');
          return false;
        }
        if (!result.ok) {
          transition(current, changed, 'failed', 'Provider execution failed. Review the output before retrying.');
          return false;
        }
        if (changed.worktree) {
          changed.ownership = checkWorktreeOwnership(changed.worktree.path, changed.allowedPaths, changed.worktree.base, changed.worktree.baseline);
          if (!changed.ownership.passed) {
            checkpoint(current, changed, 'Changes exceeded the approved file ownership');
            transition(current, changed, 'failed', 'Changed files exceeded the approved ownership paths. The isolated worktree is preserved.');
            return false;
          }
        }
        if (changed.output) addNote(current, changed.output, changed.providerId, changed.id);
        transition(current, changed, changed.requireSignoff ? 'awaiting-signoff' : 'completed',
          'Provider finished. Verification is recorded separately.');
        return false;
      });
      if (fallback) {
        active.delete(id);
        dispatch(id);
      }
      const currentJob = findJob(state(), id);
      if (currentJob.recheck && ['completed', 'awaiting-signoff'].includes(currentJob.status)) {
        return handle('job.verify', { jobId: id, ...currentJob.recheck });
      }
    }).catch((error) => {
      if (closing) return;
      mutate((current) => {
        const currentJob = findJob(current, id);
        if (currentJob.status !== 'running') return;
        currentJob.output = redact(error.message);
        transition(current, currentJob, 'failed', 'Could not record the provider outcome. Review the evidence.');
      });
    }).finally(() => {
      clearTimeout(timer);
      if (active.get(id)?.controller === controller) active.delete(id);
      if (fromWorkflow && !closing) pump();
    });
    active.set(id, { controller, promise, access: job.access, isolate: job.isolate });
    return job;
  }

  function pump() {
    const current = state();
    for (const job of current.jobs.filter((entry) => (entry.workflowRunId || entry.autoStart) && entry.status === 'queued' && ready(current, entry))) {
      if (job.workflowRunId && !isOrchestrationEnabled(job.projectRoot || root)) continue;
      try {
        dispatch(job.id, true);
      } catch (error) {
        console.error(`Unable to start workflow job ${job.id}:`, error.message);
      }
    }
  }

  function recover() {
    mutate((current) => {
      for (const job of current.jobs.filter((item) => item.status === 'running')) {
        transition(current, job, 'interrupted', 'Previous app session ended. No work was replayed.');
        checkpoint(current, job, 'Interrupted by app restart');
      }
    });
    raceManager.pruneOrphans();
  }

  function slash(current, value) {
    const [command, ...argument] = value.trim().split(/\s+/);
    const query = argument.join(' ').toLowerCase();
    let message;
    switch (command) {
      case '/help':
        message = 'Local commands: /usage, /quota, /skills [search], /workflows, /grill-me, /checkpoint [job ID], /handoff [job ID]. Use the provider terminal for its own slash commands.';
        break;
      case '/grill-me':
        message = 'Who uses this and what do they need to accomplish? What is in and out of scope? What tools and access are available? What would count as completion, and which checks should prove it? What does the project need to recover after interruption?';
        break;
      case '/quota':
      case '/usage':
        message = providers.map((entry) => {
          const usage = usageView(entry, current.jobs, current.observations[entry.id], clock());
          return `${entry.label}: ${usage.day.runs} runs today, ${usage.week.runs} this week. Quota ${usage.remaining === null ? 'unknown' : `${usage.remaining}%`}.`;
        }).join('\n');
        break;
      case '/skills':
        message = current.skills.filter((skill) => ['vetted', 'installed'].includes(skill.status) &&
          `${skill.name} ${skill.task} ${skill.text}`.toLowerCase().includes(query))
          .map((skill) => `${skill.name} · ${skill.task}`).join('\n') || 'No vetted skills match.';
        break;
      case '/workflows':
        message = workflows.map((workflow) => `${workflow.label}: ${workflow.steps.length} steps`).join('\n');
        break;
      case '/checkpoint':
      case '/handoff': {
        const job = findJob(current, query);
        if (job.status === 'running') throw makeError(409, 'Wait for a safe checkpoint or cancel the running job first');
        message = checkpoint(current, job, 'Requested from project chat').text;
        break;
      }
      default:
        message = 'Unknown local command. Use /help to list local commands.';
    }
    addNote(current, value);
    return addNote(current, message, 'workspace');
  }

  function skillLibrary(input) {
    let ranges;
    try { ranges = JSON.parse(readFileSync(join(stateDirectory, 'layout.json'), 'utf8')).ranges; }
    catch { throw makeError(400, 'Range layout is not available'); }
    const range = ranges.find((entry) => entry.id === input.rangeId);
    if (!range || !isAbsolute(range.root) || !statSync(range.root, { throwIfNoEntry: false })?.isDirectory()) throw makeError(400, 'Unknown Range');
    const dirs = (agent) => AGENT_SKILL_DIRS[agent].map((path) => path.replace('%USERPROFILE%', () => process.env.USERPROFILE ?? '').replace('<range root>', () => range.root));
    const running = Array.isArray(input.running)
      ? [...new Set(input.running.map(normalizeSkillAgent).filter((agent) => Object.hasOwn(AGENT_SKILL_DIRS, agent)))]
      : [];
    const detected = detectedSkillAgents(range.root, running).filter((agent) => Object.hasOwn(AGENT_SKILL_DIRS, agent));
    const skills = new Map();
    function scan(folder, agent) {
      if (!statSync(folder, { throwIfNoEntry: false })?.isDirectory()) return;
      for (const entry of readdirSync(folder, { withFileTypes: true })) {
        if ((!entry.isFile() && !entry.isDirectory()) || entry.name.startsWith('.')) continue;
        const extension = entry.isFile() ? extname(entry.name) : '';
        const name = extension ? entry.name.slice(0, -extension.length) : entry.name;
        if (!name || name === '.' || name === '..') continue;
        const key = name.toLowerCase();
        if (!skills.has(key)) skills.set(key, { name, source: join(folder, entry.name), installed: [] });
        const skill = skills.get(key);
        const isInstalledSkill = entry.isFile() || (entry.isDirectory() && statSync(join(folder, entry.name, 'SKILL.md'), { throwIfNoEntry: false })?.isFile());
        if (agent && isInstalledSkill && !skill.installed.includes(agent)) skill.installed.push(agent);
      }
    }
    for (const agent of detected) {
      const folders = agent === 'grok' ? [...dirs(agent), ...dirs('claude'), ...dirs('codex')] : dirs(agent);
      for (const folder of new Set(folders)) scan(folder, agent);
    }
    scan(join(stateDirectory, 'skills'));
    return { detected, skills: [...skills.values()], dirs };
  }

  function validateSkill(source) {
    function validate(path) {
      const entry = lstatSync(path);
      if (entry.isSymbolicLink() || (!entry.isDirectory() && !entry.isFile())) throw makeError(400, 'Skill contains an unsupported file');
      if (entry.isDirectory()) for (const name of readdirSync(path)) validate(join(path, name));
    }
    validate(source);
  }

  function copySkill(source, target) {
    validateSkill(source);
    if (lstatSync(target, { throwIfNoEntry: false })) throw makeError(409, 'Skill destination already exists');
    if (lstatSync(source).isDirectory()) cpSync(source, target, { recursive: true, errorOnExist: true, force: false });
    else {
      mkdirSync(target);
      copyFileSync(source, join(target, extname(source).toLowerCase() === '.md' ? 'SKILL.md' : basename(source)), constants.COPYFILE_EXCL);
    }
  }

  async function handle(action, input) {
    if (action === 'provider.refresh') return refresh();
    if (action === 'provider.detected') {
      const session = text(input.session, 'Terminal session', 200);
      if (input.agent !== null && !Object.hasOwn(detectedLabels, input.agent)) throw makeError(400, 'Unknown terminal agent');
      if (input.agent) {
        let id = agentRegistry.providerIdFor(input.agent);
        let label = detectedLabels[input.agent];
        if (id === 'claude' && (agentRegistry.byId.has('claude-code') || discoveredProviders.some((p) => p.id === 'claude-code'))) {
          id = 'claude-code';
          label = 'Claude Code';
        } else if (id === 'claude') {
          label = 'Claude Code';
        }
        terminalProviders.set(session, id);
        detectedProviders.set(id, { id, label, mode: 'cli', available: false, models: [], version: null });
      } else terminalProviders.delete(session);
      mergeDetectedProviders();
      const pending = refreshPromise;
      void (pending ? pending.then(() => refresh()) : refresh()).catch(() => {});
      return providers;
    }
    if (['job.create', 'chat.ask', 'workflow.start', 'workflow.requirements', 'job.run'].includes(action) && providers.length === 0) await refresh();
    switch (action) {
      case 'git.status':
        return { ...getGitCapability(), install: getGitInstallPlan() };
      case 'git.recheck': {
        const git = recheckGitCapability();
        return { ...git, install: getGitInstallPlan() };
      }
      case 'git.install':
        return installGitWithWinget({
          consent: input?.consent === true,
          projectRoot: root,
          ...(adapters?.installGitRunner ? { runner: adapters.installGitRunner } : {}),
          ...(adapters?.wingetProbe ? { wingetProbe: adapters.wingetProbe } : {}),
        });
      case 'git.commit': {
        let ranges;
        try { ranges = JSON.parse(readFileSync(join(stateDirectory, 'layout.json'), 'utf8')).ranges; }
        catch { throw makeError(400, 'Range layout is not available'); }
        const range = ranges.find((entry) => entry.id === input.rangeId);
        if (!range || !isAbsolute(range.root) || !statSync(range.root, { throwIfNoEntry: false })?.isDirectory()) throw makeError(400, 'Unknown Range');
        return commitWorkspaceFiles(range.root, input.paths, input.message);
      }
      case 'note.add':
        return mutate((current) => addNote(current, text(input.text, 'Note')));
      case 'chat.ask': {
        const value = text(input.text, 'Message');
        if (value.startsWith('/')) return mutate((current) => slash(current, value));
        const id = mutate((current) => {
          const note = addNote(current, value);
          return newJob(current, { ...input, noteId: note.id, task: 'conversation', access: 'read-only', requireSignoff: false }, { type: 'chat' }).id;
        });
        return dispatch(id);
      }
      case 'job.create':
        return mutate((current) => newJob(current, input));
      case 'job.approve':
        return mutate((current) => {
          const job = findJob(current, input.jobId);
          if (job.status !== 'awaiting-approval') throw makeError(409, 'Job is not waiting for approval');
          job.approvedAt = timestamp();
          return transition(current, job, 'queued', 'Workspace access approved by the user');
        });
      case 'job.run': {
        // whenReady: wait for a free slot instead of failing when limits are reached, and start by itself.
        const deferred = input.whenReady === true;
        if (deferred) mutate((current) => { const job = findJob(current, input.jobId); if (job.status === 'queued') job.autoStart = true; });
        const queued = state().jobs.find((item) => item.id === input.jobId);
        return dispatch(input.jobId, Boolean(queued?.workflowRunId) || deferred) ?? findJob(state(), input.jobId);
      }
      case 'runs.stopAll': {
        // Kill switch: pause first so nothing new starts, then cancel everything that is running.
        const stopped = mutate((current) => {
          current.preferences.guard = { ...readGuard(current.preferences), paused: true };
          const running = current.jobs.filter((job) => job.status === 'running');
          for (const job of running) transition(current, job, 'cancelled', 'Stopped by the Stop all runs switch');
          record(current, 'guard', `Runs paused. ${running.length} running job(s) stopped.`);
          return running.map((job) => job.id);
        });
        for (const jobId of stopped) active.get(jobId)?.controller.abort();
        return { paused: true, stopped: stopped.length };
      }
      case 'runs.resume': {
        mutate((current) => {
          current.preferences.guard = { ...readGuard(current.preferences), paused: false };
          record(current, 'guard', 'Runs resumed.');
        });
        pump();
        return { paused: false };
      }
      case 'job.cancel': {
        const result = mutate((current) => {
          const job = findJob(current, input.jobId);
          if (terminal.has(job.status)) throw makeError(409, 'Job has already ended');
          return transition(current, job, 'cancelled', 'Job cancelled by the user');
        });
        active.get(input.jobId)?.controller.abort();
        return result;
      }
      case 'job.attachSession':
        return mutate((current) => {
          const job = findJob(current, input.jobId);
          if (job.status !== 'queued' || job.providerId !== 'codex') throw makeError(409, 'Queue a pinned Codex job first');
          job.sessionId = text(input.sessionId, 'Codex session ID', 100);
          record(current, 'session', 'Linked existing Codex session', job);
          return job;
        });
      case 'job.resume':
        return mutate((current) => {
          const job = findJob(current, input.jobId);
          if (!['awaiting-input', 'interrupted'].includes(job.status)) throw makeError(409, 'Job is not paused');
          return transition(current, job, job.access === 'workspace' ? 'awaiting-approval' : 'queued', 'Provider resume is ready for dispatch');
        });
      case 'job.handoff':
        return mutate((current) => {
          const job = findJob(current, input.jobId);
          if (job.status === 'running') throw makeError(409, 'Wait for a safe checkpoint or cancel the running job first');
          const provider = input.providerId ? providers.find((item) => item.id === input.providerId) : null;
          if (input.providerId && !provider?.available) throw makeError(400, 'Provider is unavailable');
          checkpoint(current, job, 'User-requested handoff', provider?.id);
          if (!provider) return job;
          if (job.providerId !== provider.id) job.sessionId = null;
          job.providerId = provider.id;
          job.providerPinned = true;
          job.model = null;
          job.modelPinned = false;
          job.effort = null;
          if (provider.mode === 'manual') return transition(current, job, 'awaiting-handoff', `Handoff ready for ${provider.label}`);
          return transition(current, job, job.access === 'workspace' ? 'awaiting-approval' : 'queued', `Reassigned to ${provider.label}`);
        });
      case 'job.import': {
        const job = mutate((current) => {
          const changed = findJob(current, input.jobId);
          if (!['awaiting-handoff', 'awaiting-input'].includes(changed.status)) throw makeError(409, 'Job is not waiting for a result');
          changed.output = redact(text(input.text, 'Result', 24000));
          changed.manualResult = { providerId: changed.providerId, text: changed.output, at: timestamp() };
          const attempt = addAttempt(changed, changed);
          attempt.source = 'manual';
          attempt.endedAt = timestamp();
          if (changed.type === 'chat') addNote(current, changed.output, changed.providerId ?? 'external', changed.id);
          return transition(current, changed, changed.requireSignoff ? 'awaiting-signoff' : 'completed', 'User imported the provider result');
        });
        if (job.workflowRunId) pump();
        return job;
      }
      case 'job.followup':
        if (!providers.length) await refresh();
        return mutate((current) => {
          const parent = findJob(current, input.jobId);
          if (!parent.manualResult || !(parent.manualResult.text ?? parent.output)) throw makeError(409, 'Import the external reply first');
          if (input.providerId && !providers.some((item) => item.id === input.providerId && item.mode === 'cli' && item.available)) {
            throw makeError(400, 'Choose an available subscription CLI');
          }
          const objective = findNote(current, parent.noteId);
          const note = addNote(current, `Continue job ${parent.id} using its imported reply.\n\nOriginal objective:\n${objective.text}`.slice(0, 4000), 'user', parent.id);
          return newJob(current, { noteId: note.id, task: 'conversation', parentId: parent.id,
            providerId: input.providerId, access: 'read-only', requireSignoff: false }, { type: 'chat' });
        });
      case 'job.verify': {
        const before = findJob(state(), input.jobId);
        if (!['completed', 'verified', 'awaiting-signoff'].includes(before.status)) throw makeError(409, 'Finish execution first');
        const cwd = before.worktree?.path ?? localPath(root, before.cwd);
        const profile = loadProjectProfile(root);
        const requestedCheck = input.check ?? (profile.verifyCommand ? 'project' : null);
        if (!requestedCheck) {
          throw makeError(400, 'Declare verify_command in jackalope.toml or specify an explicit verification check.');
        }
        let checked;
        if (requestedCheck === 'project') {
          if (!profile.verifyCommand) throw makeError(400, 'Declare verify_command in jackalope.toml to run project verification.');
          const res = await runVerifyCommand(cwd, profile.verifyCommand, { timeoutMs: (profile.verifyTimeoutSeconds ?? 600) * 1000 });
          checked = { status: res.exitCode, stdout: res.output, stderr: '', error: null };
        } else {
          let command = process.execPath;
          let args;
          switch (requestedCheck) {
            case 'baseline': args = [baselineScript]; break;
            case 'syntax': args = ['--check', localPath(cwd, input.path)]; break;
            case 'git-diff': requireGitAvailable(); command = 'git'; args = ['diff', '--check']; break;
            default: throw makeError(400, 'Unknown verification check');
          }
          checked = await execute(command, args, { cwd, encoding: 'utf8', timeout: 10000, windowsHide: true, maxBuffer: 160000 })
            .then((result) => ({ ...result, status: 0 }), (error) => ({
              status: Number.isInteger(error.code) ? error.code : null, stdout: error.stdout ?? '',
              stderr: error.stderr ?? '', error: Number.isInteger(error.code) ? null : error,
            }));
        }
        return mutate((current) => {
          const job = findJob(current, before.id);
          if (job.updatedAt !== before.updatedAt) throw makeError(409, 'Job changed while verification was running');
          job.verification = { check: requestedCheck, path: input.path || null, passed: checked.status === 0,
            exitCode: checked.status, output: redact(checked.error?.message || checked.stdout + checked.stderr).slice(0, 16000), createdAt: timestamp() };
          const status = job.requireSignoff && !job.signoff ? 'awaiting-signoff' : job.verification.passed ? 'verified' : 'completed';
          return transition(current, job, status, `${job.verification.check} ${job.verification.passed ? 'passed' : 'failed'}`);
        });
      }
      case 'job.repair':
        return mutate((current) => {
          const parent = findJob(current, input.jobId);
          if (!parent.verification || parent.verification.passed || parent.repairJobId || parent.recheck) {
            throw makeError(409, 'A failed verification permits one repair pass');
          }
          if (parent.verification.check === 'baseline') throw makeError(409, 'Restore the original sources before re-running the baseline');
          const objective = findNote(current, parent.noteId);
          const source = addNote(current, redact(`Repair the failed verification for job ${parent.id}.\n\n${objective.text}\n\nCheck output:\n${parent.verification.output}`).slice(0, 4000), 'workspace', parent.id);
          const repair = newJob(current, { noteId: source.id, task: 'implementation', access: 'workspace',
            cwd: parent.cwd, parentId: parent.id, owner: 'Verification repair', requireSignoff: parent.requireSignoff },
          { worktree: parent.worktree, isolate: parent.isolate, allowedPaths: parent.allowedPaths ?? [],
            recheck: { check: parent.verification.check, path: parent.verification.path } });
          parent.repairJobId = repair.id;
          record(current, 'repair', 'Repair created. Approve the scoped change to run it and rerun the same check.', repair);
          return repair;
        });
      case 'job.signoff': {
        const job = mutate((current) => {
          const item = findJob(current, input.jobId);
          if (!['awaiting-signoff', 'completed', 'verified'].includes(item.status)) throw makeError(409, 'Finish execution first');
          item.signoff = { text: text(input.text, 'Signoff', 1200), by: input.by ? text(input.by, 'Reviewer', 120) : 'Workspace user', createdAt: timestamp() };
          return transition(current, item, item.verification?.passed ? 'verified' : 'completed', `Signed off by ${item.signoff.by}`);
        });
        if (job.workflowRunId) pump();
        return job;
      }
      case 'workflow.save': {
        if (input.metadata) return Object.fromEntries([...Object.keys(taskLabels), ...Object.keys(allocation.tasks ?? {})]
          .map((task) => [task, { label: taskLabelFor(task, allocation), writes: canWrite(task, allocation) }]));
        if (!providers.length) await refresh();
        if (!Array.isArray(input.steps) || !input.steps.length) throw makeError(400, 'Step 1: Enter at least one workflow step');
        if (input.steps.length > 50) throw makeError(400, 'Step 51: More than 50 steps');
        const ids = new Set();
        const steps = input.steps.map((step, index) => {
          const title = `Step ${step?.id || index + 1}`;
          const fail = (message) => { throw makeError(400, `${title}: ${message}`); };
          if (typeof step?.id !== 'string' || !/^[a-z0-9-]{1,32}$/.test(step.id)) fail('Invalid id');
          if (ids.has(step.id)) fail('Duplicate id');
          ids.add(step.id);
          let label, details;
          try { label = oneLine(step.name, 'Task name', 80); details = oneLine(step.description, 'Task description', 240); }
          catch (error) { fail(error.message); }
          if (!isKnownTask(step.task, allocation)) fail('Unknown task');
          const access = step.access ?? 'read-only';
          if (!['read-only', 'workspace'].includes(access)) fail('Unknown access');
          if (access === 'workspace' && !canWrite(step.task, allocation)) fail('Task cannot write; a custom task can opt in with writes = true');
          const requires = step.requires ?? [];
          if (!Array.isArray(requires) || requires.some((id) => typeof id !== 'string')) fail('Invalid requires list');
          const agent = step.agent || null;
          if (agent) {
            const provider = providers.find((item) => item.id === agent);
            const manifest = agentRegistry.byProviderId.get(agent);
            if (!provider || !manifest) fail('Unknown pinned agent');
            if (access === 'workspace' && (!provider.supportsWorkspaceWrite || !agentCapabilities(manifest).workspaceWrite)) fail('Pinned agent does not support workspace-write');
          }
          return { id: step.id, name: label, description: details, task: step.task, access, requires, ...(agent ? { agent } : {}) };
        });
        const byId = new Map(steps.map((step) => [step.id, step]));
        for (const step of steps) for (const id of step.requires) if (!byId.has(id)) throw makeError(400, `Step ${step.id}: Unknown requires id ${id}`);
        const visiting = new Set(), visited = new Set();
        const visit = (step) => {
          if (visiting.has(step.id)) throw makeError(400, `Step ${step.id}: Dependency cycle`);
          if (visited.has(step.id)) return;
          visiting.add(step.id);
          for (const id of step.requires) visit(byId.get(id));
          visiting.delete(step.id); visited.add(step.id);
        };
        for (const step of steps) visit(step);
        const earlier = new Set();
        for (const step of steps) {
          for (const id of step.requires) if (!earlier.has(id)) throw makeError(400, `Step ${step.id}: Requires must name an earlier step: ${id}`);
          earlier.add(step.id);
        }
        if (input.validateOnly) return steps;
        const name = oneLine(input.name, 'Workflow name', 100);
        const description = oneLine(input.description, 'Description', 240);
        let id = slug(name) + '.md';
        if (input.fromShippedStarter && id === 'plan-build-verify-review.md') {
          id = 'plan-build-verify-review-copy.md';
        }
        const blocks = steps.map((step) => '```toml\nstep = { ' + Object.entries(step).map(([key, value]) => `${key} = ${JSON.stringify(value)}`).join(', ') + ' }\n```');
        saveMarkdown(workflowsFolder(), id, { name, description, format: 'jackalope-steps-v2' }, ['## Steps', ...blocks].join('\n\n'));
        return { id, folder: workflowsFolder() };
      }
      case 'workflow.requirements': {
        const file = typeof input.workflowId === 'string' && /\.md$/i.test(input.workflowId)
          ? readMarkdown(workflowsFolder(), input.workflowId) : null;
        let v2Steps;
        if (file?.format === 'jackalope-steps-v2') {
          const blocks = [...file.body.matchAll(/```toml\s*\r?\n([\s\S]*?)\r?\n```/g)];
          if (blocks.length) {
            const parsed = blocks.map((block, index) => {
              try {
                if (!/^[ \t]*step[ \t]*=[ \t]*\{[^\r\n]*\}[ \t]*$/.test(block[1])) throw new Error('Expected a single inline step table');
                return parseRoutingToml(block[1]).step;
              } catch (error) { throw makeError(400, `Step ${index + 1}: ${error.message}`); }
            });
            v2Steps = await handle('workflow.save', { steps: parsed, validateOnly: true });
          }
        }
        const workflow = file ? (() => {
          if (v2Steps) return { id: input.workflowId, name: file.name, steps: v2Steps.map((step) => ({ ...step, label: step.name })) };
          return {
            id: input.workflowId,
            name: file.name,
            steps: [{ id: '0', label: file.name, task: Object.hasOwn(taskLabels, file.name) ? file.name : 'analysis', access: 'read-only', requires: [] }],
          };
        })() : workflows.find((item) => item.id === input.workflowId);
        if (!workflow) throw makeError(404, 'Workflow not found');

        const registry = loadTrustedRegistry({ stateDir: stateDirectory });
        const readyAgentIds = new Set();
        for (const provider of providers) {
          if (provider.available && provider.mode === 'cli') {
            const mapped = registry.byProviderId.get(provider.id)?.id ?? provider.id;
            readyAgentIds.add(mapped);
          }
        }
        const openTerminals = Array.isArray(input.openTerminals) ? input.openTerminals : [];
        const projectRoot = typeof input.projectRoot === 'string' && input.projectRoot ? input.projectRoot : root;
        const req = computeWorkflowRequirements({
          workflow,
          allocation,
          preferences: state().preferences,
          registry,
          readyAgentIds,
          openTerminals,
          projectRoot,
        });
        const hasExistingAgentPane = Boolean(input.hasExistingAgentPane);
        return {
          ...req,
          prompt: formatRequirementsPrompt(req, { hasExistingAgentPane }),
        };
      }
      case 'workflow.resume': {
        pump();
        return { resumed: true };
      }
      case 'workflow.start': {
        const targetRoot = typeof input.projectRoot === 'string' && input.projectRoot ? input.projectRoot : root;
        if (!isOrchestrationEnabled(targetRoot)) {
          throw makeError(409, 'Orchestration is off for this project. Turn it on in Project team to start a workflow.');
        }
        const file = typeof input.workflowId === 'string' && /\.md$/i.test(input.workflowId)
          ? readMarkdown(workflowsFolder(), input.workflowId) : null;
        let v2Steps;
        if (file?.format === 'jackalope-steps-v2') {
          const blocks = [...file.body.matchAll(/```toml\s*\r?\n([\s\S]*?)\r?\n```/g)];
          if (!blocks.length || file.body.replace(/```toml\s*\r?\n[\s\S]*?\r?\n```/g, '').replace(/^## Steps\s*/, '').trim()) throw makeError(400, 'Step 1: Invalid TOML blocks');
          const parsed = blocks.map((block, index) => {
            try {
              if (!/^[ \t]*step[ \t]*=[ \t]*\{[^\r\n]*\}[ \t]*$/.test(block[1])) throw new Error('Expected a single inline step table');
              return parseRoutingToml(block[1]).step;
            } catch (error) { throw makeError(400, `Step ${index + 1}: ${error.message}`); }
          });
          v2Steps = await handle('workflow.save', { steps: parsed, validateOnly: true });
        }
        const workflow = file ? (() => {
          if (v2Steps) return { steps: v2Steps.map((step) => ({ ...step, label: step.name })) };
          let steps = [{ label: file.name, description: file.body }];
          if (file.format === 'jackalope-steps') {
            const lines = file.body.split(/\r?\n/);
            if (lines.shift() !== '## Steps' || !lines.length || lines.length > 100 || lines.length % 2) throw makeError(400, 'Invalid workflow steps');
            steps = [];
            for (let i = 0; i < lines.length; i += 2) {
              const marker = `${i / 2 + 1}. `;
              const indent = ' '.repeat(marker.length);
              if (!lines[i].startsWith(marker) || !lines[i + 1].startsWith(indent)) throw makeError(400, 'Invalid workflow step');
              steps.push({
                label: oneLine(lines[i].slice(marker.length), 'Task name', 80),
                description: oneLine(lines[i + 1].slice(indent.length), 'Task description', 240),
              });
            }
          }
          return { steps: steps.map((step, index) => ({
            ...step, id: String(index), task: Object.hasOwn(taskLabels, step.label) ? step.label : 'analysis',
            requires: index ? [String(index - 1)] : [], access: 'read-only',
          })) };
        })() : workflows.find((item) => item.id === input.workflowId);
        if (!workflow) throw makeError(404, 'Workflow not found');
        const run = mutate((current) => {
          const latestNote = file && !input.noteId && [...base.snapshot().notes, ...current.notes]
            .filter((note) => (note.role ?? 'user') === 'user')
            .sort((a, b) => String(a.createdAt).localeCompare(String(b.createdAt))).at(-1);
          const noteId = input.noteId || (file && (latestNote?.id || addNote(current, file.description || file.name, 'workflow').id));
          const workflowRunId = randomUUID();
          let parentId = null;
          return workflow.steps.map((step) => {
            const item = newJob(current, { ...input, noteId, task: step.task, access: step.access, owner: step.label, parentId,
              ...(v2Steps ? { providerId: step.agent || undefined, isolate: step.access === 'workspace' } : {}) },
              { workflowRunId, projectRoot: targetRoot, stepId: step.id, requires: step.requires, stepDescription: step.description });
            parentId ??= item.id;
            return item;
          });
        });
        pump();
        try {
          appendActivity(targetRoot, {
            agentId: '',
            paneName: '',
            eventType: 'workflow.started',
            detail: `Started workflow ${file?.name || workflow.label || input.workflowId}`,
          });
        } catch {}
        return run;
      }
      case 'roles.list': {
        const roles = markdownFiles(rolesFolder).map((id) => {
          const { name, description, body } = readMarkdown(rolesFolder, id);
          return { id: id.slice(0, -3), name, description, instructions: body };
        });
        return { roles, folder: rolesFolder, skillsFolder: localSkillsFolder, assignments: state().roleAssignments ?? {} };
      }
      case 'roles.save': {
        const name = oneLine(input.name, 'Role name', 100);
        const description = oneLine(input.description, 'Description', 240);
        const instructions = text(input.instructions, 'Instructions', 12000);
        const id = slug(name);
        saveMarkdown(rolesFolder, id + '.md', { name, description, agents: [] }, instructions);
        return { id };
      }
      case 'roles.delete': {
        const id = text(input.roleId, 'Role ID', 120);
        readMarkdown(rolesFolder, id + '.md');
        rmSync(join(rolesFolder, id + '.md'));
        return mutate((current) => {
          for (const [key, roleId] of Object.entries(current.roleAssignments ?? {})) {
            if (roleId === id) delete current.roleAssignments[key];
          }
          return { id };
        });
      }
      case 'roles.assign': {
        const key = roleTarget(input);
        const roleId = input.roleId === null ? null : text(input.roleId, 'Role ID', 120);
        if (roleId !== null) readMarkdown(rolesFolder, roleId + '.md');
        return mutate((current) => {
          const assignments = current.roleAssignments ??= {};
          if (roleId === null) delete assignments[key];
          else assignments[key] = roleId;
          return { roleId };
        });
      }
      case 'skills.catalog': {
        const catalog = CATALOG.find((entry) => entry.id === input.id);
        if (!catalog) throw makeError(400, 'Unknown catalog');
        const file = join(stateDirectory, `skills-catalog-${catalog.id}.json`);
        let cache; try { cache = JSON.parse(readFileSync(file, 'utf8')); } catch {}
        if (cache?.skills && clock() - cache.updatedAt < 86400000) return cache.skills;
        try {
          const contents = async (path) => {
            const response = await fetch(`https://api.github.com/repos/${catalog.repo}/contents/${path}`, { headers: { 'User-Agent': 'JACKALOPE', Accept: 'application/vnd.github+json' } });
            if (!response.ok) throw new Error('GitHub request failed');
            return response.json();
          };
          let path = catalog.path, entries;
          if (path === 'auto') {
            const rootEntries = await contents('');
            if (rootEntries.some((entry) => entry.type === 'dir' && entry.name === 'skills')) { path = 'skills'; entries = await contents(path); }
            else { path = ''; const folders = rootEntries.filter((entry) => entry.type === 'dir'); const checked = await Promise.all(folders.map(async (entry) => ({ entry, files: await contents(encodeURIComponent(entry.name)) }))); entries = checked.filter(({ files }) => files.some((file) => file.type === 'file' && file.name === 'SKILL.md')).map(({ entry }) => entry); }
          } else entries = await contents(path);
          const skills = entries.filter((entry) => entry.type === 'dir').map((entry) => ({ name: entry.name, source: catalog.id }));
          cache = { updatedAt: clock(), path, skills, details: cache?.path === path ? cache.details : undefined };
          writeFileSync(file, JSON.stringify(cache), 'utf8'); return skills;
        } catch { if (cache?.skills) return cache.skills; throw makeError(503, 'Catalog unavailable (offline or rate limited)'); }
      }
      case 'skills.catalogDescribe': {
        const catalog = CATALOG.find((entry) => entry.id === input.id);
        if (!catalog) throw makeError(400, 'Unknown catalog');
        const file = join(stateDirectory, `skills-catalog-${catalog.id}.json`);
        const cache = JSON.parse(readFileSync(file, 'utf8'));
        if (!cache.skills.some((entry) => entry.name === input.name)) throw makeError(404, 'Skill not found');
        cache.details ||= {};
        if (Object.hasOwn(cache.details, input.name)) return cache.details[input.name];
        const path = [cache.path, input.name, 'SKILL.md'].filter(Boolean).map(encodeURIComponent).join('/').replace(/%2F/gi, '/');
        const response = await fetch(`https://raw.githubusercontent.com/${catalog.repo}/HEAD/${path}`);
        if (!response.ok) throw makeError(503, 'Description unavailable');
        const details = skillDetails(await response.text(), `https://github.com/${catalog.repo}/blob/HEAD/${path}`);
        Object.defineProperty(cache.details, input.name, { value: details, enumerable: true });
        writeFileSync(file, JSON.stringify(cache), 'utf8');
        return details;
      }
      case 'skills.library': {
        const { detected, skills } = skillLibrary(input);
        return { detected, skills };
      }
      case 'skills.describe': {
        const { skills } = skillLibrary(input);
        const skill = skills.find((entry) => entry.source === input.path);
        if (!skill) throw makeError(404, 'Skill not found');
        const source = lstatSync(skill.source);
        const file = source.isDirectory() ? join(skill.source, 'SKILL.md') : skill.source;
        const entry = lstatSync(file, { throwIfNoEntry: false });
        if (!entry?.isFile() || entry.isSymbolicLink() || (source.isFile() && extname(file).toLowerCase() !== '.md')) return { description: '' };
        return skillDetails(readFileSync(file, 'utf8'));
      }
      case 'skills.libraryImport': {
        const { skills } = skillLibrary(input);
        if (!Array.isArray(input.paths) || !input.paths.length || input.paths.some((path) => typeof path !== 'string' || !isAbsolute(path))) throw makeError(400, 'Choose skill files');
        const folder = join(stateDirectory, 'skills');
        const files = input.paths.map((path) => {
          const entry = lstatSync(path, { throwIfNoEntry: false });
          if (!entry?.isFile() || entry.isSymbolicLink()) throw makeError(400, 'Choose valid skill files');
          const filename = basename(path), extension = extname(filename);
          if (filename.startsWith('.') || !filename || filename === extension) throw makeError(400, 'Choose valid skill files');
          return { path, name: extension ? filename.slice(0, -extension.length) : filename, target: join(folder, filename) };
        });
        const names = files.map(({ name }) => name.toLowerCase());
        if (new Set(names).size !== names.length || names.some((name) => skills.some((skill) => skill.name.toLowerCase() === name)) || files.some(({ target }) => lstatSync(target, { throwIfNoEntry: false }))) throw makeError(409, 'Skill destination already exists');
        mkdirSync(folder, { recursive: true });
        for (const file of files) copyFileSync(file.path, file.target, constants.COPYFILE_EXCL);
        return { names: files.map(({ name }) => name) };
      }
      case 'skills.libraryExport': {
        const { skills } = skillLibrary(input);
        if (!Array.isArray(input.names) || !input.names.length || new Set(input.names).size !== input.names.length) throw makeError(400, 'Choose installed skills');
        const selected = input.names.map((name) => skills.find((skill) => skill.name === name && skill.installed.length));
        if (selected.some((skill) => !skill)) throw makeError(400, 'Choose installed skills');
        const destination = input.destination;
        if (typeof destination !== 'string' || !isAbsolute(destination) || !lstatSync(destination, { throwIfNoEntry: false })?.isDirectory()) throw makeError(400, 'Choose an existing destination folder');
        const targets = selected.map((skill) => join(destination, basename(skill.source)));
        if (selected.some((skill) => lstatSync(skill.source).isDirectory() && (resolve(destination) === resolve(skill.source) || resolve(destination).startsWith(resolve(skill.source) + sep)))) throw makeError(400, 'Destination cannot be inside a skill');
        if (new Set(targets).size !== targets.length || targets.some((target) => lstatSync(target, { throwIfNoEntry: false }))) throw makeError(409, 'Skill destination already exists');
        for (const skill of selected) validateSkill(skill.source);
        for (let i = 0; i < selected.length; i++) {
          const source = selected[i].source;
          if (lstatSync(source).isDirectory()) cpSync(source, targets[i], { recursive: true, errorOnExist: true, force: false });
          else copyFileSync(source, targets[i], constants.COPYFILE_EXCL);
        }
        return { exported: selected.length };
      }
      case 'skills.libraryInstall': {
        const { detected, skills, dirs } = skillLibrary(input);
        const skill = skills.find((entry) => entry.name === input.name);
        const normalizedAgents = Array.isArray(input.agents)
          ? [...new Set(input.agents.map(normalizeSkillAgent).filter(Boolean))]
          : [];
        if (!skill || !normalizedAgents.length || normalizedAgents.some((agent) => !detected.includes(agent) || skill.installed.includes(agent))) throw makeError(400, 'Choose eligible agents and an available skill');
        const targets = normalizedAgents.map((agent) => join(dirs(agent)[0], skill.name));
        if (targets.some((target) => lstatSync(target, { throwIfNoEntry: false }))) throw makeError(409, 'Skill destination already exists');
        for (const target of new Set(targets)) {
          mkdirSync(resolve(target, '..'), { recursive: true });
          copySkill(skill.source, target);
        }
        return { installed: true };
      }
      case 'skills.save':
      case 'skills.create':
        return mutate((current) => {
          if (!isKnownTask(input.task, allocation)) throw makeError(400, 'Unknown skill task');
          const skill = input.id ? current.skills.find((item) => item.id === input.id) : null;
          if (input.id && !skill) throw makeError(404, 'Skill not found');
          const agents = input.agents ?? [];
          if (!Array.isArray(agents) || agents.some((agent) => typeof agent !== 'string' || !providers.some((provider) => provider.mode === 'cli' && provider.id === agent))) {
            throw makeError(400, 'Choose available CLI agents.');
          }
          const next = { id: skill?.id ?? randomUUID(), name: text(input.name, 'Skill name', 100),
            summary: typeof input.summary === 'string' ? input.summary.trim().slice(0, 160) : '',
            text: text(input.text, 'Skill', 8000), task: input.task, agents: [...new Set(agents)],
            status: 'draft', source: skill?.source ?? 'local', path: skill?.path ?? null,
            createdAt: skill?.createdAt ?? timestamp(), updatedAt: timestamp(), installedAt: skill?.installedAt ?? null };
          if (input.local && !skill) {
            next.summary = oneLine(input.summary, 'Description', 160);
            const folder = join(localSkillsFolder, slug(next.name));
            mkdirSync(localSkillsFolder, { recursive: true });
            try { mkdirSync(folder); } catch (error) {
              if (error.code === 'EEXIST') throw makeError(409, 'A local skill with that name already exists');
              throw error;
            }
            saveMarkdown(folder, 'SKILL.md', { name: next.name, description: next.summary, agents: next.agents }, next.text);
          }
          if (skill) Object.assign(skill, next);
          else current.skills.push(next);
          return skill ?? next;
        });
      case 'skills.duplicate':
        return mutate((current) => {
          const source = current.skills.find((skill) => skill.id === input.id);
          if (!source) throw makeError(404, 'Skill not found');
          const skill = { ...source, id: randomUUID(), name: `${source.name} copy`.slice(0, 100),
            status: 'draft', source: 'local', path: null, createdAt: timestamp(), updatedAt: timestamp(), installedAt: null };
          current.skills.push(skill);
          return skill;
        });
      case 'skills.delete':
        return mutate((current) => {
          const index = current.skills.findIndex((skill) => skill.id === input.id);
          if (index < 0) throw makeError(404, 'Skill not found');
          if (current.skills[index].status !== 'draft') throw makeError(409, 'Uninstall the skill first');
          return current.skills.splice(index, 1)[0];
        });
      case 'skills.install':
        return mutate((current) => {
          const skill = current.skills.find((item) => item.id === input.id);
          if (!skill) throw makeError(404, 'Skill not found');
          const slug = skill.path ? skill.path.split('/')[2] : skill.name.toLowerCase()
            .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 70);
          if (!slug || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(slug)) throw makeError(400, 'Skill needs a name usable as a folder');
          const parent = join(root, '.agents', 'skills');
          for (const directory of [join(root, '.agents'), parent]) {
            if (existsSync(directory) && lstatSync(directory).isSymbolicLink()) throw makeError(403, 'Linked skill directories are not supported');
            mkdirSync(directory, { recursive: true });
          }
          const directory = join(parent, slug);
          if (existsSync(directory) && lstatSync(directory).isSymbolicLink()) throw makeError(403, 'Linked skill directories are not supported');
          mkdirSync(directory, { recursive: true });
          const file = join(directory, 'SKILL.md');
          if (existsSync(file) && (!skill.path || lstatSync(file).isSymbolicLink())) throw makeError(409, 'A skill already exists in that folder');
          const header = ['---', `name: ${JSON.stringify(skill.name)}`, `description: ${JSON.stringify(skill.summary || skill.name)}`,
            `agents: ${JSON.stringify(skill.agents ?? [])}`, `task: ${JSON.stringify(skill.task)}`, '---', ''].join('\n');
          writeFileSync(file, header + skill.text + '\n', 'utf8');
          Object.assign(skill, { status: 'installed', path: `.agents/skills/${slug}/SKILL.md`,
            source: skill.source ?? 'local', installedAt: timestamp(), updatedAt: timestamp() });
          return skill;
        });
      case 'skills.uninstall':
        return mutate((current) => {
          const skill = current.skills.find((item) => item.id === input.id);
          if (!skill) throw makeError(404, 'Skill not found');
          if (skill.path) {
            const match = /^\.agents\/skills\/([a-z0-9]+(?:-[a-z0-9]+)*)\/SKILL\.md$/.exec(skill.path);
            if (!match) throw makeError(403, 'Skill path is outside the skill directory');
            const parent = join(root, '.agents', 'skills');
            const directory = join(parent, match[1]);
            for (const item of [join(root, '.agents'), parent, directory]) {
              if (existsSync(item) && lstatSync(item).isSymbolicLink()) throw makeError(403, 'Linked skill directories are not supported');
            }
            rmSync(directory, { recursive: true, force: true });
          }
          Object.assign(skill, { status: 'draft', path: null, installedAt: null, updatedAt: timestamp() });
          return skill;
        });
      case 'skills.import':
        return mutate((current) => {
          const directory = join(root, '.agents', 'skills');
          if (!existsSync(directory)) return [];
          if (lstatSync(join(root, '.agents')).isSymbolicLink() || lstatSync(directory).isSymbolicLink()) throw makeError(403, 'Linked skill directories are not supported');
          const imported = [];
          for (const entry of readdirSync(directory, { withFileTypes: true })) {
            if (!entry.isDirectory() || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(entry.name)) continue;
            const relativePath = `.agents/skills/${entry.name}/SKILL.md`;
            const file = join(directory, entry.name, 'SKILL.md');
            if (!existsSync(file) || !lstatSync(file).isFile() || current.skills.some((skill) => skill.path === relativePath)) continue;
            const content = readFileSync(file, 'utf8');
            const match = /^---\r?\n([\s\S]*?)\r?\n---\r?\n([\s\S]*)$/.exec(content);
            if (!match) continue;
            const values = {};
            for (const line of match[1].split(/\r?\n/)) {
              const field = /^(name|description|agents|task):\s*(.+)$/.exec(line);
              if (field) { try { values[field[1]] = JSON.parse(field[2]); } catch { values[field[1]] = field[2]; } }
            }
            if (typeof values.name !== 'string' || !values.name.trim() || values.name.length > 100 ||
                !isKnownTask(values.task, allocation) || !match[2].trim() || match[2].trim().length > 8000) continue;
            const skill = { id: randomUUID(), name: values.name, summary: String(values.description ?? '').slice(0, 160),
              task: values.task, text: match[2].trim(), agents: Array.isArray(values.agents) ? values.agents.filter((value) => typeof value === 'string') : [],
              status: 'installed', source: 'project-file', path: relativePath, createdAt: timestamp(), updatedAt: timestamp(), installedAt: timestamp() };
            current.skills.push(skill);
            imported.push(skill);
          }
          return imported;
        });
      case 'skills.vet':
        return mutate((current) => {
          const skill = current.skills.find((item) => item.id === input.id);
          if (!skill) throw makeError(404, 'Skill not found');
          skill.status = 'vetted';
          skill.vettedAt = timestamp();
          return skill;
        });
      case 'usage.record':
        return mutate((current) => {
          if (!providers.some((item) => item.id === input.providerId)) throw makeError(400, 'Unknown provider');
          const remaining = input.remaining ?? null;
          if (remaining !== null && (!Number.isFinite(remaining) || remaining < 0 || remaining > 100)) throw makeError(400, 'Use a percent from 0 to 100');
          if (input.resetsAt && !Number.isFinite(Date.parse(input.resetsAt))) throw makeError(400, 'Invalid reset time');
          const observation = { remaining, limited: input.limited === true, resetsAt: input.resetsAt ?? null, source: 'manual', observedAt: timestamp() };
          observe(current, input.providerId, observation);
          return observation;
        });
      case 'usage.crossings':
        return mutate((current) => {
          const alerts = [];
          for (const provider of providers) {
            const settings = current.preferences.usageSettings?.[provider.id];
            const observation = current.observations[provider.id];
            if (!settings || !currentUsage(observation, clock())) continue;
            const readings = [observation.remaining, ...(observation.windows ?? []).map((window) => window.remainingPercent)].filter(Number.isFinite);
            const remaining = observation.limited ? 0 : Math.min(...readings);
            if (!Number.isFinite(remaining)) continue;
            const previous = settings.alertedThresholds ?? [];
            const thresholds = settings.autoFocusFallback
              ? [...new Set([0, ...(settings.thresholds ?? [])])]
              : settings.thresholds ?? [];
            const next = thresholds.filter((threshold) => usageBlocked(observation, [threshold], clock()));
            if (next.some((threshold) => !previous.includes(threshold))) alerts.push({ id: provider.id, label: provider.label, percent: remaining });
            settings.alertedThresholds = next;
          }
          return alerts;
        });
      case 'usage.handoff':
        return mutate((current) => {
          if (!providers.some((provider) => provider.id === input.providerId)) throw makeError(400, 'Unknown provider');
          const directory = resolve(stateDirectory, 'handoffs');
          const handoffDetails = (handoff, task) => ({
            ...handoff, directory, task,
            route: resolveTaskRoute(task, current.preferences, input.providerId),
          });
          const jobs = current.jobs.filter((job) => job.providerId === input.providerId && !terminal.has(job.status));
          if (!jobs.length && input.sessionId && terminalHandoff) {
            const result = terminalHandoff(input);
            if (result.needsVersionHistory) return { needsVersionHistory: true };
            const roleId = current.roleAssignments?.[JSON.stringify(['terminal', input.rangeId, input.paneId])];
            const role = roleId ? readMarkdown(rolesFolder, roleId + '.md') : null;
            mkdirSync(directory, { recursive: true });
            const name = 'terminal-' + randomUUID() + '.md';
            const markdown = redact([
              '# Terminal handoff', '', 'Provider/account: ' + input.providerId,
              'Range: ' + result.range.name + ' (' + result.range.root + ')',
              ...(role ? ['', '## Assigned role', '', role.name, role.body] : []),
              '', '## Recent terminal output', '', result.output || '(no output yet)',
              '', '## Range git diff', '', result.diff || '(no changes)',
            ].join('\n'));
            writeFileSync(join(directory, name), markdown, { flag: 'wx' });
            return [handoffDetails({ file: name, text: markdown }, null)];
          }
          if (!jobs.length && !input.optional) throw makeError(409, 'No active job is available for a handoff');
          return jobs.map((job) => {
            const saved = job.handoff;
            const observation = current.observations[input.providerId];
            const existingQuotaHandoff = input.optional && observation &&
              ['Provider quota at or below 5%', 'Provider reported a usage limit'].includes(saved?.reason) &&
              Date.parse(saved.createdAt) >= Date.parse(observation.observedAt);
            return handoffDetails(existingQuotaHandoff ? saved : checkpoint(current, job, 'Quota handoff'), job.task);
          });
        });
      case 'agents.list': {
        reloadAgentsAndAllocation();
        const agents = await Promise.all(agentRegistry.listPublic().map(async (agent) => {
          const caps = agentCapabilities(agent);
          const isBuiltIn = agent.source === 'builtin';
          const discovered = discoveredProviders.find((provider) => provider.id === agent.providerId);
          const live = isBuiltIn
            ? { installed: Boolean(discovered?.installed), version: discovered?.version ?? null }
            : await detectBinaryVersion(agent.binary, agent.providerId);
          const version = live.version ?? agent.fingerprint?.version ?? null;
          const verified = isBuiltIn ? true : Boolean(agent.headless?.verified !== false);
          const changedSinceOnboarding = isBuiltIn
            ? false
            : Boolean(agent.headless?.verified === false || (agent.fingerprint?.version && live.version && live.version !== agent.fingerprint.version));
          const readOnlyEnforcement = isBuiltIn
            ? 'verified'
            : (agent.readOnlyEnforcement ?? (agent.headless && Object.hasOwn(agent.headless.access, 'workspace-write') ? 'verified' : null));
          return {
            ...agent,
            ...caps,
            canWrite: caps.workspaceWrite,
            installed: live.installed,
            verified,
            version,
            changedSinceOnboarding,
            rulesDelivery: agent.rulesDelivery ?? 'native',
            readOnlyEnforcement,
          };
        }));
        return { agents };
      }
      case 'agents.catalog': {
        reloadAgentsAndAllocation();
        const { entries, invalid } = await loadAgentCatalog();
        const results = await Promise.all(entries.map(async (entry) => {
          const detection = await detectBinaryVersion(entry.binary, entry.providerId);
          const resolver = adapters?.resolveProviderCommand ?? resolveProviderCommand;
          const launcher = adapters?.launch ?? launch;
          const resolved = detection.installed
            ? resolver(entry.providerId, { binaryFor: () => entry.binary })
            : { command: null, prefixArgs: [] };
          const signInProbe = await probeAgentSignInStatus(entry, resolved, {
            launcher,
            timeoutMs: adapters?.signInStatusTimeoutMs ?? 4_000,
          });
          const existing = matchCatalogManifest(entry, agentRegistry);
          const builtIn = isBuiltInNativeManifest(existing);
          const verified = isManifestVerified(existing);
          const disabled = !verified && hasDisabledManifest(entry);
          let state;
          if (!detection.installed) {
            state = disabled ? 'disabled' : 'not_installed';
          } else if (disabled) {
            state = 'disabled';
          } else if (builtIn) {
            if (signInProbe.signInState === 'signed_in') state = 'ready';
            else if (signInProbe.signInState === 'sign_in_needed') state = 'needs_signin';
            else state = 'installed';
          } else if (verified) {
            if (signInProbe.signInState === 'sign_in_needed') state = 'needs_signin';
            else state = 'ready';
          } else {
            state = 'installed_unverified';
          }
          const alreadyAdded = state === 'ready';
          const changedSinceOnboarding = Boolean(
            existing && !builtIn && existing.source !== 'builtin' && (
              existing.headless?.verified === false
              || (existing.fingerprint?.version && detection.version && detection.version !== existing.fingerprint.version)
            ),
          );
          const readOnlyEnforcement = builtIn
            ? 'verified'
            : (existing?.readOnlyEnforcement ?? (existing?.headless && Object.hasOwn(existing.headless.access, 'workspace-write') ? 'verified' : null));
          const installCommand = typeof entry.install?.[process.platform] === 'string' && entry.install[process.platform].trim()
            ? entry.install[process.platform].trim()
            : null;
          const prerequisiteMet = isPrerequisiteAvailable(entry);
          const effectiveAutoInstall = Boolean(entry.autoInstall && installCommand && prerequisiteMet);
          return {
            id: entry.id,
            agentId: existing?.id ?? entry.id,
            label: entry.label,
            vendor: entry.vendor,
            binary: entry.binary,
            providerId: entry.providerId,
            planNote: entry.planNote,
            docsUrl: entry.docsUrl ?? null,
            installCommand,
            prerequisite: entry.prerequisite ?? null,
            prerequisiteMet,
            autoInstall: effectiveAutoInstall,
            personalAccounts: entry.personalAccounts,
            defaults: entry.defaults,
            caveats: entry.caveats,
            status: entry.status,
            shipped: entry.shipped,
            builtIn,
            installed: detection.installed,
            version: detection.version,
            signInState: signInProbe.signInState,
            signInCommand: signInProbe.signInCommand,
            state,
            alreadyAdded,
            verified,
            changedSinceOnboarding,
            readOnlyEnforcement,
          };
        }));
        return { entries: results, invalid };
      }
      case 'agents.signIn': {
        const id = typeof input?.id === 'string' ? input.id.trim().toLowerCase() : '';
        if (!id) throw makeError(400, 'Agent id is required');
        const { entries } = await loadAgentCatalog();
        const catalogEntry = entries.find((item) => item.id === id || item.providerId === id || item.binary === id);
        const manifest = agentRegistry.byId.get(id) ?? agentRegistry.byProviderId.get(id);
        const binary = catalogEntry?.binary || manifest?.binary;
        if (!binary || !/^[a-zA-Z0-9._-]{1,64}$/.test(binary)) {
          throw makeError(404, 'Agent was not found');
        }
        const loginArgs = Array.isArray(catalogEntry?.signIn?.login) && catalogEntry.signIn.login.length
          ? catalogEntry.signIn.login
          : [];
        // The login arguments are typed into a terminal as one command line, so they must be plain
        // words: no separators, quotes, redirects or line breaks that a shell could act on.
        if (loginArgs.length > 6 || loginArgs.some((arg) => typeof arg !== 'string' || !/^[A-Za-z0-9._:=\/-]{1,64}$/.test(arg))) {
          throw makeError(400, 'This agent declares sign-in arguments Jackalope will not run.');
        }
        const lastSignIn = signInStarted.get(id);
        if (lastSignIn && clock() - lastSignIn < SIGN_IN_DEBOUNCE_MS) {
          return { ok: true, id, mode: 'already-started', commandText: null, terminalId: null };
        }
        signInStarted.set(id, clock());
        const providerId = catalogEntry?.providerId || manifest?.providerId || id;
        // Claude Code and Codex use their documented browser sign-in commands;
        // Antigravity (agy) and terminal-session agents open a visible terminal pane.
        if (loginArgs.length > 0) {
          const resolver = adapters?.resolveProviderCommand ?? resolveProviderCommand;
          const launcher = adapters?.launch ?? launch;
          const resolved = resolver(providerId, { binaryFor: () => binary });
          const commandText = `${binary} ${loginArgs.join(' ')}`;
          if (resolved?.command) {
            void launcher(resolved.command, [...(resolved.prefixArgs ?? []), ...loginArgs], {
              timeout: 30 * 60 * 1000,
            }).catch(() => {});
            return { ok: true, id, mode: 'browser', commandText, terminalId: null };
          }
        }
        const terminalCommand = (id === 'agy' || binary === 'agy') ? 'agy login' : (loginArgs.length ? `${binary} ${loginArgs.join(' ')}` : binary);
        if (typeof openSignInTerminal !== 'function') {
          throw makeError(501, 'Sign-in terminal is unavailable');
        }
        const terminal = await openSignInTerminal({ commandText: terminalCommand, submit: true });
        return { ok: true, id, mode: 'terminal', commandText: terminalCommand, terminalId: terminal?.id ?? null };
      }
      case 'agents.add.start': {
        if (input?.consent !== true) {
          throw makeError(400, 'Explicit user consent is required before adding an agent');
        }
        const mode = ['full', 'install-only', 'connect-only'].includes(input?.mode) ? input.mode : 'full';
        const attachIfRunning = input?.attachIfRunning === true;
        const restartIfRunning = input?.restartIfRunning === true;
        let entry;
        if (typeof input.catalogId === 'string' && input.catalogId.trim()) {
          const { entries } = await loadAgentCatalog();
          entry = entries.find((item) => item.id === input.catalogId.trim());
          if (!entry) throw makeError(404, 'Catalog agent was not found');
        } else if (input.custom && typeof input.custom === 'object' && !Array.isArray(input.custom)) {
          const binary = typeof input.custom.binary === 'string' ? input.custom.binary.trim() : '';
          const providerId = typeof input.custom.providerId === 'string' ? input.custom.providerId.trim().toLowerCase() : '';
          const label = typeof input.custom.label === 'string' ? input.custom.label.trim() : '';
          const id = typeof input.custom.id === 'string' && input.custom.id.trim() ? input.custom.id.trim().toLowerCase() : providerId;
          if (!/^[a-z0-9][a-z0-9-]{0,47}$/.test(id) || !/^[a-z0-9][a-z0-9-]{0,47}$/.test(providerId) || !/^[a-zA-Z0-9._-]{1,64}$/.test(binary) || !label || label.length > 80) {
            throw makeError(400, 'Provide valid custom agent binary, providerId, and label');
          }
          entry = {
            id,
            providerId,
            binary,
            label,
            shipped: false,
            autoInstall: false,
            install: {},
            knownPaths: {},
            signIn: input.custom.signIn ?? null,
            recipe: input.custom.recipe ?? null,
            defaults: input.custom.defaults ?? { preset: 'everything', placement: 'secondary', subscriptionLabel: label, tier: 'paid' },
          };
        } else {
          throw makeError(400, 'Provide catalogId or custom agent details');
        }
        return startOnboardingRun({
          entry,
          preset: input.preset,
          placement: input.placement,
          force: input.force === true,
          mode,
          attachIfRunning,
          restartIfRunning,
        });
      }
      case 'agents.add.active': {
        const list = listActiveOnboardingLocks();
        return {
          active: list[0] ?? null,
          runs: list,
        };
      }
      case 'agents.add.reopenSignIn': {
        const run = onboardingRuns.get(input?.runId);
        if (!run) throw makeError(404, 'Onboarding run was not found');
        if (run.state.status !== 'running') throw makeError(409, 'Onboarding run is not active');
        return { ok: Boolean(run.reopenSignIn?.()), runId: run.state.runId };
      }
      case 'agents.add.status': {
        const run = onboardingRuns.get(input?.runId);
        if (!run) throw makeError(404, 'Onboarding run was not found');
        return { ...run.state, phases: structuredClone(run.state.phases) };
      }
      case 'agents.add.confirmSignedIn': {
        const run = onboardingRuns.get(input?.runId);
        if (!run) throw makeError(404, 'Onboarding run was not found');
        if (run.state.status !== 'running') throw makeError(409, 'Onboarding run is not active');
        run.confirmSignedIn();
        return { ok: true, runId: run.state.runId };
      }
      case 'agents.add.cancel': {
        const run = onboardingRuns.get(input?.runId);
        if (!run) throw makeError(404, 'Onboarding run was not found');
        run.controller.abort();
        run.confirmSignedIn();
        await run.promise;
        return { ok: true, runId: run.state.runId, status: run.state.status };
      }
      case 'agents.change': {
        const id = typeof input?.id === 'string' ? input.id.trim().toLowerCase() : '';
        if (!id) throw makeError(400, 'Agent id is required');
        if (input.preset === undefined && input.placement === undefined) {
          throw makeError(400, 'Provide preset or placement to update');
        }
        reloadAgentsAndAllocation();
        const agent = agentRegistry.byId.get(id) ?? agentRegistry.byProviderId.get(id);
        if (!agent) throw makeError(404, 'Agent was not found');
        const canWriteAgent = agentCapabilities(agent).workspaceWrite;
        try {
          updateAgentAllocation({
            id: agent.providerId,
            preset: input.preset,
            placement: input.placement,
            canWriteAgent,
            validateAfterWrite: adapters?.validateAllocationAfterWrite,
          });
        } catch (error) {
          throw makeError(400, error.message);
        }
        reloadAgentsAndAllocation();
        return { ok: true, id: agent.id, providerId: agent.providerId, routes: allocation.routes };
      }
      case 'agents.reverify': {
        const id = typeof input?.id === 'string' ? input.id.trim().toLowerCase() : '';
        if (!id) throw makeError(400, 'Agent id is required');
        reloadAgentsAndAllocation();
        const agent = agentRegistry.byId.get(id);
        if (!agent) throw makeError(404, 'Agent was not found');
        if (agent.source === 'builtin') throw makeError(400, 'Built-in agents do not need reverification');
        const { entries } = await loadAgentCatalog();
        const catalogEntry = entries.find((item) => item.id === agent.id || item.providerId === agent.providerId);
        const entry = {
          id: agent.id,
          providerId: agent.providerId,
          binary: agent.binary,
          label: agent.label,
          shipped: false,
          autoInstall: false,
          install: {},
          knownPaths: catalogEntry?.knownPaths ?? {},
          signIn: catalogEntry?.signIn ?? null,
          recipe: {
            headless: agent.headless,
            ...(agent.quota ? { quota: agent.quota } : {}),
            ...(agent.models?.length ? { models: agent.models } : {}),
          },
          defaults: catalogEntry?.defaults ?? { preset: 'everything', placement: 'secondary', subscriptionLabel: agent.label, tier: 'paid' },
        };
        return startOnboardingRun({ entry, force: true });
      }
      case 'agents.disable': {
        const id = typeof input?.id === 'string' ? input.id.trim().toLowerCase() : '';
        if (!id) throw makeError(400, 'Agent id is required');
        reloadAgentsAndAllocation();
        const agent = agentRegistry.byId.get(id);
        if (!agent) throw makeError(404, 'Agent was not found');
        if (agent.source === 'builtin') throw makeError(400, 'Built-in agents cannot be disabled');
        const result = await disableAgent(agent.id, { validateAfterWrite: adapters?.validateAllocationAfterWrite });
        reloadAgentsAndAllocation();
        if (!closing) void refresh().catch(() => {});
        return { ok: true, id: result.id, providerId: result.providerId, disabledFile: result.disabledFile };
      }
      case 'profile.load':
        return loadProjectProfile(root);
      case 'race.list':
        return { races: raceManager.list(), gitAvailable: getGitCapability().available };
      case 'race.start':
        return raceManager.start(input);
      case 'race.keep':
        return raceManager.keep(input);
      case 'race.discard':
        return raceManager.discard(input);
      case 'ledger.timeline': {
        const current = state();
        const days = Number(input.days) || 0;
        const sinceMs = days > 0 ? clock() - days * 86_400_000 : 0;
        const entries = buildTimeline({
          jobs: current.jobs,
          notes: current.notes,
          races: raceManager.list(),
          query: input.query ?? '',
          agent: input.agent ?? '',
          sinceMs,
        });
        return { entries, summary: summarizeTimeline(entries), gitAvailable: getGitCapability().available };
      }
      case 'claude.statusline.enable':
      case 'claude.statusline.repair': {
        if (input?.consent !== true) {
          throw makeError(400, 'Explicit user consent is required before editing Claude Code settings.');
        }
        const providerId = typeof input?.providerId === 'string' && isClaudeProviderId(input.providerId)
          ? input.providerId
          : 'claude-code';
        let result;
        try {
          result = (adapters.enableClaudeStatusLine ?? enableClaudeStatusLine)({
            ...(adapters.claudeSettingsFile ? { settingsFile: adapters.claudeSettingsFile } : {}),
            ...(adapters.claudeCliPath ? { cliPath: adapters.claudeCliPath } : {}),
            now: clock(),
          });
        } catch (error) {
          throw makeError(400, error instanceof Error ? error.message : String(error));
        }
        mutate((current) => {
          current.preferences.usageSettings ??= {};
          current.preferences.usageSettings[providerId] = {
            ...current.preferences.usageSettings[providerId],
            showUnderAgent: true,
          };
        });
        return result;
      }
      case 'claude.statusline.disable': {
        const providerId = typeof input?.providerId === 'string' && isClaudeProviderId(input.providerId)
          ? input.providerId
          : 'claude-code';
        let result;
        try {
          result = (adapters.disableClaudeStatusLine ?? disableClaudeStatusLine)({
            ...(adapters.claudeSettingsFile ? { settingsFile: adapters.claudeSettingsFile } : {}),
            ...(adapters.claudeCliPath ? { cliPath: adapters.claudeCliPath } : {}),
            now: clock(),
          });
        } catch (error) {
          throw makeError(400, error instanceof Error ? error.message : String(error));
        }
        mutate((current) => {
          current.preferences.usageSettings ??= {};
          current.preferences.usageSettings[providerId] = {
            ...current.preferences.usageSettings[providerId],
            showUnderAgent: false,
          };
        });
        return result;
      }
      case 'preference.resolveRoute':
        return resolveTaskRoute(input.task, state().preferences, input.providerId);
      case 'allocation.routesSave': {
        if (!input?.routes || typeof input.routes !== 'object' || Array.isArray(input.routes)) {
          throw makeError(400, 'routes object is required');
        }
        const saved = saveAllocationRoutes(input.routes);
        allocation = saved.allocation;
        return { ok: true, routes: allocation.routes, backupPath: saved.backupPath };
      }
      case 'preference.save':
        return mutate((current) => {
          const values = input.preferences ?? {};
          if (values.usageSettings && typeof values.usageSettings === 'object' && !Array.isArray(values.usageSettings)) {
            current.preferences.usageSettings ??= {};
            for (const [id, settings] of Object.entries(values.usageSettings)) {
              if (!settings || typeof settings !== 'object' || id.length > 200) throw makeError(400, 'Invalid usage settings');
              const thresholds = settings.thresholds;
              if (thresholds !== undefined && (!Array.isArray(thresholds) || thresholds.some((n) => !Number.isFinite(n) || n < 0 || n > 100))) throw makeError(400, 'Invalid usage thresholds');
              current.preferences.usageSettings[id] = { ...current.preferences.usageSettings[id], ...(thresholds === undefined ? {} : { thresholds: [...new Set(thresholds)] }), ...(typeof settings.showUnderAgent === 'boolean' ? { showUnderAgent: settings.showUnderAgent } : {}), ...(typeof settings.autoFocusFallback === 'boolean' ? { autoFocusFallback: settings.autoFocusFallback } : {}) };
            }
          }
          if (typeof values.chatBrowser === 'string') current.preferences.chatBrowser = values.chatBrowser;
          if (values.workflowsFolder !== undefined) {
            const folder = text(values.workflowsFolder, 'Workflows folder');
            if (!isAbsolute(folder) || !statSync(folder, { throwIfNoEntry: false })?.isDirectory()) throw makeError(400, 'Choose an existing absolute workflows folder');
            current.preferences.workflowsFolder = folder;
          }
          for (const key of ['audible', 'autoSwitch', 'askBeforeSwitching', 'checkForUpdates', 'desktopNotifications', 'requireSignoff', 'splash', 'splashSeen', 'terminalPredictions', 'warnSecretPaste', 'warnRiskyPaste', 'showPermissionBypassBadge', 'showAwayDigest', 'showDogieRunTime', 'showAgentHoursCounter']) {
            if (typeof values[key] === 'boolean') current.preferences[key] = values[key];
          }
          if (values.agentHours && typeof values.agentHours === 'object') {
            const days = Object.entries(values.agentHours).filter(([day, ms]) => /^\d{4}-\d{2}-\d{2}$/.test(day) && Number.isFinite(ms) && ms >= 0);
            current.preferences.agentHours = Object.fromEntries(days.sort().slice(-14));
          }
          if (Number.isInteger(values.riskyPasteLineThreshold) && values.riskyPasteLineThreshold >= 2 && values.riskyPasteLineThreshold <= 100) {
            current.preferences.riskyPasteLineThreshold = values.riskyPasteLineThreshold;
          }
          if (typeof values.welcomeSeenVersion === 'string' && values.welcomeSeenVersion.length <= 32) {
            current.preferences.welcomeSeenVersion = values.welcomeSeenVersion;
          }
          if (values.themeSettings !== undefined) {
            if (!values.themeSettings || typeof values.themeSettings !== 'object' || Array.isArray(values.themeSettings) || JSON.stringify(values.themeSettings).length > 100000) throw makeError(400, 'Invalid theme settings');
            current.preferences.themeSettings = values.themeSettings;
            try {
              const ts = values.themeSettings;
              writeThemedIcon({
                theme: typeof ts.selected === 'string' ? ts.selected : 'default-dark',
                chroma: typeof ts.logo === 'string' ? ts.logo : undefined,
                well: ts.colors && typeof ts.colors.well === 'string' ? ts.colors.well : undefined,
              });
            } catch {}
          }
          if (values.keybindings !== undefined) {
            if (!values.keybindings || typeof values.keybindings !== 'object' || Array.isArray(values.keybindings) || JSON.stringify(values.keybindings).length > 10000) throw makeError(400, 'Invalid keybindings');
            const clean = {};
            for (const [k, v] of Object.entries(values.keybindings)) {
              if (typeof k === 'string' && k.length <= 64 && typeof v === 'string' && v.length <= 64) clean[k] = v;
            }
            current.preferences.keybindings = clean;
          }
          if (values.orchestratorModel !== undefined) {
            if (typeof values.orchestratorModel !== 'string' || values.orchestratorModel.length > 80) throw makeError(400, 'Invalid model name');
            current.preferences.orchestratorModel = values.orchestratorModel.trim();
          }
          if (values.guard !== undefined) {
            try { current.preferences.guard = mergeGuard(current.preferences, values.guard); } catch (error) { throw makeError(400, error.message); }
          }
          if (values.routingMode !== undefined) {
            if (!Object.hasOwn(ROUTING_MODES, values.routingMode)) throw makeError(400, 'Choose Saver, Balanced or Max');
            current.preferences.routingMode = values.routingMode;
          }
          if (['low', 'normal', 'high', 'urgent'].includes(values.defaultPriority)) current.preferences.defaultPriority = values.defaultPriority;
          if (values.replaceRouting === true) {
            current.preferences.routes = {};
          }
          if (values.routes && typeof values.routes === 'object') {
            current.preferences.routes ??= {};
            current.preferences.pendingRoutes ??= {};
            const validSlug = (id) => typeof id === 'string' && /^[a-z0-9][a-z0-9-]{0,47}$/.test(id);
            const knownIds = new Set(providers.map((provider) => provider.id));
            const fallbackPool = providers.filter((provider) => provider.available || provider.installed).map((provider) => provider.id);
            for (const [task, ids] of Object.entries(values.routes)) {
              if (!isKnownTask(task, allocation) || !Array.isArray(ids) || !ids.length || ids.some((id) => !validSlug(id))) {
                throw makeError(400, 'Invalid task route');
              }
              const uniqueRequested = [...new Set(ids)];
              const availableIds = uniqueRequested.filter((id) => knownIds.has(id));
              const missingIds = uniqueRequested.filter((id) => !knownIds.has(id));
              if (availableIds.length) {
                current.preferences.routes[task] = availableIds;
              } else if (fallbackPool.length) {
                current.preferences.routes[task] = [...fallbackPool];
              } else {
                delete current.preferences.routes[task];
              }
              if (missingIds.length) {
                current.preferences.pendingRoutes[task] = uniqueRequested;
              } else {
                delete current.preferences.pendingRoutes[task];
              }
            }
          }
          return current.preferences;
        });
      case 'theme.read': {
        if (typeof input.path !== 'string' || !isAbsolute(input.path) || !/\.(json|hex|gpl|txt)$/i.test(input.path)) throw makeError(400, 'Choose a theme or palette file');
        // Defense in depth: theme import must not double as a generic file reader for credentials.
        if (/(^|[\\/])(\.ssh|\.aws|\.azure|\.gnupg|\.kube|\.docker|\.claude|\.codex|\.gemini|\.grok|\.mux|\.jackalope|\.git|\.env[^\\/]*)([\\/]|$)/i.test(input.path)
          || /(credential|secret|token|password|passwd|auth|api[-_]?key|private)/i.test(basename(input.path))) {
          throw makeError(400, 'Choose a theme or palette file, not a settings or credentials file');
        }
        // Check and read through one handle so the file cannot be swapped in between.
        const handle = openSync(input.path, 'r');
        let content;
        try {
          const info = fstatSync(handle);
          if (!info.isFile() || info.size > 100000) throw makeError(400, 'Theme file must be under 100 KB');
          content = readFileSync(handle, 'utf8');
        } finally {
          closeSync(handle);
        }
        try { assertThemeFile(extname(input.path), content); } catch (error) { throw makeError(400, error.message); }
        return content;
      }
      case 'allocation.backups': {
        const targetFile = join(process.env.MUX_HOME || join(homedir(), '.mux'), 'allocation.toml');
        return {
          file: targetFile,
          backups: listConfigBackups(targetFile),
        };
      }
      case 'allocation.restore': {
        const name = text(input.name, 'Backup name');
        const targetFile = join(process.env.MUX_HOME || join(homedir(), '.mux'), 'allocation.toml');
        const restored = restoreConfigBackup(targetFile, name, { validateAllocation: true });
        allocation = restored.allocation;
        try {
          appendActivity(root, {
            agentId: '',
            eventType: 'config.restored',
            detail: `Restored allocation.toml from backup ${name}`,
          });
        } catch {}
        return {
          ok: true,
          restoredFrom: restored.restoredFrom,
          backupOfPrevious: restored.backupPath,
          backups: listConfigBackups(targetFile),
        };
      }
      case 'routing.explain': {
        const current = state();
        return buildRoutingExplanation({ allocation, preferences: current.preferences, providers });
      }
      case 'workflow.read': {
        return readMarkdown(workflowsFolder(), input.name).content;
      }
      default:
        throw makeError(404, 'Unknown workspace action');
    }
  }

  return {
    handle, recover, refresh,
    /** Provider id -> why it cannot take work right now (not installed or signed in, or out of usage). */
    unavailableProviders() {
      const current = state();
      const out = {};
      for (const provider of providers) {
        if (!provider.available) out[provider.id] = 'it is not installed or not signed in';
        else if (providerUsageBlocked(provider.id, current.observations[provider.id], current.preferences, clock())) out[provider.id] = 'its usage is almost used up';
      }
      return out;
    },
    snapshot() {
      const current = state();
      const legacy = base.snapshot();
      const folder = workflowsFolder(current);
      const workflowFiles = markdownFiles(folder).map((id) => {
        const { name, description } = readMarkdown(folder, id);
        return { id, label: id.slice(0, -3), name, description };
      });
      return {
        notes: [...legacy.notes.map((note) => ({ ...note, role: 'user' })), ...current.notes]
          .sort((left, right) => left.createdAt.localeCompare(right.createdAt)),
        jobs: [...legacy.jobs.map((job) => ({ ...job, type: 'baseline' })), ...current.jobs],
        providers, workflows: workflowFiles, tasks: taskLabels, skills: current.skills, preferences: { ...current.preferences, workflowsFolder: folder },
        modelAdvice: (() => {
          const nowMs = clock();
          const orchProvider = providers.find((provider) => isClaudeProviderId(provider.id));
          const headroom = usageHeadroom(current.observations[orchProvider?.id], nowMs);
          const burnPctPerHour = orchProvider
            ? estimateBurnRatePctPerHour({ headroomPct: headroom, jobs: current.jobs, providerId: orchProvider.id, now: nowMs })
            : 0;
          const peerBurns = providers
            .filter((provider) => provider.id !== orchProvider?.id)
            .map((provider) => estimateBurnRatePctPerHour({
              headroomPct: usageHeadroom(current.observations[provider.id], nowMs),
              jobs: current.jobs,
              providerId: provider.id,
              now: nowMs,
            }))
            .filter((rate) => rate > 0);
          const otherBurnPctPerHour = peerBurns.length ? peerBurns.reduce((sum, rate) => sum + rate, 0) / peerBurns.length : 0;
          return adviseModel({ jobs: current.jobs, current: current.preferences.orchestratorModel || null, headroom, burnPctPerHour, otherBurnPctPerHour });
        })(),
        usage: providers.map((provider) => {
          const nowMs = clock();
          const manifest = agentRegistry.byProviderId.get(provider.id) ?? agentRegistry.byId.get(provider.id);
          const isTrustedClaude = isClaudeProviderId(provider.id) && manifest?.source !== 'project';
          let effectiveObservation = current.observations[provider.id];
          let localUsage;
          if (isTrustedClaude) {
            const enabled = Boolean(current.preferences.usageSettings?.[provider.id]?.showUnderAgent);
            const liveRateLimits = (adapters.readClaudeRateLimits ?? readClaudeRateLimits)({
              now: nowMs,
              providerId: provider.id,
              ...(adapters.claudeRateLimitsFile ? { file: adapters.claudeRateLimitsFile } : {}),
            });
            if (liveRateLimits && liveRateLimits.status === 'known' && liveRateLimits.windows.length > 0) {
              const resets = liveRateLimits.windows
                .map((window) => window.resetAt)
                .filter((date) => date && Date.parse(date) > nowMs)
                .sort();
              const checkedMs = Date.parse(liveRateLimits.checkedAt);
              const observedAt = Number.isFinite(checkedMs)
                ? new Date(Math.min(checkedMs, nowMs)).toISOString()
                : new Date(nowMs).toISOString();
              effectiveObservation = {
                remaining: liveRateLimits.remainingPercent ?? null,
                limited: Boolean(liveRateLimits.limitReached),
                resetsAt: resets.at(-1) ?? null,
                observedAt,
                source: 'provider',
                windows: liveRateLimits.windows,
              };
            }
            const inspected = (adapters.inspectClaudeStatusLine ?? inspectClaudeStatusLine)({
              ...(adapters.claudeSettingsFile ? { settingsFile: adapters.claudeSettingsFile } : {}),
              ...(adapters.claudeCliPath ? { cliPath: adapters.claudeCliPath } : {}),
            });
            const hasLiveQuota = Boolean(
              effectiveObservation
              && currentUsage(effectiveObservation, nowMs)
              && (Number.isFinite(effectiveObservation.remaining) || effectiveObservation.limited || (effectiveObservation.windows?.length ?? 0) > 0),
            );
            let statusLineState = 'off';
            let statusLineReason = null;
            let lastSeenMinutes = null;
            if (inspected.kind === 'foreign') {
              statusLineState = 'blocked';
              statusLineReason = CLAUDE_FOREIGN_STATUSLINE_MSG;
            } else if (inspected.kind === 'invalid') {
              statusLineState = 'blocked';
              statusLineReason = 'Claude Code settings.json contains invalid JSON.';
            } else if (inspected.kind === 'ours' && inspected.stale) {
              statusLineState = 'stale';
            } else if (inspected.kind === 'ours') {
              if (hasLiveQuota) {
                statusLineState = 'live';
                const observedMs = Date.parse(effectiveObservation.observedAt);
                lastSeenMinutes = Number.isFinite(observedMs) ? Math.max(0, Math.floor((nowMs - observedMs) / 60_000)) : 0;
              } else {
                statusLineState = 'waiting';
              }
            }
            const statusLine = {
              state: statusLineState,
              lastSeenMinutes,
              reason: statusLineReason,
              waitingHint: CLAUDE_STATUSLINE_WAITING_HINT,
            };
            if (!enabled) {
              localUsage = {
                supported: true,
                enabled: false,
                todayTokens: null,
                weekTokens: null,
                note: CLAUDE_MANUAL_USAGE_HINT,
                statusLine,
              };
            } else {
              const reader = adapters.readClaudeLocalUsage ?? readClaudeLocalUsage;
              const reading = reader({ now: nowMs });
              if (reading && Number.isFinite(reading.todayTokens) && Number.isFinite(reading.weekTokens)) {
                localUsage = {
                  supported: true,
                  enabled: true,
                  todayTokens: reading.todayTokens,
                  weekTokens: reading.weekTokens,
                  note: reading.note || CLAUDE_LOCAL_USAGE_NOTE,
                  statusLine,
                };
              } else {
                localUsage = {
                  supported: true,
                  enabled: true,
                  todayTokens: null,
                  weekTokens: null,
                  note: CLAUDE_MANUAL_USAGE_HINT,
                  statusLine,
                };
              }
            }
          }
          const baseUsage = usageView(provider, current.jobs, effectiveObservation, nowMs);
          return {
            ...baseUsage,
            ...(localUsage ? { localUsage } : {}),
            usageError: usageErrors.get(provider.id) ?? null,
            blocked: providerUsageBlocked(provider.id, effectiveObservation, current.preferences, nowMs),
          };
        }),
        events: current.events.slice(-150),
        git: getGitCapability(),
      };
    },
    // Jobs still running inside this server; the host watchdog waits for these before exiting.
    activeJobCount: () => active.size,
    async close() {
      closing = true;
      for (const run of active.values()) run.controller.abort();
      for (const run of onboardingRuns.values()) {
        run.controller.abort();
        run.confirmSignedIn();
      }
      await Promise.allSettled([
        ...[...active.values()].map((run) => run.promise),
        ...[...onboardingRuns.values()].map((run) => run.promise),
      ]);
      if (quotaTimer) clearInterval(quotaTimer);
      if (startupRetryTimer) clearInterval(startupRetryTimer);
      await refreshPromise?.catch(() => {});
      await quotaPromise?.catch(() => {});
      db.close();
    },
  };
}
