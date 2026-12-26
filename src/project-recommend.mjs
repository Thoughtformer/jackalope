import { existsSync, readdirSync } from 'node:fs';
import { extname, join } from 'node:path';
import { getGitCapability, git, hasOwnRepository } from './git-workspace.mjs';

const RESERVED_WINDOWS_NAME = /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i;
const INVALID_FILENAME_CHARS = /[<>:"|?*\x00-\x1f]/;

const SCAFFOLD_NAMES = new Set([
  '.git',
  '.gitignore',
  '.gitattributes',
  '.agent',
  '.jackalope',
  '.claude',
  '.codex',
  '.gemini',
  '.agents',
  'agents.md',
  'claude.md',
  'gemini.md',
  'jackalope.toml',
  '.ds_store',
  'thumbs.db',
  'desktop.ini',
]);

const SOURCE_EXTENSIONS = new Set([
  '.js', '.mjs', '.cjs', '.ts', '.tsx', '.jsx',
  '.py', '.rb', '.go', '.rs', '.java', '.kt',
  '.c', '.cc', '.cpp', '.h', '.hpp', '.cs',
  '.php', '.swift', '.sh', '.ps1', '.bat', '.cmd',
  '.html', '.htm', '.css', '.scss', '.sass', '.less',
  '.vue', '.svelte', '.sql', '.r', '.lua', '.pl',
  '.ex', '.exs', '.scala', '.dart', '.zig',
]);

const DISORDER_NAME_PATTERNS = [
  /(?:^|[\s._(-])copy(?=$|[\s._)\d-])/i,
  /(?:^|[\s._-])old(?=$|[\s._-])/i,
  /\.(?:bak|orig|tmp)(?:$|\.)/i,
  /~$/,
];

const LOOSE_SOURCE_THRESHOLD = 8;

export function validateProjectName(name) {
  if (typeof name !== 'string' || !name.trim()) {
    return { ok: false, error: 'Enter a project name.' };
  }
  if (name.length > 200) {
    return { ok: false, error: 'Project name is too long.' };
  }
  if (/[\\/]/.test(name)) {
    return { ok: false, error: 'Project name cannot contain path separators.' };
  }
  if (name === '.' || name.includes('..')) {
    return { ok: false, error: 'Project name cannot contain "..".' };
  }
  if (/[.\s]$/.test(name)) {
    return { ok: false, error: 'Project name cannot end with a dot or space.' };
  }
  if (INVALID_FILENAME_CHARS.test(name)) {
    return { ok: false, error: 'Project name contains unsupported characters.' };
  }
  if (RESERVED_WINDOWS_NAME.test(name)) {
    return { ok: false, error: 'Project name is a reserved Windows name.' };
  }
  return { ok: true, name };
}

function isDisorderlyName(name) {
  return DISORDER_NAME_PATTERNS.some((pattern) => pattern.test(name));
}

function isScaffoldPath(filePath) {
  const top = String(filePath ?? '').replaceAll('\\', '/').split('/')[0].toLowerCase();
  return SCAFFOLD_NAMES.has(top);
}

function hasUncommittedChanges(root) {
  const result = git(root, ['status', '--porcelain=v1', '-z']);
  if (result.status !== 0 || !result.stdout) return false;
  const rows = result.stdout.split('\0').filter(Boolean);
  for (let index = 0; index < rows.length; index += 1) {
    const row = rows[index];
    const status = row.slice(0, 2);
    const currentPath = row.slice(3);
    if (!isScaffoldPath(currentPath)) return true;
    if (/^[RC]|^.[RC]/.test(status)) {
      const origPath = rows[++index];
      if (origPath && !isScaffoldPath(origPath)) return true;
    }
  }
  return false;
}

export function recommendNextStep(root) {
  if (existsSync(join(root, '.agent', 'journey.md'))) {
    return {
      state: 'journey',
      skill: 'trailhead',
      title: 'Existing project journey found',
      why: 'Found .agent/journey.md. Trailhead summarizes where things stand and suggests one next step — you approve before any work starts.',
    };
  }

  let entries = [];
  try {
    entries = readdirSync(root, { withFileTypes: true });
  } catch {
    entries = [];
  }

  const meaningful = entries.filter((entry) => !SCAFFOLD_NAMES.has(entry.name.toLowerCase()));
  if (meaningful.length === 0) {
    return {
      state: 'empty',
      skill: 'kindling',
      title: 'Empty project folder',
      why: 'No project files yet. Kindling turns a rough idea into a short brief you approve before planning or building.',
    };
  }

  const gitCap = getGitCapability();
  const hasGit = gitCap.available ? hasOwnRepository(root) : existsSync(join(root, '.git'));

  if (!hasGit) {
    const hasDisorderName = meaningful.some((entry) => isDisorderlyName(entry.name));
    let looseSourceFiles = 0;
    for (const entry of meaningful) {
      if (entry.isFile() && SOURCE_EXTENSIONS.has(extname(entry.name).toLowerCase())) {
        looseSourceFiles += 1;
      }
    }
    if (hasDisorderName || looseSourceFiles > LOOSE_SOURCE_THRESHOLD) {
      return {
        state: 'disorder',
        skill: 'corral',
        title: 'Unorganized folder without Git',
        why: 'Found leftover copies or many loose top-level files with no version history. Corral proposes a clean folder layout for your approval before moving anything.',
      };
    }
    return {
      state: 'no-git',
      skill: 'backtrail',
      title: 'Existing files without Git history',
      why: 'No Git repository found yet. Backtrail organizes existing work into clean initial commits — you approve the plan before it commits.',
    };
  }

  if (gitCap.available && hasUncommittedChanges(root)) {
    return {
      state: 'uncommitted',
      skill: 'backtrail',
      title: 'Uncommitted changes found',
      why: 'Working tree has uncommitted files. Backtrail groups pending work into clean commits for your approval before committing.',
    };
  }

  return {
    state: 'clean',
    skill: 'tuneup',
    title: 'Existing Git repository is clean',
    why: 'Project has version history and a clean working tree. Tuneup audits structure and risks and asks for your approval before changing anything.',
  };
}
