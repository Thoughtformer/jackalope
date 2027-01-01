import 'node:child_process';
import {  randomUUID } from 'node:crypto';
import 'node:events';
import { closeSync, copyFileSync, existsSync, fsyncSync, lstatSync, mkdirSync, opendirSync, openSync, readSync, readdirSync, readFileSync, realpathSync, renameSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import {  rename, rm, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, dirname, isAbsolute, join, relative, resolve } from 'node:path';
import './cli-shim.mjs';
import './test-browser.mjs';
import {  getGitCapability, git, hasOwnRepository, initVersionHistory } from './git-workspace.mjs';
import { isAutoApproveAvailable, isValidConversationId, loadTrustedRegistry } from './agent-registry.mjs';
import {  seedStarterLayouts } from './starter-templates.mjs';
import {  appendActivity } from './activity-record.mjs';
import { applyWorkflowUpgrade, inspectProjectSetup, inspectWorkflowUpgrade, runProjectSetup } from './project-setup.mjs';
import { recommendNextStep, validateProjectName } from './project-recommend.mjs';
import './app-seal.mjs';
import './gate.mjs';
import './skill-status.mjs';
import {  SKILL_OFFER_VERSION, SKILL_PACKS, installSkills, isSkillOfferDismissed, skillStatus } from './skill-install.mjs';
import { resolveAgentCommand } from './providers.mjs';
import {  isOrchestrationEnabled, loadProjectProfile } from './project-profile.mjs';
import './role-policy.mjs';
import {  ROLE_LABELS, buildRolePreamble, buildStandbyPreamble, prepareProjectTeam, profileVersion, resolveTeam, rolesForAgent } from './project-team.mjs';
import { JOB_ROLES } from './role-policy.mjs';
import './verify.mjs';
import { loadAllocation } from './allocation-config.mjs';
import './workflow-requirements.mjs';
import { detectedSkillAgents } from './skill-detect.mjs';
import { redactSecrets, scanSecrets } from './guards.mjs';
import { createAlertSoundStore } from './alert-sounds.mjs';
import './version.mjs';
import { execute, windows, validId, wait, fault } from './workbench-common.mjs';
import { validatePaneLayout, LAYOUT_SCHEMA_VERSION } from './pane-layout.mjs';
import { scanSession, verifyCodexLockOwner } from './codex-lock.mjs';
import { within, fileSegment, scoped } from './scoped-path.mjs';
import { killOwnedPid, terminalState, herdrExecutable, sameFolder, stripTerminalEscapes } from './terminal-backends.mjs';
import './preview-server.mjs';
import { createFileActions } from './workbench-files.mjs';
import { createTeamActions } from './workbench-team.mjs';
import { createTerminalActions } from './workbench-terminals.mjs';
import { createPreviewActions } from './workbench-preview.mjs';
export { validatePaneLayout } from './pane-layout.mjs';
export { verifyCodexLockOwner } from './codex-lock.mjs';
export { findAdoptableTerminal, stripTerminalEscapes } from './terminal-backends.mjs';

const keyBytes = new Map([
  ['enter', '\r'], ['tab', '\t'], ['esc', '\x1b'], ['backspace', '\x7f'],
  ['ctrl+c', '\x03'], ['ctrl+d', '\x04'], ['up', '\x1b[A'], ['down', '\x1b[B'],
  ['right', '\x1b[C'], ['left', '\x1b[D'],
]);

export function redactExportedScrollback(raw) {
  const stripped = stripTerminalEscapes(raw);
  let redactions = 0;
  const lines = stripped.split('\n').map((line) => {
    const hits = scanSecrets(line);
    if (!hits.length) return line;
    redactions += hits.length;
    return redactSecrets(line);
  });
  let text = lines.join('\n');
  const multiHits = scanSecrets(text);
  if (multiHits.length) {
    redactions += multiHits.length;
    text = redactSecrets(text);
  }
  return { text, redactions };
}

export function validateExternalUrl(url) {
  if (typeof url !== 'string' || !url || url.length > 2048 || /[\s\x00-\x1f\x7f]/.test(url)) {
    throw fault(400, 'Provide a valid HTTP or HTTPS URL.');
  }
  let parsed;
  try { parsed = new URL(url); } catch { throw fault(400, 'Provide a valid HTTP or HTTPS URL.'); }
  if (!['http:', 'https:'].includes(parsed.protocol) || !parsed.hostname || parsed.username || parsed.password) {
    throw fault(400, 'Only http:// and https:// URLs without credentials can be opened.');
  }
  return parsed.href;
}

function quotePowerShellArg(arg) {
  return `'${String(arg).replaceAll("'", "''")}'`;
}

function quotePosixArg(arg) {
  return `'${String(arg).replaceAll("'", "'\\''")}'`;
}

function hasEnvValue(env, name, isWindows = windows) {
  const keys = isWindows ? Object.keys(env).filter((k) => k.toLowerCase() === name.toLowerCase()) : [name];
  return keys.some((k) => env[k] !== undefined && env[k] !== '');
}

export function buildAgentLaunchLine(manifest, approvalMode, { conversationId = null, resumeConversation = false, extraArgs = [], env = process.env, isWindows = windows } = {}) {
  if (conversationId !== null && conversationId !== undefined && !isValidConversationId(conversationId)) {
    throw fault(400, 'Invalid conversation id.');
  }
  const args = [...(manifest.launchArgs ?? [])];
  if (approvalMode === 'auto' && isAutoApproveAvailable(manifest)) {
    args.push(...manifest.autoApprove.args);
  }
  if (conversationId && manifest.session) {
    const template = resumeConversation ? manifest.session.resumeArgs : manifest.session.newArgs;
    for (const token of template ?? []) {
      args.push(token === '{session}' ? conversationId : token);
    }
  }
  args.push(...extraArgs);
  const envEntries = manifest.launchEnv && typeof manifest.launchEnv === 'object'
    ? Object.entries(manifest.launchEnv).filter(([k, v]) =>
      /^[A-Za-z_][A-Za-z0-9_]{0,63}$/.test(k) && typeof v === 'string' && !hasEnvValue(env, k, isWindows))
    : [];
  if (isWindows) {
    const envPrefix = envEntries.map(([k, v]) => `$env:${k}=${quotePowerShellArg(v)}; `).join('');
    return envPrefix + [manifest.binary, ...args.map(quotePowerShellArg)].join(' ');
  }
  const envPrefix = envEntries.map(([k, v]) => `${k}=${quotePosixArg(v)} `).join('');
  return envPrefix + [manifest.binary, ...args.map(quotePosixArg)].join(' ');
}

function validateTerminalSize(cols, rows) {
  if (![cols, rows].every((value) => Number.isInteger(value) && value >= 2 && value <= 300)) {
    throw fault(400, 'Invalid terminal size.');
  }
}

const STAGE_SKILLS = ['grill-with-docs', 'to-spec', 'to-tickets', 'handoff', 'improve-codebase-architecture'];
const CODEX_SEARCH_INTERVAL_MS = 2000;

export function createWorkbench({ root, stateDirectory, appRoot, cliNodePath, cliShimBaseDir, getJobs = () => [], getUnavailable = () => ({}), getModels = () => [], seedLayouts = false, startTerminal = null, roleDelivery = null, homeDir = null, skillTools = {}, agentInstalled = null, verifySessionProcess = null, codexSearchIntervalMs = CODEX_SEARCH_INTERVAL_MS }) {
  const workspace = realpathSync(root);
  const sessions = new Map();
  const agentRegistry = loadTrustedRegistry({ stateDir: stateDirectory });
  const agentExit = agentRegistry.exitCommands;
  const previews = new Map();
  let closing = false;
  const firstSeen = new Map();
  const layoutFile = join(stateDirectory, 'layout.json');
  const savedLayoutsFile = join(stateDirectory, 'saved-layouts.json');
  const projectSettingsFile = join(stateDirectory, 'project-settings.json');
  let pendingFirstLaunchLayout = null;
  if (seedLayouts) {
    const seededLayout = seedStarterLayouts({ stateDirectory });
    if (seededLayout.applyOnFirstLaunch && seededLayout.layout) {
      pendingFirstLaunchLayout = seededLayout.layout;
    }
  }

  function normalizeProjectKey(dir) {
    const resolved = resolve(dir || workspace);
    return windows ? resolved.toLowerCase() : resolved;
  }

  function readAllProjectSettings() {
    const data = readSaved(projectSettingsFile, { projects: {} });
    return data && typeof data === 'object' && data.projects && typeof data.projects === 'object' ? data.projects : {};
  }

  function agentIdList(value) {
    return Array.isArray(value) ? [...new Set(value.filter((id) => typeof id === 'string' && /^[a-z0-9][a-z0-9-]{0,47}$/.test(id)))].slice(0, 12) : [];
  }

  function getProjectSettings(projectRoot) {
    const all = readAllProjectSettings();
    const entry = all[normalizeProjectKey(projectRoot)] ?? {};
    return {
      approvalModes: entry.approvalModes && typeof entry.approvalModes === 'object' ? { ...entry.approvalModes } : {},
      dontAskOpenTerminals: Boolean(entry.dontAskOpenTerminals),
      recentAgents: agentIdList(entry.recentAgents),
    };
  }

  function saveProjectSettings(projectRoot, patch) {
    const all = readAllProjectSettings();
    const key = normalizeProjectKey(projectRoot);
    const current = getProjectSettings(projectRoot);
    const next = {
      ...current,
      ...patch,
      approvalModes: patch.approvalModes ? { ...current.approvalModes, ...patch.approvalModes } : current.approvalModes,
    };
    all[key] = next;
    save(projectSettingsFile, { projects: all });
    return next;
  }

  const effectiveHome = homeDir ? resolve(homeDir) : homedir();

  function sameWorkspaceFolder(a, b) {
    if (typeof a !== 'string' || typeof b !== 'string' || !a || !b) return false;
    if (sameFolder(a, b)) return true;
    try { return sameFolder(realpathSync(a), realpathSync(b)); } catch { return false; }
  }

  function visitLayoutPanes(node, fn) {
    if (!node || typeof node !== 'object') return;
    if (Array.isArray(node.children)) node.children.forEach((child) => visitLayoutPanes(child, fn));
    else if (Array.isArray(node.tabs)) node.tabs.forEach((tab) => visitLayoutPanes(tab, fn));
    else fn(node);
  }

  function dedupeLayoutConversations(node, seen = new Set()) {
    visitLayoutPanes(node, (pane) => {
      if (pane.kind !== 'terminal' || !pane.conversation?.id) return;
      const key = `${pane.conversation.agentId}:${pane.conversation.id}`;
      if (seen.has(key)) delete pane.conversation;
      else seen.add(key);
    });
    return node;
  }

  function readFirstJsonLine(filePath) {
    let fd;
    try {
      fd = openSync(filePath, 'r');
      const cap = 128 * 1024;
      const chunks = [];
      const buf = Buffer.alloc(4096);
      let total = 0;
      let foundNl = false;
      while (total < cap) {
        const bytes = readSync(fd, buf, 0, Math.min(buf.length, cap - total), total);
        if (bytes <= 0) break;
        const slice = buf.subarray(0, bytes);
        const nl = slice.indexOf(0x0a);
        if (nl !== -1) {
          chunks.push(Buffer.from(slice.subarray(0, nl)));
          foundNl = true;
          break;
        }
        chunks.push(Buffer.from(slice));
        total += bytes;
      }
      if (!chunks.length || (!foundNl && total >= cap)) return null;
      const firstLine = Buffer.concat(chunks).toString('utf8').replace(/\r$/, '');
      return firstLine ? JSON.parse(firstLine) : null;
    } catch {
      return null;
    } finally {
      if (fd !== undefined) { try { closeSync(fd); } catch {} }
    }
  }

  function listCodexConversations(projectRoot, sinceMs = 0) {
    const sessionsRoot = join(effectiveHome, '.codex', 'sessions');
    if (!existsSync(sessionsRoot)) return [];
    const dayDirs = [];
    const byNumber = (a, b) => Number(a) - Number(b);
    try {
      const years = readdirSync(sessionsRoot, { withFileTypes: true }).filter((e) => e.isDirectory() && /^\d{4}$/.test(e.name)).map((e) => e.name).sort(byNumber);
      for (const y of years) {
        const yPath = join(sessionsRoot, y);
        const months = readdirSync(yPath, { withFileTypes: true }).filter((e) => e.isDirectory() && /^\d{1,2}$/.test(e.name)).map((e) => e.name).sort(byNumber);
        for (const m of months) {
          const mPath = join(yPath, m);
          const days = readdirSync(mPath, { withFileTypes: true }).filter((e) => e.isDirectory() && /^\d{1,2}$/.test(e.name)).map((e) => e.name).sort(byNumber);
          for (const d of days) dayDirs.push(join(mPath, d));
        }
      }
    } catch { return []; }
    const records = [];
    const seen = new Set();
    for (const dayDir of dayDirs) {
      let entries = [];
      try { entries = readdirSync(dayDir, { withFileTypes: true }); } catch { continue; }
      for (const entry of entries) {
        if (!entry.isFile() || !entry.name.endsWith('.jsonl')) continue;
        // Runs on terminal refresh: opening every old rollout would stall the server.
        try { if (statSync(join(dayDir, entry.name)).mtimeMs < sinceMs) continue; } catch { continue; }
        const parsed = readFirstJsonLine(join(dayDir, entry.name));
        const id = parsed?.payload?.id;
        if (parsed?.type !== 'session_meta' || !isValidConversationId(id) || seen.has(id)) continue;
        if (!sameWorkspaceFolder(parsed?.payload?.cwd, projectRoot)) continue;
        seen.add(id);
        records.push({ id, timestamp: parsed?.payload?.timestamp ?? parsed?.timestamp ?? null, cwd: parsed?.payload?.cwd });
      }
    }
    return records;
  }

  function listCapturedConversationIds(strategy, projectRoot, sinceMs) {
    if (strategy === 'codex-jsonl') return listCodexConversations(projectRoot, sinceMs).map((record) => record.id);
    return [];
  }

  const checkSessionProcess = typeof verifySessionProcess === 'function'
    ? verifySessionProcess
    : ({ shellPid, conversationId, scan }) => {
      if (!isValidConversationId(conversationId)) return false;
      return verifyCodexLockOwner({ scan,
        shellPid,
        lockPath: join(effectiveHome, '.codex', 'thread-writer-locks', `${conversationId}.lock`),
      });
    };

  function conversationFitsLaunchWindow(session, timestamp) {
    const startedAt = Number(session?.startedAt);
    const at = Date.parse(timestamp);
    if (!Number.isFinite(startedAt) || !Number.isFinite(at)) return false;
    return at >= startedAt - 15000;
  }

  function tryClaimConversation(id) {
    if (!isValidConversationId(id)) return false;
    const dir = join(effectiveHome, '.jackalope', 'conversation-claims');
    try { mkdirSync(dir, { recursive: true }); } catch { return false; }
    const path = join(dir, id);
    try {
      const fd = openSync(path, 'wx');
      closeSync(fd);
      return true;
    } catch {
      return false;
    }
  }

  function claimedConversationIds({ excludeSessionId = null, excludePaneId = null, savedState = null } = {}) {
    const claimed = new Set();
    for (const s of sessions.values()) {
      if (s.id === excludeSessionId) continue;
      if (s.conversation?.id) claimed.add(s.conversation.id);
    }
    const state = savedState ?? (() => { try { return readSaved(layoutFile, null); } catch { return null; } })();
    for (const range of state?.ranges ?? []) {
      visitLayoutPanes(range?.layout, (pane) => {
        if (pane.id === excludePaneId) return;
        if (pane.conversation?.id) claimed.add(pane.conversation.id);
      });
    }
    return claimed;
  }

  function persistConversationsToSavedLayout(sessionsToPersist) {
    const list = sessionsToPersist.filter((s) => s?.paneId && s?.conversation?.id);
    if (!list.length || !existsSync(layoutFile)) return;
    let state;
    try { state = readSaved(layoutFile, null); } catch { return; }
    if (!state || !Array.isArray(state.ranges)) return;
    const byPane = new Map(list.map((s) => [`${s.rangeId}:${s.paneId}`, s]));
    let changed = false;
    for (const range of state.ranges) {
      visitLayoutPanes(range.layout, (pane) => {
        const s = byPane.get(`${range.id}:${pane.id}`);
        if (pane.kind !== 'terminal' || !s) return;
        if (pane.conversation?.id !== s.conversation.id || pane.conversation?.agentId !== s.conversation.agentId) {
          pane.conversation = { ...s.conversation };
          if (s.agent) pane.startedAgent = s.agent;
          changed = true;
        }
      });
      dedupeLayoutConversations(range.layout);
    }
    if (changed) {
      try { save(layoutFile, state); } catch {}
    }
  }

  function resolveSessionConversation(session, { throttled = false, checked = false } = {}) {
    if (!session) return null;
    if (session.conversation) return session.conversation;
    if (!session.captureTracker || session.agent !== 'codex' || !session.projectRoot) return null;
    // Closing is the last chance to match, so an earlier miss or a scan that began too soon is not the final word.
    const last = closing || session.stopping;
    if (session.scan) {
      const { signal, result } = session.scan;
      return !last ? result : result.then((found) =>
        found ?? (signal.aborted || !session.active ? null : resolveSessionConversation(session, { checked: true })));
    }
    const unresolvedPeers = [...sessions.values()].filter((other) =>
      other.active && !other.conversation && other.captureTracker
      && other.agent === session.agent && sameWorkspaceFolder(other.projectRoot, session.projectRoot),
    );
    // On closing, the owner check alone decides, so another new pane in the folder does not cost this one its conversation.
    if (!last && (unresolvedPeers.length !== 1 || unresolvedPeers[0].id !== session.id)) return null;
    if (session.captureTracker.strategy !== 'codex-jsonl') return null;
    const shellPid = session.shellPid;
    if (!Number.isSafeInteger(shellPid) || shellPid <= 0) return null;
    const now = Date.now();
    if (throttled && session.captureTracker.lastSearchAt !== undefined) {
      const elapsed = now - session.captureTracker.lastSearchAt;
      if (elapsed >= 0 && elapsed < codexSearchIntervalMs) return null;
    }
    session.captureTracker.lastSearchAt = now;
    const current = listCodexConversations(session.projectRoot, session.startedAt - 15000);
    const claimed = claimedConversationIds({ excludeSessionId: session.id, excludePaneId: session.paneId });
    const candidates = current.filter((record) =>
      !session.captureTracker.preExisting.has(record.id)
      && !claimed.has(record.id)
      && conversationFitsLaunchWindow(session, record.timestamp),
    );
    // The owner check starts PowerShell, so a failed one is not retried on every refresh.
    const key = candidates.map((record) => record.id).join();
    if (!key || ((!last || checked) && session.ownerMiss?.key === key && Date.now() - session.ownerMiss.at < 5000)) return null;
    const { agent, captureTracker } = session;
    // The first PowerShell start after a reboot can take many seconds, and closing gets no second chance.
    return scanSession(session, async (scan) => {
      const owned = await Promise.all(candidates.map((record) => checkSessionProcess({ shellPid, conversationId: record.id, scan })));
      if (scan.failed || scan.signal.aborted || !session.active || session.agent !== agent || session.captureTracker !== captureTracker) return null;
      const fresh = candidates.filter((_, i) => owned[i] === true);
      if (fresh.length > 1) return null;
      if (!fresh.length) {
        session.ownerMiss = { key, at: Date.now() };
        return null;
      }
      if (!closing && !session.stopping && [...sessions.values()].some((other) => other !== session && other.active && !other.conversation && other.captureTracker
        && other.agent === agent && sameWorkspaceFolder(other.projectRoot, session.projectRoot))) return null;
      if (!tryClaimConversation(fresh[0].id)) return null;
      session.conversation = { agentId: agent, id: fresh[0].id, approvalMode: session.approvalMode ?? 'ask' };
      session.captureTracker = null;
      persistConversationsToSavedLayout([session]);
      return session.conversation;
    }, last ? 20_000 : undefined);
  }


  const alertSoundStore = createAlertSoundStore(stateDirectory);
  const registeredRanges = new Map();
  const layoutRevisions = new Map();
  const pendingTerminals = new Set();
  let shutdown;
  let backupNotice = '';
  function checkSavedSchema(parsed) {
    if (parsed && typeof parsed === 'object' && typeof parsed.schemaVersion === 'number' && parsed.schemaVersion > LAYOUT_SCHEMA_VERSION) {
      throw fault(500, `Unsupported layout schema version ${parsed.schemaVersion} (max supported: ${LAYOUT_SCHEMA_VERSION}).`);
    }
    return parsed;
  }
  function readBackup(path) {
    try { return checkSavedSchema(JSON.parse(readFileSync(path + '.bak', 'utf8'))); }
    catch (error) {
      if (error?.statusCode) throw error;
      return undefined;
    }
  }
  function recoverFromBackup(path, fallback) {
    const bak = readBackup(path);
    if (bak === undefined) return fallback;
    try {
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, JSON.stringify(bak), 'utf8');
    } catch {}
    backupNotice = `Restored ${basename(path)} from backup.`;
    return bak;
  }
  function takeNotice(result) {
    if (!backupNotice) return result;
    const notice = backupNotice;
    backupNotice = '';
    if (result && typeof result === 'object') return { ...result, notice };
    return result;
  }
  function readSaved(path, fallback) {
    try {
      return checkSavedSchema(JSON.parse(readFileSync(path, 'utf8')));
    }
    catch (error) {
      if (error?.statusCode) throw error;
      if (error.code === 'ENOENT') return recoverFromBackup(path, fallback);
      if (error instanceof SyntaxError) {
        try { renameSync(path, `${path}.corrupt-${Date.now()}`); } catch {}
        return recoverFromBackup(path, fallback);
      }
      throw error;
    }
  }
  function shapeLoadedState(state) {
    if (!state) return null;
    if (!Array.isArray(state.ranges)) return undefined;
    try {
      return {
        ...state,
        ranges: state.ranges.map((range) => ({
          ...range,
          layout: dedupeLayoutConversations(paneShape(range.layout)),
        })),
      };
    } catch {
      return undefined;
    }
  }

  function save(path, value) {
    mkdirSync(dirname(path), { recursive: true });
    const payload = value && typeof value === 'object' && !Array.isArray(value) && value.schemaVersion === undefined
      ? { schemaVersion: LAYOUT_SCHEMA_VERSION, ...value }
      : value;
    if (existsSync(path)) {
      try { copyFileSync(path, path + '.bak'); } catch {}
    }
    // Unique per writer: several instances can share this folder, and a shared temp name would let
    // two simultaneous saves interleave into one corrupt file.
    const temp = `${path}.${process.pid}.${randomUUID().slice(0, 8)}.tmp`;
    const fd = openSync(temp, 'w');
    try {
      writeFileSync(fd, JSON.stringify(payload), 'utf8');
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
    try { renameSync(temp, path); } catch (error) { try { unlinkSync(temp); } catch {} throw error; }
  }

  // ---- project team (roles, preamble, live apply) ----
  function teamSnapshot(root, paneAssignments = {}) {
    const registry = loadTrustedRegistry({ stateDir: stateDirectory });
    let profile; let error = null;
    try { profile = loadProjectProfile(root, { registry }); } catch (e) { error = e.message; profile = loadProjectProfile(join(root, '.jackalope-no-profile')); }
    let allocation = null;
    try { allocation = loadAllocation(); } catch {}
    let unavailable = {};
    try { unavailable = getUnavailable() ?? {}; } catch {}
    const roles = resolveTeam({ profile, allocation, registry, paneAssignments, unavailable });
    return { registry, profile, roles, error, unavailable };
  }

  // Only agents on this machine and not out of usage may be put on a team for someone.
  function readyAgentIds(registry, unavailable) {
    const present = agentInstalled ?? ((id) => Boolean(resolveAgentCommand(id, registry).command));
    return registry.agents.filter((a) => a.source !== 'project' && !unavailable[a.id] && present(a.id)).map((a) => a.id);
  }

  function deliverRoleText(session, text, onSent, opts = {}) {
    const delayMs = opts.delayMs ?? roleDelivery?.delayMs ?? 1500;
    const maxWaitMs = opts.maxWaitMs ?? roleDelivery?.maxWaitMs ?? 12000;
    const pollMs = opts.pollMs ?? roleDelivery?.pollMs ?? 500;
    const started = Date.now();
    const tick = () => {
      if (closing || !session.active || session.dot) return;
      if ((session.projectRoot && !isOrchestrationEnabled(session.projectRoot)) || terminalState(session) === 'blocked') {
        session.profileVersion = null;
        return;
      }
      const quiet = session.log.lastOutputAt && Date.now() - session.log.lastOutputAt >= delayMs;
      if (quiet || Date.now() - started > maxWaitMs) { session.lastInputAt = Date.now(); session.input(`${text}\r`); onSent?.(); return; }
      setTimeout(tick, pollMs).unref?.();
    };
    setTimeout(tick, pollMs).unref?.();
  }

  /** Charters and roster on disk for this project, so an agent finds them before its first prompt. */
  function prepareTeamFiles(root) {
    try { const snap = teamSnapshot(root); return prepareProjectTeam(root, snap, { libraryDir: join(stateDirectory, 'roles') }); } catch { return { prepared: false, files: [], roster: null }; }
  }

  /** The jobs this pane does: all its agent's roles, or its share when one agent splits them over panes. */
  function sessionRoles(session, roles) {
    const held = rolesForAgent(roles, session.agent);
    return session.job?.role ? held.filter((role) => JOB_ROLES[session.job.role].includes(role)) : held;
  }

  function sendRoleToSession(session, { update = false, wait = true } = {}) {
    if (!session.agent || !session.projectRoot) return false;
    const snap = teamSnapshot(session.projectRoot);
    if (!snap.profile.found || !snap.profile.team || snap.profile.team.enabled === false) return false;
    const roles = sessionRoles(session, snap.roles);
    session.profileVersion = profileVersion(session.projectRoot);
    if (!roles.length) {
      // This pane's job went to another agent, and it was told otherwise earlier.
      if (update && session.job?.role) { session.lastInputAt = Date.now(); session.input(`${buildStandbyPreamble({ project: basename(session.projectRoot), profile: snap.profile, agentId: session.agent })}\r`); return true; }
      return false;
    }
    prepareTeamFiles(session.projectRoot);
    const text = buildRolePreamble({ roles, project: basename(session.projectRoot), profile: snap.profile, update, agentId: session.agent })
      + (session.job?.role === 'lead' ? ' Every job has its own terminal, named <project>-<agent>-<job> (builder, reviewer, explorer), each on a model chosen for it. Find them with `hc ls` and hand work to them there instead of doing it yourself.' : '');
    const logSent = () => {
      try {
        appendActivity(session.projectRoot, { agentId: session.agent, paneName: session.terminalName ?? '', eventType: 'role.injected', detail: `${update ? 'Sent updated' : 'Sent'} role preamble (${roles.map((r) => ROLE_LABELS[r]).join(', ')})` });
      } catch {}
    };
    if (wait) deliverRoleText(session, text, logSent); else { session.lastInputAt = Date.now(); session.input(`${text}\r`); logSent(); }
    return true;
  }

  function syncOpenPanes(root) {
    const version = profileVersion(root);
    let sent = 0;
    for (const session of sessions.values()) {
      if (!session.active || session.projectRoot !== root || !session.agent || session.dot) continue;
      if (session.profileVersion === version) continue;
      if (isOrchestrationEnabled(root) && terminalState(session) === 'blocked') continue;
      if (sendRoleToSession(session, { update: true, wait: false })) sent += 1;
      else session.profileVersion = version;
    }
    return sent;
  }

  function rangeRoot(rangeId) {
    if (rangeId === undefined) return workspace;
    const range = registeredRanges.get(rangeId);
    if (!range) throw fault(404, 'Unknown Range.');
    return range.root;
  }

  function changeRoot(rangeId, jobId) {
    const projectRoot = rangeRoot(rangeId);
    if (!jobId) return projectRoot;
    const job = getJobs().find((entry) => entry.id === jobId && entry.worktree?.path);
    const worktree = job && resolve(job.worktree.path);
    const directory = join(stateDirectory, 'worktrees');
    if (projectRoot !== workspace || !worktree || worktree === directory || !within(directory, worktree)) {
      throw fault(403, 'Worktree is unavailable.');
    }
    return scoped(directory, relative(directory, worktree)).path;
  }

  function paneShape(pane, depth = 0) {
    return validatePaneLayout(pane, { matchesResume: (cmd) => agentRegistry.matchesResume(cmd), depth });
  }

  async function stopTerminals() {
    // The host waits 30s. Reserve 1.5s for the owned-PID fallback and
    // leave 2s for the desktop flush, request and response.
    let timer;
    const deadline = new Promise(done => { timer = setTimeout(done, 26_500).unref(); });
    const withinDeadline = work => Promise.race([work, deadline]);
    // In-flight launches cannot send a new agent command once closing starts.
    // Match all live panes while waiting for those launches, leaving agents 5s to exit.
    const matched = Promise.allSettled([...sessions.values()].map(session => resolveSessionConversation(session)));
    const matchLimit = new Promise(done => { setTimeout(done, 21_000).unref(); });
    await withinDeadline(Promise.allSettled([...pendingTerminals, Promise.race([matched, matchLimit])]));
    const terminals = [...sessions.values()];
    const agents = terminals.filter((session) => session.active && session.agent);
    if (agents.length) {
      for (const session of agents) {
        try { session.input(agentExit[session.agent] + '\r'); } catch {}
      }
      await withinDeadline(wait(3000));
      for (const session of agents) {
        if (!session.active) continue;
        for (let attempt = 0; attempt < 2; attempt++) {
          try { session.input('\x03'); } catch {}
        }
      }
      await withinDeadline(wait(2000));
    }
    await withinDeadline(Promise.allSettled(terminals.map(({ id }) => actions['tool.terminalStop']({ id }))));
    clearTimeout(timer);
    await Promise.allSettled(terminals.map(async ({ identity }) => killOwnedPid(await identity)));
  }


  function item(collection, id, label) {
    if (!collection.has(id)) throw fault(404, `${label} is not open in this workspace.`);
    return collection.get(id);
  }

  async function writeWorkspaceFile(root, requested, bytes, replace = false) {
    const file = scoped(root, requested, { create: true });
    if (file.stat && (!replace || !file.stat.isFile())) throw fault(409, 'That workspace path is already in use.');
    if (!replace) {
      try {
        await writeFile(file.path, bytes, { flag: 'wx' });
      } catch (error) {
        if (error.code === 'EEXIST') throw fault(409, 'That workspace path is already in use.');
        throw error;
      }
    } else {
      const temp = join(dirname(file.path), `.jackalope-${randomUUID()}.tmp`);
      try {
        await writeFile(temp, bytes, { flag: 'wx' });
        await rename(temp, file.path);
      } finally {
        await rm(temp, { force: true });
      }
    }
    return { path: file.display };
  }

  function resolveTerminalFilePath(baseRoot, path, { allowOutside = false } = {}) {
    if (typeof path !== 'string' || !path.trim() || path.length > 2048 || /[\x00-\x1f\x7f]/.test(path)) {
      throw fault(400, 'Choose a valid file path.');
    }
    let candidate = path.trim();
    if (/^[\\/]{2}/.test(candidate)) throw fault(403, 'Path is outside this Range.');
    if (/^file:\/\/\//i.test(candidate)) {
      try {
        const decoded = decodeURIComponent(candidate.replace(/^file:\/\//i, ''));
        candidate = windows && /^\/[A-Za-z]:/.test(decoded) ? decoded.slice(1) : decoded;
      } catch { throw fault(400, 'Invalid file URL.'); }
    }
    if (/^[\\/]{2}/.test(candidate)) throw fault(403, 'Path is outside this Range.');
    candidate = candidate.replace(/#L\d+(?:-L?\d+)?$/i, '').replace(/:\d+(?::\d+)?(?:-\d+(?::\d+)?)?$/, '');
    let resolvedPath;
    if (isAbsolute(candidate) || /^[A-Za-z]:/.test(candidate)) {
      if (/^\\\\[?.]\\/.test(candidate) || (windows && /^[A-Za-z]:(?![\\/])/.test(candidate))) {
        throw fault(403, 'Path is outside this Range.');
      }
      const abs = resolve(candidate);
      let rel;
      if (within(baseRoot, abs)) {
        rel = relative(baseRoot, abs);
      } else if (windows && abs.toLowerCase().startsWith(baseRoot.toLowerCase() + '\\')) {
        rel = abs.slice(baseRoot.length + 1);
      } else if (windows && abs.toLowerCase() === baseRoot.toLowerCase()) {
        rel = '';
      } else if (allowOutside === true) {
        const parts = abs.replace(/^[A-Za-z]:[\\/]/, '').split(/[\\/]/).filter(Boolean);
        if (!parts.length || parts.some((p) => /[<>:"|?*\x00-\x1f]|[. ]$/.test(p) || /^(?:con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³])(?:\.|$)/i.test(p))) {
          throw fault(403, 'This path is protected.');
        }
        let st;
        try { st = lstatSync(abs); } catch { throw fault(404, 'Path does not exist.'); }
        if (st.isSymbolicLink()) throw fault(403, 'Linked paths are protected.');
        return { fullPath: abs, display: abs, isDir: st.isDirectory(), outside: true };
      } else {
        throw fault(403, 'Path is outside this Range.');
      }
      resolvedPath = rel.replaceAll('\\', '/');
    } else {
      resolvedPath = candidate.replace(/^(?:\.[\\/])+/, '').replaceAll('\\', '/');
    }
    try {
      const file = scoped(baseRoot, resolvedPath);
      return { fullPath: file.path, display: file.display, isDir: file.stat.isDirectory(), outside: false };
    } catch (err) {
      if (err.statusCode !== 404 || !resolvedPath) throw err;
      const wanted = resolvedPath.replace(/^\/+|\/+$/g, '').toLowerCase();
      let matched = null;
      if (wanted) {
        const queue = [{ relDir: '', depth: 0 }];
        let visited = 0;
        while (queue.length && !matched && visited < 10000) {
          const { relDir, depth } = queue.shift();
          const dir = relDir ? join(baseRoot, relDir) : baseRoot;
          const batch = [];
          let handle;
          try {
            handle = opendirSync(dir);
            let dirent;
            while ((dirent = handle.readSync()) !== null) {
              if (++visited > 10000) break;
              if (!fileSegment(dirent.name) || dirent.name === 'node_modules') continue;
              if (!dirent.isDirectory() && !dirent.isFile()) continue;
              batch.push({ name: dirent.name, isDir: dirent.isDirectory() });
            }
          } catch { continue; }
          finally { try { handle?.closeSync(); } catch {} }
          batch.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
          for (const entry of batch) {
            const entryRel = relDir ? `${relDir}/${entry.name}` : entry.name;
            const lower = entryRel.toLowerCase();
            if (lower === wanted || lower.endsWith('/' + wanted)) {
              matched = entryRel;
              break;
            }
            if (entry.isDir && depth < 12) queue.push({ relDir: entryRel, depth: depth + 1 });
          }
        }
      }
      if (!matched) throw fault(404, `File "${resolvedPath}" was not found in this Range.`);
      const file = scoped(baseRoot, matched);
      return { fullPath: file.path, display: file.display, isDir: file.stat.isDirectory(), outside: false };
    }
  }

  let updateCheckedAt = 0;
  let coreUpdate;
  const actions = {
    'state.load': () => {
      let state = readSaved(layoutFile, null);
      let shaped = shapeLoadedState(state);
      if (state && shaped === undefined) {
        try { renameSync(layoutFile, `${layoutFile}.corrupt-${Date.now()}`); } catch {}
        state = recoverFromBackup(layoutFile, null);
        shaped = shapeLoadedState(state);
        if (shaped === undefined) shaped = null;
      }
      if (shaped) {
        for (const { id, name, root } of shaped.ranges ?? []) {
          if (!registeredRanges.has(id)) registeredRanges.set(id, { id, name, root });
        }
        return takeNotice(shaped);
      }
      if (pendingFirstLaunchLayout) {
        const starterLayout = paneShape(pendingFirstLaunchLayout);
        pendingFirstLaunchLayout = null;
        return takeNotice({ firstLaunchLayout: starterLayout });
      }
      return takeNotice(null);
    },
    'state.save': ({ state, writer, revision }) => {
      if (validId(writer) && Number.isSafeInteger(revision) && revision <= (layoutRevisions.get(writer) ?? 0)) return { saved: true };
      if (!Array.isArray(state?.ranges) || !state.ranges.some((range) => range?.id === state.activeRange)) {
        throw fault(400, 'Layout needs an active Range.');
      }
      const activeByPane = new Map(
        [...sessions.values()]
          .filter((s) => s.active && s.paneId && s.conversation?.id)
          .map((s) => [`${s.rangeId}:${s.paneId}`, s]),
      );
      const ranges = state.ranges.map(({ id, layout }) => {
        const range = registeredRanges.get(id);
        if (!range) throw fault(404, 'Unknown Range.');
        const shaped = paneShape(layout);
        visitLayoutPanes(shaped, (pane) => {
          const live = activeByPane.get(`${id}:${pane.id}`);
          if (pane.kind === 'terminal' && !pane.conversation && live) {
            pane.conversation = { ...live.conversation };
            if (live.agent && !pane.startedAgent) pane.startedAgent = live.agent;
          }
        });
        return { ...range, layout: dedupeLayoutConversations(shaped) };
      });
      save(layoutFile, { activeRange: state.activeRange, ranges });
      if (validId(writer) && Number.isSafeInteger(revision)) layoutRevisions.set(writer, revision);
      return { saved: true };
    },
    'app.shutdown': async () => {
      closing = true;
      shutdown ??= stopTerminals();
      await shutdown;
      await Promise.allSettled([...previews.values()].map((preview) => preview.stop()));
      return { stopped: true };
    },
    'tool.herdrVersion': async () => {
      try {
        const { stdout } = await execute(herdrExecutable(), ['--version'], { timeout: 3000, windowsHide: true });
        const version = stdout.match(/\d+\.\d+\.\d+/)?.[0] || null;
        return { version };
      } catch {
        return { version: null };
      }
    },
    'tool.coreUpdate': () => {
      if (Date.now() - updateCheckedAt >= 60 * 60 * 1000) {
        updateCheckedAt = Date.now();
        coreUpdate = (async () => {
          const { stdout } = await execute(herdrExecutable(), ['--version'], { timeout: 5000, windowsHide: true });
          const installed = stdout.match(/\d+\.\d+\.\d+/)?.[0];
          if (!installed) return {};
          const response = await fetch('https://api.github.com/repos/herdrdev/herdr-core/releases/latest', {
            signal: AbortSignal.timeout(5000),
          });
          if (!response.ok) return {};
          const version = (await response.json()).tag_name?.match(/^v?(\d+\.\d+\.\d+)$/)?.[1];
          if (!version) return {};
          const current = installed.split('.').map(Number);
          for (const [index, part] of version.split('.').map(Number).entries()) {
            if (part !== current[index]) return part > current[index] ? { version } : {};
          }
          return {};
        })().catch(() => ({}));
      }
      return coreUpdate;
    },
    'tool.rangeSave': ({ id, name, root }) => {
      if (!validId(id) || (name !== undefined && (typeof name !== 'string' || !name.trim()))) throw fault(400, 'Provide a Range name.');
      const previous = registeredRanges.get(id);
      let folder = previous?.root ?? workspace;
      if (root !== undefined && root !== previous?.root) {
        if (typeof root !== 'string' || !isAbsolute(root)) throw fault(400, 'Choose an absolute folder path.');
        try {
          folder = realpathSync(root);
          if (!statSync(folder).isDirectory()) throw new Error();
        } catch { throw fault(400, 'Range folder does not exist or is not a directory.'); }
      }
      const range = { id, name: name || previous?.name || basename(folder) || folder, root: folder };
      registeredRanges.set(id, range);
      return range;
    },
    'tool.projectCreate': ({ id, name, parent }) => {
      const rangeId = id ?? randomUUID();
      if (!validId(rangeId)) throw fault(400, 'Invalid Range id.');
      const check = validateProjectName(name);
      if (!check.ok) throw fault(400, check.error);
      if (typeof parent !== 'string' || !parent.trim() || !isAbsolute(parent.trim())) {
        throw fault(400, 'Choose an absolute parent folder path.');
      }
      let parentReal;
      try {
        parentReal = realpathSync(parent.trim());
        if (!statSync(parentReal).isDirectory()) throw new Error();
      } catch {
        throw fault(400, 'Parent folder does not exist or is not a directory.');
      }
      const target = join(parentReal, check.name);
      if (dirname(target) !== parentReal) throw fault(400, 'Invalid project name.');
      let existing = null;
      try { existing = lstatSync(target); } catch {}
      if (existing) {
        if (!existing.isDirectory()) throw fault(409, 'A file with that name already exists in the chosen folder.');
        if (readdirSync(target).length > 0) throw fault(409, 'Folder already exists and is not empty.');
      } else {
        try {
          mkdirSync(target);
        } catch (error) {
          throw fault(409, `Could not create project folder: ${error.message}`);
        }
      }
      const folder = realpathSync(target);
      const range = { id: rangeId, name: check.name, root: folder };
      registeredRanges.set(rangeId, range);
      let gitInitialized = true;
      let gitError;
      try {
        initVersionHistory(folder);
      } catch (error) {
        if (error?.code === 'git-missing') {
          gitInitialized = false;
          gitError = error.message;
        } else {
          throw error;
        }
      }
      return { ...range, gitInitialized, ...(gitError ? { gitError } : {}) };
    },
    /** Where a first project should go when the app opened on its own program folder. */
    'tool.setupFolder': ({ rangeId }) => {
      const root = rangeRoot(rangeId);
      const real = (path) => { try { return realpathSync(path); } catch { return path; } };
      if (!appRoot || real(root) !== real(appRoot) || existsSync(join(root, '.git'))) return { root, suggested: null };
      const parent = [join(effectiveHome, 'Documents'), join(effectiveHome, 'OneDrive', 'Documents')].find((path) => existsSync(path)) ?? effectiveHome;
      const name = 'my-first-project';
      return { root, suggested: { parent, name, path: join(parent, name), exists: existsSync(join(parent, name)) } };
    },
    'tool.projectRecommend': ({ rangeId }) => recommendNextStep(rangeRoot(rangeId)),
    'tool.rangeRemove': ({ id }) => {
      rangeRoot(id);
      registeredRanges.delete(id);
      return { removed: true };
    },
    'tool.terminalAgent': ({ id, agent, dot }) => {
      if (agent !== null && !Object.hasOwn(agentExit, agent)) throw fault(400, 'Unknown agent.');
      const session = item(sessions, id, 'Terminal');
      if (session.active && session.agent && agent !== null && session.agent !== agent) {
        throw fault(409, `Terminal session is already locked to agent "${session.agent}". Clear it first before switching.`);
      }
      // A different or relaunched agent has a new conversation, so forget any cached match.
      session.scan?.controller.abort();
      session.recordMatch = undefined;
      session.agent = agent ?? undefined;
      if (agent !== 'codex' || typeof dot === 'boolean') session.dot = agent === 'codex' && dot === true;
      return { detected: true };
    },
    'tool.terminalAgents': ({ rangeId }) => {
      const root = rangeRoot(rangeId);
      const running = [...sessions.values()].filter((session) => session.active && session.rangeId === rangeId)
        .map((session) => session.agent === 'agy' ? 'antigravity' : session.agent).filter(Boolean);
      return { detected: detectedSkillAgents(root, running) };
    },

    ...createFileActions({ rangeRoot, workspace, getJobs, stateDirectory, firstSeen, changeRoot, writeWorkspaceFile, resolveTerminalFilePath, validateExternalUrl }),
    'tool.agentManifests': () => {
      const reg = loadTrustedRegistry({ stateDir: stateDirectory });
      return {
        agents: reg.listPublic().map((a) => ({
          ...a,
          autoApproveAvailable: isAutoApproveAvailable(a),
        })),
      };
    },
    'tool.openTerminals': ({ rangeId }) => {
      const root = rangeRoot(rangeId);
      return {
        root,
        terminals: [...sessions.values()]
          .filter((s) => s.active && (rangeId === undefined || s.rangeId === rangeId))
          .map((s) => ({
            id: s.id,
            agent: s.agent ?? null,
            terminalName: s.terminalName ?? null,
            approvalMode: s.approvalMode ?? 'ask',
            active: s.active,
          })),
      };
    },
    'tool.projectSettingsGet': ({ rangeId }) => {
      const root = rangeRoot(rangeId);
      return { root, ...getProjectSettings(root) };
    },
    'tool.projectSettingsSave': ({ rangeId, dontAskOpenTerminals, recentAgents }) => {
      const root = rangeRoot(rangeId);
      const patch = {};
      if (typeof dontAskOpenTerminals === 'boolean') patch.dontAskOpenTerminals = dontAskOpenTerminals;
      if (Array.isArray(recentAgents)) patch.recentAgents = agentIdList(recentAgents);
      return { root, ...saveProjectSettings(root, patch) };
    },
    'tool.projectApprovalSet': ({ rangeId, agentId, mode, confirmed = false }) => {
      const root = rangeRoot(rangeId);
      const id = typeof agentId === 'string' ? agentId.trim().toLowerCase() : '';
      const reg = loadTrustedRegistry({ stateDir: stateDirectory });
      const manifest = reg.byId.get(id);
      if (!manifest || manifest.source === 'project') throw fault(400, 'Unknown or untrusted agent.');
      if (mode !== 'ask' && mode !== 'auto') throw fault(400, 'Approval mode must be "ask" or "auto".');
      if (mode === 'auto') {
        if (!isAutoApproveAvailable(manifest)) {
          throw fault(400, manifest.autoApprove?.reason || `Auto-approve is not available for ${manifest.label}.`);
        }
        if (confirmed !== true) {
          throw fault(400, 'Explicit confirmation is required to enable auto-approve in this project.');
        }
      }
      const saved = saveProjectSettings(root, { approvalModes: { [id]: mode } });
      try {
        appendActivity(root, {
          agentId: id,
          paneName: '',
          eventType: 'approval.changed',
          detail: mode === 'auto' ? 'Auto-approve in this project enabled (applies on next terminal start)' : 'Switched to Ask me (applies on next terminal start)',
        });
      } catch {}
      return { root, agentId: id, mode, ...saved };
    },
    'tool.projectSetupStatus': async ({ rangeId }) => {
      const root = rangeRoot(rangeId);
      return inspectProjectSetup(root);
    },
    'tool.projectSetupRun': async ({ rangeId, consent, createInitialCommit = false, createStarterProfile = false, readyAgents = [] }) => {
      const root = rangeRoot(rangeId);
      const outcome = await runProjectSetup(root, {
        consent: consent === true,
        createInitialCommit: createInitialCommit === true,
        createStarterProfile: createStarterProfile === true,
        readyAgents: Array.isArray(readyAgents) ? readyAgents : [],
      });
      // A starter team may have just been written: put the charters in place and brief any agent already open.
      try { prepareTeamFiles(root); syncOpenPanes(root); } catch {}
      return outcome;
    },
    'tool.workflowUpgradeStatus': async ({ rangeId }) => {
      return inspectWorkflowUpgrade(rangeRoot(rangeId));
    },
    'tool.workflowUpgradeApply': async ({ rangeId, choice }) => {
      const root = rangeRoot(rangeId);
      const registry = loadTrustedRegistry({ stateDir: stateDirectory });
      let unavailable = {};
      try { unavailable = getUnavailable() ?? {}; } catch {}
      const readyAgents = readyAgentIds(registry, unavailable);
      const res = await applyWorkflowUpgrade(root, { choice, libraryDir: join(stateDirectory, 'roles'), registry, readyAgents });
      if (res.applied) { prepareTeamFiles(root); syncOpenPanes(root); }
      return res;
    },
    'tool.skillsStatus': () => {
      const agents = skillStatus({ homeDir, ...skillTools });
      const dismissed = isSkillOfferDismissed(stateDirectory);
      const needsOffer = agents.some((a) => a.installed && a.missing.length > 0);
      const hasMattPocock = agents.some((a) => a.installed && Boolean(a.packs?.mattpocock));
      return {
        agents,
        offer: !dismissed && needsOffer,
        offerVersion: SKILL_OFFER_VERSION,
        whatsNew: hasMattPocock,
      };
    },
    'tool.skillsDismiss': () => {
      mkdirSync(stateDirectory, { recursive: true });
      writeFileSync(
        join(stateDirectory, 'skills-offer.json'),
        `${JSON.stringify({ version: SKILL_OFFER_VERSION, dismissedAt: new Date().toISOString() })}\n`,
        'utf8',
      );
      return { offer: false };
    },
    'tool.skillsInstall': async ({ confirmed, packs }) => {
      if (confirmed !== true) throw fault(400, 'Explicit user confirmation is required.');
      if (packs !== undefined && !(Array.isArray(packs) && packs.every((p) => SKILL_PACKS.includes(p)))) throw fault(400, 'Unknown skill pack.');
      return { results: await installSkills({ homeDir, ...skillTools, ...(packs ? { packs } : {}) }) };
    },
    ...createTeamActions({ rangeRoot, teamSnapshot, sessions, homeDir, STAGE_SKILLS, getJobs, readyAgentIds, stateDirectory, prepareTeamFiles, syncOpenPanes, sendRoleToSession, sessionRoles, getModels }),
    ...createTerminalActions({ homeDir: effectiveHome, validateTerminalSize, agentRegistry, rangeRoot, stateDirectory, getProjectSettings, sessions, listCapturedConversationIds, buildAgentLaunchLine, appRoot, cliNodePath, cliShimBaseDir, startTerminal, persistConversationsToSavedLayout, isClosing: () => closing, prepareTeamFiles, sendRoleToSession, pendingTerminals, item, resolveSessionConversation, redactExportedScrollback, keyBytes }),
    ...createPreviewActions({ readSaved, savedLayoutsFile, paneShape, takeNotice, save, alertSoundStore, previews, rangeRoot, isClosing: () => closing, item, stateDirectory, workspace }),
  };

  return {
    rangeRoot,
    terminalHandoff({ sessionId, rangeId, providerId, skipVersionHistory }) {
      const session = item(sessions, sessionId, 'Terminal');
      const provider = session.agent === 'agy' ? 'gemini' : session.agent === 'gemini' ? 'gemini-cli' : session.agent;
      if (!session.active || session.rangeId !== rangeId || provider !== providerId) throw fault(409, 'Terminal session does not match the requested Range and provider.');
      const root = rangeRoot(rangeId);
      const range = registeredRanges.get(rangeId);
      let diff;
      try {
        if (!getGitCapability().available) {
          diff = 'Git is not installed — file changes are not tracked.';
        } else if (hasOwnRepository(root, { requireGit: true })) {
          const result = git(root, ['diff', '--no-ext-diff']);
          diff = result.status === 0 ? result.stdout.slice(0, 200 * 1024) : 'Could not read the Range git diff.';
        } else {
          if (!skipVersionHistory) return { needsVersionHistory: true };
          diff = 'No git repository in this Range — file changes are not tracked.';
        }
      } catch (error) {
        diff = error.message;
      }
      return { range, output: Buffer.from(session.log.tail(20 * 1024)).subarray(-20 * 1024).toString('utf8'), diff };
    },
    async handle(action, input = {}) {
      if (closing && action !== 'app.shutdown' && action !== 'state.save') throw fault(503, 'Workspace is closing.');
      if (!Object.hasOwn(actions, action)) throw fault(404, 'Unknown workbench action.');
      return actions[action](input);
    },
    // keepTerminals: leave terminals running in the herdr daemon.
    async close({ keepTerminals = false } = {}) {
      closing = true;
      await Promise.allSettled([
        ...(keepTerminals ? [] : [shutdown ??= stopTerminals()]),
        ...[...previews.values()].map((preview) => preview.stop()),
      ]);
      for (const session of sessions.values()) session.scan?.controller.abort();
      sessions.clear();
      previews.clear();
    },
  };
}
