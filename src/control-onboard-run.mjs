import { randomUUID } from 'node:crypto';
import { join, resolve } from 'node:path';
import { isHeadlessActive } from './agent-registry.mjs';
import { launch, resolveProviderCommand } from './providers.mjs';
import { pidAlive } from './pid-alive.mjs';
import { onboardAgent, redactAndCap } from './onboard.mjs';
import { writeInstallLog } from './install-log.mjs';
import { terminal, timestamp } from "./control-helpers.mjs";

export function createOnboardRun(ctx) {
  const { adapters, clock, stateDirectory, openSignInTerminal, reloadAgentsAndAllocation, refresh } = ctx;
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

  function inspectLockEntry(lockMap, key) {
    const lock = lockMap.get(key);
    if (!lock) return null;
    const run = onboardingRuns.get(lock.runId);
    const now = clock();
    const isWaitingForUser = Boolean(run?.state?.waitingForUser);
    const idleExpired = !isWaitingForUser && (now - lock.lastHeartbeatAt) > onboardingLockMaxAgeMs;
    const absoluteExpired = (now - lock.startedAt) > onboardingLockAbsoluteMaxMs;
    const deadOwner = !pidAlive(lock.pid);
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
      browserPreference: ctx.browserPreference(),
      browserFinder: adapters?.findSignInBrowsers,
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
        if (!ctx.closing) void refresh().catch(() => {});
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
    const discovered = ctx.discoveredProviders.find((provider) => provider.id === agent.providerId);
    const binaryFound = discovered
      ? Boolean(discovered.available || discovered.installed)
      : Boolean(resolveProviderCommand(agent.providerId, ctx.agentRegistry).command);
    return { executable: binaryFound, workspaceWrite };
  }
  return { onboardingRuns, getActiveInstallLock, getActiveConnectLock, listActiveOnboardingLocks, detectBinaryVersion, startOnboardingRun, agentCapabilities };
}
