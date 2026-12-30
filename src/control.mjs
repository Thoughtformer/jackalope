import { createControlRuntime } from "./control-runtime.mjs";
import { createOnboardRun } from "./control-onboard-run.mjs";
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
import { isOrchestrationEnabled, loadProjectProfile } from './project-profile.mjs';
import { pidAlive } from './pid-alive.mjs';
import { AGENT_SKILL_DIRS, detectedSkillAgents, normalizeSkillAgent } from './skill-detect.mjs';
export { detectedSkillAgents } from './skill-detect.mjs';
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
import { handleJobs } from './control-jobs.mjs';
import { handleSkills } from './control-skills.mjs';
import { handleMisc } from "./control-misc.mjs";
import { handleAgents } from './control-agents.mjs';

import { settled, terminal, timestamp, makeError, execute, baselineScript, isBuiltInNativeManifest, isManifestVerified, matchCatalogManifest, hasDisabledManifest, text, redact, localPath, initialState, usageView, CATALOG, CONTROL_SCHEMA_VERSION } from "./control-helpers.mjs";
export { CONTROL_SCHEMA_VERSION } from "./control-helpers.mjs";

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
  function reloadAgentsAndAllocation() {
    agentRegistry = loadTrustedRegistry({ stateDir: stateDirectory });
    allocation = loadAllocation();
    detectedLabels = agentRegistry.labels;
  }

  const { onboardingRuns, getActiveInstallLock, getActiveConnectLock, listActiveOnboardingLocks, detectBinaryVersion, startOnboardingRun, agentCapabilities } = createOnboardRun({ browserPreference: () => state().preferences.chatBrowser, adapters, clock, stateDirectory, openSignInTerminal, reloadAgentsAndAllocation, refresh, get closing() { return closing; }, get discoveredProviders() { return discoveredProviders; }, get agentRegistry() { return agentRegistry; } });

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

  const { markdownFiles, readMarkdown, skillDescription, skillDetails, slug, oneLine, saveMarkdown, roleTarget, mutate, findJob, findNote, record, transition, addNote, newJob, checkpoint, addAttempt, observe, ready, swarmDirective, promptFor, dispatch, pump, recover, slash, skillLibrary, validateSkill, copySkill } = createControlRuntime({ db, write, state, root, stateDirectory, base, adapters, clock, prelaunch, jobLimitMs, active, rolesFolder, localSkillsFolder, workflowsFolder, raceManager, agentCapabilities, handle: (...args) => handle(...args), get allocation() { return allocation; }, get providers() { return providers; }, get closing() { return closing; } });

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
      case 'git.recheck':
      case 'git.install':
      case 'git.commit':
      case 'note.add':
      case 'chat.ask':
      case 'usage.record':
      case 'usage.crossings':
      case 'usage.handoff':
      case 'profile.load':
      case 'race.list':
      case 'race.start':
      case 'race.keep':
      case 'race.discard':
      case 'ledger.timeline':
      case 'claude.statusline.enable':
      case 'claude.statusline.repair':
      case 'claude.statusline.disable':
      case 'preference.resolveRoute':
      case 'allocation.routesSave':
      case 'preference.save':
      case 'theme.read':
      case 'allocation.backups':
      case 'allocation.restore':
      case 'routing.explain':
      case 'workflow.read':
        return handleMisc(action, input, { root, stateDirectory, adapters, mutate, addNote, text, slash, newJob, dispatch, makeError, providers, clock, timestamp, observe, terminal, terminalHandoff, readMarkdown, rolesFolder, redact, checkpoint, raceManager, state, workflowsFolder, get allocation() { return allocation; }, set allocation(value) { allocation = value; } });
      case 'job.create':
      case 'job.approve':
      case 'job.run':
      case 'runs.stopAll':
      case 'runs.resume':
      case 'job.cancel':
      case 'job.attachSession':
      case 'job.resume':
      case 'job.handoff':
      case 'job.import':
      case 'job.followup':
      case 'job.verify':
      case 'job.repair':
      case 'job.signoff':
      case 'workflow.save':
      case 'workflow.requirements':
      case 'workflow.resume':
      case 'workflow.start':
        return handleJobs(action, input, { mutate, newJob, findJob, makeError, timestamp, transition, state, dispatch, record, active, pump, terminal, text, checkpoint, redact, addAttempt, addNote, refresh, findNote, localPath, root, baselineScript, execute, oneLine, agentCapabilities, slug, saveMarkdown, workflowsFolder, readMarkdown, handle, stateDirectory, base, get providers() { return providers; }, get agentRegistry() { return agentRegistry; }, get allocation() { return allocation; } });
      case 'roles.list':
      case 'roles.save':
      case 'roles.delete':
      case 'roles.assign':
      case 'skills.catalog':
      case 'skills.catalogDescribe':
      case 'skills.library':
      case 'skills.describe':
      case 'skills.libraryImport':
      case 'skills.libraryExport':
      case 'skills.libraryInstall':
      case 'skills.save':
      case 'skills.create':
      case 'skills.duplicate':
      case 'skills.delete':
      case 'skills.install':
      case 'skills.uninstall':
      case 'skills.import':
      case 'skills.vet':
        return handleSkills(action, input, { markdownFiles, rolesFolder, readMarkdown, localSkillsFolder, state, oneLine, text, slug, saveMarkdown, mutate, roleTarget, CATALOG, makeError, stateDirectory, clock, skillDetails, skillLibrary, validateSkill, copySkill, timestamp, root, get providers() { return providers; }, get allocation() { return allocation; } });
      case 'agents.list':
      case 'agents.catalog':
      case 'agents.signIn':
      case 'agents.add.start':
      case 'agents.add.active':
      case 'agents.add.reopenSignIn':
      case 'agents.add.status':
      case 'agents.add.confirmSignedIn':
      case 'agents.add.cancel':
      case 'agents.change':
      case 'agents.reverify':
      case 'agents.disable':
        return handleAgents(action, input, { reloadAgentsAndAllocation, agentCapabilities, detectBinaryVersion, adapters, matchCatalogManifest, isBuiltInNativeManifest, isManifestVerified, hasDisabledManifest, makeError, signInStarted, clock, SIGN_IN_DEBOUNCE_MS, openSignInTerminal, startOnboardingRun, listActiveOnboardingLocks, onboardingRuns, refresh, get discoveredProviders() { return discoveredProviders; }, get agentRegistry() { return agentRegistry; }, get allocation() { return allocation; }, get closing() { return closing; } });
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
