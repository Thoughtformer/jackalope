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

// Grok's installed-plugin list has no documented file, so look for the plugin's own manifest.
function findPlugin(dir, depth) {
  let entries = [];
  try { entries = readdirSync(dir, { withFileTypes: true }).filter((e) => e.isDirectory()); } catch { return null; }
  for (const entry of entries) {
    const child = join(dir, entry.name);
    for (const file of [join(child, '.claude-plugin', 'plugin.json'), join(child, 'plugin.json')]) {
      try {
        const parsed = JSON.parse(readFileSync(file, 'utf8'));
        if (parsed?.name === 'mattpocock-skills' && parsed.version) return String(parsed.version);
      } catch {}
    }
    const nested = depth > 0 ? findPlugin(child, depth - 1) : null;
    if (nested) return nested;
  }
  return null;
}

// Gemini CLI copies bare skills with no version.
function detectGeminiVersion(homeDir) {
  const skills = join(homeDir, '.gemini', 'skills');
  return ['tdd', 'grilling'].every((name) => existsSync(join(skills, name, 'SKILL.md'))) ? 'installed' : null;
}

/**
 * Detect installed mattpocock-skills version per agent by reading only known plugin manifests.
 * Returns "not found" for any agent whose manifest is absent or unreadable.
 */
export function detectMattPocockSkillVersions({ homeDir = homedir() } = {}) {
  const claude = detectClaudeVersion(homeDir);
  return {
    claude: claude ?? 'not found',
    // Grok reads Claude Code plugins on its own.
    grok: claude ?? findPlugin(join(homeDir, '.grok', 'plugins'), 3) ?? 'not found',
    gemini: detectGeminiVersion(homeDir) ?? 'not found',
    codex: detectCodexVersion(homeDir) ?? 'not found',
    agy: detectAgyVersion(homeDir) ?? 'not found',
  };
}
