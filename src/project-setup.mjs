import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import {
  AGENT_SCAFFOLD_FILES,
  GIT_EXCLUDE_PATTERNS,
  MANAGED_FILES,
  appendManagedBlock,
  defaultRepoKitDir,
  extractManagedBlock,
  inspectManagedFile,
  readKitVersion,
  readLock,
  updateGitExclude,
  writeLock,
} from './mux/kit.mjs';
import { loadProjectProfile } from './project-profile.mjs';

function atomicWriteFileSync(targetPath, content) {
  mkdirSync(dirname(targetPath), { recursive: true });
  const tempPath = `${targetPath}.${randomUUID().slice(0, 8)}.tmp`;
  writeFileSync(tempPath, content, 'utf8');
  renameSync(tempPath, targetPath);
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

/**
 * Inspect whether a project folder has Jackalope's managed team rules set up.
 */
export async function inspectProjectSetup(projectDir, { kitDir = defaultRepoKitDir() } = {}) {
  const lock = await readLock(projectDir);
  const agentsInfo = await inspectManagedFile(projectDir, 'AGENTS.md', { kitDir, lock });
  const setUp = agentsInfo.state === 'clean' || agentsInfo.state === 'drifted';
  return {
    projectDir,
    setUp,
    state: agentsInfo.state,
    outdated: Boolean(agentsInfo.outdated),
  };
}

/**
 * Run in-process project team-rules setup (equivalent to `mux init`), with explicit consent.
 * - Writes nothing unless consent === true.
 * - Uses atomic writes.
 * - Preserves an existing unmanaged AGENTS.md by appending the marked managed section.
 * - Idempotent on repeat runs.
 */
export async function runProjectSetup(projectDir, {
  consent = false,
  kitDir = defaultRepoKitDir(),
  excludeFromGit = true,
} = {}) {
  if (consent !== true) {
    const err = new Error('Explicit user consent (consent: true) is required before writing project team rules.');
    err.statusCode = 400;
    throw err;
  }

  const kitVersion = await readKitVersion(kitDir);
  const existingLock = await readLock(projectDir);
  const lock = {
    kit_version: existingLock?.kit_version || kitVersion,
    files: { ...(existingLock?.files || {}) },
  };

  const results = [];
  for (const filename of MANAGED_FILES) {
    const info = await inspectManagedFile(projectDir, filename, { kitDir, lock: existingLock });
    const targetPath = join(projectDir, filename);

    if (info.state === 'missing') {
      let templateContent = readFileSync(join(kitDir, filename), 'utf8');
      if (filename === 'AGENTS.md') {
        templateContent = applyProjectOwnedPaths(templateContent, projectDir);
      }
      atomicWriteFileSync(targetPath, templateContent);
      lock.files[filename] = { block_sha256: info.templateSha256 };
      lock.kit_version = kitVersion;
      results.push({ file: filename, action: 'written', state: 'clean' });
    } else if (info.state === 'unmanaged' && filename === 'AGENTS.md') {
      const existing = readFileSync(targetPath, 'utf8');
      const appended = appendManagedBlock(existing, info.templateBlock);
      atomicWriteFileSync(targetPath, appended);
      lock.files[filename] = { block_sha256: info.templateSha256 };
      lock.kit_version = kitVersion;
      results.push({ file: filename, action: 'appended', state: 'clean' });
    } else {
      if (info.state === 'clean' && !lock.files[filename]) {
        lock.files[filename] = { block_sha256: info.currentSha256 };
      }
      results.push({ file: filename, action: 'skipped', state: info.state, outdated: info.outdated });
    }
  }

  const agentDir = join(projectDir, '.agent');
  mkdirSync(join(agentDir, 'tasks'), { recursive: true });
  mkdirSync(join(agentDir, 'results'), { recursive: true });
  const scaffold = [];
  for (const item of AGENT_SCAFFOLD_FILES) {
    const targetPath = join(agentDir, item.name);
    if (!existsSync(targetPath)) {
      atomicWriteFileSync(targetPath, item.content);
      scaffold.push({ file: `.agent/${item.name}`, action: 'written' });
    } else {
      scaffold.push({ file: `.agent/${item.name}`, action: 'skipped' });
    }
  }

  await writeLock(projectDir, lock);

  const gitExclude = await updateGitExclude(projectDir, {
    patterns: [...GIT_EXCLUDE_PATTERNS, '/.jackalope/'],
    confirm: excludeFromGit,
  });

  const finalAgents = readFileSync(join(projectDir, 'AGENTS.md'), 'utf8');
  return {
    projectDir,
    setUp: Boolean(extractManagedBlock(finalAgents)),
    kitVersion: lock.kit_version,
    files: results,
    scaffold,
    gitExclude,
  };
}
