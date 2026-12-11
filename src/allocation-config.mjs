import { existsSync, readFileSync, writeFileSync, mkdirSync, rmSync } from 'node:fs';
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

export function appendSurface({ id, subscription, label }) {
  const directory = process.env.MUX_HOME || path.join(os.homedir(), '.mux');
  const file = path.join(directory, 'allocation.toml');
  const existed = existsSync(file);
  const previous = existed ? readFileSync(file, 'utf8') : null;
  const initial = previous ?? readFileSync(DEFAULT_ALLOCATION_PATH, 'utf8');
  const sub = typeof subscription === 'string' ? { id: subscription } : subscription;
  mkdirSync(directory, { recursive: true });
  try {
    writeFileSync(file, initial, 'utf8');
    const current = loadAllocation({ file });
    let addition = '';
    if (!current.subscriptions.some((entry) => entry.id === sub?.id)) {
      addition += `\n[[subscription]]\nid = ${JSON.stringify(sub?.id)}\nlabel = ${JSON.stringify(sub?.label || sub?.id)}\ntier = ${JSON.stringify(sub?.tier)}\nheadroom = ${JSON.stringify(sub?.headroom)}\n`;
    }
    addition += `\n[[surface]]\nid = ${JSON.stringify(id)}\nsubscription = ${JSON.stringify(sub?.id)}\nkind = "cli"\nlabel = ${JSON.stringify(label || id)}\n`;
    writeFileSync(file, initial + addition, 'utf8');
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
