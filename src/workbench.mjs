import { execFile, execFileSync, spawn } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { closeSync, copyFileSync, existsSync, fsyncSync, lstatSync, mkdirSync, opendirSync, openSync, readSync, readdirSync, readFileSync, realpathSync, renameSync, statSync, unlinkSync, writeFileSync, watch } from 'node:fs';
import { mkdir, mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { homedir } from 'node:os';
import { basename, dirname, extname, isAbsolute, join, relative, resolve } from 'node:path';
import { StringDecoder } from 'node:string_decoder';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { CoreStream, kind } from './core-stream.mjs';
import { ensureCliShim, powershellTerminalBootstrap, prependPathEnv } from './cli-shim.mjs';
import { browserSession } from './test-browser.mjs';
import { GIT_MISSING_MESSAGE, getGitCapability, git, hasOwnRepository, initVersionHistory, isPrivateSegment, requireGitAvailable } from './git-workspace.mjs';
import { isAutoApproveAvailable, isValidConversationId, loadTrustedRegistry } from './agent-registry.mjs';
import { listShippedStarterLayouts, loadShippedStarterLayout, seedStarterLayouts } from './starter-templates.mjs';
import { ACTIVITY_RECORD_NOTE, appendActivity, readActivity, scanAgentCommits } from './activity-record.mjs';
import { applyWorkflowUpgrade, inspectProjectSetup, inspectWorkflowUpgrade, runProjectSetup } from './project-setup.mjs';
import { recommendNextStep, validateProjectName } from './project-recommend.mjs';
import { appSigner } from './app-seal.mjs';
import { approveGateConfirmed, listGateTasks, settleGate, vouchGate, approveRules, receiptView, confirmMoved } from './gate.mjs';
import { detectMattPocockSkillVersions } from './skill-status.mjs';
import { SKILL_ALIASES, SKILL_OFFER_VERSION, SKILL_PACKS, installSkills, isSkillOfferDismissed, skillStatus } from './skill-install.mjs';
import { resolveAgentCommand } from './providers.mjs';
import { TEAM_ROLES, loadProjectProfile } from './project-profile.mjs';
import { roleModelPolicy } from './role-policy.mjs';
import { RESOLUTION_ORDER, ROLE_LABELS, WORKFLOWS, ROLE_FILES, backupRolesForAgent, buildRolePreamble, buildStandbyPreamble, prepareProjectTeam, writeRoster, doctorProfile, ensureRoleFiles, recommendTeam, matchCounts, profileVersion, resolveTeam, rolesForAgent, saveProjectProfile } from './project-team.mjs';
import { runVerifyCommand } from './verify.mjs';
import { loadAllocation } from './allocation-config.mjs';
import { predictableTerminalName } from './workflow-requirements.mjs';
import { detectedSkillAgents } from './control.mjs';
import { redactSecrets, scanSecrets } from './guards.mjs';
import { createAlertSoundStore } from './alert-sounds.mjs';
import { resolveAgentHandbookPath, userDataDir } from './version.mjs';

process.env.NoDefaultCurrentDirectoryInExePath = '1';

const execute = promisify(execFile);
const windows = process.platform === 'win32';
const paneKinds = new Set(['empty', 'terminal', 'files', 'editor', 'chat', 'changes', 'log-editor', 'preview', 'compare', 'ledger', 'tasks']);
const TERMINAL_NAME = /^[a-z0-9][a-z0-9_-]{0,31}$/;
const validId = (id) => typeof id === 'string' && /^[a-f0-9-]{36}$/i.test(id);

/**
 * Validate and normalize a workbench pane layout tree.
 * Shared by workbench state/starter loading and scripts/export-layout.mjs.
 */
export function validatePaneLayout(pane, { matchesResume = () => false, depth = 0 } = {}) {
  if (pane === null) return null;
  if (!pane || typeof pane !== 'object' || depth > 100) throw fault(400, 'Invalid pane layout.');
  if (pane.children) {
    if (!['right', 'below'].includes(pane.direction) || !Array.isArray(pane.children) ||
        pane.children.length !== 2 || pane.children.some((child) => !child)) throw fault(400, 'Invalid pane split.');
    return {
      direction: pane.direction,
      ratio: Number.isFinite(pane.ratio) ? pane.ratio : undefined,
      children: pane.children.map((child) => validatePaneLayout(child, { matchesResume, depth: depth + 1 })),
    };
  }
  if (pane.tabs !== undefined) {
    if (!validId(pane.id) || !Array.isArray(pane.tabs) || pane.tabs.length < 1 || pane.tabs.length > 101 ||
        pane.tabs.some((tab) => !tab || !['terminal', 'files', 'editor', 'preview'].includes(tab.kind) || tab.children || tab.tabs) ||
        new Set(pane.tabs.map((tab) => tab.id)).size !== pane.tabs.length ||
        !pane.tabs.some((tab) => tab.id === pane.active)) throw fault(400, 'Invalid pane group.');
    const shape = {
      id: pane.id,
      tabs: pane.tabs.map((tab) => validatePaneLayout(tab, { matchesResume, depth: depth + 1 })),
      active: pane.active,
    };
    if (pane.collapsed === true) {
      shape.collapsed = true;
      if (Number.isFinite(pane.previousRatio)) shape.previousRatio = pane.previousRatio;
    }
    return shape;
  }
  if (!validId(pane.id) || !paneKinds.has(pane.kind)) throw fault(400, 'Invalid pane.');
  const shape = { id: pane.id, kind: pane.kind };
  if (validId(pane.linkGroup)) shape.linkGroup = pane.linkGroup;
  if (pane.collapsed === true) {
    shape.collapsed = true;
    if (Number.isFinite(pane.previousRatio)) shape.previousRatio = pane.previousRatio;
  }
  if (pane.kind === 'files' && Array.isArray(pane.openFolders)) shape.openFolders = pane.openFolders.filter((path) => typeof path === 'string' && path.length <= 4096);
  if (pane.kind === 'chat') {
    if (Array.isArray(pane.accounts)) shape.accounts = pane.accounts.filter((id) => typeof id === 'string');
    if (typeof pane.account === 'string') shape.account = pane.account;
    if (Number.isInteger(pane.slotCount) && pane.slotCount >= 0 && pane.slotCount <= 8) shape.slotCount = pane.slotCount;
  }
  if (pane.kind === 'terminal') {
    if (typeof pane.label === 'string' && pane.label.trim() && pane.label.length <= 64) shape.label = pane.label.trim();
    if (typeof pane.resume === 'string' && pane.resume.length <= 4096 && matchesResume(pane.resume)) shape.resume = pane.resume;
    if (typeof pane.startedAgent === 'string' && /^[a-z0-9][a-z0-9-]{0,47}$/.test(pane.startedAgent)) shape.startedAgent = pane.startedAgent;
    if (pane.autoStart === true) shape.autoStart = true;
    if (typeof pane.terminalRef === 'string' && TERMINAL_NAME.test(pane.terminalRef)) shape.terminalRef = pane.terminalRef;
    if (pane.conversation && typeof pane.conversation === 'object' && !Array.isArray(pane.conversation)
        && typeof pane.conversation.agentId === 'string' && /^[a-z0-9][a-z0-9-]{0,47}$/.test(pane.conversation.agentId)
        && isValidConversationId(pane.conversation.id)) {
      shape.conversation = { agentId: pane.conversation.agentId, id: pane.conversation.id };
      if (pane.conversation.approvalMode === 'auto' || pane.conversation.approvalMode === 'ask') {
        shape.conversation.approvalMode = pane.conversation.approvalMode;
      }
    }
  }
  return shape;
}
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const fileLimit = 1024 * 1024;
const outputLimit = 320000;
const LAYOUT_SCHEMA_VERSION = 1;
const previewTypes = new Map([
  ['.html', 'text/html; charset=utf-8'], ['.css', 'text/css; charset=utf-8'],
  ['.js', 'text/javascript; charset=utf-8'], ['.mjs', 'text/javascript; charset=utf-8'],
  ['.json', 'application/json'], ['.txt', 'text/plain; charset=utf-8'],
  ['.png', 'image/png'], ['.jpg', 'image/jpeg'], ['.jpeg', 'image/jpeg'],
  ['.gif', 'image/gif'], ['.webp', 'image/webp'], ['.svg', 'image/svg+xml'],
  ['.ico', 'image/x-icon'], ['.woff', 'font/woff'], ['.woff2', 'font/woff2'],
]);
const previewPolicy = "default-src 'none'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self'; base-uri 'none'; object-src 'none'; form-action 'none'";
const reloadScript = `<script src="/__jackalope_preview_reload.js" crossorigin="anonymous"></script>`;
const keyBytes = new Map([
  ['enter', '\r'], ['tab', '\t'], ['esc', '\x1b'], ['backspace', '\x7f'],
  ['ctrl+c', '\x03'], ['ctrl+d', '\x04'], ['up', '\x1b[A'], ['down', '\x1b[B'],
  ['right', '\x1b[C'], ['left', '\x1b[D'],
]);

function fault(statusCode, message) {
  return Object.assign(new Error(message), { statusCode });
}

const TERMINAL_ESCAPE_SEQ = /(?:\x1b\]|\x9d)[^\x07\x1b\x9c]*(?:\x07|\x1b\\|\x9c|(?=\x1b)|$)|(?:\x1b[PX^_]|[\x90\x98\x9e\x9f])[\s\S]*?(?:\x1b\\|\x9c|$)|(?:\x1b\[|\x9b)[0-?]*[ -/]*[@-~]|\x1b[\s\S]?|[\x00-\x08\x0b\x0c\x0e-\x1a\x1c-\x1f\x7f-\x9f]/g;

export function stripTerminalEscapes(text) {
  if (typeof text !== 'string') return '';
  return text.replace(TERMINAL_ESCAPE_SEQ, '');
}

const RM_HOLDERS_SCRIPT = `
Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;
public static class RmLock {
  [StructLayout(LayoutKind.Sequential)]
  struct RM_UNIQUE_PROCESS { public int dwProcessId; public System.Runtime.InteropServices.ComTypes.FILETIME ProcessStartTime; }
  [StructLayout(LayoutKind.Sequential, CharSet=CharSet.Unicode)]
  struct RM_PROCESS_INFO {
    public RM_UNIQUE_PROCESS Process;
    [MarshalAs(UnmanagedType.ByValTStr, SizeConst=256)] public string strAppName;
    [MarshalAs(UnmanagedType.ByValTStr, SizeConst=64)] public string strServiceShortName;
    public int ApplicationType; public uint AppStatus; public uint TSSessionId;
    [MarshalAs(UnmanagedType.Bool)] public bool bRestartable;
  }
  [DllImport("rstrtmgr.dll", CharSet=CharSet.Unicode)] static extern int RmStartSession(out uint pSessionHandle, int dwSessionFlags, string strSessionKey);
  [DllImport("rstrtmgr.dll")] static extern int RmEndSession(uint pSessionHandle);
  [DllImport("rstrtmgr.dll", CharSet=CharSet.Unicode)] static extern int RmRegisterResources(uint pSessionHandle, uint nFiles, string[] rgsFilenames, uint nApplications, RM_UNIQUE_PROCESS[] rgApplications, uint nServices, string[] rgsServiceNames);
  [DllImport("rstrtmgr.dll")] static extern int RmGetList(uint dwSessionHandle, out uint pnProcInfoNeeded, ref uint pnProcInfo, [In, Out] RM_PROCESS_INFO[] rgAffectedApps, ref uint lpdwRebootReasons);
  public static string Holders(string path) {
    uint handle; string key = Guid.NewGuid().ToString();
    if (RmStartSession(out handle, 0, key) != 0) return "";
    try {
      if (RmRegisterResources(handle, 1, new string[]{ path }, 0, null, 0, null) != 0) return "";
      uint needed = 0, count = 0, reboot = 0;
      int res = RmGetList(handle, out needed, ref count, null, ref reboot);
      if (needed == 0) return "";
      count = needed; var info = new RM_PROCESS_INFO[count];
      res = RmGetList(handle, out needed, ref count, info, ref reboot);
      if (res != 0) return "";
      var pids = new int[count];
      for (int i = 0; i < count; i++) pids[i] = info[i].Process.dwProcessId;
      return string.Join(",", pids);
    } finally { RmEndSession(handle); }
  }
}
"@
[RmLock]::Holders($env:JACKALOPE_LOCK_PATH)
`;

function windowsPowerShell() {
  return join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
}

function listRestartManagerHolders(lockPath) {
  const out = execFileSync(windowsPowerShell(), ['-NoProfile', '-NonInteractive', '-Command', RM_HOLDERS_SCRIPT], {
    encoding: 'utf8', timeout: 15000, windowsHide: true, maxBuffer: 1024 * 1024,
    env: { ...process.env, JACKALOPE_LOCK_PATH: lockPath },
  });
  return String(out).trim().split(',').map((part) => Number(part.trim())).filter((pid) => Number.isSafeInteger(pid) && pid > 0);
}

function listProcessParents() {
  const table = execFileSync(windowsPowerShell(),
    ['-NoProfile', '-NonInteractive', '-Command', 'Get-CimInstance Win32_Process | ForEach-Object { "$($_.ProcessId) $($_.ParentProcessId)" }'],
    { encoding: 'utf8', timeout: 15000, windowsHide: true, maxBuffer: 4 * 1024 * 1024 });
  return new Map(table.split(/\r?\n/).map((line) => line.trim().split(/\s+/).map(Number)).filter((pair) => pair.length === 2));
}

function pidInTree(pid, rootPid, parents) {
  const seen = new Set();
  for (let current = pid; Number.isSafeInteger(current) && current > 0 && !seen.has(current) && seen.size < 64; current = parents.get(current)) {
    if (current === rootPid) return true;
    seen.add(current);
  }
  return false;
}

export function verifyCodexLockOwner({ shellPid, lockPath } = {}) {
  if (!windows || !Number.isSafeInteger(shellPid) || shellPid <= 0) return false;
  if (typeof lockPath !== 'string' || !lockPath || !existsSync(lockPath)) return false;
  try {
    const holders = listRestartManagerHolders(lockPath);
    if (!holders.length) return false;
    const parents = listProcessParents();
    return holders.some((pid) => pidInTree(pid, shellPid, parents));
  } catch {
    return false;
  }
}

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

function validateTerminalSize(cols, rows) {
  if (![cols, rows].every((value) => Number.isInteger(value) && value >= 2 && value <= 300)) {
    throw fault(400, 'Invalid terminal size.');
  }
}

function within(root, location) {
  const path = relative(root, location);
  return !isAbsolute(path) && path !== '..' && !path.startsWith(windows ? '..\\' : '../');
}

function fileSegment(segment) {
  const lower = segment.toLowerCase();
  return !/^(\.|\.\.)$/.test(segment) && !/[<>:"|?*\x00-\x1f]|[. ]$/.test(segment)
    && !/^(?:con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³])(?:\.|$)/i.test(segment)
    && !isPrivateSegment(lower) && !lower.startsWith('.env') && !lower.startsWith('.jackalope-');
}

function scoped(root, requested = '', { create = false } = {}) {
  if (typeof requested !== 'string' || requested.length > 2048 || isAbsolute(requested) || /^[\\/]/.test(requested)) {
    throw fault(400, 'Use a workspace-relative path.');
  }
  const parts = requested.split(/[\\/]/).filter(Boolean);
  let path = root;
  let stat = lstatSync(root);
  for (const [index, part] of parts.entries()) {
    if (!fileSegment(part)) throw fault(403, 'This workspace path is protected.');
    path = join(path, part);
    try {
      stat = lstatSync(path);
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
      if (create && index === parts.length - 1) return { path, display: parts.join('/'), stat: null };
      throw fault(404, 'Workspace path does not exist.');
    }
    if (stat.isSymbolicLink() || !within(root, realpathSync(path)) || (stat.isFile() && stat.nlink > 1)) {
      throw fault(403, 'Linked workspace paths are protected.');
    }
    if (index < parts.length - 1 && !stat.isDirectory()) throw fault(404, 'Workspace folder does not exist.');
  }
  return { path, display: parts.join('/'), stat };
}

function shellIdentity(pid) {
  if (!windows || !Number.isSafeInteger(pid) || pid <= 0) return Promise.resolve(null);
  return execute('pwsh.exe', ['-NoProfile', '-NonInteractive', '-WindowStyle', 'Hidden', '-Command',
    "(Get-Process -Id " + pid + " -ErrorAction Stop).StartTime.ToUniversalTime().Ticks.ToString()"],
    { timeout: 1500, windowsHide: true })
    .then(({ stdout }) => /^\d+$/.test(stdout.trim()) ? { pid, ticks: stdout.trim() } : null)
    .catch(() => null);
}

async function killOwnedPid(identity) {
  if (!identity) return;
  const { pid, ticks } = identity;
  await execute('pwsh.exe', ['-NoProfile', '-NonInteractive', '-WindowStyle', 'Hidden', '-Command',
    "$shellProcess = Get-Process -Id " + pid + " -ErrorAction SilentlyContinue; " +
    "if ($shellProcess -and $shellProcess.StartTime.ToUniversalTime().Ticks -eq " + ticks + ") { Stop-Process -Id " + pid + " -Force -ErrorAction SilentlyContinue }"],
    { timeout: 1500, windowsHide: true });
}

function sessionLog(trackResume = false) {
  let output = '';
  let firstOffset = 0;
  let lastOutputAt = 0;
  let resume;
  let pendingLine = '';
  return {
    append(value) {
      if (!value) return;
      if (trackResume) {
        const lines = (pendingLine + value).split(/[\r\n]/);
        pendingLine = lines.pop().slice(-4096);
        for (const line of lines) {
          const detected = line.replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, '')
            .match(/\b(?:codex resume|claude (?:--resume|-r)) [^\s\x00-\x1f\x7f]+/)?.[0];
          if (detected) resume = detected;
        }
      }
      output += value;
      lastOutputAt = Date.now();
      const trim = Math.max(0, output.length - outputLimit);
      output = output.slice(trim);
      firstOffset += trim;
    },
    get resume() { return resume; },
    tail(limit = 512) {
      return output.slice(-limit);
    },
    get lastOutputAt() {
      return lastOutputAt;
    },
    read(offset = 0) {
      if (!Number.isSafeInteger(offset) || offset < 0) throw fault(400, 'Invalid output cursor.');
      const nextOffset = firstOffset + output.length;
      return { output: output.slice(Math.max(0, Math.min(offset, nextOffset) - firstOffset)), nextOffset, truncated: offset < firstOffset };
    },
  };
}

function terminalState(session) {
  if (!session.active) return 'done';
  if (!session.lastInputAt) return 'idle';
  const clean = session.log.tail(512).replace(/\x1b\[[0-9;?]*[ -/]*[@-~]/g, '').replace(/\r/g, '');
  const trimmed = clean.trimEnd();
  const lastLine = trimmed.split('\n').at(-1)?.trim() ?? '';
  if (/(?:(?:enter|input|password|continue|proceed|confirm|approve|prompt)[^:\n]*:|\[(?:y\/n|yes\/no)\]\s*:?)$/i.test(lastLine)) {
    return 'blocked';
  }
  if (/^(?:PS\s+[^>]*>|[^>\n]*[$#>])$/.test(lastLine)) return 'idle';
  return 'working';
}

function recordOutput(child, log) {
  for (const stream of [child.stdout, child.stderr]) stream?.setEncoding('utf8').on('data', (data) => log.append(data));
  child.on('error', (error) => log.append(`\n${error.message}\n`));
}

function herdrExecutable() {
  if (process.env.LOCALAPPDATA) {
    const installed = join(process.env.LOCALAPPDATA, 'Programs', 'herdr-core', 'hc.exe');
    if (existsSync(installed)) return installed;
  }
  return windows ? 'hc.exe' : 'hc';
}

function callHerdr(argv) {
  const env = { ...process.env };
  delete env.HC_TERMINAL_ID;
  delete env.JACKALOPE_API_TOKEN;
  return execute(herdrExecutable(), argv, { env, timeout: 6000, maxBuffer: 512000, windowsHide: true })
    .then(({ stdout }) => JSON.parse(stdout));
}

function pidAlive(pid) {
  try { process.kill(pid, 0); return true; } catch (error) { return error.code === 'EPERM'; }
}

const sameFolder = (a, b) => typeof a === 'string' && typeof b === 'string' &&
  (windows ? resolve(a).toLowerCase() === resolve(b).toLowerCase() : resolve(a) === resolve(b));

// A terminal left running in the herdr daemon by a Jackalope window that has since died.
// Safe to take over only if it is live, in this folder, was started by Jackalope (owner label),
// and that owner process no longer exists.
export async function findAdoptableTerminal(ref, root, { call = callHerdr, alive = pidAlive, self = process.pid } = {}) {
  if (typeof ref !== 'string' || !TERMINAL_NAME.test(ref)) return null;
  let record;
  try { record = await call(['get', '--json', ref]); } catch { return null; }
  if (!record || record.name !== ref || record.state !== 'live' || !sameFolder(record.cwd, root)) return null;
  const owner = Number(record.labels?.jk_owner);
  if (!Number.isSafeInteger(owner) || owner <= 0 || owner === self || alive(owner)) return null;
  return record;
}

async function startHerdrTerminal(root, shell, args, log, cols, rows, { terminalName, agentId, approvalMode } = {}) {
  const name = typeof terminalName === 'string' && TERMINAL_NAME.test(terminalName)
    ? terminalName
    : `jk-${randomUUID().slice(0, 12)}`;
  const labels = ['--label', `jk_owner=${process.pid}`, ...(agentId ? ['--label', `jk_agent=${agentId}`, '--label', `jk_mode=${approvalMode === 'auto' ? 'auto' : 'ask'}`] : [])];
  const target = await callHerdr(['run', '--bg', '--json', '--no-parent', '--no-notify', '--name', name, ...labels, '--cwd', root, '--', shell, ...args]);
  const address = target.address;
  if (typeof address !== 'string' || !/^t[a-z0-9]+$/i.test(address)) throw new Error('Herdr did not return an owned local terminal.');
  return attachHerdrSession({ name, address, target, log, cols, rows, adopted: false });
}

// Take over an orphaned terminal. Writing our pid into the owner label is what claims it;
// reading it back makes a second window that raced us back off.
async function adoptHerdrTerminal(record, log, cols, rows) {
  await callHerdr(['label', '--json', record.address, `jk_owner=${process.pid}`]);
  const check = await callHerdr(['get', '--json', record.address]);
  if (check.name !== record.name || check.state !== 'live' || Number(check.labels?.jk_owner) !== process.pid) {
    throw new Error('Another window took this terminal.');
  }
  return attachHerdrSession({ name: check.name, address: check.address, target: check, log, cols, rows, adopted: true });
}

async function attachHerdrSession({ name, address, target, log, cols, rows, adopted }) {
  async function killOwned() {
    const terminal = await callHerdr(['get', '--json', address]);
    if (terminal.name !== name) throw new Error('The terminal no longer belongs to this workspace.');
    if (terminal.state === 'live') await callHerdr(['kill', '--json', address]);
  }

  const connection = new CoreStream(herdrExecutable());
  const decoder = new StringDecoder('utf8');
  const early = [];
  const shellPid = target.shell_pid ?? target.pid;
  const identity = Number.isSafeInteger(shellPid) ? shellIdentity(shellPid) :
    callHerdr(['get', '--json', address]).then((record) =>
      record.name === name ? shellIdentity(record.shell_pid ?? record.pid) : null).catch(() => null);
  const session = { transport: 'herdr', format: 'ansi', active: true, identity, log, name, adopted, labels: target.labels ?? {}, shellPid: Number.isSafeInteger(shellPid) ? shellPid : undefined };
  let channel;
  function accept(message) {
    if (channel === undefined) {
      early.push(message);
      return;
    }
    if (message.channel !== channel) return;
    if (message.type === kind.DATA) {
      log.append(decoder.write(message.body));
      const credit = Buffer.alloc(4);
      credit.writeUInt32LE(message.body.length);
      connection.send(channel, kind.CREDIT, credit);
    }
    if (message.type === kind.CLOSE) {
      session.active = false;
      log.append(decoder.end());
    }
  }
  connection.on('frame', accept);
  connection.on('disconnect', () => { session.active = false; });
  try {
    ({ channel } = await connection.call('terminal.attach', { terminal: address, cols, rows, history: 300 }));
    for (const message of early) accept(message);
    connection.drain();
    connection.send(channel, kind.FOCUS, Buffer.from([1]));
  } catch (error) {
    connection.close();
    // Never kill a terminal we were only trying to take over.
    if (!adopted) await killOwned().catch(() => {});
    throw error;
  }
  session.input = (bytes) => connection.send(channel, kind.DATA, Buffer.from(bytes));
  session.resize = (cols, rows) => {
    const size = Buffer.alloc(4);
    size.writeUInt16LE(cols, 0);
    size.writeUInt16LE(rows, 2);
    connection.send(channel, kind.RESIZE, size);
  };
  session.stop = async () => {
    connection.close();
    await killOwned();
  };
  return session;
}

function sanitizedEnv(extra = {}) {
  const env = { ...process.env, ...extra };
  delete env.JACKALOPE_API_TOKEN;
  return env;
}

async function startPipeTerminal(root, shell, args, log, env = sanitizedEnv()) {
  const child = spawn(shell, windows ? [...args, '-Command', '-'] : args, { cwd: root, env, windowsHide: true });
  const session = { transport: 'pipe', format: 'text', active: true, log };
  recordOutput(child, log);
  await once(child, 'spawn');
  session.identity = shellIdentity(child.pid);
  session.shellPid = child.pid;
  child.stdin.on('error', () => { session.active = false; });
  const closed = new Promise((resolveClose) => child.once('close', () => {
    session.active = false;
    resolveClose();
  }));
  session.input = (bytes) => child.stdin.write(bytes.replace(/\r/g, '\n'));
  session.resize = () => { throw fault(409, 'This shell does not support terminal resizing.'); };
  session.stop = async () => {
    if (session.active) child.kill();
    await closed;
  };
  return session;
}

// The app-owned loopback server retains the stable browser origin while this
// process is replaced when a trusted Node module changes.
const nodeWorker = `
  const target = process.argv[1];
  const errorText = (error) => error instanceof Error ? error.message : String(error);
  const handler = import(target).then(({ default: fn }) => {
    if (typeof fn !== 'function') throw Error('Export a default function that returns a Response.');
    return fn;
  }).catch((error) => { console.error(errorText(error)); return null; });
  process.on('message', async ({ id, url, method }) => {
    try {
      const fn = await handler;
      if (!fn) throw Error('Node preview module could not be loaded. Check its logs.');
      const result = await fn(new Request(url, { method }));
      if (!(result instanceof Response)) throw Error('Node preview module must return a Response.');
      let length = 0;
      const chunks = [];
      if (result.body && method !== 'HEAD') {
        for await (const chunk of result.body) {
          length += chunk.byteLength;
          if (length > 1048576) throw Error('Node preview response exceeds 1 MiB.');
          chunks.push(chunk);
        }
      }
      process.send({ id, status: result.status, type: result.headers.get('content-type'), body: Buffer.concat(chunks).toString('base64') });
    } catch (error) {
      const message = errorText(error);
      console.error(message);
      process.send({ id, error: message });
    }
  });
`;

function deployNodePreview(path, directory, log) {
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) =>
    ['PATH', 'SYSTEMROOT', 'WINDIR', 'TEMP', 'TMP', 'LANG'].includes(key.toUpperCase())));
  const child = spawn(process.execPath, [
    '--permission', `--allow-fs-read=${directory}/*`, '--input-type=module', '--eval', nodeWorker, pathToFileURL(path).href,
  ], { cwd: directory, env, stdio: ['ignore', 'pipe', 'pipe', 'ipc'], windowsHide: true });
  recordOutput(child, log);
  const pending = new Map();
  child.on('message', ({ id, ...result }) => pending.get(id)?.finish(result));
  const closed = new Promise((resolveClose) => child.once('close', () => {
    for (const item of pending.values()) item.finish({ error: 'Node preview process ended.' });
    resolveClose();
  }));
  return {
    request(url, method) {
      return new Promise((resolveRequest) => {
        const id = randomUUID();
        const finish = (result) => {
          clearTimeout(timeout);
          pending.delete(id);
          resolveRequest(result);
        };
        const timeout = setTimeout(() => finish({ error: 'Node preview request timed out.' }), 5000);
        pending.set(id, { finish });
        child.send({ id, url, method }, (error) => {
          if (error) finish({ error: error.message });
        });
      });
    },
    async close() {
      child.kill();
      await closed;
    },
  };
}

async function createPreview(path, directory, mode, entry) {
  const viewers = new Set();
  const log = sessionLog();
  let worker = mode === 'node' ? deployNodePreview(path, directory, log) : null;
  let refreshTimer;
  let closing = false;
  let reload = Promise.resolve();

  function refresh() {
    if (closing) return;
    clearTimeout(refreshTimer);
    refreshTimer = setTimeout(() => {
      reload = reload.then(async () => {
        if (worker) {
          await worker.close();
          if (closing) return;
          worker = deployNodePreview(path, directory, log);
        }
        for (const response of viewers) {
          if (response.writableLength > 32768) response.end();
          else response.write('data: reload\n\n');
        }
      }).catch((error) => log.append(`\n${error.message}\n`));
    }, 160);
  }

  const server = createServer(async (request, response) => {
    response.setHeader('Cache-Control', 'no-store');
    response.setHeader('X-Content-Type-Options', 'nosniff');
    response.setHeader('Referrer-Policy', 'no-referrer');
    try {
      const host = `127.0.0.1:${server.address().port}`;
      if (request.headers.host !== host || !['GET', 'HEAD'].includes(request.method)) {
        response.writeHead(403).end();
        return;
      }
      const url = new URL(request.url, `http://${host}`);
      if (url.origin !== `http://${host}`) throw fault(403, 'Use this preview origin.');
      const name = decodeURIComponent(url.pathname).replace(/^\/+/, '');
      if (name === '__jackalope_preview_updates') {
        response.writeHead(200, { 'Content-Type': 'text/event-stream', 'Access-Control-Allow-Origin': 'null' });
        viewers.add(response);
        response.write(': connected\n\n');
        response.once('close', () => viewers.delete(response));
        return;
      }
      if (name === '__jackalope_preview_reload.js') {
        response.writeHead(200, { 'Content-Type': 'text/javascript', 'Access-Control-Allow-Origin': 'null' });
        response.end("const updates = new EventSource('/__jackalope_preview_updates'); updates.onmessage = () => location.reload();");
        return;
      }
      response.setHeader('Content-Security-Policy', `${previewPolicy}; connect-src 'self' ${url.origin}`);
      let content, type, status = 200;
      let asset;
      if (name) {
        try {
          asset = scoped(directory, name);
        } catch (error) {
          if (error.statusCode !== 404 || !worker) throw error;
        }
      }
      // Node modules are served through their handler. Static files in the
      // same folder (for example a stylesheet) keep their ordinary URLs.
      if (worker && (!asset?.stat?.isFile() || !previewTypes.has(extname(name).toLowerCase()) || asset.path === path)) {
        const result = await worker.request(url.href, request.method);
        if (result.error) throw fault(502, result.error);
        ({ type, status } = result);
        content = Buffer.from(result.body, 'base64');
      } else {
        const file = scoped(directory, name || entry, { create: false });
        const { size } = file.stat;
        type = previewTypes.get(extname(file.path).toLowerCase());
        if (!type || !file.stat.isFile()) throw fault(404, 'This preview file type is unavailable.');
        if (size > fileLimit) throw fault(413, 'Preview files are limited to 1 MiB.');
        content = await readFile(file.path);
      }
      if (/^text\/html\b/i.test(type ?? '')) {
        const html = content.toString('utf8');
        content = html.includes('</body>') ? html.replace('</body>', `${reloadScript}</body>`) : html + reloadScript;
      }
      response.writeHead(status, { 'Content-Type': type || 'text/plain; charset=utf-8' });
      response.end(request.method === 'HEAD' ? undefined : content);
    } catch (error) {
      const status = error.statusCode ?? (error instanceof URIError ? 400 : 500);
      response.writeHead(status, { 'Content-Type': 'text/plain; charset=utf-8' }).end(status === 500 ? 'Preview request failed.' : error.message);
    }
  });
  let watcher;
  try {
    watcher = watch(directory, { recursive: true }, (_event, filename) => {
      if (filename && !String(filename).split(/[\\/]/).every(fileSegment)) return;
      refresh();
    });
    watcher.on('error', (error) => log.append(`\nLive reload: ${error.message}\n`));
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
  } catch (error) {
    watcher?.close();
    await worker?.close();
    throw error;
  }

  return {
    url: `http://127.0.0.1:${server.address().port}/`,
    log,
    async stop() {
      if (closing) return;
      closing = true;
      clearTimeout(refreshTimer);
      watcher.close();
      for (const response of viewers) response.end();
      const closed = new Promise((resolveClose) => server.close(resolveClose));
      server.closeAllConnections();
      await reload;
      await worker?.close();
      await closed;
    },
  };
}

const STAGE_SKILLS = ['grill-with-docs', 'to-spec', 'to-tickets', 'handoff', 'improve-codebase-architecture'];

export function createWorkbench({ root, stateDirectory, appRoot, cliNodePath, cliShimBaseDir, getJobs = () => [], getUnavailable = () => ({}), seedLayouts = false, startTerminal = null, roleDelivery = null, homeDir = null, skillTools = {}, agentInstalled = null, verifySessionProcess = null }) {
  const workspace = realpathSync(root);
  const sessions = new Map();
  const agentRegistry = loadTrustedRegistry({ stateDir: stateDirectory });
  const agentExit = agentRegistry.exitCommands;
  const previews = new Map();
  let closing = false;
  let startingPreview = 0;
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

  function quotePowerShellArg(arg) {
    return `'${String(arg).replaceAll("'", "''")}'`;
  }

  function quotePosixArg(arg) {
    return `'${String(arg).replaceAll("'", "'\\''")}'`;
  }

  function buildAgentLaunchLine(manifest, approvalMode, { conversationId = null, resumeConversation = false } = {}) {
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
    if (windows) {
      return [manifest.binary, ...args.map(quotePowerShellArg)].join(' ');
    }
    return [manifest.binary, ...args.map(quotePosixArg)].join(' ');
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
    : ({ shellPid, conversationId }) => {
      if (!isValidConversationId(conversationId)) return false;
      return verifyCodexLockOwner({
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
    const byPane = new Map(list.map((s) => [s.paneId, s]));
    let changed = false;
    for (const range of state.ranges) {
      visitLayoutPanes(range.layout, (pane) => {
        if (pane.kind !== 'terminal' || !byPane.has(pane.id)) return;
        const s = byPane.get(pane.id);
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

  function resolveSessionConversation(session) {
    if (!session) return null;
    if (session.conversation) return session.conversation;
    if (!session.captureTracker || !session.agent || !session.projectRoot) return null;
    const unresolvedPeers = [...sessions.values()].filter((other) =>
      other.active && !other.conversation && other.captureTracker
      && other.agent === session.agent && sameWorkspaceFolder(other.projectRoot, session.projectRoot),
    );
    if (unresolvedPeers.length !== 1 || unresolvedPeers[0].id !== session.id) return null;
    if (session.captureTracker.strategy !== 'codex-jsonl') return null;
    const shellPid = session.shellPid;
    if (!Number.isSafeInteger(shellPid) || shellPid <= 0) return null;
    const current = listCodexConversations(session.projectRoot, session.startedAt - 15000);
    const claimed = claimedConversationIds({ excludeSessionId: session.id, excludePaneId: session.paneId });
    const candidates = current.filter((record) =>
      !session.captureTracker.preExisting.has(record.id)
      && !claimed.has(record.id)
      && conversationFitsLaunchWindow(session, record.timestamp),
    );
    // The owner check starts PowerShell, so a failed one is not retried on every refresh.
    const key = candidates.map((record) => record.id).join();
    if (!key || (session.ownerMiss?.key === key && Date.now() - session.ownerMiss.at < 5000)) return null;
    const fresh = candidates.filter((record) => checkSessionProcess({ shellPid, conversationId: record.id }) === true);
    if (!fresh.length) session.ownerMiss = { key, at: Date.now() };
    if (fresh.length !== 1) return null;
    if (!tryClaimConversation(fresh[0].id)) return null;
    session.conversation = { agentId: session.agent, id: fresh[0].id, approvalMode: session.approvalMode ?? 'ask' };
    session.captureTracker = null;
    persistConversationsToSavedLayout([session]);
    return session.conversation;
  }

  function flushCapturedConversations() {
    const resolved = [];
    for (const session of sessions.values()) {
      if (resolveSessionConversation(session)) resolved.push(session);
    }
    if (resolved.length) persistConversationsToSavedLayout(resolved);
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

  function isOrchestrationEnabled(projectRoot) {
    try {
      const profile = loadProjectProfile(projectRoot);
      return profile.team?.enabled !== false;
    } catch { return true; }
  }

  function deliverRoleText(session, text, onSent, opts = {}) {
    const delayMs = opts.delayMs ?? roleDelivery?.delayMs ?? 1500;
    const maxWaitMs = opts.maxWaitMs ?? roleDelivery?.maxWaitMs ?? 12000;
    const pollMs = opts.pollMs ?? roleDelivery?.pollMs ?? 500;
    const started = Date.now();
    const tick = () => {
      if (closing || !session.active) return;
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

  function sendRoleToSession(session, { update = false, wait = true } = {}) {
    if (!session.agent || !session.projectRoot) return false;
    const snap = teamSnapshot(session.projectRoot);
    if (!snap.profile.found || !snap.profile.team || snap.profile.team.enabled === false) return false;
    const roles = rolesForAgent(snap.roles, session.agent);
    session.profileVersion = profileVersion(session.projectRoot);
    if (!roles.length) return false;
    prepareTeamFiles(session.projectRoot);
    const text = buildRolePreamble({ roles, project: basename(session.projectRoot), profile: snap.profile, update });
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
      if (!session.active || session.projectRoot !== root || !session.agent) continue;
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
    await Promise.allSettled(pendingTerminals);
    flushCapturedConversations();
    const terminals = [...sessions.values()];
    const agents = terminals.filter((session) => session.active && session.agent);
    if (agents.length) {
      for (const session of agents) {
        try { session.input(agentExit[session.agent] + '\r'); } catch {}
      }
      await wait(3000);
      for (const session of agents) {
        if (!session.active) continue;
        for (let attempt = 0; attempt < 2; attempt++) {
          try { session.input('\x03'); } catch {}
        }
      }
      await wait(2000);
    }
    flushCapturedConversations();
    await Promise.allSettled(terminals.map(({ id }) => actions['tool.terminalStop']({ id })));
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
          .map((s) => [s.paneId, s]),
      );
      const ranges = state.ranges.map(({ id, layout }) => {
        const range = registeredRanges.get(id);
        if (!range) throw fault(404, 'Unknown Range.');
        const shaped = paneShape(layout);
        visitLayoutPanes(shaped, (pane) => {
          if (pane.kind === 'terminal' && !pane.conversation && activeByPane.has(pane.id)) {
            const live = activeByPane.get(pane.id);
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
    'tool.projectRecommend': ({ rangeId }) => recommendNextStep(rangeRoot(rangeId)),
    'tool.rangeRemove': ({ id }) => {
      rangeRoot(id);
      registeredRanges.delete(id);
      return { removed: true };
    },
    'tool.terminalAgent': ({ id, agent }) => {
      if (agent !== null && !Object.hasOwn(agentExit, agent)) throw fault(400, 'Unknown agent.');
      const session = item(sessions, id, 'Terminal');
      if (session.active && session.agent && agent !== null && session.agent !== agent) {
        throw fault(409, `Terminal session is already locked to agent "${session.agent}". Clear it first before switching.`);
      }
      session.agent = agent ?? undefined;
      return { detected: true };
    },
    'tool.terminalAgents': ({ rangeId }) => {
      const root = rangeRoot(rangeId);
      const running = [...sessions.values()].filter((session) => session.active && session.rangeId === rangeId)
        .map((session) => session.agent === 'agy' ? 'antigravity' : session.agent).filter(Boolean);
      return { detected: detectedSkillAgents(root, running) };
    },

    'tool.changes': ({ rangeId }) => {
      const projectRoot = rangeRoot(rangeId);
      if (!getGitCapability().available) {
        return { repository: false, changes: [], gitAvailable: false, gitError: GIT_MISSING_MESSAGE };
      }
      try {
        if (!hasOwnRepository(projectRoot, { requireGit: true })) return { repository: false, changes: [], gitAvailable: true };
      } catch (error) {
        return { repository: false, changes: [], gitAvailable: error.code !== 'git-missing', gitError: error.message };
      }
      const changes = [];
      const observed = new Set();
      const jobs = projectRoot === workspace ? getJobs().filter((job) => job.status === 'running') : [];
      const roots = [{ root: projectRoot, job: null }];
      for (const job of jobs) {
        if (!job.worktree?.path) continue;
        const absolute = resolve(job.worktree.path);
        if (within(join(stateDirectory, 'worktrees'), absolute) && existsSync(absolute)) roots.push({ root: absolute, job });
      }
      for (const source of roots) {
        const result = git(source.root, ['status', '--porcelain=v1', '-z', '--untracked-files=all']);
        if (result.status !== 0) throw fault(409, 'Could not read version history changes.');
        const rows = result.stdout.split('\0').filter(Boolean);
        for (let index = 0; index < rows.length; index += 1) {
          const row = rows[index];
          const status = row.slice(0, 2);
          const path = row.slice(3).replaceAll('\\', '/');
          if (/^[RC]|^.[RC]/.test(status)) index += 1;
          if (path.split('/').some((part) => isPrivateSegment(part)) ||
              path === '.agent/archive' || path.startsWith('.agent/archive/')) continue;
          try { scoped(source.root, path, { create: true }); } catch { continue; }
          const key = `${projectRoot}\0${source.job?.id ?? 'workspace'}:${path}`;
          observed.add(key);
          if (!firstSeen.has(key)) firstSeen.set(key, Date.now());
          const owner = source.job ?? jobs.find((job) => !job.worktree && job.cwd && job.cwd !== '.' &&
            (path === job.cwd || path.startsWith(job.cwd.replaceAll('\\', '/') + '/')));
          changes.push({ status, path, firstSeen: firstSeen.get(key), owner: owner?.owner || 'manual or unattributed', jobId: source.job?.id ?? null });
        }
      }
      for (const key of firstSeen.keys()) if (key.startsWith(projectRoot + '\0') && !observed.has(key)) firstSeen.delete(key);
      changes.sort((a, b) => b.firstSeen - a.firstSeen);
      return { repository: true, changes, gitAvailable: true };
    },
    'tool.diff': ({ path, jobId, rangeId }) => {
      requireGitAvailable();
      const root = changeRoot(rangeId, jobId);
      const file = scoped(root, path, { create: true });
      if (file.stat && !file.stat.isFile()) throw fault(400, 'Choose a file.');
      const result = git(root, ['diff', '--no-ext-diff', '--no-textconv', '--', file.display]);
      if (result.status !== 0) throw fault(409, 'Could not read the file diff.');
      return { path: file.display, text: result.stdout.slice(0, 200 * 1024), truncated: result.stdout.length > 200 * 1024 };
    },
    'tool.initVersionHistory': ({ rangeId }) => initVersionHistory(rangeRoot(rangeId)),
    'tool.files': ({ path = '', rangeId }) => {
      const folder = scoped(rangeRoot(rangeId), path);
      if (!folder.stat.isDirectory()) throw fault(400, 'Choose a workspace folder.');
      const entries = readdirSync(folder.path, { withFileTypes: true })
        .filter((entry) => fileSegment(entry.name) && (entry.isDirectory() || entry.isFile()))
        .map((entry) => ({ name: entry.name, path: [folder.display, entry.name].filter(Boolean).join('/'), kind: entry.isDirectory() ? 'directory' : 'file' }))
        .sort((a, b) => a.kind.localeCompare(b.kind) || a.name.localeCompare(b.name));
      return { path: folder.display, workspace: rangeRoot(rangeId), entries };
    },
    'tool.findFiles': ({ query = '', rangeId }) => {
      const needle = String(query).trim().toLowerCase();
      if (!needle) return { matches: [] };
      const rootDir = rangeRoot(rangeId);
      const matches = [];
      const queue = [''];
      let visited = 0;
      while (queue.length && matches.length < 200 && visited < 10000) {
        const rel = queue.shift();
        const dir = rel ? join(rootDir, rel) : rootDir;
        let entries;
        try { entries = readdirSync(dir, { withFileTypes: true }); } catch { continue; }
        for (const entry of entries) {
          if (++visited > 10000) break;
          if (!fileSegment(entry.name) || entry.name === 'node_modules') continue;
          if (!entry.isDirectory() && !entry.isFile()) continue;
          const entryRel = rel ? `${rel}/${entry.name}` : entry.name;
          if (entryRel.toLowerCase().includes(needle)) {
            matches.push({ name: entry.name, path: entryRel, kind: entry.isDirectory() ? 'directory' : 'file' });
            if (matches.length >= 200) break;
          }
          if (entry.isDirectory()) queue.push(entryRel);
        }
      }
      return { matches };
    },
    'tool.read': async ({ path, rangeId, jobId }) => {
      const file = scoped(changeRoot(rangeId, jobId), path);
      if (!file.stat.isFile()) throw fault(400, 'Choose a workspace file.');
      if (file.stat.size > fileLimit) throw fault(413, 'File editing is limited to 1 MiB.');
      const data = await readFile(file.path);
      if (data.includes(0)) throw fault(415, 'This file contains binary data.');
      let text;
      try {
        text = new TextDecoder('utf-8', { fatal: true }).decode(data);
      } catch {
        throw fault(415, 'The editor supports UTF-8 text.');
      }
      return { path: file.display, text };
    },
    'tool.write': ({ path, text, rangeId, jobId }) => {
      if (typeof text !== 'string' || typeof path !== 'string' || !path) throw fault(400, 'Provide a file path and text.');
      const bytes = Buffer.from(text);
      if (bytes.length > fileLimit) throw fault(413, 'File editing is limited to 1 MiB.');
      return writeWorkspaceFile(changeRoot(rangeId, jobId), path, bytes, true);
    },
    'tool.upload': ({ name, path = '', data, rangeId }) => {
      if (typeof name !== 'string' || !name || name !== basename(name) || /[\\/]/.test(name) || !fileSegment(name)) {
        throw fault(400, 'Choose a valid upload filename.');
      }
      if (typeof data !== 'string' || data.length > Math.ceil(fileLimit / 3) * 4) throw fault(413, 'Uploads are limited to 1 MiB.');
      const bytes = Buffer.from(data, 'base64');
      if (bytes.toString('base64') !== data) throw fault(400, 'Invalid base64 upload data.');
      if (bytes.length > fileLimit) throw fault(413, 'Uploads are limited to 1 MiB.');
      const folder = scoped(rangeRoot(rangeId), path);
      if (!folder.stat.isDirectory()) throw fault(400, 'Choose an upload folder.');
      return writeWorkspaceFile(rangeRoot(rangeId), [folder.display, name].filter(Boolean).join('/'), bytes);
    },
    'tool.resolveTerminalFile': ({ path = '', rangeId }) => {
      const resolved = resolveTerminalFilePath(rangeRoot(rangeId), path, { allowOutside: false });
      return { display: resolved.display, fullPath: resolved.fullPath };
    },
    'tool.openExternal': async ({ url }) => {
      const href = validateExternalUrl(url);
      let bin, args;
      if (windows) {
        bin = join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'rundll32.exe');
        args = ['url.dll,FileProtocolHandler', href];
      } else if (process.platform === 'darwin') {
        bin = 'open';
        args = [href];
      } else {
        bin = 'xdg-open';
        args = [href];
      }
      const child = spawn(bin, args, { detached: true, stdio: 'ignore', env: sanitizedEnv(), windowsHide: true });
      await once(child, 'spawn');
      child.unref();
      return { url: href, opened: true };
    },
    'tool.openExplorer': async ({ path = '', rangeId, jobId, select = false, native = false, fromTerminal = false, allowOutside = false }) => {
      const baseRoot = jobId ? changeRoot(rangeId, jobId) : rangeRoot(rangeId);
      let targetPath, display, isDir, outsideTarget = false;
      if (fromTerminal) {
        select = true;
        const resolved = resolveTerminalFilePath(baseRoot, path, { allowOutside });
        targetPath = resolved.fullPath;
        display = resolved.display;
        isDir = resolved.isDir;
        outsideTarget = resolved.outside;
      } else {
        try {
          const file = scoped(baseRoot, path);
          targetPath = file.path;
          display = file.display;
          isDir = file.stat.isDirectory();
        } catch (err) {
          if (err.statusCode === 404 && path) {
            const parentRel = path.split('/').slice(0, -1).join('/');
            const parent = scoped(baseRoot, parentRel);
            targetPath = parent.path;
            display = parent.display;
            isDir = true;
            select = false;
          } else throw err;
        }
      }
      const useSelect = Boolean(select || !isDir);
      if (windows && native && !outsideTarget) return { path: display, fullPath: targetPath, select: useSelect, opened: true };
      let bin, args;
      if (windows) {
        bin = 'explorer.exe';
        args = useSelect ? ['/select,', targetPath] : [targetPath];
      } else if (process.platform === 'darwin') {
        bin = 'open';
        args = useSelect ? ['-R', targetPath] : [targetPath];
      } else {
        bin = 'xdg-open';
        args = [isDir ? targetPath : dirname(targetPath)];
      }
      const child = spawn(bin, args, { detached: true, stdio: 'ignore', env: sanitizedEnv(), windowsHide: true });
      await once(child, 'spawn');
      child.unref();
      return { path: display, opened: true };
    },
    'tool.openHandbookFolder': async () => {
      const handbookPath = resolveAgentHandbookPath();
      const folderDir = dirname(handbookPath);
      const hasFile = existsSync(handbookPath);
      let bin, args;
      if (windows) {
        bin = 'explorer.exe';
        args = hasFile ? ['/select,', handbookPath] : [folderDir];
      } else if (process.platform === 'darwin') {
        bin = 'open';
        args = hasFile ? ['-R', handbookPath] : [folderDir];
      } else {
        bin = 'xdg-open';
        args = [folderDir];
      }
      const child = spawn(bin, args, { detached: true, stdio: 'ignore', windowsHide: true });
      child.unref();
      return { ok: true, path: handbookPath, folder: folderDir };
    },
    'tool.openLogFolder': async ({ filePath = '' } = {}) => {
      const logDir = join(userDataDir(), 'logs');
      mkdirSync(logDir, { recursive: true });
      let selectFile = null;
      if (typeof filePath === 'string' && filePath.trim()) {
        const candidate = resolve(filePath.trim());
        const rel = relative(logDir, candidate);
        if (!isAbsolute(rel) && !rel.startsWith('..') && existsSync(candidate)) {
          selectFile = candidate;
        }
      }
      let bin, args;
      if (windows) {
        bin = 'explorer.exe';
        args = selectFile ? ['/select,', selectFile] : [logDir];
      } else if (process.platform === 'darwin') {
        bin = 'open';
        args = selectFile ? ['-R', selectFile] : [logDir];
      } else {
        bin = 'xdg-open';
        args = [logDir];
      }
      const child = spawn(bin, args, { detached: true, stdio: 'ignore', env: sanitizedEnv(), windowsHide: true });
      await once(child, 'spawn');
      child.unref();
      return { path: selectFile || logDir, opened: true };
    },
    'tool.copyFile': async ({ path = '', rangeId, jobId }) => {
      if (!windows) throw fault(501, 'File clipboard copy is available on Windows.');
      if (typeof path !== 'string' || !path) throw fault(400, 'Choose a file or folder to copy.');
      const baseRoot = jobId ? changeRoot(rangeId, jobId) : rangeRoot(rangeId);
      const file = scoped(baseRoot, path);
      await new Promise((resolveCopy, rejectCopy) => {
        const proc = spawn('powershell.exe', [
          '-NoProfile', '-NonInteractive', '-STA', '-WindowStyle', 'Hidden',
          '-Command', 'Set-Clipboard -LiteralPath $env:JACKALOPE_COPY_PATH',
        ], {
          stdio: ['ignore', 'ignore', 'pipe'], windowsHide: true,
          env: sanitizedEnv({ JACKALOPE_COPY_PATH: file.path }),
        });
        let err = '';
        proc.stderr.on('data', (d) => { err += d.toString(); });
        proc.once('error', rejectCopy);
        proc.once('close', (code) => code === 0 ? resolveCopy() : rejectCopy(fault(500, err.trim() || 'Could not copy file to clipboard.')));
      });
      return { path: file.display, copied: true };
    },
    'tool.scanText': ({ text }) => {
      if (typeof text !== 'string' || Buffer.byteLength(text, 'utf8') > 256 * 1024) {
        throw fault(400, 'Text to scan must be a string up to 256 KiB.');
      }
      const hits = scanSecrets(text);
      return { kinds: [...new Set(hits.map((hit) => hit.kind))], count: hits.length };
    },
    'tool.pasteFiles': async ({ path = '', rangeId }) => {
      if (!windows) return { paths: [] };
      const baseRoot = rangeRoot(rangeId);
      const folder = scoped(baseRoot, path);
      if (!folder.stat.isDirectory()) throw fault(400, 'Choose an upload folder.');
      const rawPaths = await new Promise((resolvePaste, rejectPaste) => {
        const exe = join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
        const proc = spawn(existsSync(exe) ? exe : 'powershell.exe', [
          '-NoProfile', '-NonInteractive', '-STA', '-WindowStyle', 'Hidden',
          '-Command', '[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false); $files = Get-Clipboard -Format FileDropList -ErrorAction SilentlyContinue; if ($files) { $files | ForEach-Object { $_.FullName } }',
        ], {
          stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true,
          env: sanitizedEnv(),
        });
        let out = '';
        let err = '';
        proc.stdout.setEncoding('utf8');
        proc.stdout.on('data', (d) => { out += d; });
        proc.stderr.on('data', (d) => { err += d.toString(); });
        proc.once('error', rejectPaste);
        proc.once('close', (code) => code === 0 ? resolvePaste(out) : rejectPaste(fault(500, err.trim() || 'Could not read clipboard files.')));
      });
      const items = rawPaths.split(/\r?\n/).map((line) => line.trim()).filter(Boolean).slice(0, 20);
      const pasted = [];
      for (const sourcePath of items) {
        let stat;
        try { stat = lstatSync(sourcePath); } catch { continue; }
        if (!stat.isFile() || stat.isSymbolicLink()) continue;
        const abs = resolve(sourcePath);
        let inRangeRel = null;
        if (within(baseRoot, abs)) inRangeRel = relative(baseRoot, abs).replaceAll('\\', '/');
        else if (abs.toLowerCase().startsWith(baseRoot.toLowerCase() + '\\')) inRangeRel = abs.slice(baseRoot.length + 1).replaceAll('\\', '/');
        if (inRangeRel !== null) {
          try {
            const existing = scoped(baseRoot, inRangeRel);
            if (existing.stat.isFile()) { pasted.push(existing.display); continue; }
          } catch {}
        }
        if (stat.size > fileLimit) throw fault(413, 'Uploads are limited to 1 MiB.');
        const baseName = basename(abs);
        if (!baseName || !fileSegment(baseName)) throw fault(400, 'Choose a valid upload filename.');
        const bytes = await readFile(abs);
        const dot = baseName.lastIndexOf('.');
        const hasExt = dot > 0 && dot < baseName.length - 1;
        const stem = hasExt ? baseName.slice(0, dot) : baseName;
        const ext = hasExt ? baseName.slice(dot) : '';
        let saved = null;
        for (let attempt = 0; attempt <= 50; attempt += 1) {
          const name = attempt === 0 ? baseName : `${stem} (${attempt})${ext}`;
          try {
            saved = await writeWorkspaceFile(baseRoot, [folder.display, name].filter(Boolean).join('/'), bytes);
            break;
          } catch (err) {
            if (err.statusCode !== 409 || attempt === 50) throw err;
          }
        }
        if (saved) pasted.push(saved.path);
      }
      return { paths: pasted };
    },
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
    'tool.stageViewGet': ({ rangeId }) => {
      const root = rangeRoot(rangeId);
      const snap = teamSnapshot(root);
      const enabled = snap.profile.team?.enabled !== false;
      const workflow = snap.profile.team?.workflow ?? null;
      const plannerAgent = snap.roles.planner?.agent ?? null;
      const plannerPane = plannerAgent
        ? [...sessions.values()].find((s) => s.active && s.projectRoot === root && s.agent === plannerAgent) ?? null
        : null;
      const plannerState = plannerPane ? terminalState(plannerPane) : null;
      return {
        root,
        enabled,
        workflow,
        isEngineeringLoop: workflow === 'engineering-loop',
        tasks: listGateTasks(root),
        skillVersions: detectMattPocockSkillVersions(homeDir ? { homeDir } : {}),
        stageSkills: STAGE_SKILLS,
        planner: {
          agent: plannerAgent,
          paneId: plannerPane?.id ?? null,
          state: plannerState,
          canSend: enabled && plannerAgent === 'claude' && Boolean(plannerPane) && plannerState !== 'blocked',
        },
      };
    },
    'tool.gateApprove': ({ rangeId, id, stage, confirmed }) => {
      if (confirmed !== true) throw fault(400, 'Explicit user confirmation is required.');
      const root = rangeRoot(rangeId);
      let res;
      try { res = approveGateConfirmed(root, id, stage, { confirmed: true, signer: appSigner(root) }); }
      catch (error) { throw fault(400, error.message); }
      if (res.skipped) throw fault(409, 'Orchestration is off for this project (not checked).');
      if (!res.ok) throw fault(400, (res.reasons ?? ['Approval refused.']).join(' '));
      return res;
    },
    'tool.gateApproveRules': ({ rangeId, id, confirmed }) => {
      if (confirmed !== true) throw fault(400, 'Explicit user confirmation is required.');
      let res;
      try { const root = rangeRoot(rangeId); res = approveRules(root, id, { confirmed: true, signer: appSigner(root) }); }
      catch (error) { throw fault(400, error.message); }
      if (!res.ok) throw fault(400, (res.reasons ?? ['Refused.']).join(' '));
      return res;
    },
    'tool.gateReceipt': ({ rangeId, id }) => {
      try { return receiptView(rangeRoot(rangeId), id); }
      catch (error) { throw fault(400, error.message); }
    },
    // Cheap "has anything changed?" for the Tasks pane, which must not rebuild the list on a timer.
    'tool.gateTasksStamp': ({ rangeId }) => {
      const root = rangeRoot(rangeId);
      const parts = [];
      for (const folder of [join(root, '.agent', 'tasks'), join(root, '.jackalope', 'gate')]) {
        let names = [];
        try { names = readdirSync(folder).sort(); } catch {}
        for (const name of names) {
          try { parts.push(`${name}:${statSync(join(folder, name)).mtimeMs}`); } catch {}
        }
      }
      return { stamp: parts.join('|') };
    },
    'tool.gateProjectMoved': ({ rangeId, confirmed }) => {
      if (confirmed !== true) throw fault(400, 'Explicit user confirmation is required.');
      let res;
      try { const root = rangeRoot(rangeId); res = confirmMoved(root, { confirmed: true, signer: appSigner(root) }); }
      catch (error) { throw fault(400, error.message); }
      if (!res.ok) throw fault(400, (res.reasons ?? ['Refused.']).join(' '));
      return res;
    },
    'tool.gateVouch': ({ rangeId, id, confirmed }) => {
      if (confirmed !== true) throw fault(400, 'Explicit user confirmation is required.');
      let res;
      try { const root = rangeRoot(rangeId); res = vouchGate(root, id, { confirmed: true, signer: appSigner(root) }); }
      catch (error) { throw fault(400, error.message); }
      if (res.skipped) throw fault(409, 'Orchestration is off for this project (not checked).');
      return res;
    },
    'tool.gateSettle': ({ rangeId, id, confirmed }) => {
      if (confirmed !== true) throw fault(400, 'Explicit user confirmation is required.');
      let res;
      try { const root = rangeRoot(rangeId); res = settleGate(root, id, { confirmed: true, signer: appSigner(root) }); }
      catch (error) { throw fault(400, error.message); }
      if (res.skipped) throw fault(409, 'Orchestration is off for this project (not checked).');
      if (!res.ok) throw fault(400, (res.reasons ?? ['Refused.']).join(' '));
      return res;
    },
    'tool.stageSkillSend': ({ rangeId, skill }) => {
      if (!STAGE_SKILLS.includes(skill)) throw fault(400, `Unknown stage skill "${skill ?? ''}".`);
      const root = rangeRoot(rangeId);
      const snap = teamSnapshot(root);
      if (snap.profile.team?.enabled === false) throw fault(409, 'Orchestration is off for this project.');
      const plannerAgent = snap.roles.planner?.agent ?? null;
      if (plannerAgent !== 'claude') {
        const command = (SKILL_ALIASES[plannerAgent] ?? plannerAgent) === 'codex' ? `$${skill}` : `/${skill}`;
        return { sent: false, mode: 'copy', command };
      }
      const pane = [...sessions.values()].find((s) => s.active && s.projectRoot === root && s.agent === 'claude');
      if (!pane) throw fault(404, 'No open Claude planner pane for this project.');
      if (terminalState(pane) === 'blocked') throw fault(409, 'Claude planner pane is waiting at a prompt; answer it before sending a skill command.');
      const command = `/mattpocock-skills:${skill}`;
      pane.lastInputAt = Date.now();
      pane.input(`${command}\r`);
      return { sent: true, mode: 'send', command, paneId: pane.id };
    },
    'tool.teamGet': ({ rangeId, paneAssignments = {} }) => {
      const root = rangeRoot(rangeId);
      const { registry, profile, roles, error, unavailable } = teamSnapshot(root, paneAssignments && typeof paneAssignments === 'object' ? paneAssignments : {});
      const paths = [...new Set([...profile.ownedPaths, ...profile.protectedPaths])];
      const counts = matchCounts(root, paths);
      const open = [...sessions.values()].filter((x) => x.active && x.projectRoot === root && x.agent);
      const recentJobs = getJobs();
      for (const role of Object.values(roles)) {
        const pane = open.find((x) => x.agent === role.agent);
        const failures = recentJobs.filter((job) => job.status === 'failed' && job.providerId === role.agent).length;
        const headroom = typeof unavailable[role.agent] === 'string' && /usage/i.test(unavailable[role.agent]) ? 10 : 100;
        role.policy = roleModelPolicy(role.role, { headroom, failures }) ?? null;
        role.pane = pane ? { id: pane.id, name: pane.terminalName ?? '', state: terminalState(pane), settingsStale: pane.profileVersion !== profileVersion(root) } : null;
      }
      return {
        root, found: profile.found, error, version: profileVersion(root), enabled: profile.team?.enabled !== false,
        roles, workflow: profile.team?.workflow ?? null, workflows: WORKFLOWS, layout: profile.layout,
        verifyCommand: profile.verifyCommand, ownedPaths: profile.ownedPaths, protectedPaths: profile.protectedPaths,
        matchCounts: counts, warnings: profile.warnings ?? [], resolutionOrder: RESOLUTION_ORDER,
        agents: registry.agents.filter((a) => a.source !== 'project').map((a) => ({ id: a.id, label: a.label, unavailable: unavailable[a.id] ?? null })),
        recommended: recommendTeam(readyAgentIds(registry, unavailable)),
      };
    },
    'tool.teamSave': ({ rangeId, edits }) => {
      const root = rangeRoot(rangeId);
      if (!edits || typeof edits !== 'object') throw fault(400, 'Edits are required.');
      const registry = loadTrustedRegistry({ stateDir: stateDirectory });
      try {
        const result = saveProjectProfile(root, edits, { registry });
        if (result.changed.length) prepareTeamFiles(root);
        const updated = result.changed.length ? syncOpenPanes(root) : 0;
        return { ...result, panesUpdated: updated };
      } catch (error) { throw fault(400, error.message); }
    },
    'tool.teamSync': ({ rangeId }) => ({ panesUpdated: syncOpenPanes(rangeRoot(rangeId)) }),
    // Muster: put every role's charter and the team roster in this project, then brief each open agent.
    // The orchestrator then confirms readiness with its own muster procedure.
    'tool.muster': ({ rangeId }) => {
      const root = rangeRoot(rangeId);
      const snap = teamSnapshot(root);
      if (snap.profile.team?.enabled === false) throw fault(409, 'Orchestration is off for this project. Turn it on at the top of Project team.');
      if (!snap.profile.found || !snap.profile.team) throw fault(400, 'No team is set for this project yet. Open Project team and press "Use recommended team", then Save.');
      const assigned = TEAM_ROLES.filter((r) => snap.roles[r]?.agent);
      ensureRoleFiles(root, assigned, { libraryDir: join(stateDirectory, 'roles') });
      const roster = writeRoster(root, snap);
      const open = [...sessions.values()].filter((s) => s.active && s.projectRoot === root && s.agent);
      const briefed = [];
      for (const session of open) {
        if (briefed.some((b) => b.agent === session.agent)) continue;
        const roles = rolesForAgent(snap.roles, session.agent);
        if (roles.length) {
          if (sendRoleToSession(session, { update: false, wait: false })) briefed.push({ agent: session.agent, roles: roles.map((r) => ROLE_LABELS[r]) });
          continue;
        }
        if (terminalState(session) === 'blocked') continue;
        const backupRoles = backupRolesForAgent(snap.roles, session.agent);
        const text = buildStandbyPreamble({ backupRoles, project: basename(root), profile: snap.profile });
        session.profileVersion = profileVersion(root);
        session.lastInputAt = Date.now();
        session.input(`${text}\r`);
        try {
          const detail = backupRoles.length
            ? `Sent backup muster brief (${backupRoles.map((r) => ROLE_LABELS[r]).join(', ')})`
            : 'Sent standby muster brief (no role yet)';
          appendActivity(root, { agentId: session.agent, paneName: session.terminalName ?? '', eventType: 'role.injected', detail });
        } catch {}
        briefed.push({ agent: session.agent, roles: [], backupFor: backupRoles.map((r) => ROLE_LABELS[r]) });
      }
      const openIds = new Set(open.map((s) => s.agent));
      const missing = assigned.filter((r) => !openIds.has(snap.roles[r].agent)).map((r) => ({ role: ROLE_LABELS[r], agent: snap.roles[r].agent, backup: snap.roles[r].backup ?? null }));
      const orchestrator = snap.roles.orchestrator?.agent ?? null;
      try { appendActivity(root, { agentId: orchestrator ?? '', paneName: '', eventType: 'team.muster', detail: `Muster: ${briefed.length} agent(s) briefed, ${missing.length} role(s) without an open pane` }); } catch {}
      return { roster, briefed, missing, orchestrator, orchestratorOpen: orchestrator ? openIds.has(orchestrator) : false };
    },
    // The Roles library "R" button: put the role's charter in the project and tell the running agent to read it.
    'tool.roleSend': ({ rangeId, sessionId, role }) => {
      const session = sessions.get(sessionId);
      const roleKey = role === 'planner-checker' ? 'planner' : TEAM_ROLES.find((id) => id === role);
      if (!session?.active || !session.agent) throw fault(404, 'That agent is not running in a terminal.');
      if (!roleKey) return { sent: false, reason: 'This role has no built-in charter to deliver.' };
      const root = rangeRoot(rangeId);
      if (session.projectRoot !== root) throw fault(409, 'That agent belongs to a different project.');
      const profile = loadProjectProfile(root);
      if (profile.team?.enabled === false) throw fault(409, 'Orchestration is off for this project. Turn it on at the top of Project team.');
      ensureRoleFiles(root, [roleKey], { libraryDir: join(stateDirectory, 'roles') });
      // Assigning a role is a decision, so keep it: later sessions in this project are then briefed automatically.
      let saved = false;
      try {
        if (profile.team?.[roleKey] !== session.agent) {
          saveProjectProfile(root, { team: { [roleKey]: session.agent } }, { registry: loadTrustedRegistry({ stateDir: stateDirectory }) });
          saved = true;
        }
      } catch {}
      prepareTeamFiles(root);
      const text = buildRolePreamble({ roles: [roleKey], project: basename(root), profile });
      session.lastInputAt = Date.now();
      session.input(`${text}\r`);
      try { appendActivity(root, { agentId: session.agent, paneName: session.terminalName ?? '', eventType: 'role.injected', detail: `Sent role preamble (${ROLE_LABELS[roleKey]}) from the Roles library` }); } catch {}
      return { sent: true, charter: ROLE_FILES[roleKey], saved };
    },
    'tool.teamVerify': async ({ rangeId }) => {
      const root = rangeRoot(rangeId);
      const profile = loadProjectProfile(root);
      if (!profile.verifyCommand) throw fault(400, 'No verify_command is set in jackalope.toml.');
      const res = await runVerifyCommand(root, profile.verifyCommand, { timeoutMs: (profile.verifyTimeoutSeconds ?? 600) * 1000 });
      return { exitCode: res.exitCode, output: redactSecrets(String(res.output ?? '')).slice(-4000), at: new Date().toISOString() };
    },
    'tool.teamDoctor': async ({ rangeId, runVerify = false }) => {
      const root = rangeRoot(rangeId);
      const registry = loadTrustedRegistry({ stateDir: stateDirectory });
      const openAgents = [...sessions.values()].filter((x) => x.active && x.projectRoot === root && x.agent).map((x) => x.agent);
      return doctorProfile(root, { registry, openAgents, runVerify: runVerify === true });
    },
    'tool.activityList': ({ rangeId, agentId = '', limit = 200 }) => {
      const root = rangeRoot(rangeId);
      const gitAvailable = getGitCapability().available;
      return {
        root,
        entries: readActivity(root, { agentId, limit }),
        commits: gitAvailable ? scanAgentCommits(root, { limit: 30 }) : [],
        gitAvailable,
        note: ACTIVITY_RECORD_NOTE,
      };
    },
    'tool.activityRecord': ({ rangeId, agentId = '', paneName = '', eventType, detail = '' }) => {
      const root = rangeRoot(rangeId);
      try {
        const record = appendActivity(root, { agentId, paneName, eventType, detail });
        return { recorded: true, record };
      } catch (error) {
        throw fault(400, error.message);
      }
    },
    'tool.terminalStart': async ({ path = '', predictions = false, rangeId, resume, cols = 100, rows = 28, agent, terminalName, approvalMode, paneId, conversationId, resumeConversation = false }) => {
      validateTerminalSize(cols, rows);
      if (resume !== undefined && (typeof resume !== 'string' || resume.length > 4096 || !agentRegistry.matchesResume(resume))) throw fault(400, 'Invalid resume command.');
      if (conversationId !== undefined && conversationId !== null && resumeConversation !== true) {
        throw fault(400, 'Resume requires resumeConversation.');
      }
      const isResuming = resumeConversation === true;
      if (isResuming && !isValidConversationId(conversationId)) throw fault(400, 'Invalid conversation id.');
      const safePaneId = validId(paneId) ? paneId : null;

      const folder = scoped(rangeRoot(rangeId), path);
      if (!folder.stat.isDirectory()) throw fault(400, 'Choose a terminal folder.');

      let manifest = null;
      let effectiveMode = 'ask';
      let resolvedName = typeof terminalName === 'string' && /^[a-z0-9][a-z0-9_-]{0,31}$/.test(terminalName) ? terminalName : undefined;
      if (agent !== undefined && agent !== null && agent !== '') {
        const reg = loadTrustedRegistry({ stateDir: stateDirectory });
        const normalizedId = String(agent).trim().toLowerCase();
        manifest = reg.byId.get(normalizedId);
        if (!manifest || manifest.source === 'project') throw fault(400, `Unknown or untrusted agent: ${agent}`);
        const settings = getProjectSettings(folder.path);
        const requestedMode = approvalMode ?? settings.approvalModes?.[normalizedId] ?? 'ask';
        effectiveMode = requestedMode === 'auto' && isAutoApproveAvailable(manifest) ? 'auto' : 'ask';
        if (!resolvedName) {
          const activeNames = new Set([...sessions.values()].filter((s) => s.active && s.terminalName).map((s) => s.terminalName));
          resolvedName = predictableTerminalName(folder.path, normalizedId, activeNames);
        }
      }
      if (isResuming) {
        if (!manifest?.session) throw fault(400, 'This agent does not support conversation resume.');
        if ([...sessions.values()].some((s) => s.active && s.conversation?.id === conversationId)) {
          throw fault(409, 'This conversation is already open in another terminal.');
        }
      }

      let initialConversation = null;
      let captureTracker = null;
      if (manifest?.session) {
        if (isResuming) {
          initialConversation = { agentId: manifest.id, id: conversationId, approvalMode: effectiveMode };
        } else if (manifest.session.strategy === 'assign') {
          initialConversation = { agentId: manifest.id, id: randomUUID(), approvalMode: effectiveMode };
        } else if (manifest.session.strategy === 'codex-jsonl') {
          captureTracker = {
            strategy: manifest.session.strategy,
            preExisting: new Set(listCapturedConversationIds(manifest.session.strategy, folder.path, Date.now() - 15000)),
          };
        }
      }
      const launchLine = manifest
        ? buildAgentLaunchLine(manifest, effectiveMode, {
          conversationId: initialConversation?.id ?? null,
          resumeConversation: isResuming,
        })
        : null;

      const shim = ensureCliShim({
        ...(appRoot ? { appRoot } : {}),
        ...(cliNodePath ? { nodePath: cliNodePath } : {}),
        ...(cliShimBaseDir ? { baseDir: cliShimBaseDir } : {}),
        projectRoot: folder.path,
      });
      const baseEnv = sanitizedEnv();
      const terminalEnv = prependPathEnv(baseEnv, shim.shimDir);
      delete terminalEnv.NoDefaultCurrentDirectoryInExePath; // protects the app itself, not the user's own shell
      const currentPath = baseEnv[Object.keys(baseEnv).find((k) => k.toLowerCase() === 'path') ?? 'PATH'] ?? '';
      const posixShell = process.env.SHELL && isAbsolute(process.env.SHELL) && existsSync(process.env.SHELL) ? process.env.SHELL : '/bin/sh';
      const shell = windows ? 'pwsh.exe' : posixShell;
      const args = windows ? ['-NoLogo', '-NoProfile'] : [];
      const interactiveArgs = windows
        ? [...args, '-NoExit', '-Command', powershellTerminalBootstrap(shim.shimDir, { basePath: currentPath, disablePredictions: predictions === false })]
        : args;
      const herdrShell = !windows && existsSync('/usr/bin/env') ? '/usr/bin/env' : shell;
      const herdrArgs = !windows && herdrShell === '/usr/bin/env'
        ? [`PATH=${terminalEnv.PATH ?? shim.shimDir}`, shell, ...interactiveArgs]
        : interactiveArgs;
      const log = sessionLog(true);
      const starting = (async () => {
        const session = startTerminal
          ? await startTerminal({ cwd: folder.path, shell, args: interactiveArgs, env: terminalEnv, shimDir: shim.shimDir, log, cols, rows, terminalName: resolvedName, agentId: manifest?.id, approvalMode: effectiveMode })
          : await startHerdrTerminal(folder.path, herdrShell, herdrArgs, log, cols, rows, { terminalName: resolvedName, agentId: manifest?.id, approvalMode: effectiveMode }).catch(() =>
            startPipeTerminal(folder.path, shell, args, log, terminalEnv));
        const id = randomUUID();
        sessions.set(id, Object.assign(session, {
          id,
          rangeId,
          paneId: safePaneId,
          projectRoot: folder.path,
          path: folder.display,
          shell,
          agent: manifest?.id,
          terminalName: resolvedName,
          approvalMode: effectiveMode,
          conversation: initialConversation,
          captureTracker,
          startedAt: Date.now(),
          lastInputAt: 0,
          profileVersion: profileVersion(folder.path),
        }));
        if (initialConversation && safePaneId) {
          persistConversationsToSavedLayout([session]);
        }
        if (manifest && !closing && session.active) {
          prepareTeamFiles(folder.path);
          session.input(`${launchLine}\r`);
          if (!isResuming) {
            try { sendRoleToSession(session); } catch {}
          } else {
            session.profileVersion = profileVersion(folder.path);
          }
        } else if (resume && !closing && session.active) {
          session.input(resume);
        }
        try {
          appendActivity(folder.path, {
            agentId: manifest?.id ?? '',
            paneName: resolvedName ?? '',
            eventType: 'terminal.opened',
            detail: manifest
              ? `${isResuming ? 'Resumed' : 'Opened'} ${manifest.label} terminal (${effectiveMode === 'auto' ? 'Auto-approve' : 'Ask me'})`
              : 'Opened shell terminal',
          });
        } catch {}
        return {
          id,
          path: folder.display,
          shell,
          agent: manifest?.id ?? null,
          terminalName: resolvedName ?? null,
          approvalMode: effectiveMode,
          transport: session.transport,
          format: session.format,
          state: 'idle',
          terminalRef: session.name ?? null,
          conversation: session.conversation ?? null,
        };
      })();
      pendingTerminals.add(starting);
      try { return await starting; }
      finally { pendingTerminals.delete(starting); }
    },

    // Reattach a pane to a terminal that outlived the window that started it (crash or force-quit).
    'tool.terminalAdopt': async ({ rangeId, terminalRef, cols = 100, rows = 28 }) => {
      validateTerminalSize(cols, rows);
      const root = rangeRoot(rangeId);
      if ([...sessions.values()].some((s) => s.active && s.name === terminalRef)) throw fault(409, 'This terminal is already open.');
      const record = await findAdoptableTerminal(terminalRef, root);
      if (!record) throw fault(404, 'There is no terminal to reattach.');
      const starting = (async () => {
        const session = await adoptHerdrTerminal(record, sessionLog(true), cols, rows).catch(() => null);
        if (!session) throw fault(409, 'This terminal could not be reattached.');
        const labelled = session.labels?.jk_agent;
        const manifest = typeof labelled === 'string' ? loadTrustedRegistry({ stateDir: stateDirectory }).byId.get(labelled) : null;
        const agent = manifest && manifest.source !== 'project' ? manifest.id : undefined;
        const approvalMode = session.labels?.jk_mode === 'auto' ? 'auto' : 'ask';
        const id = randomUUID();
        sessions.set(id, Object.assign(session, {
          id, rangeId, projectRoot: root, path: '', shell: record.argv?.[0] ?? (windows ? 'pwsh.exe' : '/bin/sh'),
          agent, terminalName: undefined, approvalMode, lastInputAt: 0, profileVersion: profileVersion(root),
        }));
        try {
          appendActivity(root, { agentId: agent ?? '', paneName: '', eventType: 'terminal.opened', detail: 'Reattached to a terminal that kept running after the window closed' });
        } catch {}
        return {
          id, path: '', shell: session.shell, agent: agent ?? null, terminalName: null, approvalMode,
          transport: session.transport, format: session.format, state: 'idle', terminalRef: session.name, adopted: true,
        };
      })();
      pendingTerminals.add(starting);
      try { return await starting; }
      finally { pendingTerminals.delete(starting); }
    },

    'tool.terminalList': () => [...sessions.values()].map((session) =>
      ({ id: session.id, path: session.path, shell: session.shell, active: session.active, transport: session.transport, format: session.format, state: terminalState(session),
        agent: session.agent ?? null, terminalName: session.terminalName ?? null,
        settingsStale: Boolean(session.active && session.agent && session.projectRoot && session.profileVersion !== undefined && session.profileVersion !== profileVersion(session.projectRoot)) })),
    'tool.terminalRead': ({ id, offset, tail }) => {
      const session = item(sessions, id, 'Terminal');
      const conversation = resolveSessionConversation(session);
      return { ...(tail ? { output: Buffer.from(session.log.tail(20 * 1024)).subarray(-20 * 1024).toString('utf8') } : session.log.read(offset)), active: session.active, format: session.format, state: terminalState(session), lastOutputAt: session.log.lastOutputAt, resume: session.log.resume, conversation, settingsStale: Boolean(session.active && session.agent && session.projectRoot && session.profileVersion !== undefined && session.profileVersion !== profileVersion(session.projectRoot)) };
    },
    'tool.terminalExport': ({ id, rangeId }) => {
      rangeRoot(rangeId);
      const session = item(sessions, id, 'Terminal');
      if (rangeId !== undefined && session.rangeId !== undefined && rangeId !== session.rangeId) {
        throw fault(404, 'Terminal is not in this Range.');
      }
      return redactExportedScrollback(session.log.tail(512 * 1024));
    },
    'tool.terminalInput': ({ id, text, submit = false }) => {
      const session = item(sessions, id, 'Terminal');
      if (!session.active) throw fault(409, 'Terminal is stopped.');
      if (typeof text !== 'string' || Buffer.byteLength(text) > 16384) throw fault(400, 'Terminal input is limited to 16 KiB.');
      session.lastInputAt = Date.now();
      session.input(text + (submit ? '\r' : ''));
      return { sent: true };
    },
    'tool.terminalKeys': ({ id, keys }) => {
      const session = item(sessions, id, 'Terminal');
      if (!session.active) throw fault(409, 'Terminal is stopped.');
      if (!Array.isArray(keys) || keys.length > 16 || !keys.every((key) => keyBytes.has(key))) throw fault(400, 'Invalid terminal keys.');
      if (session.transport !== 'herdr' && keys.some((key) => key !== 'enter')) throw fault(409, 'This shell supports submitted commands only.');
      session.lastInputAt = Date.now();
      session.input(keys.map((key) => keyBytes.get(key)).join(''));
      return { sent: true };
    },
    'tool.terminalResize': ({ id, cols, rows }) => {
      const session = item(sessions, id, 'Terminal');
      if (!session.active) throw fault(409, 'Terminal is stopped.');
      validateTerminalSize(cols, rows);
      session.resize(cols, rows);
      return { cols, rows };
    },
    'tool.terminalStop': async ({ id, rangeId }) => {
      const session = sessions.get(id);
      if (session && rangeId !== undefined && session.rangeId !== undefined && rangeId !== session.rangeId) throw fault(404, 'Terminal is not in this Range.');
      if (session) {
        resolveSessionConversation(session);
        if (session.conversation) persistConversationsToSavedLayout([session]);
        await session.stop();
        sessions.delete(id);
        try {
          appendActivity(session.projectRoot || rangeRoot(rangeId), {
            agentId: session.agent ?? '',
            paneName: session.terminalName ?? '',
            eventType: 'terminal.closed',
            detail: session.agent ? `Closed ${session.agent} terminal` : 'Closed shell terminal',
          });
        } catch {}
      }
      return { stopped: true };
    },

    'tool.savedLayoutsList': () => {
      const data = readSaved(savedLayoutsFile, { layouts: [] });
      const layouts = Array.isArray(data?.layouts) ? data.layouts : [];
      const userNames = new Set(layouts.map((entry) => String(entry?.name ?? '').toLowerCase()));
      const starters = listShippedStarterLayouts()
        .map((entry) => ({
          name: entry.name,
          description: entry.description,
          layout: paneShape(entry.layout),
          builtIn: true,
        }))
        .filter((entry) => !userNames.has(entry.name.toLowerCase()));
      const defaultStarter = loadShippedStarterLayout('flow-state');
      return takeNotice({
        layouts,
        starters,
        defaultLayout: defaultStarter ? paneShape(defaultStarter.layout) : null,
      });
    },
    'tool.savedLayoutSave': ({ name, layout }) => {
      const trimmed = typeof name === 'string' ? name.trim() : '';
      if (!trimmed || trimmed.length > 80 || /[\x00-\x1f]/.test(trimmed)) {
        throw fault(400, 'Enter a layout name between 1 and 80 characters.');
      }
      if (!layout || typeof layout !== 'object' || Array.isArray(layout)) {
        throw fault(400, 'Layout data is invalid.');
      }
      const data = readSaved(savedLayoutsFile, { layouts: [] });
      const layouts = Array.isArray(data?.layouts) ? data.layouts.slice() : [];
      const idx = layouts.findIndex((entry) => entry.name.toLowerCase() === trimmed.toLowerCase());
      const entry = { name: trimmed, layout, savedAt: new Date().toISOString() };
      if (idx >= 0) layouts[idx] = entry;
      else layouts.push(entry);
      save(savedLayoutsFile, { layouts });
      return takeNotice({ layouts });
    },
    'tool.savedLayoutDelete': ({ name }) => {
      const trimmed = typeof name === 'string' ? name.trim() : '';
      const data = readSaved(savedLayoutsFile, { layouts: [] });
      const layouts = (Array.isArray(data?.layouts) ? data.layouts : [])
        .filter((entry) => entry.name.toLowerCase() !== trimmed.toLowerCase());
      save(savedLayoutsFile, { layouts });
      return takeNotice({ layouts });
    },
    'tool.alertSoundSet': (input) => alertSoundStore.set(input),
    'tool.alertSoundGet': (input) => alertSoundStore.get(input),
    'tool.alertSoundDelete': (input) => alertSoundStore.delete(input),
    'tool.alertSoundList': () => alertSoundStore.list(),
    'tool.previewStart': async ({ path = '', mode = 'static', trusted = false, rangeId }) => {
      if (previews.size + startingPreview >= 4) throw fault(409, 'Close a preview before opening another.');
      if (!['static', 'node'].includes(mode)) throw fault(400, 'Choose static or Node preview mode.');
      const file = scoped(rangeRoot(rangeId), path);
      const directory = file.stat.isDirectory() ? file.path : dirname(file.path);
      let entry = file.stat.isDirectory() ? 'index.html' : basename(file.path);
      if (mode === 'node') {
        if (!trusted) throw fault(400, 'Confirm that you trust the Node preview module.');
        if (!file.stat.isFile() || !['.js', '.mjs', '.cjs'].includes(extname(file.path).toLowerCase())) {
          throw fault(400, 'Choose a JavaScript module that exports a default response handler.');
        }
      } else {
        const html = scoped(directory, entry);
        if (!html.stat.isFile() || !previewTypes.has(extname(entry).toLowerCase())) throw fault(400, 'Choose a supported preview file or a folder containing index.html.');
      }
      startingPreview += 1;
      try {
        const preview = await createPreview(file.path, directory, mode, entry);
        if (closing) {
          await preview.stop();
          throw fault(503, 'Workspace is closing.');
        }
        const id = randomUUID();
        previews.set(id, preview);
        return { id, url: preview.url, path: file.display, mode };
      } finally {
        startingPreview -= 1;
      }
    },
    'tool.previewRead': ({ id, offset }) => item(previews, id, 'Preview').log.read(offset),
    'tool.previewStop': async ({ id }) => {
      const preview = item(previews, id, 'Preview');
      await preview.stop();
      previews.delete(id);
      return { stopped: true };
    },
    'tool.browserCheck': async ({ id, selector, expected, clickSelector }) => {
      const preview = item(previews, id, 'Preview');
      const queries = [selector, clickSelector].filter((query) => query !== undefined);
      if (typeof selector !== 'string' || !queries.every((query) => typeof query === 'string' && query.length <= 300) ||
          (expected !== undefined && (typeof expected !== 'string' || expected.length > 4000))) {
        throw fault(400, 'Provide a CSS selector and optional expected text.');
      }
      await mkdir(stateDirectory, { recursive: true });
      const profile = await mkdtemp(join(stateDirectory, 'check-edge-'));
      let browser;
      try {
        try {
          browser = await browserSession(profile);
        } catch {
          browser = await browserSession(profile);
        }
        const previewOrigin = new URL(preview.url).origin;
        const outerCheck = async () => {
          if (await browser.evaluate('location.origin') !== previewOrigin) throw fault(403, 'Browser check left its workspace preview.');
        };
        await browser.cdp('Network.enable');
        await browser.cdp('Network.setBlockedURLs', { urls: ['http://*', 'https://*'], urlPatterns: [{ urlPattern: `${previewOrigin}/__jackalope_preview_updates*`, block: true }, { urlPattern: `${previewOrigin}/*`, block: false }, { urlPattern: 'http://*', block: true }, { urlPattern: 'https://*', block: true }] });
        await browser.cdp('Page.navigate', { url: preview.url });
        await browser.wait(`document.readyState === "complete" && location.origin === ${JSON.stringify(previewOrigin)}`, 'workspace preview to load');
        if (clickSelector) {
          await outerCheck();
          await browser.wait(`(() => { const el = document.querySelector(${JSON.stringify(clickSelector)}); if (!el) return false; const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0; })()`, 'click target');
          await browser.evaluate('new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))');
          await browser.clickElement(clickSelector);
          if (expected !== undefined) {
            for (let attempt = 0; attempt < 15; attempt += 1) {
              const current = await browser.evaluate(`document.querySelector(${JSON.stringify(selector)})?.textContent ?? ""`);
              if (typeof current === 'string' && current.includes(expected)) break;
              if (attempt === 3) await browser.clickElement(clickSelector);
              await new Promise((resolveWait) => setTimeout(resolveWait, 100));
            }
          }
        }
        await outerCheck();
        const text = await browser.evaluate(`document.querySelector(${JSON.stringify(selector)})?.textContent?.slice(0, 4000) ?? null`);
        const directory = join(stateDirectory, 'browser-evidence');
        await mkdir(directory, { recursive: true });
        const artifact = `browser-${randomUUID()}.json`;
        const pixels = Buffer.from(JSON.stringify({
          url: preview.url, text, expected: expected ?? null, selector, clickSelector: clickSelector ?? null,
          browserErrors: browser.errors.length, capturedAt: new Date().toISOString(),
        }, null, 2));
        await writeFile(join(directory, artifact), pixels, { flag: 'wx' });
        return {
          passed: text !== null && (expected === undefined || text.includes(expected)) && browser.errors.length === 0,
          text, url: preview.url, browserErrors: browser.errors.length, artifact,
          sha256: createHash('sha256').update(pixels).digest('hex'),
        };
      } finally {
        try {
          await browser?.close();
        } finally {
          if (/^check-edge-[a-z0-9]+$/i.test(basename(profile)) && dirname(profile) === resolve(stateDirectory)) {
            await rm(profile, { recursive: true, force: true, maxRetries: 4 }).catch(() => {});
          }
        }
      }
    },
    'tool.integration': async ({ kind: integration, operation = 'version' }) => {
      let command, argv;
      if (integration === 'git' && ['version', 'status'].includes(operation)) {
        if (!getGitCapability().available) {
          return { available: false, ok: false, output: GIT_MISSING_MESSAGE };
        }
        command = 'git';
        argv = operation === 'version' ? ['--version'] : ['--no-optional-locks', 'status', '--short', '--branch'];
      } else if (integration === 'cloudflare' && operation === 'version') {
        command = 'wrangler';
        argv = ['--version'];
      } else {
        throw fault(403, 'This integration command is outside the read-only workbench scope.');
      }
      const options = { cwd: workspace, timeout: 6000, maxBuffer: 128000, windowsHide: true };
      try {
        const result = windows && command === 'wrangler'
          ? await execute('pwsh.exe', ['-NoProfile', '-NonInteractive', '-WindowStyle', 'Hidden', '-Command', '& wrangler --version; exit $LASTEXITCODE'], options)
          : await execute(command, argv, options);
        return { available: true, ok: true, output: result.stdout.trim() };
      } catch (error) {
        if (integration === 'cloudflare' && command === 'wrangler') {
          return { available: false, ok: false, output: 'Wrangler CLI is unavailable. Install it locally to enable this integration.' };
        }
        return { available: error.code !== 'ENOENT', ok: false, output: String(error.stderr || error.message).trim() };
      }
    },
  };

  return {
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
      return { range, output: actions['tool.terminalRead']({ id: sessionId, tail: true }).output, diff };
    },
    async handle(action, input = {}) {
      if (closing && action !== 'app.shutdown' && action !== 'state.save') throw fault(503, 'Workspace is closing.');
      if (!Object.hasOwn(actions, action)) throw fault(404, 'Unknown workbench action.');
      return actions[action](input);
    },
    // keepTerminals: leave terminals running in the herdr daemon (used when the window is already gone).
    async close({ keepTerminals = false } = {}) {
      closing = true;
      await Promise.allSettled([
        ...(keepTerminals ? [] : [shutdown ??= stopTerminals()]),
        ...[...previews.values()].map((preview) => preview.stop()),
      ]);
      sessions.clear();
      previews.clear();
    },
  };
}
