import { randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync, statSync, openSync, fstatSync, closeSync } from "node:fs";
import { homedir } from "node:os";
import { basename, extname, isAbsolute, join, resolve } from "node:path";
import { commitWorkspaceFiles, getGitCapability, recheckGitCapability } from "./git-workspace.mjs";
import { getGitInstallPlan, installGitWithWinget } from "./git-install.mjs";
import { loadProjectProfile } from "./project-profile.mjs";
import { buildTimeline, summarizeTimeline } from "./ledger-timeline.mjs";
import { assertThemeFile } from "./theme-file.mjs";
import { mergeGuard } from "./run-guard.mjs";
import { listConfigBackups, restoreConfigBackup, saveAllocationRoutes } from "./allocation-config.mjs";
import { buildRoutingExplanation, currentUsage, isKnownTask, resolveTaskRoute, ROUTING_MODES, usageBlocked } from "./workflows.mjs";
import { appendActivity } from "./activity-record.mjs";
import { writeThemedIcon } from "./themed-icon.mjs";
import { disableClaudeStatusLine, enableClaudeStatusLine, isClaudeProviderId } from "./claude-usage.mjs";
export async function handleMisc(action, input, ctx) {
  const { root, stateDirectory, adapters, mutate, addNote, text, slash, newJob, dispatch, makeError, providers, clock, timestamp, observe, terminal, terminalHandoff, readMarkdown, rolesFolder, redact, checkpoint, raceManager, state, allocation, workflowsFolder } = ctx;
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
        ctx.allocation = saved.allocation;
        return { ok: true, routes: ctx.allocation.routes, backupPath: saved.backupPath };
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
        ctx.allocation = restored.allocation;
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
  }
}
