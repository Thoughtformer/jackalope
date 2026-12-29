import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const DEFAULT_ROLES_SOURCE = fileURLToPath(new URL('../kit/roles', import.meta.url));
const DEFAULT_WORKFLOWS_SOURCE = fileURLToPath(new URL('../kit/workflows', import.meta.url));
const DEFAULT_LAYOUTS_SOURCE = fileURLToPath(new URL('../kit/layouts', import.meta.url));
const MANIFEST_NAME = 'starter-templates.json';

function sha256(content) {
  return createHash('sha256').update(String(content).replace(/\r\n/g, '\n'), 'utf8').digest('hex');
}

function parseTemplateVersion(content) {
  const fm = /^\uFEFF?---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(content)?.[1] ?? '';
  const match = /^version:[ \t]*(\d+)[ \t]*$/m.exec(fm);
  return match ? Number(match[1]) : 1;
}

function listMarkdown(dir) {
  if (!dir || !existsSync(dir)) return [];
  return readdirSync(dir, { withFileTypes: true })
    .filter((entry) => entry.isFile() && /\.md$/i.test(entry.name))
    .map((entry) => entry.name)
    .sort((a, b) => a.localeCompare(b));
}

function readManifest(filePath) {
  try {
    const parsed = JSON.parse(readFileSync(filePath, 'utf8'));
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed.seeded)) {
      return { seeded: parsed.seeded && typeof parsed.seeded === 'object' ? parsed.seeded : {} };
    }
  } catch {}
  return { seeded: {} };
}

function buildVersionedWorkflowCopy(content, version) {
  const updatedName = content.replace(
    /^(name:[ \t]*")([^"]*)("[ \t]*)$/m,
    (_, pre, orig, post) => `${pre}Recommended v${version}: ${orig}${post}`,
  );
  return updatedName.replace(
    /^(description:[ \t]*")([^"]*)("[ \t]*)$/m,
    (_, pre, orig, post) => `${pre}Updated starter v${version} added beside your edited copy. ${orig}${post}`,
  );
}

/**
 * Seed shipped starter roles and workflows into the Library folders.
 * - Never overwrites user-edited or pre-existing files.
 * - Does not re-create a file the user intentionally deleted at the same version.
 * - Upgrades an untouched seeded file in place when the shipped version increases.
 * - For an edited seeded workflow whose shipped version increases, leaves the user's copy
 *   untouched and adds the new version under a separate name ("Recommended v<N>: ...").
 */
export function seedStarterTemplates({
  stateDirectory,
  rolesFolder = join(stateDirectory, 'roles'),
  workflowsFolder = join(stateDirectory, 'workflows'),
  rolesSource = DEFAULT_ROLES_SOURCE,
  workflowsSource = DEFAULT_WORKFLOWS_SOURCE,
} = {}) {
  if (!stateDirectory) throw new Error('stateDirectory is required to seed starter templates');
  const manifestPath = join(stateDirectory, MANIFEST_NAME);
  const manifest = readManifest(manifestPath);
  const seeded = { ...manifest.seeded };
  const results = [];
  let dirty = false;

  const groups = [
    { kind: 'roles', sourceDir: rolesSource, targetDir: rolesFolder },
    { kind: 'workflows', sourceDir: workflowsSource, targetDir: workflowsFolder },
  ];

  for (const { kind, sourceDir, targetDir } of groups) {
    const files = listMarkdown(sourceDir);
    if (!files.length) continue;
    mkdirSync(targetDir, { recursive: true });

    for (const file of files) {
      const key = `${kind}/${file}`;
      const content = readFileSync(join(sourceDir, file), 'utf8');
      const version = parseTemplateVersion(content);
      const hash = sha256(content);
      const targetPath = join(targetDir, file);
      const prev = seeded[key] ?? null;

      if (!existsSync(targetPath)) {
        if (prev && prev.version >= version) {
          results.push({ key, action: 'skipped-deleted', version });
          continue;
        }
        writeFileSync(targetPath, content, { encoding: 'utf8', flag: 'wx' });
        seeded[key] = { version, sha256: hash };
        dirty = true;
        results.push({ key, action: 'seeded', version });
        continue;
      }

      const currentHash = sha256(readFileSync(targetPath, 'utf8'));
      if (prev && prev.sha256 === currentHash && version > prev.version) {
        writeFileSync(targetPath, content, 'utf8');
        seeded[key] = { version, sha256: hash };
        dirty = true;
        results.push({ key, action: 'upgraded', version });
      } else if (kind === 'workflows' && prev && prev.sha256 !== currentHash && version > prev.version) {
        results.push({ key, action: 'kept', version });
        const stem = file.replace(/\.md$/i, '');
        const versionedFile = `${stem}-v${version}.md`;
        const versionedKey = `${kind}/${versionedFile}`;
        const versionedPath = join(targetDir, versionedFile);
        const prevVersioned = seeded[versionedKey] ?? null;
        if (!existsSync(versionedPath) && !(prevVersioned && prevVersioned.version >= version)) {
          const versionedContent = buildVersionedWorkflowCopy(content, version);
          writeFileSync(versionedPath, versionedContent, { encoding: 'utf8', flag: 'wx' });
          seeded[versionedKey] = { version, sha256: sha256(versionedContent) };
          dirty = true;
          results.push({ key: versionedKey, action: 'added-versioned', version });
        }
      } else {
        results.push({ key, action: 'kept', version });
      }
    }
  }

  if (dirty) {
    mkdirSync(stateDirectory, { recursive: true });
    writeFileSync(manifestPath, `${JSON.stringify({ seeded }, null, 2)}\n`, 'utf8');
  }

  return { manifestPath, results };
}

export const STARTER_LAYOUT_ORDER = Object.freeze([
  'flow-state',
  'solo',
  'quad',
  'crew',
  'review-desk',
  'face-off',
  'think-tank',
  'focus',
]);

/**
 * Load a shipped starter layout JSON file (e.g. kit/layouts/flow-state.json).
 * @param {string} [name]
 * @param {string} [layoutsSource]
 */
export function loadShippedStarterLayout(name = 'flow-state', layoutsSource = DEFAULT_LAYOUTS_SOURCE) {
  const filePath = join(layoutsSource, `${name}.json`);
  if (!existsSync(filePath)) return null;
  try {
    const parsed = JSON.parse(readFileSync(filePath, 'utf8'));
    if (parsed && typeof parsed === 'object' && parsed.layout && typeof parsed.layout === 'object') {
      return {
        name: String(parsed.name || name),
        description: typeof parsed.description === 'string' ? parsed.description : '',
        version: Number(parsed.version) || 1,
        layout: parsed.layout,
        builtIn: true,
      };
    }
  } catch {}
  return null;
}

/**
 * List all shipped read-only starter layouts in display order from kit/layouts/index.json.
 * Shows only entries whose JSON file actually exists; handles empty or partial directories cleanly.
 * Built-in starter layouts are never copied into the user's saved-layouts.json.
 * @param {string} [layoutsSource]
 */
export function listShippedStarterLayouts(layoutsSource = DEFAULT_LAYOUTS_SOURCE) {
  if (!layoutsSource || !existsSync(layoutsSource)) return [];
  const indexPath = join(layoutsSource, 'index.json');
  /** @type {Array<{ name: string, description?: string }>} */
  let entries = [];
  if (existsSync(indexPath)) {
    try {
      const parsed = JSON.parse(readFileSync(indexPath, 'utf8'));
      if (Array.isArray(parsed)) {
        entries = parsed.filter((item) => item && typeof item.name === 'string' && item.name.trim());
      }
    } catch {}
  } else {
    entries = STARTER_LAYOUT_ORDER.map((name) => ({ name }));
  }
  const results = [];
  for (const item of entries) {
    const loaded = loadShippedStarterLayout(item.name.trim(), layoutsSource);
    if (!loaded) continue;
    results.push({
      ...loaded,
      description: typeof item.description === 'string' && item.description.trim()
        ? item.description.trim()
        : loaded.description,
    });
  }
  return results;
}

/**
 * Non-destructively mark first-launch application of the shipped starter layout ("flow-state").
 * - Runs only when no existing saved-layouts.json AND no existing layout.json exist
 *   and first launch has not been recorded before.
 * - Never writes into saved-layouts.json, never overwrites user layouts, and never affects existing users.
 */
export function seedStarterLayouts({
  stateDirectory,
  layoutsSource = DEFAULT_LAYOUTS_SOURCE,
  layoutName = 'flow-state',
} = {}) {
  if (!stateDirectory) throw new Error('stateDirectory is required to seed starter layouts');
  const starter = loadShippedStarterLayout(layoutName, layoutsSource);
  if (!starter) return { seeded: false, applyOnFirstLaunch: false, layout: null };

  const manifestPath = join(stateDirectory, MANIFEST_NAME);
  const manifest = readManifest(manifestPath);
  const seeded = { ...manifest.seeded };
  const key = `layouts/${layoutName}.json`;
  const layoutFile = join(stateDirectory, 'layout.json');
  const savedLayoutsFile = join(stateDirectory, 'saved-layouts.json');

  const hasSavedState = existsSync(layoutFile);
  const hasSavedLayouts = existsSync(savedLayoutsFile);
  const alreadySeeded = Boolean(seeded[key]);

  if (alreadySeeded || hasSavedState || hasSavedLayouts) {
    return { seeded: false, applyOnFirstLaunch: false, layout: null };
  }

  mkdirSync(stateDirectory, { recursive: true });
  seeded[key] = { version: starter.version, sha256: sha256(JSON.stringify(starter.layout)) };
  writeFileSync(manifestPath, `${JSON.stringify({ seeded }, null, 2)}\n`, 'utf8');
  return { seeded: true, applyOnFirstLaunch: true, layout: starter.layout };
}
