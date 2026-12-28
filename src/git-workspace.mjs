import { execFile, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { appendFileSync, existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, realpathSync, closeSync, fstatSync, openSync, statSync } from 'node:fs';
import { delimiter, dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { checkMergeGuards, scanSecrets } from './guards.mjs';
import { loadProjectProfile } from './project-profile.mjs';

const nullHooks = process.platform === 'win32' ? 'NUL' : '/dev/null';
const privateSegmentNames = new Set(['.git', '.jackalope', '.npmrc', '.ssh', '.codex', '.gemini', '.agents', '.aws', 'node_modules']);

export const GIT_MISSING_CODE = 'git-missing';
export const GIT_MISSING_MESSAGE = "Git isn't installed, so change tracking is off. Install Git to turn it on.";
export const GIT_DOWNLOAD_URL = 'https://git-scm.com/download/win';
export const GIT_WINGET_ARGS = Object.freeze([
  'install', '--id', 'Git.Git', '-e', '--source', 'winget',
  '--accept-package-agreements', '--accept-source-agreements',
]);
export const GIT_WINGET_COMMAND = `winget ${GIT_WINGET_ARGS.join(' ')}`;

let cachedGitCapability = null;

export function gitMissingError(message = GIT_MISSING_MESSAGE) {
  return Object.assign(new Error(message), { statusCode: 409, code: GIT_MISSING_CODE });
}

export function knownGitDirs(env = process.env, platform = process.platform) {
  if (platform !== 'win32') return [];
  const raw = [
    env.ProgramFiles ? join(env.ProgramFiles, 'Git', 'cmd') : null,
    env['ProgramFiles(x86)'] ? join(env['ProgramFiles(x86)'], 'Git', 'cmd') : null,
    env.LOCALAPPDATA ? join(env.LOCALAPPDATA, 'Programs', 'Git', 'cmd') : null,
  ].filter(Boolean);
  const seen = new Set();
  const dirs = [];
  for (const dir of raw) {
    const key = dir.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    dirs.push(dir);
  }
  return dirs;
}

export function prependProcessPath(dir, env = process.env, platform = process.platform) {
  if (!dir || typeof dir !== 'string') return false;
  const clean = dir.trim().replace(/^"|"$/g, '');
  if (!clean) return false;
  const sep = platform === 'win32' ? ';' : delimiter;
  const pathKey = platform === 'win32'
    ? (Object.keys(env).find((k) => k.toLowerCase() === 'path') || 'PATH')
    : 'PATH';
  const current = String(env[pathKey] || '');
  const parts = current.split(sep).map((p) => p.trim().replace(/^"|"$/g, '')).filter(Boolean);
  const already = parts.some((p) => (platform === 'win32' ? p.toLowerCase() === clean.toLowerCase() : p === clean));
  if (already) return false;
  env[pathKey] = [clean, ...parts].join(sep);
  return true;
}

// Windows looks in the child's folder before PATH for a bare program name, so a project could
// plant its own git.exe. Resolve from the absolute PATH entries only, never from that folder.
function resolveGit(env, cwd = process.cwd()) {
  const windows = process.platform === 'win32';
  const pathKey = Object.keys(env).find((key) => (windows ? key.toLowerCase() === 'path' : key === 'PATH'));
  const fold = (path) => (windows ? resolve(path).toLowerCase() : resolve(path));
  const folder = fold(cwd);
  for (const entry of String(env[pathKey] ?? '').split(delimiter)) {
    const dir = entry.trim().replace(/^"|"$/g, '');
    if (!isAbsolute(dir) || fold(dir) === folder || fold(dir).startsWith(fold(join(cwd, 'node_modules')))) continue;
    for (const name of windows ? ['git.exe', 'git.com'] : ['git']) {
      const candidate = join(dir, name);
      try {
        if (statSync(candidate).isFile()) return candidate;
      } catch {}
    }
  }
  return null;
}

// The app's API token is never handed to git or to anything git starts.
function gitEnv(env = process.env) {
  const clean = Object.fromEntries(Object.entries(env).filter(([key]) => key.toUpperCase() !== 'JACKALOPE_API_TOKEN'));
  clean.NoDefaultCurrentDirectoryInExePath = '1';
  return clean;
}

function probeGitExecutable(executable, { env = process.env } = {}) {
  if (!executable) return null;
  const result = spawnSync(executable, ['--version'], {
    encoding: 'utf8', timeout: 5000, windowsHide: true, env: gitEnv(env),
  });
  if (result.error || result.status !== 0) return null;
  const line = String(result.stdout || '').split(/\r?\n/).find((entry) => entry.trim())?.trim() || '';
  const version = line.replace(/^git\s+version\s+/i, '').trim() || line || null;
  return { available: true, version, executable };
}

export function resetGitCapabilityCache() {
  cachedGitCapability = null;
}

export function getGitCapability({
  refresh = false,
  checkKnownLocations = false,
  updateProcessPath = false,
  env = process.env,
  platform = process.platform,
  knownDirs = null,
} = {}) {
  const useCache = env === process.env && platform === process.platform && knownDirs === null;
  if (useCache && !refresh && cachedGitCapability) {
    return { ...cachedGitCapability };
  }
  let capability = null;
  const onPath = probeGitExecutable(resolveGit(env), { env });
  if (onPath) {
    capability = {
      available: true,
      version: onPath.version,
      path: 'git',
      foundInKnownLocation: false,
      checkedAt: new Date().toISOString(),
    };
  } else if (checkKnownLocations) {
    const dirs = Array.isArray(knownDirs) ? knownDirs : knownGitDirs(env, platform);
    const exeName = platform === 'win32' ? 'git.exe' : 'git';
    for (const dir of dirs) {
      const candidate = join(dir, exeName);
      if (!existsSync(candidate)) continue;
      const probed = probeGitExecutable(candidate, { env });
      if (probed) {
        if (updateProcessPath) prependProcessPath(dir, env, platform);
        capability = {
          available: true,
          version: probed.version,
          path: candidate,
          foundInKnownLocation: true,
          checkedAt: new Date().toISOString(),
        };
        break;
      }
    }
  }
  if (!capability) {
    capability = {
      available: false,
      version: null,
      path: null,
      foundInKnownLocation: false,
      checkedAt: new Date().toISOString(),
    };
  }
  if (useCache) cachedGitCapability = capability;
  return { ...capability };
}

export function recheckGitCapability(options = {}) {
  return getGitCapability({
    refresh: true,
    checkKnownLocations: true,
    updateProcessPath: true,
    ...options,
  });
}

export function requireGitAvailable(message = GIT_MISSING_MESSAGE) {
  const cap = getGitCapability();
  if (!cap.available) throw gitMissingError(message);
  return cap;
}

export function isPrivateSegment(segment) {
  const lower = String(segment ?? '').toLowerCase();
  return privateSegmentNames.has(lower) || lower === '.env' || lower.startsWith('.env.');
}

// Commands that never run a filter, hook or other configured program.
const inertCommands = new Set(['rev-parse', 'config', 'init', 'ls-files', 'ls-tree', 'rev-list', 'symbolic-ref', 'branch']);
const writingCommands = new Set(['add', 'am', 'apply', 'checkout', 'cherry-pick', 'commit', 'merge', 'mv', 'pull', 'rebase', 'reset', 'restore', 'revert', 'rm', 'stash', 'switch', 'worktree']);

// Settings that switch off the programs named in the repository's own config. Settings the user
// made globally (Git LFS, signing) are theirs and stay in force.
function repositoryOverrides(entries, command) {
  const repository = new Set(['local', 'worktree']);
  const trusted = new Set(entries.filter(([scope]) => !repository.has(scope)).map(([, key, value]) => `${key}\n${value}`));
  const overrides = new Map();
  for (const [scope, key, value] of entries) {
    if (!repository.has(scope) || trusted.has(`${key}\n${value}`)) continue;
    const [, section, name, variable] = /^([^.]+)\.(?:(.*)\.)?([^.]+)$/s.exec(key) ?? [];
    if (section === 'filter' && ['clean', 'smudge', 'process'].includes(variable)) {
      overrides.set(key, '');
      // A write must fail rather than silently store a file its filter should have converted.
      overrides.set(`filter.${name}.required`, String(writingCommands.has(command)));
    } else if (section === 'merge' && variable === 'driver') {
      overrides.set(key, 'false');
    } else if (section === 'hook' && name) {
      overrides.set(`hook.${name}.enabled`, 'false');
    } else if (section === 'lfs' && key.startsWith('lfs.customtransfer.') && variable === 'path') {
      overrides.set(key, 'false');
    } else if ((section === 'gpg' && ['program', 'defaultkeycommand'].includes(variable)) || key === 'log.showsignature') {
      for (const off of ['commit.gpgsign', 'tag.gpgsign', 'log.showsignature', 'merge.verifysignatures']) overrides.set(off, 'false');
    } else if (key === 'gc.recentobjectshook') {
      overrides.set('gc.auto', '0');
      overrides.set('maintenance.auto', 'false');
    }
  }
  return [...overrides];
}

// GIT_CONFIG_PARAMETERS is how `-c` itself travels: unlike `-c` it can express a name containing
// "=", and unlike GIT_CONFIG_COUNT git keeps it when it steps into a submodule.
function withConfig(env, settings) {
  const quote = (text) => `'${text.replace(/['!]/g, (char) => `'\\${char}'`)}'`;
  const added = settings.map(([key, value]) => `${quote(key)}=${quote(value)}`);
  return { ...env, GIT_CONFIG_PARAMETERS: [env.GIT_CONFIG_PARAMETERS, ...added].filter(Boolean).join(' ') };
}

// The config git would read in this repository and in every checked-out submodule below it.
function listConfig(executable, prefix, options, inSubmodule = false) {
  const read = (args) => spawnSync(executable, [...prefix, ...args], { ...options, windowsHide: true, maxBuffer: 50 * 1024 * 1024 });
  const listed = read(['config', '--list', '--show-scope', '--includes', '-z']);
  if (listed.error || listed.status !== 0) return { failed: listed };
  const fields = listed.stdout.split('\0');
  const entries = [];
  for (let index = 0; index + 1 < fields.length; index += 2) {
    const [key, ...value] = fields[index + 1].split('\n');
    entries.push([fields[index], key, value.join('\n')]);
  }
  const top = read(['rev-parse', '--show-toplevel']);
  if (top.status !== 0) return { entries };
  const root = top.stdout.trim();
  const index = read(['-C', root, 'ls-files', '--stage', '-z']);
  if (index.error) return { failed: index };
  const links = new Set(String(index.stdout).split('\0').filter((row) => row.startsWith('160000 ')).map((row) => row.slice(row.indexOf('\t') + 1)));
  for (const link of links) {
    const folder = join(root, link);
    if (!existsSync(join(folder, '.git'))) continue;
    const nested = listConfig(executable, prefix, { ...options, cwd: folder }, true);
    if (nested.failed) return nested;
    entries.push(...nested.entries);
  }
  return { entries };
}

function spawnAsync(executable, args, options) {
  return new Promise((resolveResult) => {
    let timedOut = false;
    const { timeout, maxBuffer = 256000, ...restOptions } = options;
    const child = execFile(
      executable,
      args,
      { ...restOptions, maxBuffer, windowsHide: true, encoding: 'utf8' },
      (err, stdout, stderr) => {
        if (!err) {
          resolveResult({ pid: child.pid ?? 0, status: 0, signal: null, stdout, stderr, error: undefined });
          return;
        }
        if (timedOut) {
          const timeoutErr = Object.assign(new Error('spawnAsync git ETIMEDOUT'), { code: 'ETIMEDOUT' });
          resolveResult({ pid: child.pid ?? 0, status: null, signal: err.signal ?? 'SIGTERM', stdout, stderr, error: timeoutErr });
          return;
        }
        if (typeof err.code === 'number') {
          resolveResult({ pid: child.pid ?? 0, status: err.code, signal: null, stdout, stderr, error: undefined });
          return;
        }
        if (err.code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER') {
          const bufErr = Object.assign(err, { code: 'ENOBUFS' });
          resolveResult({ pid: child.pid ?? 0, status: child.exitCode, signal: child.signalCode, stdout, stderr, error: bufErr });
          return;
        }
        if (err.signal && !err.code) {
          resolveResult({ pid: child.pid ?? 0, status: null, signal: err.signal, stdout, stderr, error: undefined });
          return;
        }
        resolveResult({ pid: child.pid ?? 0, status: null, signal: err.signal ?? null, stdout, stderr, error: err });
      },
    );
    if (timeout > 0) {
      const timer = setTimeout(() => {
        timedOut = true;
        child.kill();
      }, timeout);
      timer.unref?.();
      child.once('close', () => clearTimeout(timer));
    }
  });
}

async function listConfigAsync(executable, prefix, options) {
  const read = (args) => spawnAsync(executable, [...prefix, ...args], { ...options, windowsHide: true, maxBuffer: 50 * 1024 * 1024 });
  const listed = await read(['config', '--list', '--show-scope', '--includes', '-z']);
  if (listed.error || listed.status !== 0) return { failed: listed };
  const fields = listed.stdout.split('\0');
  const entries = [];
  for (let index = 0; index + 1 < fields.length; index += 2) {
    const [key, ...value] = fields[index + 1].split('\n');
    entries.push([fields[index], key, value.join('\n')]);
  }
  const top = await read(['rev-parse', '--show-toplevel']);
  if (top.status !== 0) return { entries };
  const root = top.stdout.trim();
  const index = await read(['-C', root, 'ls-files', '--stage', '-z']);
  if (index.error) return { failed: index };
  const links = new Set(String(index.stdout).split('\0').filter((row) => row.startsWith('160000 ')).map((row) => row.slice(row.indexOf('\t') + 1)));
  for (const link of links) {
    const folder = join(root, link);
    if (!existsSync(join(folder, '.git'))) continue;
    const nested = await listConfigAsync(executable, prefix, { ...options, cwd: folder });
    if (nested.failed) return nested;
    entries.push(...nested.entries);
  }
  return { entries };
}

function prepareGitInvocation(cwd, args) {
  const executable = resolveGit(process.env, cwd);
  if (!executable) {
    const error = Object.assign(new Error('spawnSync git ENOENT'), { code: 'ENOENT' });
    return { missing: { pid: 0, status: null, signal: null, output: null, stdout: null, stderr: null, error } };
  }
  let at = 0;
  while (args[at]?.startsWith('-')) at += args[at] === '-c' || args[at] === '-C' ? 2 : 1;
  const command = args[at];
  const prefix = ['-c', 'core.fsmonitor=false', '-c', `core.hooksPath=${nullHooks}`, ...args.slice(0, at)];
  const options = { cwd, encoding: 'utf8', timeout: 10000, windowsHide: true };
  const env = { ...gitEnv(), GIT_NO_LAZY_FETCH: '1', GIT_TERMINAL_PROMPT: '0' };
  const rest = args.slice(at + 1);
  if (['diff', 'show', 'log'].includes(command)) rest.unshift('--no-ext-diff', '--no-textconv');
  return { executable, at, command, prefix, options, env, rest };
}

function hardenGitEnv(env, entries, command) {
  return withConfig(env, [
    ...repositoryOverrides(entries, command),
    ['submodule.recurse', 'false'],
    // A full submodule diff runs git inside it without the --no-ext-diff given here.
    ['diff.submodule', 'short'],
  ]);
}

export function git(cwd, args, { maxBuffer = 256000 } = {}) {
  const prepared = prepareGitInvocation(cwd, args);
  if (prepared.missing) return prepared.missing;
  const { executable, at, command, prefix, options, rest } = prepared;
  let { env } = prepared;
  if (command && !inertCommands.has(command)) {
    // Without the list there is no way to tell what the command would run, so do not run it.
    const { entries, failed } = listConfig(executable, prefix, { ...options, env });
    if (failed) return failed;
    env = hardenGitEnv(env, entries, command);
  }
  return spawnSync(executable, [...prefix, ...args.slice(at, at + 1), ...rest], { ...options, env, maxBuffer, windowsHide: true });
}

export async function gitAsync(cwd, args, { maxBuffer = 256000 } = {}) {
  const prepared = prepareGitInvocation(cwd, args);
  if (prepared.missing) return prepared.missing;
  const { executable, at, command, prefix, options, rest } = prepared;
  let { env } = prepared;
  if (command && !inertCommands.has(command)) {
    // Without the list there is no way to tell what the command would run, so do not run it.
    const { entries, failed } = await listConfigAsync(executable, prefix, { ...options, env });
    if (failed) return failed;
    env = hardenGitEnv(env, entries, command);
  }
  return spawnAsync(executable, [...prefix, ...args.slice(at, at + 1), ...rest], { ...options, env, maxBuffer, windowsHide: true });
}

function failure(message) {
  return Object.assign(new Error(message), { statusCode: 409 });
}

function sameRepoRoot(root, topLevelStdout) {
  const real = realpathSync.native ?? realpathSync;
  const a = real(root);
  const b = real(topLevelStdout.trim());
  return process.platform === 'win32'
    ? relative(a.toLowerCase(), b.toLowerCase()) === ''
    : relative(a, b) === '';
}

export function hasOwnRepository(root, { requireGit = false } = {}) {
  if (!getGitCapability().available) {
    if (requireGit) throw gitMissingError();
    return false;
  }
  const found = git(root, ['rev-parse', '--show-toplevel']);
  if (requireGit && (found.error || (found.status !== 0 && existsSync(join(root, '.git'))))) {
    throw gitFailure('Could not check version history', found);
  }
  if (found.status !== 0) return false;
  return sameRepoRoot(root, found.stdout);
}

export async function hasOwnRepositoryAsync(root, { requireGit = false } = {}) {
  if (!getGitCapability().available) {
    if (requireGit) throw gitMissingError();
    return false;
  }
  const found = await gitAsync(root, ['rev-parse', '--show-toplevel']);
  if (requireGit && (found.error || (found.status !== 0 && existsSync(join(root, '.git'))))) {
    throw gitFailure('Could not check version history', found);
  }
  if (found.status !== 0) return false;
  return sameRepoRoot(root, found.stdout);
}

function gitFailure(message, result) {
  if (['ENOENT', 'EACCES', 'EPERM'].includes(result?.error?.code)) {
    return gitMissingError();
  }
  const detail = (result?.stderr || result?.error?.message || '').trim();
  return failure(detail ? `${message}: ${detail}` : message);
}

export function initVersionHistory(root) {
  if (hasOwnRepository(root, { requireGit: true })) return { initialized: true, excluded: [] };
  const run = (message, args, options) => {
    const result = git(root, args, options);
    if (result.status !== 0 || result.error) throw gitFailure(message, result);
    return result;
  };
  run('Could not initialize version history', ['init']);
  const excludeFile = join(root, '.git', 'info', 'exclude');
  const patterns = ['.env', '.env.*', '!.env.example', '!.env.sample', '*.pem', '*.key', '*.pfx', '*.p12', 'id_rsa*', 'id_ed25519*', 'credentials.json', 'node_modules/'];
  const caseInsensitivePatterns = patterns.map((pattern) => pattern.replace(/[a-z]/g, (letter) => `[${letter}${letter.toUpperCase()}]`));
  appendFileSync(excludeFile, `\n${caseInsensitivePatterns.join('\n')}\n`);
  const excluded = [];
  function collect(dir, prefix = '') {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (!prefix && entry.name === '.git') continue;
      const path = prefix ? `${prefix}/${entry.name}` : entry.name;
      const name = entry.name.toLowerCase();
      const blocked = name === '.env' || (name.startsWith('.env.') && name !== '.env.example' && name !== '.env.sample') || /\.(pem|key|pfx|p12)$/.test(name) || /^(id_rsa|id_ed25519)/.test(name) || name === 'credentials.json' || (entry.isDirectory() && name === 'node_modules');
      if (entry.isDirectory()) {
        if (blocked) excluded.push(`${path}/`);
        else collect(join(dir, name), path);
      } else if (blocked) excluded.push(path);
    }
  }
  collect(root);
  run('Could not stage the initial files', ['add', '--all']);
  const staged = run('Could not list staged files', ['diff', '--cached', '--name-only', '-z', '--no-renames'], { maxBuffer: 10 * 1024 * 1024 }).stdout.split('\0').filter(Boolean);
  for (const path of staged) {
    let unsafe = excluded.some((item) => item === path || (item.endsWith('/') && path.startsWith(item)));
    if (!unsafe) {
      let fd;
      try {
        // Open first, then inspect and read the same handle, so the file cannot be swapped in between.
        const file = join(root, path);
        fd = openSync(file, 'r');
        const stat = fstatSync(fd);
        unsafe = lstatSync(file).isSymbolicLink() || !stat.isFile() || stat.size > 10 * 1024 * 1024 || scanSecrets(readFileSync(fd, 'utf8')).length > 0;
      } catch {
        unsafe = true;
      } finally {
        if (fd !== undefined) closeSync(fd);
      }
    }
    if (unsafe) {
      run('Could not unstage a potentially sensitive file', ['rm', '--cached', '--', `:(literal)${path}`]);
      const escaped = path.replace(/([\\*?\[\] ])/g, '\\$1');
      appendFileSync(excludeFile, `/${escaped}\n`);
      if (!excluded.includes(path)) excluded.push(path);
    }
  }
  run('Could not create the initial commit', [
    '-c', 'user.name=J.A.C.K.A.L.O.P.E.', '-c', 'user.email=jackalope@localhost',
    'commit', '--allow-empty', '-m', 'Initial commit',
  ]);
  return { initialized: true, excluded };
}

export function commitWorkspaceFiles(root, paths, message) {
  if (!hasOwnRepository(root, { requireGit: true })) throw failure('Version history is not initialized');
  if (!Array.isArray(paths) || !paths.length || paths.some((path) => typeof path !== 'string' || !path ||
      path.includes('\0') || path.startsWith('/') || path.includes('\\') ||
      path.split('/').some((part) => !part || part === '.' || part === '..' || isPrivateSegment(part)))) {
    throw failure('Choose repository-relative files');
  }
  if (typeof message !== 'string' || !message.trim()) throw failure('Enter a commit message');
  const uniquePaths = [...new Set(paths)];
  const files = uniquePaths.map((path) => `:(literal)${path}`);
  const profile = loadProjectProfile(root);
  const statusRes = git(root, ['status', '--porcelain=v1', '-z', '--untracked-files=all', '--', ...files]);
  const untracked = [];
  if (statusRes.status === 0 && statusRes.stdout) {
    for (const row of statusRes.stdout.split('\0').filter(Boolean)) {
      if (row.startsWith('?? ')) untracked.push(`:(literal)${row.slice(3)}`);
    }
  }
  if (untracked.length) git(root, ['add', '-N', '--', ...untracked]);
  const diffRes = git(root, ['diff', '--no-ext-diff', '--no-textconv', '--', ...files], { maxBuffer: 10 * 1024 * 1024 });
  if (diffRes.error?.code === 'ENOBUFS') {
    if (untracked.length) git(root, ['reset', '--', ...untracked]);
    throw failure('Commit guard blocked: diff exceeds secret-scan buffer limit');
  }
  const diffPreview = diffRes.stdout || '';
  const guard = checkMergeGuards({
    changedPaths: uniquePaths,
    diffText: diffPreview,
    profile,
    requireVerify: false,
  });
  if (!guard.ok) {
    if (untracked.length) git(root, ['reset', '--', ...untracked]);
    throw failure(`Commit guard blocked: ${guard.violations.join('; ')}`);
  }
  const staged = git(root, ['add', '--all', '--', ...files]);
  if (staged.status !== 0) throw gitFailure('Could not stage files', staged);
  const identityArgs = [];
  if (!git(root, ['config', 'user.name']).stdout?.trim()) identityArgs.push('-c', 'user.name=J.A.C.K.A.L.O.P.E.');
  if (!git(root, ['config', 'user.email']).stdout?.trim()) identityArgs.push('-c', 'user.email=jackalope@localhost');
  const committed = git(root, [...identityArgs, 'commit', '--only', '-m', message.trim(), '--', ...files]);
  if (committed.status !== 0) throw gitFailure('Could not commit files', committed);
  return { committed: true };
}

export function createJobWorktree(root, stateDirectory, id) {
  requireGitAvailable();
  if (!hasOwnRepository(root)) throw failure('An initialized Git repository is required for an isolated worktree');
  const path = join(stateDirectory, 'worktrees', id);
  const branch = `jackalope/${id}`;
  const head = git(root, ['rev-parse', 'HEAD']);
  if (head.status !== 0) throw failure('Commit the project baseline before starting an isolated job');
  const base = head.stdout.trim();
  mkdirSync(dirname(path), { recursive: true });
  const result = git(root, ['worktree', 'add', '-b', branch, path, base]);
  if (result.status !== 0) throw failure(`Could not create the job worktree: ${(result.stderr || result.error?.message || '').trim()}`);
  return { path, branch, base };
}

export function normalizeAllowedPaths(value) {
  if (!Array.isArray(value) || value.length > 30) throw failure('Choose up to 30 ownership paths');
  return value.map((entry) => {
    if (typeof entry !== 'string') throw failure('Use repository-relative ownership paths');
    const path = entry.trim().replaceAll('\\', '/').replace(/\/(?:\*\*)?$/, '');
    if (!path || path.split('/').some((part) => !part || part === '.' || part === '..' || isPrivateSegment(part) || /[*?:"<>|]/.test(part))) {
      throw failure('Use repository-relative ownership paths');
    }
    return path;
  });
}

function dirtyPaths(path) {
  const result = git(path, ['status', '--porcelain=v1', '-z', '--untracked-files=all']);
  if (result.status !== 0) throw failure('Could not read changed files from the job worktree');
  const changes = result.stdout.split('\0').filter(Boolean);
  const paths = [];
  for (let index = 0; index < changes.length; index += 1) {
    const row = changes[index];
    paths.push(row.slice(3));
    if (/^[RC]|^.[RC]/.test(row)) paths.push(changes[++index]);
  }
  return paths;
}

const fileHash = (path, file) => {
  try { return createHash('sha256').update(readFileSync(join(path, file))).digest('hex'); } catch { return null; }
};

/**
 * Records every file that is already changed in the worktree, with a content hash. Taken after the
 * app's own pre-launch step (which writes the agent kit files) and before the agent starts, so that
 * work the app did is not blamed on the agent.
 */
export function snapshotWorktree(path) {
  requireGitAvailable();
  return Object.fromEntries(dirtyPaths(path).map((file) => [file, fileHash(path, file)]));
}

export function checkWorktreeOwnership(path, allowed, base, baseline = null) {
  requireGitAvailable();
  // A file is the app's own work only while it still has exactly the content the app left it with.
  const paths = dirtyPaths(path).filter((file) => !(baseline && Object.hasOwn(baseline, file) && baseline[file] === fileHash(path, file)));
  if (base) {
    const committed = git(path, ['diff', '--name-only', '--no-renames', '-z', base, 'HEAD']);
    if (committed.status !== 0) throw failure('Could not inspect job commits');
    paths.push(...committed.stdout.split('\0').filter(Boolean));
  }
  const unique = [...new Set(paths.filter(Boolean))];
  const disallowed = allowed.length ? unique.filter((entry) => !allowed.some((scope) => entry === scope || entry.startsWith(`${scope}/`))) : [];
  return { passed: !disallowed.length, paths: unique, disallowed };
}
