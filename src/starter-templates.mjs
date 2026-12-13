import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const DEFAULT_ROLES_SOURCE = fileURLToPath(new URL('../kit/roles', import.meta.url));
const DEFAULT_WORKFLOWS_SOURCE = fileURLToPath(new URL('../kit/workflows', import.meta.url));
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
