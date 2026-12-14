import { constants, copyFileSync, existsSync, readdirSync, readFileSync, statSync, writeFileSync, mkdirSync, renameSync, rmSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseRoutingToml } from './mux/router.mjs';
import { taskRoutes } from './workflows.mjs';
import { packetRoles, parseChatTemplates } from './mux/handoff.mjs';

const ID_PATTERN = /^[a-z0-9][a-z0-9-]{0,47}$/;
const TIERS = new Set(['paid', 'free']);
const KINDS = new Set(['cli', 'manual']);
const HEADROOM_RANK = { STRONG: 3, FAIR: 2, WEAK: 1 };
const RATING_RANK = { TOP: 4, STRONG: 3, FAIR: 2, WEAK: 1, NONE: 0 };
const VALID_TASKS = new Set(Object.keys(taskRoutes));
const DEFAULT_ALLOCATION_PATH = fileURLToPath(new URL('../kit/ALLOCATION.toml', import.meta.url));

const BUILDING_TASKS = ['requirements', 'scaffold', 'implementation', 'frontend', 'testing', 'conversation'];
const REVIEWING_TASKS = ['research', 'analysis', 'architecture', 'strategy', 'review', 'defensive', 'writing', 'launch'];
const EVERYTHING_TASKS = [...new Set([...BUILDING_TASKS, ...REVIEWING_TASKS])];

export function normalizePreset(preset) {
  const value = String(preset ?? 'everything').trim().toLowerCase();
  if (value === 'building' || value === 'builder') return 'building';
  if (value === 'reviewing' || value === 'reviewer') return 'reviewing';
  if (value === 'everything' || value === 'general') return 'everything';
  throw new Error(`Unknown preset "${preset}"`);
}

export function presetTasksFor(preset, allocation, canWriteAgent = true) {
  const normalized = normalizePreset(preset);
  const base = normalized === 'building' ? BUILDING_TASKS : normalized === 'reviewing' ? REVIEWING_TASKS : EVERYTHING_TASKS;
  return base.filter((task) => canWriteAgent || !canWrite(task, allocation));
}

function atomicWriteFileSync(filePath, content) {
  const dir = path.dirname(filePath);
  mkdirSync(dir, { recursive: true });
  const tempPath = path.join(dir, `.${path.basename(filePath)}.tmp-${process.pid}-${randomUUID().slice(0, 8)}`);
  try {
    writeFileSync(tempPath, content, { encoding: 'utf8', flag: 'wx' });
    renameSync(tempPath, filePath);
  } catch (error) {
    rmSync(tempPath, { force: true });
    throw error;
  }
}

export const MAX_CONFIG_BACKUPS = 20;

function parseBackupTimestamp(name, prefix) {
  if (!name.startsWith(prefix)) return null;
  const rest = name.slice(prefix.length);
  const m = /^(\d{4})(\d{2})(\d{2})-(\d{2})(\d{2})(\d{2})(?:-(\d+))?$/.exec(rest);
  if (!m) return null;
  const [, y, mo, d, h, mi, s, seq] = m;
  return {
    iso: `${y}-${mo}-${d}T${h}:${mi}:${s}`,
    label: `${y}-${mo}-${d} ${h}:${mi}:${s}${seq ? ` (#${seq})` : ''}`,
    sortKey: `${y}${mo}${d}${h}${mi}${s}-${String(Number(seq || 0)).padStart(4, '0')}`,
  };
}

export function listConfigBackups(filePath) {
  const target = path.resolve(filePath);
  const dir = path.dirname(target);
  const prefix = `${path.basename(target)}.bak-`;
  if (!existsSync(dir)) return [];
  const items = [];
  for (const name of readdirSync(dir)) {
    const parsed = parseBackupTimestamp(name, prefix);
    if (!parsed) continue;
    const full = path.join(dir, name);
    try {
      const stat = statSync(full);
      if (!stat.isFile()) continue;
      items.push({
        name,
        path: full,
        timestamp: parsed.iso,
        label: parsed.label,
        sortKey: parsed.sortKey,
        mtimeMs: stat.mtimeMs,
        size: stat.size,
      });
    } catch {}
  }
  items.sort((a, b) => b.sortKey.localeCompare(a.sortKey) || b.mtimeMs - a.mtimeMs);
  return items.map(({ sortKey: _s, ...entry }) => entry);
}

export function pruneConfigBackups(filePath, keep = MAX_CONFIG_BACKUPS) {
  const limit = Number.isInteger(keep) && keep > 0 ? keep : MAX_CONFIG_BACKUPS;
  const backups = listConfigBackups(filePath);
  const removed = [];
  for (const old of backups.slice(limit)) {
    try {
      rmSync(old.path, { force: true });
      removed.push(old.path);
    } catch {}
  }
  return removed;
}

export function backupConfigFile(filePath, { now = new Date(), keep = MAX_CONFIG_BACKUPS } = {}) {
  if (!existsSync(filePath)) return null;
  const pad = (n) => String(n).padStart(2, '0');
  const stamp = `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`;
  const base = `${filePath}.bak-${stamp}`;
  for (let suffix = 0; suffix < 1000; suffix += 1) {
    const candidate = suffix === 0 ? base : `${base}-${suffix}`;
    try {
      copyFileSync(filePath, candidate, constants.COPYFILE_EXCL);
      pruneConfigBackups(filePath, keep);
      return candidate;
    } catch (error) {
      if (error.code === 'EEXIST') continue;
      throw error;
    }
  }
  throw new Error(`Could not create a unique backup for ${path.basename(filePath)}`);
}

export function backupAllocationFile(filePath, now = new Date()) {
  return backupConfigFile(filePath, { now, keep: MAX_CONFIG_BACKUPS });
}

export function restoreConfigBackup(filePath, backupName, { validateAllocation = true, now = new Date() } = {}) {
  const target = path.resolve(filePath);
  const prefix = `${path.basename(target)}.bak-`;
  if (typeof backupName !== 'string' || backupName.includes('/') || backupName.includes('\\') || !parseBackupTimestamp(backupName, prefix)) {
    throw new Error('Invalid backup name');
  }
  const backupPath = path.join(path.dirname(target), backupName);
  if (!existsSync(backupPath)) {
    throw new Error(`Backup "${backupName}" was not found`);
  }
  const content = readFileSync(backupPath, 'utf8');
  if (validateAllocation) {
    const result = writeAllocationProfileAtomic(target, content, { now });
    return { ...result, restoredFrom: backupName };
  }
  const backupOfCurrent = existsSync(target) ? backupConfigFile(target, { now }) : null;
  atomicWriteFileSync(target, content);
  return { file: target, backupPath: backupOfCurrent, restoredFrom: backupName };
}

export function serializeAllocationToml(config) {
  const lines = [];
  const customTasks = Object.entries(config.tasks ?? {});
  if (customTasks.length) {
    lines.push('[tasks]');
    for (const [id, task] of customTasks) {
      lines.push(`${id} = { label = ${JSON.stringify(task.label)}, writes = ${task.writes ? 'true' : 'false'} }`);
    }
    lines.push('');
  }
  for (const sub of config.subscriptions ?? []) {
    lines.push('[[subscription]]');
    lines.push(`id = ${JSON.stringify(sub.id)}`);
    lines.push(`label = ${JSON.stringify(sub.label || sub.id)}`);
    lines.push(`tier = ${JSON.stringify(sub.tier)}`);
    lines.push(`headroom = ${JSON.stringify(sub.headroom)}`);
    lines.push('');
  }
  for (const surface of config.surfaces ?? []) {
    lines.push('[[surface]]');
    lines.push(`id = ${JSON.stringify(surface.id)}`);
    lines.push(`subscription = ${JSON.stringify(surface.subscription)}`);
    lines.push(`kind = ${JSON.stringify(surface.kind)}`);
    lines.push(`label = ${JSON.stringify(surface.label || surface.id)}`);
    if (surface.url) lines.push(`url = ${JSON.stringify(surface.url)}`);
    const ratings = Object.entries(surface.ratings ?? {});
    if (ratings.length) {
      const pairs = ratings.map(([task, rating]) => `${task} = ${JSON.stringify(rating)}`).join(', ');
      lines.push(`ratings = { ${pairs} }`);
    }
    lines.push('');
  }
  const routeEntries = Object.entries(config.routes ?? {});
  if (routeEntries.length) {
    lines.push('[routes]');
    for (const [task, order] of routeEntries) {
      lines.push(`${task} = [${order.map((entry) => JSON.stringify(entry)).join(', ')}]`);
    }
    lines.push('');
  }
  const customPacketRoles = Object.entries(config.packetRoles ?? {}).filter(([role, value]) => {
    const builtin = packetRoles[role];
    return !builtin || builtin.template !== value.template || builtin.account_role !== value.account_role;
  });
  if (customPacketRoles.length) {
    lines.push('[packet_roles]');
    for (const [role, value] of customPacketRoles) {
      lines.push(`${role} = { template = ${JSON.stringify(value.template)}, account_role = ${JSON.stringify(value.account_role)} }`);
    }
    lines.push('');
  }
  return `${lines.join('\n').trimEnd()}\n`;
}

export function writeAllocationProfileAtomic(filePath, content, { now = new Date(), templates } = {}) {
  const targetFile = path.resolve(filePath);
  const text = String(content ?? '');
  validateTomlSyntax(text, targetFile);
  let parsed;
  try {
    parsed = parseRoutingToml(text);
  } catch (error) {
    throw configError(targetFile, `malformed TOML: ${error instanceof Error ? error.message : String(error)}`);
  }
  const existed = existsSync(targetFile);
  const previous = existed ? readFileSync(targetFile, 'utf8') : null;
  const backupPath = existed ? backupAllocationFile(targetFile, now) : null;

  try {
    atomicWriteFileSync(targetFile, text);
    const allocation = loadAllocation({ file: targetFile, templates });
    return { allocation, file: targetFile, backupPath };
  } catch (error) {
    if (existed && previous !== null) atomicWriteFileSync(targetFile, previous);
    else rmSync(targetFile, { force: true });
    throw error;
  }
}

function mutateAllocationAtomically(transform, { file, validateAfterWrite } = {}) {
  const directory = process.env.MUX_HOME || path.join(os.homedir(), '.mux');
  const targetFile = file ? path.resolve(file) : path.join(directory, 'allocation.toml');
  const existed = existsSync(targetFile);
  const previous = existed ? readFileSync(targetFile, 'utf8') : null;
  const baseAllocation = existed ? loadAllocation({ file: targetFile }) : loadAllocation({ file: DEFAULT_ALLOCATION_PATH });
  const backupPath = existed ? backupAllocationFile(targetFile) : null;

  try {
    const nextConfig = transform(structuredClone(baseAllocation));
    const serialized = serializeAllocationToml(nextConfig);
    atomicWriteFileSync(targetFile, serialized);
    const validated = loadAllocation({ file: targetFile });
    if (typeof validateAfterWrite === 'function') validateAfterWrite(validated, targetFile);
    return { allocation: validated, file: targetFile, backupPath };
  } catch (error) {
    if (existed && previous !== null) atomicWriteFileSync(targetFile, previous);
    else rmSync(targetFile, { force: true });
    throw error;
  }
}

function insertSurfaceIntoRoute(order, surfaceId, placement) {
  const filtered = order.filter((entry) => entry !== surfaceId);
  if (placement === 'primary') return [surfaceId, ...filtered];
  if (placement === 'fallback') return [...filtered, surfaceId];
  // Default 'secondary': insert after first existing choice, never displacing index 0.
  if (filtered.length === 0) return [surfaceId];
  return [filtered[0], surfaceId, ...filtered.slice(1)];
}

export function upsertAgentAllocation({
  id,
  label,
  subscription,
  preset = 'everything',
  placement = 'secondary',
  canWriteAgent = true,
  file,
  validateAfterWrite,
} = {}) {
  if (!['primary', 'secondary', 'fallback'].includes(placement)) {
    throw new Error(`Invalid placement "${placement}"`);
  }
  return mutateAllocationAtomically((current) => {
    const sub = typeof subscription === 'string'
      ? { id: subscription, label: subscription, tier: 'paid', headroom: 'STRONG' }
      : {
          id: subscription?.id || id,
          label: subscription?.label || subscription?.id || label || id,
          tier: subscription?.tier === 'free' ? 'free' : 'paid',
          headroom: subscription?.headroom || (subscription?.tier === 'free' ? 'WEAK' : 'STRONG'),
        };
    if (!current.subscriptions.some((entry) => entry.id === sub.id)) {
      current.subscriptions.push(sub);
    }
    const tasks = presetTasksFor(preset, current, canWriteAgent);
    const ratingValue = placement === 'primary' ? 'TOP' : 'STRONG';
    const nextRatings = Object.fromEntries(tasks.map((task) => [task, ratingValue]));
    const existingSurface = current.surfaces.find((entry) => entry.id === id);
    if (existingSurface) {
      existingSurface.label = label || existingSurface.label;
      existingSurface.subscription = sub.id;
      existingSurface.kind = 'cli';
      existingSurface.ratings = nextRatings;
    } else {
      current.surfaces.push({
        id,
        subscription: sub.id,
        kind: 'cli',
        label: label || id,
        url: '',
        ratings: nextRatings,
      });
    }
    // Always materialize effective routes so explicit [routes] includes the surface.
    const nextRoutes = {};
    const taskSet = new Set(tasks);
    for (const [task, order] of Object.entries(current.routes)) {
      if (taskSet.has(task)) {
        nextRoutes[task] = insertSurfaceIntoRoute(order, id, placement);
      } else {
        nextRoutes[task] = order.filter((entry) => entry !== id);
      }
    }
    current.routes = nextRoutes;
    return current;
  }, { file, validateAfterWrite });
}

export function updateAgentAllocation({
  id,
  preset,
  placement,
  canWriteAgent = true,
  file,
  validateAfterWrite,
} = {}) {
  if (placement !== undefined && !['primary', 'secondary', 'fallback'].includes(placement)) {
    throw new Error(`Invalid placement "${placement}"`);
  }
  return mutateAllocationAtomically((current) => {
    const surface = current.surfaces.find((entry) => entry.id === id);
    if (!surface) throw new Error(`Allocation surface "${id}" was not found`);
    const effectiveTasks = preset !== undefined
      ? presetTasksFor(preset, current, canWriteAgent)
      : Object.entries(current.routes)
          .filter(([task, order]) => order.includes(id) && (canWriteAgent || !canWrite(task, current)))
          .map(([task]) => task);
    const targetPlacement = placement ?? 'secondary';
    const ratingValue = targetPlacement === 'primary' ? 'TOP' : 'STRONG';
    surface.ratings = Object.fromEntries(effectiveTasks.map((task) => [task, ratingValue]));
    const taskSet = new Set(effectiveTasks);
    const nextRoutes = {};
    for (const [task, order] of Object.entries(current.routes)) {
      if (taskSet.has(task)) {
        nextRoutes[task] = insertSurfaceIntoRoute(order, id, targetPlacement);
      } else {
        nextRoutes[task] = order.filter((entry) => entry !== id);
      }
    }
    current.routes = nextRoutes;
    return current;
  }, { file, validateAfterWrite });
}

export function removeSurfaceFromRoutes(id, { file, validateAfterWrite } = {}) {
  return mutateAllocationAtomically((current) => {
    const nextRoutes = {};
    for (const [task, order] of Object.entries(current.routes)) {
      nextRoutes[task] = order.filter((entry) => entry !== id);
    }
    current.routes = nextRoutes;
    return current;
  }, { file, validateAfterWrite });
}

export function appendSurface({ id, subscription, label }) {
  const directory = process.env.MUX_HOME || path.join(os.homedir(), '.mux');
  const file = path.join(directory, 'allocation.toml');
  const existed = existsSync(file);
  const previous = existed ? readFileSync(file, 'utf8') : null;
  const initial = previous ?? readFileSync(DEFAULT_ALLOCATION_PATH, 'utf8');
  const sub = typeof subscription === 'string' ? { id: subscription } : subscription;
  mkdirSync(directory, { recursive: true });
  if (existed) backupAllocationFile(file);
  try {
    atomicWriteFileSync(file, initial);
    const current = loadAllocation({ file });
    let addition = '';
    if (!current.subscriptions.some((entry) => entry.id === sub?.id)) {
      addition += `\n[[subscription]]\nid = ${JSON.stringify(sub?.id)}\nlabel = ${JSON.stringify(sub?.label || sub?.id)}\ntier = ${JSON.stringify(sub?.tier)}\nheadroom = ${JSON.stringify(sub?.headroom)}\n`;
    }
    addition += `\n[[surface]]\nid = ${JSON.stringify(id)}\nsubscription = ${JSON.stringify(sub?.id)}\nkind = "cli"\nlabel = ${JSON.stringify(label || id)}\n`;
    atomicWriteFileSync(file, initial + addition);
    return loadAllocation({ file });
  } catch (error) {
    if (existed) writeFileSync(file, previous, 'utf8');
    else rmSync(file, { force: true });
    throw error;
  }
}

function configError(filePath, message) {
  return new Error(`Invalid allocation config (${filePath}): ${message}`);
}

function stripLineComment(line) {
  let quote = null;
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i];
    if (quote) {
      if (ch === '\\' && quote === '"') {
        i += 1;
        continue;
      }
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
    } else if (ch === '#') {
      return line.slice(0, i);
    }
  }
  return line;
}

function validateTomlSyntax(raw, filePath) {
  const lines = String(raw ?? '').replace(/\r\n/g, '\n').split('\n');
  let balance = 0;

  for (let index = 0; index < lines.length; index += 1) {
    const lineNumber = index + 1;
    const cleaned = stripLineComment(lines[index]).trim();
    if (!cleaned) continue;

    let quote = null;
    for (let i = 0; i < cleaned.length; i += 1) {
      const ch = cleaned[i];
      if (quote) {
        if (ch === '\\' && quote === '"') {
          i += 1;
          continue;
        }
        if (ch === quote) quote = null;
        continue;
      }
      if (ch === '"' || ch === "'") {
        quote = ch;
      } else if (ch === '[' || ch === '{') {
        balance += 1;
      } else if (ch === ']' || ch === '}') {
        balance -= 1;
        if (balance < 0) {
          throw configError(filePath, `malformed TOML at line ${lineNumber}: unexpected closing bracket`);
        }
      }
    }

    if (quote) {
      throw configError(filePath, `malformed TOML at line ${lineNumber}: unterminated string`);
    }

    if (balance === 0) {
      const isArrayHeader = cleaned.startsWith('[[') && cleaned.endsWith(']]') && cleaned.length > 4;
      const isTableHeader = !cleaned.startsWith('[[') && cleaned.startsWith('[') && cleaned.endsWith(']') && cleaned.length > 2;
      if (isArrayHeader || isTableHeader) continue;

      if (cleaned.startsWith('[') || cleaned.endsWith(']')) {
        // Could be a key = [...] assignment ending with ]
        const eq = cleaned.indexOf('=');
        if (eq <= 0 || !cleaned.slice(eq + 1).trim()) {
          throw configError(filePath, `malformed TOML at line ${lineNumber}: invalid header or assignment`);
        }
        continue;
      }

      const eq = cleaned.indexOf('=');
      if (eq <= 0) {
        throw configError(filePath, `malformed TOML at line ${lineNumber}: expected key = value`);
      }
      const val = cleaned.slice(eq + 1).trim();
      if (!val) {
        throw configError(filePath, `malformed TOML at line ${lineNumber}: missing value`);
      }
    }
  }

  if (balance !== 0) {
    throw configError(filePath, 'malformed TOML: unclosed bracket or brace');
  }
}

export function resolveAllocationPath({ file } = {}) {
  if (file) return path.resolve(file);
  const muxHome = process.env.MUX_HOME || path.join(os.homedir(), '.mux');
  const userPath = path.join(muxHome, 'allocation.toml');
  if (existsSync(userPath)) return userPath;
  return DEFAULT_ALLOCATION_PATH;
}

function validateConfig(parsed, filePath, templates) {
  if (!parsed || typeof parsed !== 'object') {
    throw configError(filePath, 'parsed config must be an object');
  }

  const tasks = {};
  if (parsed.tasks !== undefined) {
    if (!parsed.tasks || typeof parsed.tasks !== 'object' || Array.isArray(parsed.tasks)) throw configError(filePath, '[tasks] must be a table');
    for (const [id, task] of Object.entries(parsed.tasks)) {
      if (!/^[a-z][a-z0-9_]{0,31}$/.test(id) || VALID_TASKS.has(id)) throw configError(filePath, `invalid or built-in task id "${id}"`);
      if (!task || typeof task !== 'object' || Array.isArray(task) || typeof task.label !== 'string' || task.label.length < 1 || task.label.length > 60) throw configError(filePath, `task "${id}" requires a label of 1-60 characters`);
      if (task.writes !== undefined && typeof task.writes !== 'boolean') throw configError(filePath, `task "${id}" writes must be a boolean`);
      tasks[id] = { label: task.label, writes: task.writes ?? false };
    }
  }
  const validTasks = new Set([...VALID_TASKS, ...Object.keys(tasks)]);
  const rawSubs = parsed.subscription;
  if (!Array.isArray(rawSubs) || rawSubs.length === 0) {
    throw configError(filePath, 'must declare at least one [[subscription]]');
  }

  const subscriptions = [];
  const subIds = new Set();
  for (let i = 0; i < rawSubs.length; i += 1) {
    const sub = rawSubs[i];
    if (!sub || typeof sub !== 'object') {
      throw configError(filePath, `subscription[${i}] must be a table`);
    }
    if (typeof sub.id !== 'string' || !ID_PATTERN.test(sub.id)) {
      throw configError(filePath, `subscription[${i}].id "${sub.id}" must match ${ID_PATTERN}`);
    }
    if (subIds.has(sub.id)) {
      throw configError(filePath, `duplicate subscription id "${sub.id}"`);
    }
    if (typeof sub.tier !== 'string' || !TIERS.has(sub.tier)) {
      throw configError(filePath, `subscription "${sub.id}" has invalid tier "${sub.tier}" (expected paid or free)`);
    }
    if (typeof sub.headroom !== 'string' || !Object.hasOwn(HEADROOM_RANK, sub.headroom)) {
      throw configError(filePath, `subscription "${sub.id}" has invalid headroom "${sub.headroom}" (expected STRONG, FAIR, or WEAK)`);
    }
    subIds.add(sub.id);
    subscriptions.push({
      id: sub.id,
      label: typeof sub.label === 'string' && sub.label.trim() ? sub.label : sub.id,
      tier: sub.tier,
      headroom: sub.headroom,
    });
  }

  const rawSurfaces = parsed.surface;
  if (!Array.isArray(rawSurfaces) || rawSurfaces.length === 0) {
    throw configError(filePath, 'must declare at least one [[surface]]');
  }

  const surfaces = [];
  const surfaceIds = new Set();
  for (let i = 0; i < rawSurfaces.length; i += 1) {
    const surface = rawSurfaces[i];
    if (!surface || typeof surface !== 'object') {
      throw configError(filePath, `surface[${i}] must be a table`);
    }
    if (typeof surface.id !== 'string' || !ID_PATTERN.test(surface.id)) {
      throw configError(filePath, `surface[${i}].id "${surface.id}" must match ${ID_PATTERN}`);
    }
    if (surfaceIds.has(surface.id)) {
      throw configError(filePath, `duplicate surface id "${surface.id}"`);
    }
    if (typeof surface.subscription !== 'string' || !subIds.has(surface.subscription)) {
      throw configError(filePath, `surface "${surface.id}" references unknown subscription "${surface.subscription}"`);
    }
    if (typeof surface.kind !== 'string' || !KINDS.has(surface.kind)) {
      throw configError(filePath, `surface "${surface.id}" has invalid kind "${surface.kind}" (expected cli or manual)`);
    }

    const ratings = {};
    if (surface.ratings !== undefined) {
      if (!surface.ratings || typeof surface.ratings !== 'object' || Array.isArray(surface.ratings)) {
        throw configError(filePath, `surface "${surface.id}" ratings must be an inline table`);
      }
      for (const [task, rating] of Object.entries(surface.ratings)) {
        if (!validTasks.has(task)) {
          throw configError(filePath, `surface "${surface.id}" has unknown task key "${task}" in ratings`);
        }
        if (typeof rating !== 'string' || !Object.hasOwn(RATING_RANK, rating)) {
          throw configError(filePath, `surface "${surface.id}" has invalid rating "${rating}" for task "${task}"`);
        }
        ratings[task] = rating;
      }
    }

    surfaceIds.add(surface.id);
    surfaces.push({
      id: surface.id,
      subscription: surface.subscription,
      kind: surface.kind,
      label: typeof surface.label === 'string' && surface.label.trim() ? surface.label : surface.id,
      url: typeof surface.url === 'string' ? surface.url : '',
      ratings,
    });
  }

  const explicitRoutes = {};
  if (parsed.routes !== undefined) {
    if (!parsed.routes || typeof parsed.routes !== 'object' || Array.isArray(parsed.routes)) {
      throw configError(filePath, '[routes] must be a table');
    }
    for (const [task, order] of Object.entries(parsed.routes)) {
      if (!validTasks.has(task)) {
        throw configError(filePath, `unknown task key "${task}" in [routes]`);
      }
      if (!Array.isArray(order) || order.some((entry) => typeof entry !== 'string' || !ID_PATTERN.test(entry))) {
        throw configError(filePath, `[routes].${task} must be an array of valid surface ids`);
      }
      explicitRoutes[task] = [...order];
    }
  }

  const roles = { ...packetRoles };
  if (parsed.packet_roles !== undefined) {
    if (!parsed.packet_roles || typeof parsed.packet_roles !== 'object' || Array.isArray(parsed.packet_roles)) {
      throw configError(filePath, '[packet_roles] must be a table');
    }
    for (const [role, config] of Object.entries(parsed.packet_roles)) {
      if (!/^[a-z][a-z0-9_]{0,31}$/.test(role)) throw configError(filePath, `invalid packet role "${role}"`);
      if (!config || typeof config !== 'object' || Array.isArray(config) || typeof config.template !== 'string' || !templates.has(config.template)) {
        throw configError(filePath, `unknown template for packet role "${role}"`);
      }
      const accountRole = config.account_role ?? role;
      if (typeof accountRole !== 'string' || !/^[a-z][a-z0-9_-]{0,31}$/.test(accountRole)) {
        throw configError(filePath, `invalid account_role for packet role "${role}"`);
      }
      roles[role] = { template: config.template, account_role: accountRole };
    }
  }
  return { subscriptions, surfaces, explicitRoutes, packetRoles: roles, tasks };
}

export function saveAllocationRoutes(routes, { file, validateAfterWrite } = {}) {
  if (!routes || typeof routes !== 'object' || Array.isArray(routes)) {
    throw new Error('routes must be an object mapping task keys to ordered agent lists');
  }
  return mutateAllocationAtomically((config) => {
    const nextRoutes = { ...(config.explicitRoutes ?? config.routes ?? {}) };
    const validTasks = new Set([...Object.keys(taskRoutes), ...Object.keys(config.tasks ?? {})]);
    for (const [task, list] of Object.entries(routes)) {
      if (!validTasks.has(task) || !Array.isArray(list)) continue;
      const clean = [...new Set(
        list
          .map((entry) => String(entry ?? '').trim().toLowerCase())
          .filter((id) => ID_PATTERN.test(id)),
      )];
      if (clean.length) nextRoutes[task] = clean;
    }
    config.routes = nextRoutes;
    config.explicitRoutes = nextRoutes;
    return config;
  }, { file, validateAfterWrite });
}

export function canWrite(task, allocation) {
  return ['implementation', 'scaffold', 'frontend'].includes(task) ||
    (Object.hasOwn(allocation?.tasks ?? {}, task) && allocation.tasks[task].writes === true);
}

export function generateRoutes(config) {
  const subscriptions = config?.subscriptions ?? [];
  const surfaces = config?.surfaces ?? [];
  const explicitRoutes = config?.explicitRoutes ?? config?.routes ?? {};
  const subById = new Map(subscriptions.map((sub) => [sub.id, sub]));

  const routes = {};
  const routeSources = {};

  for (const task of [...Object.keys(taskRoutes), ...Object.keys(config?.tasks ?? {})]) {
    if (Object.hasOwn(explicitRoutes, task)) {
      routes[task] = [...explicitRoutes[task]];
      routeSources[task] = 'routes table';
      continue;
    }

    const candidates = surfaces
      .map((surface, index) => {
        const rating = surface.ratings?.[task];
        const ratingRank = RATING_RANK[rating] ?? 0;
        if (ratingRank <= 0) return null;
        const sub = subById.get(surface.subscription);
        const headroomRank = HEADROOM_RANK[sub?.headroom] ?? 0;
        const paidRank = sub?.tier === 'paid' ? 1 : 0;
        return { id: surface.id, ratingRank, headroomRank, paidRank, index };
      })
      .filter(Boolean)
      .sort((a, b) => (
        (b.ratingRank - a.ratingRank)
        || (b.headroomRank - a.headroomRank)
        || (b.paidRank - a.paidRank)
        || (a.index - b.index)
      ));

    routes[task] = candidates.map((item) => item.id);
    routeSources[task] = 'ratings';
  }

  return { routes, routeSources };
}

export function loadAllocation({ file, templates } = {}) {
  const filePath = resolveAllocationPath({ file });
  let raw;
  try {
    raw = readFileSync(filePath, 'utf8');
  } catch (error) {
    throw configError(filePath, error instanceof Error ? error.message : String(error));
  }

  validateTomlSyntax(raw, filePath);

  let parsed;
  try {
    parsed = parseRoutingToml(raw);
  } catch (error) {
    throw configError(filePath, `malformed TOML: ${error instanceof Error ? error.message : String(error)}`);
  }

  if (parsed.packet_roles !== undefined && !templates) {
    const userKit = path.join(process.env.MUX_HOME || path.join(os.homedir(), '.mux'), 'kit', 'CHAT_PREAMBLES.md');
    const templateFile = existsSync(userKit) ? userKit : fileURLToPath(new URL('../kit/CHAT_PREAMBLES.md', import.meta.url));
    templates = parseChatTemplates(readFileSync(templateFile, 'utf8'));
  }
  const validated = validateConfig(parsed, filePath, templates);
  const { routes, routeSources } = generateRoutes(validated);

  return {
    source: filePath,
    tasks: validated.tasks,
    subscriptions: validated.subscriptions,
    surfaces: validated.surfaces,
    explicitRoutes: validated.explicitRoutes,
    packetRoles: validated.packetRoles,
    routes,
    routeSources,
  };
}
