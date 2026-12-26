import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { appendFileSync, existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, realpathSync, closeSync, fstatSync, openSync } from 'node:fs';
import { delimiter, dirname, join, relative } from 'node:path';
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

function probeGitExecutable(executable, { env = process.env } = {}) {
  const result = spawnSync(executable, ['--version'], {
    encoding: 'utf8', timeout: 5000, windowsHide: true, env,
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
  const onPath = probeGitExecutable('git', { env });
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

export function git(cwd, args, { maxBuffer = 256000 } = {}) {
  return spawnSync('git', ['-c', 'core.fsmonitor=false', '-c', `core.hooksPath=${nullHooks}`, ...args], {
    cwd, encoding: 'utf8', timeout: 10000, windowsHide: true, maxBuffer,
  });
}

function failure(message) {
  return Object.assign(new Error(message), { statusCode: 409 });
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
  const real = realpathSync.native ?? realpathSync;
  const a = real(root);
  const b = real(found.stdout.trim());
  return process.platform === 'win32'
    ? relative(a.toLowerCase(), b.toLowerCase()) === ''
    : relative(a, b) === '';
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
