import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadTrustedRegistry, isHeadlessActive } from '../agent-registry.mjs';
import { loadProjectProfile } from '../project-profile.mjs';

export const KIT_FILES = [
  'AGENTS.md',
  'GEMINI.md',
  'ROUTING.md',
  'CHAT_PREAMBLES.md',
  'VERSION',
];

export const MANAGED_FILES = ['AGENTS.md', 'GEMINI.md'];
const EXTRA_TEMPLATE = '<!-- mux:managed v1 -->\nRead and follow AGENTS.md in this directory before doing anything else. It is the shared rule set for every agent on this project.\n<!-- /mux:managed -->\n';
function managedFiles() {
  return [...MANAGED_FILES, ...new Set(loadTrustedRegistry().agents.filter(isHeadlessActive).map((agent) => agent.rulesFile).filter(Boolean))];
}
async function templateFor(filename, kitDir) {
  return MANAGED_FILES.includes(filename) ? fs.readFile(path.join(kitDir, filename), 'utf8') : EXTRA_TEMPLATE;
}

export const AGENT_SCAFFOLD_FILES = [
  { name: 'plan.md', content: '# Plan\n' },
  { name: 'checkpoint.md', content: '# Checkpoint\n' },
  { name: 'findings.md', content: '# Findings\n' },
];

export const GIT_EXCLUDE_PATTERNS = [
  '/AGENTS.md',
  '/GEMINI.md',
  '/.agent/',
];

const START_MARKER_RE = /<!--\s*mux:managed\s+v(\d+)\s*-->/;
const END_MARKER = '<!-- /mux:managed -->';

export function defaultRepoKitDir() {
  const here = path.dirname(fileURLToPath(import.meta.url));
  return path.resolve(here, '..', '..', 'kit');
}

export function defaultKitStoreDir() {
  const base = process.env.MUX_HOME || path.join(os.homedir(), '.mux');
  return path.join(base, 'kit');
}

export function defaultProjectsFile(kitDir = defaultKitStoreDir()) {
  return path.join(path.dirname(kitDir), 'projects.json');
}

export function lockFilePath(projectDir) {
  return path.join(projectDir, '.agent', 'kit.lock');
}

export function normalizeNewlines(text) {
  return text.replace(/\r\n/g, '\n');
}

export function sha256(text) {
  return crypto.createHash('sha256').update(normalizeNewlines(text), 'utf8').digest('hex');
}

export function extractManagedBlock(content) {
  const startMatch = START_MARKER_RE.exec(content);
  if (!startMatch) return null;
  const startIndex = startMatch.index;
  const endMarkerIndex = content.indexOf(END_MARKER, startIndex + startMatch[0].length);
  if (endMarkerIndex === -1) return null;
  const endIndex = endMarkerIndex + END_MARKER.length;
  const rawBlock = content.slice(startIndex, endIndex);
  const normalizedBlock = normalizeNewlines(rawBlock);
  return {
    version: Number(startMatch[1]),
    startIndex,
    endIndex,
    rawBlock,
    normalizedBlock,
    sha256: sha256(normalizedBlock),
  };
}

export function replaceManagedBlock(content, newBlockText) {
  const block = extractManagedBlock(content);
  if (!block) {
    throw new Error('Cannot replace managed block: markers not found');
  }
  const eol = content.includes('\r\n') ? '\r\n' : '\n';
  const formatted = normalizeNewlines(newBlockText).replace(/\n/g, eol);
  return content.slice(0, block.startIndex) + formatted + content.slice(block.endIndex);
}

export function appendManagedBlock(content, newBlockText) {
  const eol = content.includes('\r\n') ? '\r\n' : '\n';
  const formatted = normalizeNewlines(newBlockText).replace(/\n/g, eol);
  const trimmedEnd = content.replace(/[\r\n]+$/, '');
  if (!trimmedEnd) {
    return `${formatted}${eol}`;
  }
  return `${trimmedEnd}${eol}${eol}${formatted}${eol}`;
}

export function mergeManagedBlock(content, templateBlockText) {
  const block = extractManagedBlock(content);
  if (!block) {
    throw new Error('Cannot merge managed block: markers not found');
  }
  const eol = content.includes('\r\n') ? '\r\n' : '\n';
  const current = block.normalizedBlock;
  const incoming = normalizeNewlines(templateBlockText);
  const merged = [
    '<<<<<<< current',
    current,
    '=======',
    incoming,
    '>>>>>>> template',
  ].join('\n').replace(/\n/g, eol);
  return content.slice(0, block.startIndex) + merged + content.slice(block.endIndex);
}

export function diffBlocks(expectedText, actualText) {
  const expectedLines = normalizeNewlines(expectedText).split('\n');
  const actualLines = normalizeNewlines(actualText).split('\n');
  const out = [];
  const max = Math.max(expectedLines.length, actualLines.length);
  for (let i = 0; i < max; i += 1) {
    const exp = expectedLines[i];
    const act = actualLines[i];
    if (exp === act) {
      out.push(`  ${exp}`);
    } else {
      if (exp !== undefined) out.push(`- ${exp}`);
      if (act !== undefined) out.push(`+ ${act}`);
    }
  }
  return out.join('\n');
}

async function fileExists(filePath) {
  try {
    await fs.access(filePath);
    return true;
  } catch {
    return false;
  }
}

export async function readKitVersion(kitDir = defaultKitStoreDir()) {
  const versionPath = path.join(kitDir, 'VERSION');
  const raw = await fs.readFile(versionPath, 'utf8');
  return raw.trim();
}

export async function readLock(projectDir) {
  const lp = lockFilePath(projectDir);
  if (!(await fileExists(lp))) return null;
  const raw = await fs.readFile(lp, 'utf8');
  return JSON.parse(raw);
}

export async function writeLock(projectDir, lockData) {
  const lp = lockFilePath(projectDir);
  await fs.mkdir(path.dirname(lp), { recursive: true });
  await fs.writeFile(lp, `${JSON.stringify(lockData, null, 2)}\n`, 'utf8');
}

export async function installKit({
  sourceDir = defaultRepoKitDir(),
  kitDir = defaultKitStoreDir(),
} = {}) {
  await fs.mkdir(kitDir, { recursive: true });
  const copied = [];
  for (const name of KIT_FILES) {
    const src = path.join(sourceDir, name);
    const dst = path.join(kitDir, name);
    await fs.copyFile(src, dst);
    copied.push(name);
  }
  const version = await readKitVersion(kitDir);
  return { sourceDir, kitDir, version, files: copied };
}

export async function inspectManagedFile(projectDir, filename, {
  kitDir = defaultKitStoreDir(),
  lock = undefined,
} = {}) {
  const resolvedLock = lock === undefined ? await readLock(projectDir) : lock;
  const templateContent = await templateFor(filename, kitDir);
  const templateBlock = extractManagedBlock(templateContent);
  if (!templateBlock) {
    throw new Error(`Template ${filename} in ${kitDir} is missing managed markers`);
  }

  const targetPath = path.join(projectDir, filename);
  if (!(await fileExists(targetPath))) {
    return {
      file: filename,
      path: targetPath,
      state: 'missing',
      outdated: false,
      templateVersion: templateBlock.version,
      templateSha256: templateBlock.sha256,
      templateBlock: templateBlock.normalizedBlock,
    };
  }

  const currentContent = await fs.readFile(targetPath, 'utf8');
  const currentBlock = extractManagedBlock(currentContent);
  if (!currentBlock) {
    return {
      file: filename,
      path: targetPath,
      state: 'unmanaged',
      outdated: false,
      templateVersion: templateBlock.version,
      templateSha256: templateBlock.sha256,
      templateBlock: templateBlock.normalizedBlock,
    };
  }

  const lockEntry = resolvedLock?.files?.[filename] || null;
  const expectedHash = lockEntry ? lockEntry.block_sha256 : templateBlock.sha256;

  if (currentBlock.sha256 === expectedHash) {
    const outdated =
      templateBlock.sha256 !== currentBlock.sha256 ||
      templateBlock.version > currentBlock.version;
    return {
      file: filename,
      path: targetPath,
      state: 'clean',
      outdated,
      currentVersion: currentBlock.version,
      currentSha256: currentBlock.sha256,
      templateVersion: templateBlock.version,
      templateSha256: templateBlock.sha256,
      templateBlock: templateBlock.normalizedBlock,
    };
  }

  return {
    file: filename,
    path: targetPath,
    state: 'drifted',
    outdated: templateBlock.version > currentBlock.version,
    currentVersion: currentBlock.version,
    currentSha256: currentBlock.sha256,
    lockSha256: lockEntry?.block_sha256 ?? null,
    templateVersion: templateBlock.version,
    templateSha256: templateBlock.sha256,
    templateBlock: templateBlock.normalizedBlock,
    diff: diffBlocks(templateBlock.normalizedBlock, currentBlock.normalizedBlock),
  };
}

export async function inspectProject(projectDir, {
  kitDir = defaultKitStoreDir(),
} = {}) {
  const lock = await readLock(projectDir);
  const kitVersion = await readKitVersion(kitDir);
  const files = [];
  for (const name of managedFiles()) {
    files.push(await inspectManagedFile(projectDir, name, { kitDir, lock }));
  }
  return { projectDir, kitDir, kitVersion, lock, files };
}

export async function applyManagedAction(projectDir, filename, action, {
  kitDir = defaultKitStoreDir(),
} = {}) {
  const lock = (await readLock(projectDir)) || {
    kit_version: await readKitVersion(kitDir),
    files: {},
  };
  const info = await inspectManagedFile(projectDir, filename, { kitDir, lock });
  const targetPath = path.join(projectDir, filename);

  if (action === 'keep') {
    return { file: filename, action: 'keep', changed: false, state: info.state };
  }

  if (action === 'update' || action === 'overwrite') {
    if (info.state === 'missing' || info.state === 'unmanaged') {
      throw new Error(`Cannot ${action} ${filename} in state ${info.state}`);
    }
    const currentContent = await fs.readFile(targetPath, 'utf8');
    const updated = replaceManagedBlock(currentContent, info.templateBlock);
    await fs.writeFile(targetPath, updated, 'utf8');
    lock.kit_version = await readKitVersion(kitDir);
    lock.files[filename] = { block_sha256: info.templateSha256 };
    await writeLock(projectDir, lock);
    return { file: filename, action, changed: true, state: 'clean' };
  }

  if (action === 'merge') {
    if (info.state !== 'drifted') {
      throw new Error(`Cannot merge ${filename} in state ${info.state}`);
    }
    const currentContent = await fs.readFile(targetPath, 'utf8');
    const merged = mergeManagedBlock(currentContent, info.templateBlock);
    await fs.writeFile(targetPath, merged, 'utf8');
    return { file: filename, action: 'merge', changed: true, state: 'drifted' };
  }

  if (action === 'append') {
    if (info.state !== 'unmanaged') {
      throw new Error(`Cannot append to ${filename} in state ${info.state}`);
    }
    const currentContent = await fs.readFile(targetPath, 'utf8');
    const appended = appendManagedBlock(currentContent, info.templateBlock);
    await fs.writeFile(targetPath, appended, 'utf8');
    lock.kit_version = await readKitVersion(kitDir);
    lock.files[filename] = { block_sha256: info.templateSha256 };
    await writeLock(projectDir, lock);
    return { file: filename, action: 'append', changed: true, state: 'clean' };
  }

  throw new Error(`Unknown action: ${action}`);
}

export async function updateGitExclude(projectDir, {
  patterns = GIT_EXCLUDE_PATTERNS,
  ask = null,
  confirm = undefined,
} = {}) {
  const gitDir = path.join(projectDir, '.git');
  try {
    const stat = await fs.stat(gitDir);
    if (!stat.isDirectory()) {
      return { updated: false, reason: 'not-git-dir', added: [] };
    }
  } catch {
    return { updated: false, reason: 'no-git-dir', added: [] };
  }

  const excludePath = path.join(gitDir, 'info', 'exclude');
  let existing = '';
  if (await fileExists(excludePath)) {
    existing = await fs.readFile(excludePath, 'utf8');
  }
  const existingLines = new Set(
    normalizeNewlines(existing)
      .split('\n')
      .map((line) => line.trim()),
  );
  const missing = patterns.filter((pattern) => !existingLines.has(pattern));
  if (missing.length === 0) {
    return { updated: false, reason: 'already-present', added: [] };
  }

  let approved = false;
  if (typeof confirm === 'boolean') {
    approved = confirm;
  } else if (typeof ask === 'function') {
    approved = Boolean(
      await ask(`Add ${missing.join(', ')} to .git/info/exclude? [y/N] `),
    );
  }

  if (!approved) {
    return { updated: false, reason: 'declined', added: [] };
  }

  await fs.mkdir(path.dirname(excludePath), { recursive: true });
  const prefix = existing.length > 0 && !existing.endsWith('\n') ? '\n' : '';
  const addition = `${prefix}${missing.join('\n')}\n`;
  await fs.writeFile(excludePath, `${existing}${addition}`, 'utf8');
  return { updated: true, reason: 'added', added: missing };
}

function applyProjectOwnedPaths(content, projectDir) {
  let profile;
  try { profile = loadProjectProfile(projectDir); } catch { return content; }
  if (!profile?.found || !profile.ownedPaths?.length) return content;
  const formatted = profile.ownedPaths.map((entry) => `\`${entry}\``).join(', ');
  return content.replace(
    '- Builder owned paths: [configure `owned_paths` in `jackalope.toml`]',
    `- Builder owned paths: ${formatted}`,
  );
}

export async function initProject(projectDir, {
  kitDir = defaultKitStoreDir(),
  projectsFile = undefined,
  ask = null,
  excludeFromGit = undefined,
} = {}) {
  const kitVersion = await readKitVersion(kitDir);
  const existingLock = await readLock(projectDir);
  const lock = {
    kit_version: existingLock?.kit_version || kitVersion,
    files: { ...(existingLock?.files || {}) },
  };

  const results = [];
  for (const filename of managedFiles()) {
    const info = await inspectManagedFile(projectDir, filename, {
      kitDir,
      lock: existingLock,
    });
    if (info.state === 'missing') {
      let templateContent = await templateFor(filename, kitDir);
      if (filename === 'AGENTS.md') {
        templateContent = applyProjectOwnedPaths(templateContent, projectDir);
      }
      await fs.writeFile(path.join(projectDir, filename), templateContent, 'utf8');
      lock.files[filename] = { block_sha256: info.templateSha256 };
      lock.kit_version = kitVersion;
      results.push({ file: filename, action: 'written', state: 'clean' });
    } else {
      if (info.state === 'clean' && !lock.files[filename]) {
        lock.files[filename] = { block_sha256: info.currentSha256 };
      }
      results.push({
        file: filename,
        action: 'skipped',
        state: info.state,
        outdated: info.outdated,
      });
    }
  }

  const agentDir = path.join(projectDir, '.agent');
  await fs.mkdir(agentDir, { recursive: true });
  await fs.mkdir(path.join(agentDir, 'tasks'), { recursive: true });
  await fs.mkdir(path.join(agentDir, 'results'), { recursive: true });
  const scaffold = [];
  for (const item of AGENT_SCAFFOLD_FILES) {
    const targetPath = path.join(agentDir, item.name);
    if (!(await fileExists(targetPath))) {
      await fs.writeFile(targetPath, item.content, 'utf8');
      scaffold.push({ file: `.agent/${item.name}`, action: 'written' });
    } else {
      scaffold.push({ file: `.agent/${item.name}`, action: 'skipped' });
    }
  }

  await writeLock(projectDir, lock);

  if (projectsFile !== null) {
    await registerProject(projectDir, {
      projectsFile: projectsFile ?? defaultProjectsFile(kitDir),
    });
  }

  const gitExclude = await updateGitExclude(projectDir, {
    patterns: [...GIT_EXCLUDE_PATTERNS, ...managedFiles().filter((name) => !MANAGED_FILES.includes(name)).map((name) => `/${name}`)],
    ask,
    confirm: excludeFromGit,
  });

  return {
    projectDir,
    kitDir,
    kitVersion: lock.kit_version,
    files: results,
    scaffold,
    gitExclude,
  };
}

export async function readKnownProjects({
  kitDir = defaultKitStoreDir(),
  projectsFile = defaultProjectsFile(kitDir),
} = {}) {
  if (!(await fileExists(projectsFile))) return [];
  const raw = await fs.readFile(projectsFile, 'utf8');
  const data = JSON.parse(raw);
  if (!Array.isArray(data?.projects)) return [];
  return data.projects.filter((entry) => typeof entry === 'string' && entry.trim());
}

export async function registerProject(projectDir, {
  kitDir = defaultKitStoreDir(),
  projectsFile = defaultProjectsFile(kitDir),
} = {}) {
  const resolved = path.resolve(projectDir);
  const existing = await readKnownProjects({ kitDir, projectsFile });
  const key = process.platform === 'win32' ? resolved.toLowerCase() : resolved;
  const alreadyPresent = existing.some(
    (entry) => (process.platform === 'win32' ? entry.toLowerCase() : entry) === key,
  );
  if (alreadyPresent) return existing;
  const updated = [...existing, resolved];
  await fs.mkdir(path.dirname(projectsFile), { recursive: true });
  await fs.writeFile(projectsFile, `${JSON.stringify({ projects: updated }, null, 2)}\n`, 'utf8');
  return updated;
}

export async function prelaunchCheck(projectDir, {
  kitDir = defaultKitStoreDir(),
  prompt = null,
  warn = null,
} = {}) {
  const warnings = [];
  const emitWarning = (message) => {
    warnings.push(message);
    if (typeof warn === 'function') warn(message);
  };

  if (!(await fileExists(path.join(kitDir, 'VERSION')))) {
    emitWarning(`mux kit is not installed at ${kitDir}; skipping pre-launch check.`);
    return {
      ok: true,
      blocked: false,
      skipped: true,
      reason: 'kit-not-installed',
      warnings,
      files: [],
    };
  }

  const kitVersion = await readKitVersion(kitDir);
  let blocked = false;
  let blockReason = null;
  const files = [];

  for (const filename of MANAGED_FILES) {
    const currentLock = await readLock(projectDir);
    const info = await inspectManagedFile(projectDir, filename, {
      kitDir,
      lock: currentLock,
    });

    if (info.state === 'missing') {
      const templateContent = await fs.readFile(path.join(kitDir, filename), 'utf8');
      await fs.writeFile(path.join(projectDir, filename), templateContent, 'utf8');
      const nextLock = {
        kit_version: kitVersion,
        files: { ...(currentLock?.files || {}), [filename]: { block_sha256: info.templateSha256 } },
      };
      await writeLock(projectDir, nextLock);
      files.push({ file: filename, state: 'missing', action: 'written', changed: true });
      continue;
    }

    if (info.state === 'clean' && !info.outdated) {
      files.push({ file: filename, state: 'clean', outdated: false, action: 'ok', changed: false });
      continue;
    }

    if (info.state === 'clean' && info.outdated) {
      if (typeof prompt === 'function') {
        const rawAnswer = await prompt({
          file: filename,
          state: 'clean',
          outdated: true,
          currentVersion: info.currentVersion,
          templateVersion: info.templateVersion,
          choices: ['update', 'keep'],
          message: `${filename} is outdated (v${info.currentVersion} -> v${info.templateVersion}). Choose: update / keep`,
        });
        const choice = typeof rawAnswer === 'string' ? rawAnswer.trim().toLowerCase() : '';
        if (choice !== 'update' && choice !== 'keep') {
          blocked = true;
          blockReason = `Pre-launch prompt unanswered for outdated ${filename}`;
          files.push({ file: filename, state: 'clean', outdated: true, action: 'blocked', changed: false });
          continue;
        }
        const applied = await applyManagedAction(projectDir, filename, choice, { kitDir });
        files.push({ file: filename, state: applied.state, outdated: choice !== 'update', action: choice, changed: applied.changed });
      } else {
        emitWarning(`${filename} is outdated (v${info.currentVersion} -> v${info.templateVersion}); run mux init or update.`);
        files.push({ file: filename, state: 'clean', outdated: true, action: 'warned', changed: false });
      }
      continue;
    }

    if (info.state === 'drifted') {
      if (typeof prompt === 'function') {
        const rawAnswer = await prompt({
          file: filename,
          state: 'drifted',
          diff: info.diff,
          choices: ['keep', 'overwrite', 'merge'],
          message: `${filename} managed block has drifted. Choose: keep / overwrite / merge`,
        });
        const choice = typeof rawAnswer === 'string' ? rawAnswer.trim().toLowerCase() : '';
        if (choice !== 'keep' && choice !== 'overwrite' && choice !== 'merge') {
          blocked = true;
          blockReason = `Pre-launch prompt unanswered for drifted ${filename}`;
          files.push({ file: filename, state: 'drifted', action: 'blocked', changed: false, diff: info.diff });
          continue;
        }
        const applied = await applyManagedAction(projectDir, filename, choice, { kitDir });
        files.push({ file: filename, state: applied.state, action: choice, changed: applied.changed });
      } else {
        emitWarning(`${filename} managed block has drifted; leaving untouched.`);
        files.push({ file: filename, state: 'drifted', action: 'warned', changed: false, diff: info.diff });
      }
      continue;
    }

    if (info.state === 'unmanaged') {
      emitWarning(`${filename} exists without mux managed markers; leaving untouched.`);
      if (typeof prompt === 'function') {
        const rawAnswer = await prompt({
          file: filename,
          state: 'unmanaged',
          choices: ['keep', 'append'],
          message: `${filename} is unmanaged. Choose: keep / append`,
        });
        const choice = typeof rawAnswer === 'string' ? rawAnswer.trim().toLowerCase() : '';
        if (choice !== 'keep' && choice !== 'append') {
          blocked = true;
          blockReason = `Pre-launch prompt unanswered for unmanaged ${filename}`;
          files.push({ file: filename, state: 'unmanaged', action: 'blocked', changed: false });
          continue;
        }
        const applied = await applyManagedAction(projectDir, filename, choice, { kitDir });
        files.push({ file: filename, state: applied.state, action: choice, changed: applied.changed });
      } else {
        files.push({ file: filename, state: 'unmanaged', action: 'warned', changed: false });
      }
    }
  }

  return {
    ok: !blocked,
    blocked,
    skipped: false,
    reason: blockReason,
    warnings,
    files,
  };
}

export async function doctorProjects({
  projects = null,
  kitDir = defaultKitStoreDir(),
  projectsFile = defaultProjectsFile(kitDir),
  fallbackDir = null,
} = {}) {
  const kitVersion = await readKitVersion(kitDir);
  let targets = Array.isArray(projects) && projects.length > 0
    ? projects.map((dir) => path.resolve(dir))
    : await readKnownProjects({ kitDir, projectsFile });

  if (targets.length === 0 && fallbackDir) {
    targets = [path.resolve(fallbackDir)];
  }

  const summary = {
    projects: targets.length,
    missing: 0,
    drifted: 0,
    unmanaged: 0,
    outdated: 0,
    clean: 0,
  };
  const reportProjects = [];

  for (const projectDir of targets) {
    let exists = false;
    try {
      exists = (await fs.stat(projectDir)).isDirectory();
    } catch {
      exists = false;
    }

    if (!exists) {
      reportProjects.push({
        projectDir,
        exists: false,
        files: [],
        issues: { missing: [], drifted: [], unmanaged: [], outdated: [] },
      });
      continue;
    }

    const inspection = await inspectProject(projectDir, { kitDir });
    const issues = { missing: [], drifted: [], unmanaged: [], outdated: [] };
    for (const item of inspection.files) {
      if (item.state === 'missing') {
        issues.missing.push(item.file);
        summary.missing += 1;
      } else if (item.state === 'drifted') {
        issues.drifted.push(item.file);
        summary.drifted += 1;
      } else if (item.state === 'unmanaged') {
        issues.unmanaged.push(item.file);
        summary.unmanaged += 1;
      } else if (item.state === 'clean') {
        if (item.outdated) {
          issues.outdated.push(item.file);
          summary.outdated += 1;
        } else {
          summary.clean += 1;
        }
      }
    }
    reportProjects.push({
      projectDir,
      exists: true,
      files: inspection.files,
      issues,
    });
  }

  return { kitDir, kitVersion, projects: reportProjects, summary };
}
