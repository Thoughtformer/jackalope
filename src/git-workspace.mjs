import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, realpathSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { checkMergeGuards } from './guards.mjs';
import { loadProjectProfile } from './project-profile.mjs';

const nullHooks = process.platform === 'win32' ? 'NUL' : '/dev/null';
const privateSegmentNames = new Set(['.git', '.jackalope', '.npmrc', '.ssh', '.codex', '.gemini', '.agents', '.aws', 'node_modules']);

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
  if (['ENOENT', 'EACCES', 'EPERM'].includes(result.error?.code)) {
    return failure('Git is not installed or cannot be run. Check that Git is available on PATH.');
  }
  const detail = (result.stderr || result.error?.message || '').trim();
  return failure(detail ? `${message}: ${detail}` : message);
}

export function initVersionHistory(root) {
  if (hasOwnRepository(root, { requireGit: true })) return { initialized: true };
  for (const [message, args] of [
    ['Could not initialize version history', ['init']],
    ['Could not stage the initial files', ['add', '--all']],
    ['Could not create the initial commit', [
      '-c', 'user.name=J.A.C.K.A.L.O.P.E.', '-c', 'user.email=jackalope@localhost',
      'commit', '--allow-empty', '-m', 'Initial commit',
    ]],
  ]) {
    const result = git(root, args);
    if (result.status !== 0) throw gitFailure(message, result);
  }
  return { initialized: true };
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

export function checkWorktreeOwnership(path, allowed, base) {
  const result = git(path, ['status', '--porcelain=v1', '-z', '--untracked-files=all']);
  if (result.status !== 0) throw failure('Could not read changed files from the job worktree');
  const changes = result.stdout.split('\0').filter(Boolean);
  const paths = [];
  for (let index = 0; index < changes.length; index += 1) {
    const row = changes[index];
    paths.push(row.slice(3));
    if (/^[RC]|^.[RC]/.test(row)) paths.push(changes[++index]);
  }
  if (base) {
    const committed = git(path, ['diff', '--name-only', '--no-renames', '-z', base, 'HEAD']);
    if (committed.status !== 0) throw failure('Could not inspect job commits');
    paths.push(...committed.stdout.split('\0').filter(Boolean));
  }
  const unique = [...new Set(paths.filter(Boolean))];
  const disallowed = allowed.length ? unique.filter((entry) => !allowed.some((scope) => entry === scope || entry.startsWith(`${scope}/`))) : [];
  return { passed: !disallowed.length, paths: unique, disallowed };
}
