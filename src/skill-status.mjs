import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

function readJsonVersion(file) {
  if (!existsSync(file)) return null;
  try {
    const parsed = JSON.parse(readFileSync(file, 'utf8'));
    return typeof parsed?.version === 'string' && parsed.version.trim() ? parsed.version.trim() : null;
  } catch {
    return null;
  }
}

function compareSemver(a, b) {
  const pa = a.split('.').map((n) => Number.parseInt(n, 10) || 0);
  const pb = b.split('.').map((n) => Number.parseInt(n, 10) || 0);
  for (let i = 0; i < Math.max(pa.length, pb.length); i += 1) {
    const d = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (d !== 0) return d;
  }
  return a.localeCompare(b);
}

function readLatestCacheVersion(cacheBase) {
  if (!existsSync(cacheBase)) return null;
  let entries = [];
  try { entries = readdirSync(cacheBase, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name); }
  catch { return null; }
  if (!entries.length) return null;
  entries.sort(compareSemver);
  for (let i = entries.length - 1; i >= 0; i -= 1) {
    const dir = join(cacheBase, entries[i]);
    const v = readJsonVersion(join(dir, '.claude-plugin', 'plugin.json'))
      ?? readJsonVersion(join(dir, 'package.json'));
    if (v) return v;
  }
  return null;
}

function detectClaudeVersion(homeDir) {
  const installed = join(homeDir, '.claude', 'plugins', 'installed_plugins.json');
  if (existsSync(installed)) {
    try {
      const parsed = JSON.parse(readFileSync(installed, 'utf8'));
      const plugins = parsed?.plugins ?? {};
      for (const key of ['mattpocock-skills@mattpocock', 'mattpocock-skills@claude-plugins-official']) {
        const entry = Array.isArray(plugins[key]) ? plugins[key][0] : plugins[key];
        if (typeof entry?.version === 'string' && entry.version.trim()) return entry.version.trim();
      }
    } catch {}
  }
  return readLatestCacheVersion(join(homeDir, '.claude', 'plugins', 'cache', 'mattpocock', 'mattpocock-skills'))
    ?? readLatestCacheVersion(join(homeDir, '.claude', 'plugins', 'cache', 'claude-plugins-official', 'mattpocock-skills'));
}

function detectCodexVersion(homeDir) {
  return readLatestCacheVersion(join(homeDir, '.codex', 'plugins', 'cache', 'mattpocock', 'mattpocock-skills'));
}

function detectAgyVersion(homeDir) {
  const base = join(homeDir, '.gemini', 'config', 'plugins', 'mattpocock-skills');
  return readJsonVersion(join(base, '.claude-plugin', 'plugin.json'))
    ?? readJsonVersion(join(base, 'package.json'));
}

/**
 * Detect installed mattpocock-skills version per agent by reading only known plugin manifests.
 * Returns "not found" for any agent whose manifest is absent or unreadable.
 */
export function detectMattPocockSkillVersions({ homeDir = homedir() } = {}) {
  return {
    claude: detectClaudeVersion(homeDir) ?? 'not found',
    codex: detectCodexVersion(homeDir) ?? 'not found',
    agy: detectAgyVersion(homeDir) ?? 'not found',
  };
}
