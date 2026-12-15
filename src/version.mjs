import { execFile } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { getGitCapability } from './git-workspace.mjs';

const execFileAsync = promisify(execFile);
const DEFAULT_PKG_PATH = fileURLToPath(new URL('../package.json', import.meta.url));
const DEFAULT_APP_ROOT = fileURLToPath(new URL('../', import.meta.url));

export function readAppVersion(pkgPath = DEFAULT_PKG_PATH) {
  const raw = readFileSync(pkgPath, 'utf8');
  const parsed = JSON.parse(raw);
  const version = typeof parsed?.version === 'string' ? parsed.version.trim() : '';
  if (!version) throw new Error(`Missing version in ${pkgPath}`);
  return version;
}

export const APP_VERSION = readAppVersion();

export function resolveAgentHandbookPath(appRoot = DEFAULT_APP_ROOT) {
  const rootPath = resolve(appRoot);
  const zipRootPath = join(rootPath, 'JACKALOPE-AGENT-HANDBOOK.md');
  if (existsSync(zipRootPath)) return zipRootPath;
  const docsPath = join(rootPath, 'docs', 'AGENT-HANDBOOK.md');
  if (existsSync(docsPath)) return docsPath;
  return docsPath;
}

export function userDataDir(env = process.env, platform = process.platform, home = homedir()) {
  if (env.JACKALOPE_USER_DATA_DIR && String(env.JACKALOPE_USER_DATA_DIR).trim()) {
    return String(env.JACKALOPE_USER_DATA_DIR).trim();
  }
  if (platform === 'win32') {
    const local = env.LOCALAPPDATA || join(home, 'AppData', 'Local');
    return join(local, 'Jackalope');
  }
  const base = env.XDG_DATA_HOME || join(home, '.local', 'share');
  return join(base, 'jackalope');
}

async function defaultExecGit(repoRoot, args) {
  const { stdout } = await execFileAsync('git', ['-C', repoRoot, ...args], {
    timeout: 4000,
    windowsHide: true,
    encoding: 'utf8',
  });
  return String(stdout || '').trim();
}

export async function detectInstallInfo(appRoot = DEFAULT_APP_ROOT, { execGit = defaultExecGit } = {}) {
  const rootPath = resolve(appRoot);
  const gitMarker = join(rootPath, '.git');
  if (!existsSync(gitMarker)) {
    return { type: 'zip', repoPath: null, commit: null, branch: null };
  }
  if (execGit === defaultExecGit && !getGitCapability().available) {
    return { type: 'git', repoPath: rootPath, commit: null, branch: null };
  }
  let commit = null;
  let branch = null;
  try {
    const hash = await execGit(rootPath, ['rev-parse', '--short', 'HEAD']);
    if (hash) commit = hash.trim();
  } catch {}
  try {
    const ref = await execGit(rootPath, ['rev-parse', '--abbrev-ref', 'HEAD']);
    if (ref) branch = ref.trim();
  } catch {}
  return { type: 'git', repoPath: rootPath, commit, branch };
}

function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export function redactUserProfile(text, userProfile = homedir(), platform = process.platform) {
  if (typeof text !== 'string' || !text) return '';
  const profile = typeof userProfile === 'string' ? userProfile.replace(/[\\/]+$/, '') : '';
  if (!profile) return text;
  const variants = new Set([
    profile,
    profile.replace(/\\/g, '/'),
    profile.replace(/\//g, '\\'),
  ]);
  const flags = platform === 'win32' ? 'gi' : 'g';
  let result = text;
  for (const variant of variants) {
    if (!variant) continue;
    result = result.replace(new RegExp(escapeRegExp(variant), flags), '%USERPROFILE%');
  }
  return result;
}

function quoteForShell(value) {
  return /\s/.test(value) ? `"${value}"` : value;
}

export function formatGitUpdateCommands(repoPath) {
  const clean = String(repoPath || '').replace(/[\\/]+$/, '');
  const repoArg = quoteForShell(clean);
  const buildScript = quoteForShell(clean ? `${clean}\\desktop\\build.ps1` : 'desktop\\build.ps1');
  return [
    `git -C ${repoArg} checkout main`,
    `git -C ${repoArg} pull --ff-only origin main`,
    `pwsh -NoProfile -File ${buildScript}`,
  ];
}

export function formatAboutDetails(about, { userProfile = homedir(), platform = process.platform } = {}) {
  const redact = (value) => redactUserProfile(String(value || ''), userProfile, platform);
  const install = about?.install || { type: 'zip' };
  let installLine = 'release ZIP';
  if (install.type === 'git') {
    const detail = [install.branch, install.commit].filter(Boolean).join(' @ ');
    installLine = detail ? `git clone (${detail})` : 'git clone';
  }
  const lines = [
    `Jackalope: v${about?.version || APP_VERSION}`,
    `Install: ${installLine}`,
    `Node: ${about?.nodeVersion || process.version}`,
    `Git: ${about?.gitVersion || 'not installed'}`,
    `herdr-core: ${about?.herdrVersion || 'not installed'}`,
    `Settings folder: ${redact(about?.settingsDir || '')}`,
    `Backups folder: ${redact(about?.backupsDir || '')}`,
  ];
  if (about?.userDataDir && about.userDataDir !== about.settingsDir) {
    lines.push(`App data folder: ${redact(about.userDataDir)}`);
  }
  return lines.join('\n');
}
