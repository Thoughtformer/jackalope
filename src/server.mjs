import { execFile, spawn } from 'node:child_process';
import { createHash, randomUUID, timingSafeEqual } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { lstat, readdir, readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { homedir } from 'node:os';
import { basename, dirname, extname, join, relative, resolve } from 'node:path';
import { scoped, within } from './scoped-path.mjs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { BROWSER_LABELS as browserLabels, BROWSER_PATHS as browserPaths, findBrowserExecutable } from './browser-path.mjs';
import { createControl } from './control.mjs';
import { acquireInstanceLock } from './instance-lock.mjs';
import { loadTrustedRegistry } from './agent-registry.mjs';
import { addAccount, capAccount, listAccounts, removeAccount, renameAccount, setAccountFields } from './mux/accounts.mjs';
import { importReply } from './mux/handoff.mjs';
import { defaultAccountsFile } from './mux/router.mjs';
import * as providerAdapters from './providers.mjs';
import { openStore } from './store.mjs';
import { createUpdateChecker, defaultUpdateCachePath } from './update-check.mjs';
import { downloadAndStageUpdate, isSelfUpdateEligible } from './update-download.mjs';
import { UPDATE_PUBLIC_KEY } from './update-public-key.mjs';
import { APP_VERSION, detectInstallInfo, formatAboutDetails, formatGitUpdateCommands, resolveAgentHandbookPath, userDataDir } from './version.mjs';
import { getGitCapability } from './git-workspace.mjs';
import { createWorkbench } from './workbench.mjs';
import { prepareShowcaseEnvironment } from './showcase.mjs';

process.env.NoDefaultCurrentDirectoryInExePath = '1';

const root = fileURLToPath(new URL('../', import.meta.url));
const chatSkin = fileURLToPath(new URL('../browser-skin/', import.meta.url));
const checkFile = fileURLToPath(new URL('./check-baseline.mjs', import.meta.url));
const chatUrls = new Map([
  ['claude', 'https://claude.ai/new'], ['grok', 'https://grok.com/'],
  ['gemini', 'https://gemini.google.com/app'], ['chatgpt', 'https://chatgpt.com/'],
  ['muse-cli', 'https://muse.ai/'], ['dot', 'https://chatgpt.com/'],
]);
const extensionPages = { chrome: 'chrome://extensions', edge: 'edge://extensions' };
const system32 = join(process.env.SystemRoot || 'C:\\Windows', 'System32');
const providerRoles = new Map([['claude', 'reviewer'], ['grok', 'scout'], ['gemini', 'researcher'], ['chatgpt', 'reviewer'], ['muse-cli', 'reviewer'], ['dot', 'reviewer']]);
const chatNames = new Map([['muse-cli', 'muse.ai'], ['dot', 'Dot']]);
const execFileAsync = promisify(execFile);
const capHours = new Map([['1h', 1], ['5h', 5], ['tomorrow', 24]]);
const assets = new Map([
  ['/', ['index.html', 'text/html; charset=utf-8']],
  ['/status', ['status.html', 'text/html; charset=utf-8']],
  ['/status.mjs', ['status.mjs', 'text/javascript; charset=utf-8']],
  ['/app.mjs', ['app.mjs', 'text/javascript; charset=utf-8']],
  ['/app-helpers.mjs', ['app-helpers.mjs', 'text/javascript; charset=utf-8']],
  ['/app-dom.mjs', ['app-dom.mjs', 'text/javascript; charset=utf-8']],
  ['/app-onboarding-ui.mjs', ['app-onboarding-ui.mjs', 'text/javascript; charset=utf-8']],
  ['/app-setup.mjs', ['app-setup.mjs', 'text/javascript; charset=utf-8']],
  ['/app-about.mjs', ['app-about.mjs', 'text/javascript; charset=utf-8']],
  ['/style.css', ['style.css', 'text/css; charset=utf-8']],
  ['/ui-tools.mjs', ['ui-tools.mjs', 'text/javascript; charset=utf-8']],
  ['/panes-layout.mjs', ['panes-layout.mjs', 'text/javascript; charset=utf-8']],
  ['/panes-session.mjs', ['panes-session.mjs', 'text/javascript; charset=utf-8']],
  ['/panes-chat.mjs', ['panes-chat.mjs', 'text/javascript; charset=utf-8']],
  ['/pane-tree.mjs', ['pane-tree.mjs', 'text/javascript; charset=utf-8']],
  ['/context-meter.mjs', ['context-meter.mjs', 'text/javascript; charset=utf-8']],
  ['/terminal-theme.mjs', ['terminal-theme.mjs', 'text/javascript; charset=utf-8']],
  ['/terminal-roles.mjs', ['terminal-roles.mjs', 'text/javascript; charset=utf-8']],
  ['/agent-name.mjs', ['agent-name.mjs', 'text/javascript; charset=utf-8']],
  ['/muse-theme.mjs', ['muse-theme.mjs', 'text/javascript; charset=utf-8']],
  ['/pane-color.mjs', ['pane-color.mjs', 'text/javascript; charset=utf-8']],
  ['/terminal-media.mjs', ['terminal-media.mjs', 'text/javascript; charset=utf-8']],
  ['/terminal-feed.mjs', ['terminal-feed.mjs', 'text/javascript; charset=utf-8']],
  ['/paste-guard.mjs', ['paste-guard.mjs', 'text/javascript; charset=utf-8']],
  ['/away-digest.mjs', ['away-digest.mjs', 'text/javascript; charset=utf-8']],
  ['/alerts.mjs', ['alerts.mjs', 'text/javascript; charset=utf-8']],
  ['/run-time.mjs', ['run-time.mjs', 'text/javascript; charset=utf-8']],
  ['/keybindings.mjs', ['keybindings.mjs', 'text/javascript; charset=utf-8']],
  ['/pane-finder.mjs', ['pane-finder.mjs', 'text/javascript; charset=utf-8']],
  ['/pane-changes.mjs', ['pane-changes.mjs', 'text/javascript; charset=utf-8']],
  ['/pane-files.mjs', ['pane-files.mjs', 'text/javascript; charset=utf-8']],
  ['/pane-summary.mjs', ['pane-summary.mjs', 'text/javascript; charset=utf-8']],
  ['/pane-terminal.mjs', ['pane-terminal.mjs', 'text/javascript; charset=utf-8']],
  ['/pane-terminal-detect.mjs', ['pane-terminal-detect.mjs', 'text/javascript; charset=utf-8']],
  ['/agent-dialogs.mjs', ['agent-dialogs.mjs', 'text/javascript; charset=utf-8']],
  ['/team-logic.mjs', ['team-logic.mjs', 'text/javascript; charset=utf-8']],
  ['/team-watch.mjs', ['team-watch.mjs', 'text/javascript; charset=utf-8']],
  ['/guided-setup-logic.mjs', ['guided-setup-logic.mjs', 'text/javascript; charset=utf-8']],
  ['/first-run.mjs', ['first-run.mjs', 'text/javascript; charset=utf-8']],
  ['/guided-setup.mjs', ['guided-setup.mjs', 'text/javascript; charset=utf-8']],
  ['/pane-chat.mjs', ['pane-chat.mjs', 'text/javascript; charset=utf-8']],
  ['/pane-race.mjs', ['pane-race.mjs', 'text/javascript; charset=utf-8']],
  ['/pane-ledger.mjs', ['pane-ledger.mjs', 'text/javascript; charset=utf-8']],
  ['/project-team-dialog.mjs', ['project-team-dialog.mjs', 'text/javascript; charset=utf-8']],
  ['/stage-view.mjs', ['stage-view.mjs', 'text/javascript; charset=utf-8']],
  ['/theme-editor.mjs', ['theme-editor.mjs', 'text/javascript; charset=utf-8']],
  ['/window-chrome.mjs', ['window-chrome.mjs', 'text/javascript; charset=utf-8']],
  ['/jackalope.png', ['jackalope.png', 'image/png']],
  ['/assets/jackalope-leap.png', ['assets/jackalope-leap.png', 'image/png']],
  ['/assets/jackalope-mono-idle.png', ['assets/jackalope-mono-idle.png', 'image/png']],
  ['/assets/jackalope-mono-leap.png', ['assets/jackalope-mono-leap.png', 'image/png']],
  ['/assets/jackalope-run-sheet.png', ['assets/jackalope-run-sheet.png', 'image/png']],
  ['/assets/agents/codex.svg', ['assets/agents/codex.svg', 'image/svg+xml']],
  ['/assets/agents/claude.svg', ['assets/agents/claude.svg', 'image/svg+xml']],
  ['/assets/agents/gemini.svg', ['assets/agents/gemini.svg', 'image/svg+xml']],
  ['/assets/agents/agy.svg', ['assets/agents/agy.svg', 'image/svg+xml']],
  ['/assets/agents/grok.svg', ['assets/agents/grok.svg', 'image/svg+xml']],
  ['/assets/agents/muse.svg', ['assets/agents/muse.svg', 'image/svg+xml']],
  ['/assets/agents/muse-cli.svg', ['assets/agents/muse-cli.svg', 'image/svg+xml']],
  ['/vendor/xterm.mjs', ['vendor/xterm.mjs', 'text/javascript; charset=utf-8']],
  ['/vendor/addon-image.mjs', ['vendor/addon-image.mjs', 'text/javascript; charset=utf-8']],
  ['/vendor/xterm.css', ['vendor/xterm.css', 'text/css; charset=utf-8']],
]);

const terminalImageTypes = new Map([
  ['.png', 'image/png'], ['.jpg', 'image/jpeg'], ['.jpeg', 'image/jpeg'],
  ['.gif', 'image/gif'], ['.webp', 'image/webp'], ['.svg', 'image/svg+xml'],
  ['.bmp', 'image/bmp'], ['.ico', 'image/x-icon'],
]);

function resolveTerminalImage(rawPath, rangeRoot, allowedRoots) {
  if (typeof rawPath !== 'string' || !rawPath.trim() || rawPath.length > 1024) return null;
  let candidate = rawPath.trim().replace(/^["'`(<[]+|["'`>),.;:\]]+$/g, '');
  if (/^file:\/\//i.test(candidate)) {
    try { candidate = fileURLToPath(candidate); } catch { return null; }
  }
  const ext = extname(candidate).toLowerCase();
  const contentType = terminalImageTypes.get(ext);
  if (!contentType) return null;
  if (/^[\\/]{2}/.test(candidate)) return null;
  const target = resolve(rangeRoot, candidate);
  const root = allowedRoots.find((dir) => within(dir, target));
  if (!root) return null;
  try {
    const file = scoped(root, relative(root, target));
    if (!file.stat.isFile() || file.stat.size > 25_000_000) return null;
    return { path: file.path, contentType, name: basename(file.path) };
  } catch { return null; }
}

function tokenMatches(candidate, expected) {
  if (typeof candidate !== 'string' || typeof expected !== 'string') return false;
  const left = createHash('sha256').update(candidate).digest();
  return timingSafeEqual(left, createHash('sha256').update(expected).digest());
}

function chatError(message, statusCode = 400) {
  return Object.assign(new Error(message), { statusCode });
}

async function defaultBrowser() {
  const key = 'HKCU\\Software\\Microsoft\\Windows\\Shell\\Associations\\UrlAssociations\\https\\UserChoice';
  const { stdout } = await execFileAsync(join(system32, 'reg.exe'),
    ['query', key, '/v', 'ProgId'], { windowsHide: true }).catch(() => ({ stdout: '' }));
  const progId = stdout.match(/ProgId\s+REG_SZ\s+(\S+)/i)?.[1] ?? '';
  if (/^Brave/i.test(progId)) return 'brave';
  if (/^Chrome/i.test(progId)) return 'chrome';
  if (/^MSEdge/i.test(progId)) return 'edge';
  if (/^Chromium/i.test(progId)) return 'chromium';
  throw chatError('Your default browser cannot open isolated chat sessions here. Select an installed Chromium-based browser in Settings.');
}

function browserExecutable(browser) {
  return findBrowserExecutable({ browser, allowMissing: true });
}

async function closeProfileProcesses(profile) {
  if (!existsSync(join(profile, 'lockfile')) && !existsSync(join(profile, 'SingletonLock'))) return;
  const powershell = join(system32, 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const script = String.raw`
    $ErrorActionPreference = 'Stop'
    $profile = $env:JACKALOPE_CHAT_PROFILE.Replace('/', '\').TrimEnd('\')
    function Test-Profile($commandLine) {
      $arguments = [regex]::Matches($commandLine, '(?:[^\s"]|"[^"]*")+')
      for ($i = 1; $i -lt $arguments.Count; $i++) {
        $argument = $arguments[$i].Value.Replace('"', '')
        if ($argument.StartsWith('--user-data-dir=', [StringComparison]::OrdinalIgnoreCase) -and
            [string]::Equals($argument.Substring(16).Replace('/', '\').TrimEnd('\'), $profile, [StringComparison]::OrdinalIgnoreCase)) { return $true }
        if ($argument -ieq '--user-data-dir' -and $i + 1 -lt $arguments.Count -and
            [string]::Equals($arguments[$i + 1].Value.Replace('"', '').Replace('/', '\').TrimEnd('\'), $profile, [StringComparison]::OrdinalIgnoreCase)) { return $true }
      }
      return $false
    }
    function Test-ProfileProcess($entry) {
      return $entry.ProcessId -ne $PID -and $entry.ProcessId -ne $env:JACKALOPE_SERVER_PID -and
        $entry.Name -notin 'Jackalope.Desktop.exe', 'node.exe' -and $entry.CommandLine -and (Test-Profile $entry.CommandLine)
    }
    function Get-ProfileProcesses {
      Get-CimInstance Win32_Process | Where-Object { Test-ProfileProcess $_ }
    }
    function Wait-ProfileExit($processes, $milliseconds) {
      $timer = [Diagnostics.Stopwatch]::StartNew()
      foreach ($process in $processes) {
        $remaining = $milliseconds - [int]$timer.ElapsedMilliseconds
        if ($remaining -le 0) { break }
        try { [void]$process.WaitForExit($remaining) } catch {}
      }
    }
    $processes = @(Get-ProfileProcesses)
    if ($processes.Count -eq 0) { return }
    try {
      Add-Type -TypeDefinition @"
    using System;
    using System.Collections.Generic;
    using System.Runtime.InteropServices;
    public static class ChatWindows {
      delegate bool WindowCallback(IntPtr window, IntPtr state);
      [DllImport("user32.dll")] static extern bool EnumWindows(WindowCallback callback, IntPtr state);
      [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr window, out uint process);
      [DllImport("user32.dll")] static extern bool PostMessage(IntPtr window, uint message, IntPtr wp, IntPtr lp);
      public static void Close(uint[] pids) {
        var processes = new HashSet<uint>(pids);
        EnumWindows(delegate(IntPtr window, IntPtr state) {
          uint pid;
          GetWindowThreadProcessId(window, out pid);
          if (processes.Contains(pid)) PostMessage(window, 0x0010, IntPtr.Zero, IntPtr.Zero);
          return true;
        }, IntPtr.Zero);
      }
    }
"@
      [ChatWindows]::Close([uint[]]$processes.ProcessId)
    } catch {}
    $running = @(Get-Process -Id $processes.ProcessId -ErrorAction SilentlyContinue)
    Wait-ProfileExit $running 3000
    $remainingProcesses = @(Get-ProfileProcesses | Sort-Object { $_.CommandLine -match ' --type=' })
    if ($remainingProcesses.Count) {
      $running = @(Get-Process -Id $remainingProcesses.ProcessId -ErrorAction SilentlyContinue)
      foreach ($entry in $remainingProcesses) {
        try {
          $current = Get-CimInstance Win32_Process -Filter "ProcessId = $($entry.ProcessId)"
          if ($current -and $current.CreationDate -eq $entry.CreationDate -and (Test-ProfileProcess $current)) {
            Stop-Process -Id $current.ProcessId -Force -ErrorAction SilentlyContinue
          }
        } catch {}
      }
      Wait-ProfileExit $running 2000
    }
  `;
  await execFileAsync(powershell, ['-NoProfile', '-NonInteractive', '-WindowStyle', 'Hidden', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')], {
    env: { ...process.env, JACKALOPE_CHAT_PROFILE: profile, JACKALOPE_SERVER_PID: String(process.pid) },
    windowsHide: true,
    timeout: 10_000,
  }).catch(() => {});
}

function logBrowserLaunchFailure(account, message) {
  const directory = join(root, '.jackalope');
  const path = join(directory, 'chat-dock.log');
  try {
    mkdirSync(directory, { recursive: true });
    const lines = existsSync(path) ? readFileSync(path, 'utf8').trimEnd().split(/\r?\n/).filter(Boolean) : [];
    lines.push(`${new Date().toISOString()} ${account} launch fail ${message}`);
    writeFileSync(path, lines.slice(-200).join('\n') + '\n');
  } catch {}
}

async function openBrowserProfile(browser, profile, url, profileStore, compact = false, dock = false) {
  const executable = browserExecutable(browser);
  if (!executable) throw chatError('Browser version is incompatible or the browser is unavailable. Please update your browser or select another supported browser.', 404);
  const args = profileStore ? [`--user-data-dir=${profileStore}`] : [`--profile-directory=${profile}`];
  if (profileStore) {
    mkdirSync(profileStore, { recursive: true });
    await closeProfileProcesses(profileStore);
    args.push('--no-first-run', '--no-default-browser-check', '--disable-session-crashed-bubble', '--disable-background-mode');
    if (!extensionPages[browser]) args.push(`--load-extension=${resolve(chatSkin)}`);
  }
  if (dock) args.push('--new-window', '--window-position=-25000,-25000');
  else if (!compact && url.startsWith('https://')) args.push('--new-window');
  const fullArgs = [...args, dock || compact ? `--app=${url}` : url];
  const env = { ...process.env };
  delete env.JACKALOPE_API_TOKEN;
  return new Promise((done, fail) => {
    // GUI browser executable: windowsHide: false is required so Windows does not pass SW_HIDE
    // in STARTUPINFO, which hides the Chromium/Edge top-level window from window discovery.
    const child = spawn(executable, fullArgs, {
      detached: true, stdio: 'ignore', env, windowsHide: false,
    });
    child.once('error', fail);
    child.once('spawn', () => {
      child.unref();
      done({ pid: child.pid, executable, args: fullArgs });
    });
  });
}

async function chatPackets(workspace) {
  const root = join(workspace, '.agent', 'handoffs');
  const folders = await readdir(root, { withFileTypes: true }).catch((error) => {
    if (error.code === 'ENOENT') return [];
    throw error;
  });
  const packets = [];
  for (const folder of folders) {
    if (!folder.isDirectory() || !/^[\w-]+$/.test(folder.name)) continue;
    const dir = join(root, folder.name);
    const entries = await readdir(dir, { withFileTypes: true });
    const byName = new Map(entries.map((entry) => [entry.name, entry]));
    for (const entry of entries) {
      const name = entry.name.match(/^(\d+-([\w-]+))\.packet\.md$/);
      if (!entry.isFile() || !name) continue;
      const statusFile = `${name[1]}.status`;
      if (!byName.get(statusFile)?.isFile()) continue;
      const status = (await readFile(join(dir, statusFile), 'utf8')).trim();
      packets.push({ id: `${folder.name}/${entry.name}`, accountId: name[2], status });
    }
  }
  return packets;
}

function send(response, status, body, contentType = 'application/json; charset=utf-8') {
  response.writeHead(status, {
    'Content-Type': contentType,
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    'Content-Security-Policy': "default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; img-src 'self' data:; base-uri 'none'; object-src 'none'; frame-ancestors 'none'; form-action 'self'; frame-src http://127.0.0.1:*",
  });
  response.end(contentType.startsWith('application/json') ? JSON.stringify(body) : body);
}

async function readInput(request, limit) {
  if (Number(request.headers['content-length']) > limit) {
    request.resume();
    throw Object.assign(new Error('Request body is too large'), { statusCode: 413 });
  }
  let body = '';
  request.setEncoding('utf8');
  for await (const chunk of request) {
    body += chunk;
    if (body.length > limit) throw Object.assign(new Error('Request body is too large'), { statusCode: 413 });
  }
  try {
    const value = JSON.parse(body);
    if (value === null || typeof value !== 'object' || Array.isArray(value)) throw new Error();
    return value;
  } catch {
    throw Object.assign(new Error('A JSON object is required'), { statusCode: 400 });
  }
}

function runBaselineCheck() {
  const child = spawn(process.execPath, [checkFile], { cwd: root, windowsHide: true });
  let output = '';
  let timedOut = false;
  const capture = (chunk) => { output = (output + chunk).slice(-16000); };
  child.stdout.setEncoding('utf8').on('data', capture);
  child.stderr.setEncoding('utf8').on('data', capture);
  child.once('error', (error) => capture(`\nCould not start the baseline check: ${error.message}`));
  const timeout = setTimeout(() => {
    timedOut = true;
    child.kill();
  }, 12000);
  const result = new Promise((resolveResult) => {
    child.once('close', (code) => {
      clearTimeout(timeout);
      if (timedOut) capture('\nBaseline check timed out');
      resolveResult({ exitCode: timedOut ? null : code, output });
    });
  });
  return { child, result };
}

let serverFaultHandlersInstalled = false;
function installServerFaultHandlers() {
  if (serverFaultHandlersInstalled || process.env.NODE_TEST_CONTEXT) return;
  serverFaultHandlersInstalled = true;
  process.on('unhandledRejection', (reason) => {
    console.error('Workspace server unhandled rejection:', reason);
  });
  process.on('uncaughtException', (error) => {
    console.error('Workspace server uncaught exception:', error);
    process.exit(1);
  });
}

export async function startWorkspace({
  port = 4177, stateDirectory = join(root, '.jackalope'), workspaceRoot = root, adapters = providerAdapters,
  muxAccountsFile = defaultAccountsFile(), openChatProfile = openBrowserProfile,
  appRoot = root, updateFetch, updateDownloadFetch, updateCacheFile, updatePublicKey = UPDATE_PUBLIC_KEY,
  updateUserDataDir, currentVersion = APP_VERSION, quotaPollMs,
  // Screenshot capture passes simulated terminals here.
  startTerminal = null,
  showcase = process.env.JACKALOPE_SHOWCASE === '1',
  dataDir = process.env.JACKALOPE_SHOWCASE_DATA_DIR,
  showcaseProject = process.env.JACKALOPE_SHOWCASE_PROJECT,
  resetShowcase = process.env.JACKALOPE_RESET_SHOWCASE === '1',
  // The desktop host's process id. If it disappears (crash, force-quit) this server
  // would otherwise run on unseen, holding the instance lock and its port.
  hostPid = Number(process.env.JACKALOPE_HOST_PID),
  hostWatchMs = 5_000,
  hostDrainMaxMs = 2 * 60 * 60 * 1000,
  onHostGone,
} = {}) {
  installServerFaultHandlers();
  process.env.NoDefaultCurrentDirectoryInExePath = '1';
  const showcaseMode = Boolean(showcase);
  if (showcaseMode) {
    const isolated = prepareShowcaseEnvironment({ dataDir, showcaseProject, reset: resetShowcase });
    stateDirectory = isolated.stateDirectory;
    workspaceRoot = isolated.projectDir;
    muxAccountsFile = isolated.muxAccountsFile;
    updateCacheFile = isolated.updateCacheFile;
  }
  mkdirSync(stateDirectory, { recursive: true });
  const instanceLock = acquireInstanceLock(stateDirectory);
  const store = openStore(join(stateDirectory, 'workspace.db'));
  const updateChecker = createUpdateChecker({
    currentVersion,
    cacheFile: updateCacheFile ?? defaultUpdateCachePath(),
    ...(updateFetch ? { fetchFn: updateFetch } : {}),
  });
  let updateDownloadState = {
    state: 'idle',
    version: null,
    stage: null,
    bytesDownloaded: 0,
    totalBytes: null,
    percent: null,
    error: null,
    pending: null,
  };
  let updateDownloadPromise = null;
  let installInfoPromise = null;
  const getInstallInfo = () => {
    installInfoPromise ??= detectInstallInfo(appRoot);
    return installInfoPromise;
  };
  const control = createControl({
    root: workspaceRoot,
    stateDirectory,
    base: store,
    adapters,
    ...(quotaPollMs === undefined ? {} : { quotaPollMs }),
    terminalHandoff: (input) => workbench.terminalHandoff(input),
    openSignInTerminal: async ({ commandText, submit = false }) => {
      const started = await workbench.handle('tool.terminalStart', {});
      if (started?.id && commandText) {
        workbench.handle('tool.terminalInput', { id: started.id, text: commandText, submit: Boolean(submit) });
      }
      return started;
    },
  });
  // Agent id -> why it is unavailable, so a role's backup can take over. Agents map to providers.
  const unavailableAgents = () => {
    const blocked = control.unavailableProviders();
    const out = {};
    for (const agent of loadTrustedRegistry({ stateDir: stateDirectory }).agents) {
      if (blocked[agent.providerId]) out[agent.id] = blocked[agent.providerId];
    }
    return out;
  };
  const cliAppRoot = existsSync(join(appRoot, 'bin', 'jackalope.mjs')) ? appRoot : root;
  const workbench = createWorkbench({ root: workspaceRoot, stateDirectory, appRoot: cliAppRoot, getJobs: () => control.snapshot().jobs, getUnavailable: unavailableAgents,
    // Discovery files Antigravity under its older provider name.
    getModels: (agent) => control.snapshot().providers.find((provider) => provider.id === (agent === 'agy' ? 'gemini' : agent))?.modelDetails ?? [], seedLayouts: true, startTerminal });
  const running = new Map();
  const openingProfiles = new Set();
  let closePromise;
  let exitScheduled = false;
  let origin;
  // Cookies ignore ports, and desktop windows share one WebView2 profile, so a
  // fixed name lets a second instance overwrite the first one's session token.
  let cookieName = 'jackalope_session';
  const apiToken = process.env.JACKALOPE_API_TOKEN || randomUUID();
  const sessionId = randomUUID();
  let bootstrapNonce = randomUUID();
  const readCookie = (request, name) => {
    const raw = request.headers.cookie;
    if (!raw) return null;
    for (const part of raw.split(';')) {
      const eq = part.indexOf('=');
      if (eq < 0) continue;
      if (part.slice(0, eq).trim() === name) return part.slice(eq + 1).trim();
    }
    return null;
  };
  const server = createServer(async (request, response) => {
    try {
      if (!origin || request.headers.host !== new URL(origin).host) {
        return send(response, 403, { error: 'Use the local workspace address' });
      }
      const url = new URL(request.url, origin);
      const { pathname } = url;
      // Requests that arrive while shutting down would hit closed databases.
      if (closePromise && pathname.startsWith('/api/')) return send(response, 503, { error: 'Workspace is closing.' });
      if (request.method === 'GET' && pathname === '/auth') {
        const nonce = url.searchParams.get('n');
        if (!bootstrapNonce || !nonce || nonce !== bootstrapNonce) {
          return send(response, 403, { error: 'Invalid or expired bootstrap link' });
        }
        bootstrapNonce = null;
        response.writeHead(302, {
          location: '/',
          'set-cookie': `${cookieName}=${sessionId}; HttpOnly; SameSite=Strict; Path=/`,
          'cache-control': 'no-store',
        });
        response.end();
        return;
      }
      if (request.method === 'GET' && assets.has(pathname)) {
        const [file, contentType] = assets.get(pathname);
        const raw = readFileSync(new URL(`../public/${file}`, import.meta.url));
        return send(response, 200, raw, contentType);
      }
      if (pathname.startsWith('/api/')) {
        const headerToken = request.headers['x-jackalope-token'];
        const cookieToken = readCookie(request, cookieName);
        const cookieOk = tokenMatches(cookieToken, sessionId);
        const fetchSite = request.headers['sec-fetch-site'];
        const cookieOriginOk = (fetchSite === undefined || fetchSite === 'same-origin' || fetchSite === 'none')
          && (request.headers.origin === undefined || request.headers.origin === origin);
        if (!tokenMatches(headerToken, apiToken) && !(cookieOk && cookieOriginOk)) {
          return send(response, 403, { error: 'Missing or invalid workspace token' });
        }
      }
      if (request.method === 'GET' && pathname === '/api/terminal-image') {
        const rawPath = url.searchParams.get('path') ?? '';
        const rangeId = url.searchParams.get('rangeId') ?? '';
        const rangeRoot = workbench.rangeRoot(rangeId || undefined);
        const home = homedir();
        const allowedRoots = [
          rangeRoot,
          join(home, '.gemini'),
          join(home, '.codex'),
          join(home, '.claude'),
          join(home, '.grok'),
        ];
        const resolved = resolveTerminalImage(rawPath, rangeRoot, allowedRoots);
        if (!resolved) return send(response, 404, { error: 'Image not found' });
        const headers = {
          'content-type': resolved.contentType,
          'cache-control': 'no-store',
          'x-content-type-options': 'nosniff',
          'content-security-policy': "default-src 'none'; sandbox",
        };
        if (url.searchParams.get('download') === '1' || resolved.contentType === 'image/svg+xml') {
          const name = encodeURIComponent(resolved.name).replaceAll("'", '%27').replaceAll('(', '%28').replaceAll(')', '%29').replaceAll('*', '%2A');
          headers['content-disposition'] = `attachment; filename*=UTF-8''${name}`;
        }
        response.writeHead(200, headers);
        response.end(readFileSync(resolved.path));
        return;
      }
      if (request.method === 'GET' && (pathname === '/api/docs/welcome' || pathname === '/api/docs/guide')) {
        const docName = pathname.endsWith('/welcome') ? 'WELCOME.md' : 'GUIDE.md';
        const docPath = join(root, 'docs', docName);
        const markdown = existsSync(docPath) ? readFileSync(docPath, 'utf8') : '';
        return send(response, 200, { version: APP_VERSION, name: docName, markdown });
      }
      if (request.method === 'GET' && pathname === '/api/about') {
        const [install, herdr] = await Promise.all([
          getInstallInfo(),
          workbench.handle('tool.herdrVersion', {}).catch(() => ({ version: null })),
        ]);
        const appUserDataDir = updateUserDataDir ?? userDataDir();
        const backupsDir = dirname(muxAccountsFile);
        const selfUpdateAvailable = isSelfUpdateEligible({
          installType: install.type,
          publicKey: updatePublicKey,
          hostPid,
        });
        const about = {
          version: currentVersion,
          install,
          selfUpdateAvailable,
          nodeVersion: process.version,
          gitVersion: getGitCapability().version || null,
          herdrVersion: herdr?.version || null,
          settingsDir: stateDirectory,
          userDataDir: appUserDataDir,
          backupsDir,
          agentHandbookPath: resolveAgentHandbookPath(),
          gitUpdateCommands: install.type === 'git' ? formatGitUpdateCommands(install.repoPath) : [],
        };
        return send(response, 200, {
          ...about,
          copyText: formatAboutDetails(about),
        });
      }
      if (request.method === 'GET' && pathname === '/api/workspace') {
        return send(response, 200, store.snapshot());
      }
      if (request.method === 'GET' && pathname === '/api/status') {
        const changesRes = await workbench.handle('tool.changes', {});
        const ledger = await control.handle('ledger.timeline', { days: 7 });
        const { agents } = await control.handle('agents.list', {});
        return send(response, 200, {
          project: basename(workspaceRoot),
          gitAvailable: getGitCapability().available,
          gitRepository: Boolean(changesRes?.repository),
          changes: changesRes?.changes ?? [],
          ledger,
          agents,
          updatedAt: new Date().toISOString(),
        });
      }
      if (request.method === 'GET' && pathname === '/api/control') {
        const chatBrowsers = [...browserPaths.keys()].filter(browserExecutable)
          .map((id) => ({ id, label: browserLabels[id] }));
        return send(response, 200, { ...control.snapshot(), chatBrowsers, showcase: showcaseMode });
      }
      if (request.method === 'GET' && pathname === '/api/mux-chat') {
        const accounts = (await listAccounts(muxAccountsFile))
          .filter((account) => account.surface === 'chat-manual' && chatUrls.has(account.provider))
          .map(({ id, label, role, provider, browser_profile, capped_until, browser, tier, color }) =>
            ({ id, label, role, provider, browser_profile, capped_until, browser, tier, color }));
        return send(response, 200, { accounts, packets: await chatPackets(workspaceRoot) });
      }
      if (request.method === 'POST') {
        if (closePromise) return send(response, 503, { error: 'Workspace is closing.' });
        if (request.headers.origin !== origin || request.headers['content-type'] !== 'application/json') {
          return send(response, 403, { error: 'Use the workspace to submit changes' });
        }
        const input = await readInput(request, pathname === '/api/control' ? 7_000_000 : 30_000);
        if (closePromise) return send(response, 503, { error: 'Workspace is closing.' });
        if (pathname === '/api/mux-chat') {
          if (input.action === 'add') {
            if (!chatUrls.has(input.provider)) throw chatError('Select a supported chat provider.');
            if (!['free', 'paid'].includes(input.tier ?? 'free')) throw chatError('Choose a valid plan.');
            const requestedRole = typeof input.role === 'string' && input.role.trim() ? input.role.trim() : null;
            if (requestedRole && !/^[a-z][a-z0-9_-]{0,31}$/.test(requestedRole)) {
              throw chatError('Choose a valid chat role.');
            }
            const accounts = await listAccounts(muxAccountsFile);
            let number = accounts.filter((account) => account.provider === input.provider && account.surface === 'chat-manual').length + 1;
            const name = chatNames.get(input.provider) ?? input.provider;
            while (accounts.some((account) => account.label === `${name} ${number}`)) number += 1;
            const customLabel = typeof input.label === 'string' ? input.label.trim() : '';
            const label = customLabel && customLabel.length <= 80 && !/[\x00-\x1f]/.test(customLabel)
              ? customLabel
              : `${name} ${number}`;
            const id = `${input.provider}-${randomUUID()}`;
            await addAccount(muxAccountsFile, {
              id, provider: input.provider, role: requestedRole ?? providerRoles.get(input.provider), label,
              tier: input.tier ?? 'free', color: '', surface: 'chat-manual', browser_profile: `mux-managed-${id}`,
            });
            return send(response, 201, { id });
          }
          if (input.action === 'set') {
            if (typeof input.account !== 'string' || !await setAccountFields(muxAccountsFile, input.account, { color: input.color, tier: input.tier })) {
              throw chatError('Chat account was not found.', 404);
            }
            return send(response, 200, { ok: true });
          }
          if (input.action === 'remove') {
            if (typeof input.account !== 'string' || !await removeAccount(muxAccountsFile, input.account)) {
              throw chatError('Chat account was not found.', 404);
            }
            return send(response, 200, { ok: true });
          }
          if (input.action === 'rename') {
            if (typeof input.label !== 'string' || !input.label.trim() || input.label.trim().length > 80 || /[\x00-\x1f]/.test(input.label.trim())) {
              throw chatError('Enter a name of 1 to 80 characters.');
            }
            if (typeof input.account !== 'string' || !await renameAccount(muxAccountsFile, input.account, input.label)) {
              throw chatError('Chat account was not found.', 404);
            }
            return send(response, 200, { ok: true });
          }
          if (input.action === 'open' || input.action === 'cap') {
            const accounts = (await listAccounts(muxAccountsFile)).filter((entry) => entry.surface === 'chat-manual');
            const account = accounts.find((entry) => entry.id === input.account);
            if (!account || !chatUrls.has(account.provider)) throw chatError('Chat account was not found.', 404);
            if (input.action === 'cap') {
              const hours = capHours.get(input.duration);
              if (!hours) throw chatError('Select a cap duration.');
              await capAccount(muxAccountsFile, account.id, new Date(Date.now() + hours * 3_600_000).toISOString());
            } else {
              const dock = input.dock === true;
              const profile = account.browser_profile;
              const validAccountId = /^[\w-]+$/.test(account.id);
              const managed = validAccountId && (dock || profile === `mux-managed-${account.id}`);
              if (dock && !validAccountId) {
                throw chatError('This chat account has an invalid ID and cannot be docked.');
              }
              if (!dock && !managed) {
                if (typeof profile !== 'string' || !/^[a-z\d][a-z\d _-]*$/i.test(profile)) {
                  throw chatError('Select a supported browser and configure an account profile directory.');
                }
                if (accounts.some((entry) => entry !== account && entry.provider === account.provider
                  && typeof entry.browser_profile === 'string' && entry.browser_profile.toLowerCase() === profile.toLowerCase())) {
                  throw chatError('Accounts for the same provider need distinct browser profile directories.');
                }
              }
              const preference = control.snapshot().preferences.chatBrowser;
              const install = input.skin === true;
              const rawOrder = install
                ? [browserPaths.has(preference) ? preference : 'default']
                : (browserPaths.has(preference)
                  ? [preference, 'edge', 'chrome', 'default']
                  : ['default', 'edge', 'chrome']);
              const candidates = [];
              let lastError = null;
              for (const choice of rawOrder) {
                let resolvedBrowser = choice;
                if (choice === 'default') {
                  try { resolvedBrowser = await defaultBrowser(); } catch (error) {
                    lastError = error;
                    continue;
                  }
                }
                if (browserPaths.has(resolvedBrowser) && !candidates.includes(resolvedBrowser)) {
                  candidates.push(resolvedBrowser);
                }
              }
              if (!candidates.length) {
                throw lastError ?? chatError('No supported Chromium-based browser (Edge, Chrome, Brave, or Chromium) was found. Install Edge or Chrome and try again.', 404);
              }
              const attempts = [];
              for (const browser of candidates) {
                const profileStore = managed ? resolve(stateDirectory, 'chat-profiles', browser, account.id) : undefined;
                const extensions = extensionPages[browser];
                if (install && !extensions) throw chatError('This browser loads the skin when the chat opens.');
                const key = profileStore ?? profile;
                if (openingProfiles.has(key)) throw chatError('Wait for this chat browser to open.', 409);
                openingProfiles.add(key);
                try {
                  const targetUrl = install ? extensions : chatUrls.get(account.provider);
                  const launched = await openChatProfile(browser, profile, targetUrl,
                    profileStore, !install && input.compact === true, dock);
                  const pid = typeof launched === 'object' && launched !== null ? launched.pid : launched;
                  const executable = typeof launched === 'object' && launched !== null && typeof launched.executable === 'string'
                    ? launched.executable
                    : browserExecutable(browser);
                  const launchArgs = typeof launched === 'object' && launched !== null && Array.isArray(launched.args)
                    ? launched.args
                    : [];
                  return send(response, 200, {
                    ok: true,
                    pid,
                    browser,
                    executable,
                    args: launchArgs,
                    url: targetUrl,
                    profileStore,
                    skinPath: extensions ? resolve(chatSkin) : undefined,
                  });
                } catch (error) {
                  const message = error.message.replace(/[\r\n]+/g, ' ').trim();
                  attempts.push(`${browserLabels[browser] ?? browser}: ${message}`);
                  lastError = error;
                } finally {
                  openingProfiles.delete(key);
                }
              }
              const summary = attempts.length > 1
                ? `Could not launch any supported chat browser (${attempts.join('; ')}).`
                : (lastError?.message ?? 'Could not launch a supported chat browser.').replace(/[\r\n]+/g, ' ').trim();
              if (!dock && !install && input.compact !== true) {
                logBrowserLaunchFailure(account.id.replace(/[\r\n]+/g, ' '), summary);
              }
              throw chatError(summary, lastError?.statusCode ?? 500);
            }
            return send(response, 200, { ok: true });
          }
          if (input.action !== 'read' && input.action !== 'import') throw chatError('Unknown chat action.');
          const packet = (await chatPackets(workspaceRoot)).find((entry) => entry.id === input.packet);
          if (!packet) throw chatError('Packet was not found.', 404);
          const file = join(workspaceRoot, '.agent', 'handoffs', packet.id);
          if (input.action === 'read') {
            let reply = '';
            if (['replied', 'applied'].includes(packet.status)) {
              const replyFile = file.replace(/\.packet\.md$/, '.reply.md');
              const entry = await lstat(replyFile).catch((error) => {
                if (error.code === 'ENOENT') return null;
                throw error;
              });
              if (entry?.isFile()) reply = await readFile(replyFile, 'utf8');
            }
            return send(response, 200, { text: await readFile(file, 'utf8'), reply });
          }
          if (typeof input.reply !== 'string' || !input.reply.trim() || !['composed', 'sent'].includes(packet.status)) {
            throw chatError('Select a packet awaiting a reply and paste the reply.');
          }
          const result = await importReply(workspaceRoot, file, input.reply);
          return send(response, 200, { offer: result.offer, needsHuman: result.needsHuman });
        }
        if (pathname === '/api/update/status') {
          const install = await getInstallInfo();
          const selfUpdateAvailable = isSelfUpdateEligible({
            installType: install.type,
            publicKey: updatePublicKey,
            hostPid,
          });
          const runningJobs = (control.snapshot().jobs || [])
            .filter((j) => j.status === 'running' || j.status === 'queued')
            .map((j) => ({ id: j.id, task: j.task, owner: j.owner || j.provider || 'agent', status: j.status }));
          return send(response, 200, { ...updateDownloadState, selfUpdateAvailable, runningJobs });
        }
        if (pathname === '/api/update/download') {
          const install = await getInstallInfo();
          if (!isSelfUpdateEligible({ installType: install.type, publicKey: updatePublicKey, hostPid })) {
            const reason = install.type !== 'zip'
              ? 'One-click update is only available for release ZIP installs. Use git pull for a git clone.'
              : !updatePublicKey?.trim()
                ? 'One-click updates are not enabled in this build.'
                : 'One-click update is only available from the Jackalope desktop app.';
            return send(response, 403, { error: reason });
          }
          if (updateDownloadPromise) {
            return send(response, 202, { ...updateDownloadState });
          }
          const targetVersion = (typeof input.version === 'string' && input.version.trim())
            ? input.version.trim()
            : updateChecker.status().latestVersion;
          if (!targetVersion) {
            return send(response, 400, { error: 'No newer release version is available to download.' });
          }
          updateDownloadState = {
            state: 'downloading',
            version: targetVersion,
            stage: 'verifying',
            bytesDownloaded: 0,
            totalBytes: null,
            percent: 0,
            error: null,
            pending: null,
          };
          updateDownloadPromise = downloadAndStageUpdate({
            version: targetVersion,
            currentVersion,
            appDir: appRoot,
            userDataDirectory: updateUserDataDir ?? userDataDir(),
            publicKey: updatePublicKey,
            ...(updateDownloadFetch ? { fetchFn: updateDownloadFetch } : {}),
            onProgress: (progress) => {
              updateDownloadState = {
                ...updateDownloadState,
                state: progress.stage === 'verifying' ? 'verifying' : 'downloading',
                stage: progress.stage,
                bytesDownloaded: progress.bytesDownloaded ?? updateDownloadState.bytesDownloaded,
                totalBytes: progress.totalBytes ?? updateDownloadState.totalBytes,
                percent: progress.percent ?? updateDownloadState.percent,
              };
            },
          }).then((pending) => {
            updateDownloadState = {
              state: 'ready',
              version: pending.version,
              stage: 'ready',
              bytesDownloaded: updateDownloadState.bytesDownloaded,
              totalBytes: updateDownloadState.totalBytes,
              percent: 100,
              error: null,
              pending,
            };
          }).catch((error) => {
            updateDownloadState = {
              state: 'error',
              version: targetVersion,
              stage: 'error',
              bytesDownloaded: 0,
              totalBytes: null,
              percent: null,
              error: error instanceof Error ? error.message : String(error),
              pending: null,
            };
          }).finally(() => {
            updateDownloadPromise = null;
          });
          return send(response, 202, { ...updateDownloadState });
        }
        if (pathname === '/api/control') {
          if (typeof input.action !== 'string') return send(response, 400, { error: 'Action is required' });
          if (input.action === 'tool.stageViewGet') delete input.now; // only tests may set the archive clock
          if (input.action === 'app.updateCheck') {
            const enabled = control.snapshot().preferences.checkForUpdates !== false;
            const status = await updateChecker.check({ enabled, force: input.force === true });
            return send(response, 200, { result: { ...status, enabled } });
          }
          if (input.action === 'app.dismissUpdate') {
            const enabled = control.snapshot().preferences.checkForUpdates !== false;
            const status = updateChecker.dismiss(input.version);
            return send(response, 200, { result: { ...status, enabled } });
          }
          const chatBrowser = input.preferences?.chatBrowser;
          if (input.action === 'preference.save' && chatBrowser !== undefined && chatBrowser !== control.snapshot().preferences.chatBrowser &&
            chatBrowser !== 'default' && (!browserPaths.has(chatBrowser) || !browserExecutable(chatBrowser))) {
            return send(response, 400, { error: 'Choose an installed chat browser.' });
          }
          const inWorkbench = input.action.startsWith('tool.') || input.action === 'state.save' ||
            input.action === 'state.load' || input.action === 'app.shutdown';
          const result = inWorkbench
            ? await workbench.handle(input.action, input)
            : await control.handle(input.action, input);
          send(response, 200, { result });
          if (input.action === 'app.shutdown' && !exitScheduled) {
            exitScheduled = true;
            setTimeout(() => process.exit(0), 300);
          }
          return;
        }
        if (pathname === '/api/notes') return send(response, 201, store.addNote(input.text));
        if (pathname === '/api/jobs') return send(response, 201, store.createJob(input.noteId));
        const runRoute = pathname.match(/^\/api\/jobs\/([a-f0-9-]+)\/baseline-check$/i);
        if (runRoute) {
          if (running.size) return send(response, 409, { error: 'A baseline check is already running' });
          const job = store.startJob(runRoute[1]);
          const check = runBaselineCheck();
          const finished = check.result.then((result) => {
            if (!closePromise) store.finishJob(job.id, result);
          }).catch((error) => {
            console.error(`Unable to save job result ${job.id}:`, error);
          }).finally(() => running.delete(job.id));
          running.set(job.id, { child: check.child, finished });
          return send(response, 202, job);
        }
      }
      return send(response, 404, { error: 'Route not found' });
    } catch (error) {
      if (!error.statusCode) console.error('Workspace request failed:', error);
      if (!response.headersSent) {
        const blocked = error.path && (['EACCES', 'EPERM', 'EROFS', 'ENOSPC'].includes(error.code) || (error.code === 'ENOENT' && error.syscall === 'mkdir'));
        const body = { error: error.statusCode ? error.message
          : blocked ? `Jackalope could not write to ${error.path} (${error.code}). Check that the drive has space and that you can create files there, then try again.`
            : 'Workspace request failed' };
        if (error.statusCode && typeof error.code === 'string') body.code = error.code;
        if (error.statusCode && error.activeRun && typeof error.activeRun === 'object') body.activeRun = error.activeRun;
        send(response, error.statusCode ?? 500, body);
      }
    }
  });

  try {
    await new Promise((resolveListen, reject) => {
      server.once('error', reject);
      server.listen(port, '127.0.0.1', resolveListen);
    });
    // Only the primary instance may recover: a second instance sharing this state
    // directory would otherwise mark the first one's live jobs interrupted.
    if (instanceLock.primary) {
      store.recoverInterrupted();
      control.recover();
    }
    origin = `http://127.0.0.1:${server.address().port}`;
    cookieName = `jackalope_session_${server.address().port}`;
  } catch (error) {
    if (server.listening) server.close();
    await Promise.allSettled([control.close(), workbench.close()]);
    store.close();
    instanceLock.release();
    throw error;
  }

  let hostTimer;
  const workspace = {
    origin,
    token: apiToken,
    bootstrapUrl: `${origin}/auth?n=${bootstrapNonce}`,
    close({ keepTerminals = false } = {}) {
      clearInterval(hostTimer);
      closePromise ??= (async () => {
        const closed = new Promise((resolveClose) => server.close(resolveClose));
        const checks = [...running.values()];
        for (const { child } of checks) child.kill();
        await Promise.all(checks.map(({ finished }) => finished));
        await Promise.allSettled([control.close(), workbench.close({ keepTerminals })]);
        // A window long-polling for output never leaves its connection idle for long.
        const reap = setInterval(() => server.closeIdleConnections(), 50);
        await closed;
        clearInterval(reap);
        store.close();
        instanceLock.release();
      })();
      return closePromise;
    },
  };

  if (Number.isSafeInteger(hostPid) && hostPid > 0 && hostPid !== process.pid) {
    const hostAlive = () => {
      try { process.kill(hostPid, 0); return true; } catch (error) { return error.code === 'EPERM'; }
    };
    let goneSince = null;
    hostTimer = setInterval(async () => {
      if (closePromise) return;
      if (hostAlive()) { goneSince = null; return; }
      goneSince ??= Date.now();
      // Jobs run inside this server; let them finish rather than lose their results.
      const busy = control.activeJobCount() + running.size;
      if (busy > 0 && Date.now() - goneSince < hostDrainMaxMs) return;
      clearInterval(hostTimer);
      if (onHostGone) await onHostGone(workspace);
      else {
        await workspace.close().catch(() => {});
        process.exit(0);
      }
    }, hostWatchMs);
    hostTimer.unref?.();
  }
  return workspace;
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  try {
    const workspace = await startWorkspace();
    console.log(`J.A.C.K.A.L.O.P.E. is running at ${workspace.bootstrapUrl}`);
    const close = () => workspace.close().catch((error) => {
      console.error(error);
      process.exitCode = 1;
    });
    process.once('SIGINT', close);
    process.once('SIGTERM', close);
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
