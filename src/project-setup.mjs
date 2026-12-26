import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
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
  replaceManagedBlock,
  sha256,
  updateGitExclude,
  writeLock,
} from './mux/kit.mjs';
import { backupConfigFile } from './allocation-config.mjs';
import { getGitCapability, git, hasOwnRepository } from './git-workspace.mjs';
import { loadProjectProfile, parseProjectProfile } from './project-profile.mjs';
import { ENGINEERING_LOOP_ID, WORKFLOW_FILE, prepareProjectTeam, recommendTeam, resolveTeam, saveProjectProfile } from './project-team.mjs';
import { appendActivity } from './activity-record.mjs';

const SKIP_DIRS = new Set(['node_modules', '.git', '.jackalope', '.agent', 'dist', 'build', 'target', 'vendor']);
const SOURCE_DIR_NAMES = ['src', 'lib', 'app', 'public', 'test', 'tests', 'docs'];

function hasFiles(dir, depth = 3) {
  let entries;
  try { entries = readdirSync(dir, { withFileTypes: true }); } catch { return false; }
  for (const e of entries) {
    if (e.isFile()) return true;
    if (e.isDirectory() && depth > 0 && !SKIP_DIRS.has(e.name) && hasFiles(join(dir, e.name), depth - 1)) return true;
  }
  return false;
}

/**
 * Detect owned_paths globs that match real files: top-level src/lib/app/public/test(s)/docs
 * and the same names one level down (e.g. `<name>/public`). Returns [] when nothing is found.
 */
export function detectOwnedPaths(projectDir) {
  const found = [];
  const scan = (base, prefix) => {
    for (const name of SOURCE_DIR_NAMES) {
      const abs = join(base, name);
      try { if (!statSync(abs).isDirectory()) continue; } catch { continue; }
      if (hasFiles(abs)) found.push(`${prefix}${name}/**`);
    }
  };
  scan(projectDir, '');
  let top = [];
  try { top = readdirSync(projectDir, { withFileTypes: true }); } catch {}
  for (const e of top) {
    if (!e.isDirectory() || e.name.startsWith('.') || SKIP_DIRS.has(e.name) || SOURCE_DIR_NAMES.includes(e.name)) continue;
    scan(join(projectDir, e.name), `${e.name}/`);
  }
  return found;
}

function atomicWriteFileSync(targetPath, content) {
  mkdirSync(dirname(targetPath), { recursive: true });
  const tempPath = `${targetPath}.${randomUUID().slice(0, 8)}.tmp`;
  try {
    writeFileSync(tempPath, content, 'utf8');
    renameSync(tempPath, targetPath);
  } catch (error) {
    try { unlinkSync(tempPath); } catch {}
    throw error;
  }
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
 * Detect a starter verify_command array from common project files.
 * Returns null if no supported test stack is detected.
 */
export function detectVerifyCommand(projectDir) {
  const pkgPath = join(projectDir, 'package.json');
  if (existsSync(pkgPath)) {
    try {
      const pkg = JSON.parse(readFileSync(pkgPath, 'utf8'));
      const testScript = typeof pkg?.scripts?.test === 'string' ? pkg.scripts.test.trim() : '';
      if (testScript && !/no test specified/i.test(testScript)) {
        return ['npm', 'test'];
      }
      for (const name of ['check', 'lint']) {
        if (typeof pkg?.scripts?.[name] === 'string' && pkg.scripts[name].trim()) return ['npm', 'run', name];
      }
    } catch {}
  }

  if (
    existsSync(join(projectDir, 'pyproject.toml'))
    || existsSync(join(projectDir, 'pytest.ini'))
    || existsSync(join(projectDir, 'conftest.py'))
  ) {
    return ['pytest'];
  }

  if (existsSync(join(projectDir, 'go.mod'))) {
    return ['go', 'test', './...'];
  }

  if (existsSync(join(projectDir, 'Cargo.toml'))) {
    return ['cargo', 'test'];
  }

  return null;
}

/**
 * Build a starter jackalope.toml following the exact parseProjectProfile schema.
 */
export function buildStarterProfileToml({ verifyCommand = null, agents = [], ownedPaths = null } = {}) {
  const cleanAgents = [...new Set((agents ?? []).map((a) => String(a).trim().toLowerCase()).filter(Boolean))];
  // Only detected globs are written; never assume src/** exists.
  const cleanOwned = Array.isArray(ownedPaths) ? ownedPaths : [];
  const lines = [
    '# J.A.C.K.A.L.O.P.E. Project Profile',
    '# Declares verification, preferred agents, and merge-guard boundaries for this repository.',
    '',
  ];
  if (Array.isArray(verifyCommand) && verifyCommand.length > 0) {
    lines.push(`verify_command = [${verifyCommand.map((s) => JSON.stringify(s)).join(', ')}]`);
  } else {
    lines.push('# verify_command is unset: add your project test command (needs a verify command).');
  }
  lines.push(`agents = [${cleanAgents.map((s) => JSON.stringify(s)).join(', ')}]`);
  if (cleanOwned.length) {
    lines.push(`owned_paths = [${cleanOwned.map((s) => JSON.stringify(s)).join(', ')}]`);
  } else {
    lines.push('# owned_paths is unset: no source folders were detected yet.');
  }
  lines.push('require_verify_before_merge = true');
  // A new project starts with the recommended team, a primary and a backup per role, so one click gets a
  // working setup. It is plain TOML the person can change at any time in Project team or by editing the file.
  if (cleanAgents.length) {
    const { team, backup } = recommendTeam(cleanAgents);
    lines.push('', '# Recommended team (change anytime in Project team, or edit here).', '[team]');
    lines.push(`workflow = ${JSON.stringify(ENGINEERING_LOOP_ID)}`);
    for (const [role, agent] of Object.entries(team)) if (agent) lines.push(`${role} = ${JSON.stringify(agent)}`);
    const backups = Object.entries(backup).filter(([, agent]) => agent);
    if (backups.length) {
      lines.push('', '[team.backup]');
      for (const [role, agent] of backups) lines.push(`${role} = ${JSON.stringify(agent)}`);
    }
  }
  lines.push('');
  const text = lines.join('\n');
  // Validate against the real schema parser before ever writing.
  parseProjectProfile(text);
  return text;
}

function inspectGitRepoState(projectDir) {
  const gitAvailable = getGitCapability().available;
  if (!gitAvailable) {
    return { gitAvailable: false, isGitRepo: false, hasCommits: false, needsInitialCommit: false, gitIdentityConfigured: false };
  }
  let isGitRepo = false;
  try {
    isGitRepo = hasOwnRepository(projectDir, { requireGit: true });
  } catch {
    isGitRepo = false;
  }
  if (!isGitRepo) {
    return { gitAvailable: true, isGitRepo: false, hasCommits: false, needsInitialCommit: false, gitIdentityConfigured: false };
  }
  const head = git(projectDir, ['rev-parse', '--verify', 'HEAD']);
  const hasCommits = head.status === 0;
  const name = git(projectDir, ['config', 'user.name']);
  const email = git(projectDir, ['config', 'user.email']);
  const gitIdentityConfigured = Boolean(name.status === 0 && name.stdout.trim() && email.status === 0 && email.stdout.trim());
  return {
    gitAvailable: true,
    isGitRepo: true,
    hasCommits,
    needsInitialCommit: !hasCommits,
    gitIdentityConfigured,
  };
}

/**
 * Inspect whether a project folder has Jackalope's managed team rules, initial commit, and jackalope.toml.
 */
export async function inspectProjectSetup(projectDir, { kitDir = defaultRepoKitDir() } = {}) {
  const lock = await readLock(projectDir);
  const agentsInfo = await inspectManagedFile(projectDir, 'AGENTS.md', { kitDir, lock });
  const setUp = agentsInfo.state === 'clean' || agentsInfo.state === 'drifted';
  const gitState = inspectGitRepoState(projectDir);
  const needsStarterProfile = !existsSync(join(projectDir, 'jackalope.toml'));
  const detectedVerifyCommand = detectVerifyCommand(projectDir);
  return {
    projectDir,
    setUp,
    state: agentsInfo.state,
    outdated: Boolean(agentsInfo.outdated),
    gitAvailable: gitState.gitAvailable,
    isGitRepo: gitState.isGitRepo,
    hasCommits: gitState.hasCommits,
    needsInitialCommit: gitState.needsInitialCommit,
    gitIdentityConfigured: gitState.gitIdentityConfigured,
    needsStarterProfile,
    detectedVerifyCommand,
  };
}

/**
 * Run in-process project setup (equivalent to `mux init` plus optional new-folder helpers), with explicit consent.
 * - Writes nothing unless consent === true.
 * - Uses atomic writes.
 * - Preserves an existing unmanaged AGENTS.md by appending the marked managed section.
 * - Optionally creates an empty starting commit (only when git repo has 0 commits and user.name/email are set; never edits git config).
 * - Optionally creates a starter jackalope.toml (never overwrites an existing one).
 * - Idempotent on repeat runs and logs setup actions in .jackalope/activity.jsonl.
 */
export async function runProjectSetup(projectDir, {
  consent = false,
  kitDir = defaultRepoKitDir(),
  excludeFromGit = true,
  createInitialCommit = false,
  createStarterProfile = false,
  readyAgents = [],
} = {}) {
  if (consent !== true) {
    const err = new Error('Explicit user consent (consent: true) is required before writing project setup.');
    err.statusCode = 400;
    throw err;
  }

  // Optional starter jackalope.toml FIRST so AGENTS.md can reflect owned_paths immediately.
  let starterProfile = { action: 'not-requested' };
  const profilePath = join(projectDir, 'jackalope.toml');
  if (createStarterProfile) {
    if (existsSync(profilePath)) {
      starterProfile = { action: 'skipped-exists', path: profilePath };
    } else {
      const verifyCommand = detectVerifyCommand(projectDir);
      const toml = buildStarterProfileToml({ verifyCommand, agents: readyAgents, ownedPaths: detectOwnedPaths(projectDir) });
      atomicWriteFileSync(profilePath, toml);
      starterProfile = { action: 'written', path: profilePath, verifyCommand };
      try {
        appendActivity(projectDir, {
          agentId: '',
          paneName: '',
          eventType: 'project.setup',
          detail: verifyCommand
            ? `Created starter jackalope.toml (verify: ${verifyCommand.join(' ')})`
            : 'Created starter jackalope.toml (verify_command unset)',
        });
      } catch {}
    }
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

  if (results.some((r) => r.action === 'written' || r.action === 'appended')) {
    try {
      appendActivity(projectDir, {
        agentId: '',
        paneName: '',
        eventType: 'project.setup',
        detail: 'Set up managed team rules (AGENTS.md and .agent/ scaffold)',
      });
    } catch {}
  }

  // Optional empty initial commit (never touches existing commits; never modifies git config)
  let initialCommit = { action: 'not-requested' };
  if (createInitialCommit) {
    const gitState = inspectGitRepoState(projectDir);
    if (!gitState.isGitRepo) {
      initialCommit = { action: 'skipped-not-git', reason: 'Folder is not a git repository.' };
    } else if (gitState.hasCommits) {
      initialCommit = { action: 'skipped-has-commits', reason: 'Repository already has commits.' };
    } else if (!gitState.gitIdentityConfigured) {
      initialCommit = {
        action: 'skipped-no-git-identity',
        reason: 'Skipped initial commit because git user.name and/or user.email are not configured.',
      };
    } else {
      const commitRes = git(projectDir, ['commit', '--allow-empty', '-m', 'chore: initial empty commit']);
      if (commitRes.status === 0) {
        initialCommit = { action: 'created' };
        try {
          appendActivity(projectDir, {
            agentId: '',
            paneName: '',
            eventType: 'project.setup',
            detail: 'Created empty starting commit so agents can work on branches',
          });
        } catch {}
      } else {
        initialCommit = { action: 'failed', reason: commitRes.stderr.trim() || 'Could not create empty starting commit.' };
      }
    }
  }

  const finalAgents = readFileSync(join(projectDir, 'AGENTS.md'), 'utf8');
  return {
    projectDir,
    setUp: Boolean(extractManagedBlock(finalAgents)),
    kitVersion: lock.kit_version,
    files: results,
    scaffold,
    gitExclude,
    initialCommit,
    starterProfile,
  };
}

/**
 * Inspect whether an existing project is eligible for the ask-once workflow upgrade offer.
 * Read-only: writes nothing. Eligible when a project has a jackalope.toml, Orchestration is not Off,
 * and no workflow key. Projects without [team] are offered a team along with the workflow.
 */
export async function inspectWorkflowUpgrade(projectDir, { kitDir = defaultRepoKitDir() } = {}) {
  let profile;
  try { profile = loadProjectProfile(projectDir); }
  catch { return { eligible: false, workflow: null, enabled: false, hasTeam: false, changes: [], outdatedManagedFiles: [], editedManagedFiles: [] }; }

  const hasTeam = Boolean(profile.found && profile.team);
  const enabled = profile.team?.enabled !== false;
  const workflow = profile.team?.workflow ?? null;
  if (!profile.found || !enabled || workflow) {
    return { eligible: false, workflow, enabled, hasTeam, changes: [], outdatedManagedFiles: [], editedManagedFiles: [] };
  }

  const lock = await readLock(projectDir);
  const outdatedManagedFiles = [];
  const editedManagedFiles = [];
  for (const filename of MANAGED_FILES) {
    try {
      const info = await inspectManagedFile(projectDir, filename, { kitDir, lock });
      if (info.state === 'clean' && info.outdated) outdatedManagedFiles.push(filename);
      else if (info.state === 'drifted') editedManagedFiles.push(filename);
    } catch {}
  }

  const changes = [
    ...(hasTeam ? [] : ['Add a team from your ready agents; Jackalope then briefs open agents']),
    `Set [team] workflow = "${ENGINEERING_LOOP_ID}" in jackalope.toml (backup kept)`,
    `Write ${WORKFLOW_FILE}`,
    ...outdatedManagedFiles.map((f) => `Update unmodified managed block in ${f} (backup kept)`),
    ...editedManagedFiles.map((f) => `Keep edited managed block in ${f} (not overwritten)`),
  ];
  return { eligible: true, workflow: null, enabled: true, hasTeam, changes, outdatedManagedFiles, editedManagedFiles };
}

/**
 * Apply the user's explicit choice ('accept' | 'decline') for the ask-once workflow upgrade.
 * Never mutates Off projects, projects without a jackalope.toml, or projects that already set [team] workflow.
 */
export async function applyWorkflowUpgrade(projectDir, {
  choice,
  kitDir = defaultRepoKitDir(),
  libraryDir = null,
  libraryWorkflowsDir = null,
  registry = null,
  readyAgents = [],
} = {}) {
  if (choice !== 'accept' && choice !== 'decline') {
    const err = new Error('Explicit choice ("accept" or "decline") is required.');
    err.statusCode = 400;
    throw err;
  }
  const status = await inspectWorkflowUpgrade(projectDir, { kitDir });
  if (!status.eligible) {
    return { applied: false, reason: 'not-eligible', workflow: status.workflow, updatedManagedFiles: [], editedManagedFiles: [] };
  }

  if (choice === 'decline') {
    saveProjectProfile(projectDir, { team: { workflow: 'plan-build-verify-review' } }, { registry });
    return { applied: true, choice, workflow: 'plan-build-verify-review', updatedManagedFiles: [], editedManagedFiles: [] };
  }

  let team = { workflow: ENGINEERING_LOOP_ID };
  if (!status.hasTeam) {
    // Prefer the agents this project already lists; fall back to whatever is ready.
    const listed = loadProjectProfile(projectDir, { registry }).agents ?? [];
    const preferred = readyAgents.filter((id) => listed.includes(id));
    const recommended = recommendTeam(preferred.length ? preferred : readyAgents);
    team = { ...recommended.team, backup: recommended.backup, ...team };
  }
  saveProjectProfile(projectDir, { team }, { registry });
  const profile = loadProjectProfile(projectDir, { registry });
  const roles = resolveTeam({ profile, registry });
  prepareProjectTeam(projectDir, { roles, profile }, { libraryDir, libraryWorkflowsDir });

  const kitVersion = await readKitVersion(kitDir);
  const existingLock = await readLock(projectDir);
  const lock = { kit_version: existingLock?.kit_version || kitVersion, files: { ...(existingLock?.files || {}) } };
  const updatedManagedFiles = [];
  const editedManagedFiles = [];

  for (const filename of MANAGED_FILES) {
    const info = await inspectManagedFile(projectDir, filename, { kitDir, lock: existingLock });
    const targetPath = join(projectDir, filename);
    if (info.state === 'clean' && info.outdated) {
      backupConfigFile(targetPath);
      const current = readFileSync(targetPath, 'utf8');
      let nextBlock = info.templateBlock;
      if (filename === 'AGENTS.md') nextBlock = applyProjectOwnedPaths(nextBlock, projectDir);
      atomicWriteFileSync(targetPath, replaceManagedBlock(current, nextBlock));
      lock.files[filename] = { block_sha256: sha256(nextBlock) };
      lock.kit_version = kitVersion;
      updatedManagedFiles.push(filename);
    } else if (info.state === 'drifted') {
      editedManagedFiles.push(filename);
    }
  }
  if (updatedManagedFiles.length) await writeLock(projectDir, lock);

  return {
    applied: true,
    choice,
    workflow: ENGINEERING_LOOP_ID,
    workflowFile: WORKFLOW_FILE,
    updatedManagedFiles,
    editedManagedFiles,
  };
}
