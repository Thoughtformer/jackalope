import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseRoutingToml } from './mux/router.mjs';

export const DEFAULT_PROTECTED_PATHS = [
  '.github/',
  'jackalope.toml',
  'AGENTS.md',
  'GEMINI.md',
  'package-lock.json',
  'yarn.lock',
  'pnpm-lock.yaml',
  'bun.lockb',
];

function cleanPathList(value, fieldName) {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length > 50 || value.some((v) => typeof v !== 'string' || !v.trim() || v.includes('..') || v.startsWith('/') || v.includes('\\'))) {
    throw new Error(`Invalid ${fieldName} in jackalope.toml: expected relative path strings.`);
  }
  return value.map((v) => v.trim());
}

function cleanStringArray(value, fieldName, { max = 20, maxLen = 200 } = {}) {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length > max || value.some((v) => typeof v !== 'string' || !v.trim() || v.length > maxLen)) {
    throw new Error(`Invalid ${fieldName} in jackalope.toml.`);
  }
  return value.map((v) => v.trim());
}

export const KNOWN_PROFILE_KEYS = [
  'verify_command', 'verify_timeout_seconds', 'model_suggestions', 'agents', 'owned_paths', 'protected_paths',
  'require_verify_before_merge', 'layout', 'team', 'project',
];
export const TEAM_ROLES = ['orchestrator', 'planner', 'builder', 'explorer', 'reviewer', 'scout', 'researcher'];
export const OPTIONAL_ROLES = ['scout', 'researcher'];
const KNOWN_TEAM_KEYS = [...TEAM_ROLES, 'workflow', 'routes', 'backup', 'enabled'];
// Built-in spellings that name the same agent (profile says `agy`, routes say `gemini`).
const AGENT_ALIASES = { gemini: 'agy' };

/** Normalise an agent id; optional registry resolves providerId spellings. */
export function normalizeAgentId(id, registry = null) {
  const key = String(id ?? '').trim().toLowerCase();
  if (!key) return '';
  const hit = registry?.byId?.get(key) ?? registry?.byProviderId?.get(key);
  if (hit?.id) return hit.id;
  return AGENT_ALIASES[key] ?? key;
}

function parseTeam(rawTeam, agents, registry) {
  if (rawTeam === undefined) return null;
  if (!rawTeam || typeof rawTeam !== 'object' || Array.isArray(rawTeam)) {
    throw new Error('Invalid [team] in jackalope.toml: expected a table.');
  }
  const warnings = [];
  for (const key of Object.keys(rawTeam)) {
    if (!KNOWN_TEAM_KEYS.includes(key)) warnings.push(`jackalope.toml: unknown key "team.${key}" ignored.`);
  }
  const team = { workflow: null, routes: {}, enabled: true };
  if (rawTeam.enabled !== undefined) {
    if (typeof rawTeam.enabled !== 'boolean') throw new Error('Invalid team.enabled in jackalope.toml: expected true or false.');
    team.enabled = rawTeam.enabled;
  }
  for (const role of TEAM_ROLES) {
    const v = rawTeam[role];
    if (v === undefined) {
      if (!OPTIONAL_ROLES.includes(role)) team[role] = null;
      continue;
    }
    if (typeof v !== 'string' || !v.trim() || v.length > 64) {
      throw new Error(`Invalid team.${role} in jackalope.toml: expected an agent id string.`);
    }
    team[role] = normalizeAgentId(v, registry);
    if (registry?.byId && !registry.byId.has(team[role])) {
      warnings.push(`jackalope.toml: team.${role} "${v.trim()}" is not a known agent.`);
    }
  }
  // [team.backup]: the agent that takes a role over when the primary is unavailable or out of usage.
  team.backup = {};
  if (rawTeam.backup !== undefined) {
    if (!rawTeam.backup || typeof rawTeam.backup !== 'object' || Array.isArray(rawTeam.backup)) {
      throw new Error('Invalid team.backup in jackalope.toml: expected a table.');
    }
    for (const key of Object.keys(rawTeam.backup)) {
      if (!TEAM_ROLES.includes(key)) warnings.push(`jackalope.toml: unknown key "team.backup.${key}" ignored.`);
    }
    for (const role of TEAM_ROLES) {
      const v = rawTeam.backup[role];
      if (v === undefined) continue;
      if (typeof v !== 'string' || !v.trim() || v.length > 64) {
        throw new Error(`Invalid team.backup.${role} in jackalope.toml: expected an agent id string.`);
      }
      const id = normalizeAgentId(v, registry);
      if (id === team[role]) { warnings.push(`jackalope.toml: team.backup.${role} is the same agent as the primary and was ignored.`); continue; }
      team.backup[role] = id;
      if (registry?.byId && !registry.byId.has(id)) warnings.push(`jackalope.toml: team.backup.${role} "${v.trim()}" is not a known agent.`);
    }
  }
  if (typeof rawTeam.workflow === 'string' && rawTeam.workflow.trim()) team.workflow = rawTeam.workflow.trim().slice(0, 80);
  if (rawTeam.routes !== undefined) {
    if (!rawTeam.routes || typeof rawTeam.routes !== 'object' || Array.isArray(rawTeam.routes)) {
      throw new Error('Invalid team.routes in jackalope.toml: expected a table.');
    }
    for (const [name, list] of Object.entries(rawTeam.routes)) {
      team.routes[name] = cleanStringArray(list, `team.routes.${name}`, { max: 12, maxLen: 64 }).map((id) => normalizeAgentId(id, registry));
    }
  }
  const distinct = new Set([...agents, ...TEAM_ROLES.map((r) => team[r]).filter(Boolean)].map((id) => normalizeAgentId(id, registry)));
  if (team.builder && team.reviewer && team.builder === team.reviewer && distinct.size >= 2) {
    throw new Error(`Invalid jackalope.toml: team.reviewer and team.builder are both "${team.builder}"; the reviewer must differ from the builder when two or more agents are configured.`);
  }
  team.warnings = warnings;
  return team;
}

export function parseProjectProfile(tomlText, { registry = null } = {}) {
  const parsed = parseRoutingToml(tomlText);
  const raw = parsed.project && typeof parsed.project === 'object' ? { ...parsed, ...parsed.project } : parsed;

  const verifyCommand = cleanStringArray(raw.verify_command, 'verify_command', { max: 20, maxLen: 200 });
  if (verifyCommand.length && /[\r\n\0]/.test(verifyCommand.join(''))) {
    throw new Error('Invalid control characters in verify_command.');
  }

  let verifyTimeoutSeconds = 600;
  if (raw.verify_timeout_seconds !== undefined) {
    if (typeof raw.verify_timeout_seconds !== 'number' || !Number.isFinite(raw.verify_timeout_seconds) || raw.verify_timeout_seconds <= 0 || raw.verify_timeout_seconds > 86400) {
      throw new Error('Invalid verify_timeout_seconds in jackalope.toml: expected a positive number of seconds.');
    }
    verifyTimeoutSeconds = raw.verify_timeout_seconds;
  }

  let modelSuggestions = true;
  if (raw.model_suggestions !== undefined) {
    if (typeof raw.model_suggestions !== 'boolean') {
      throw new Error('Invalid model_suggestions in jackalope.toml: expected true or false.');
    }
    modelSuggestions = raw.model_suggestions;
  }

  const agents = cleanStringArray(raw.agents, 'agents', { max: 12, maxLen: 64 });
  const customProtected = raw.protected_paths !== undefined
    ? cleanPathList(raw.protected_paths, 'protected_paths')
    : [];
  const protectedPaths = [...new Set([...DEFAULT_PROTECTED_PATHS, ...customProtected])];
  const ownedPaths = cleanPathList(raw.owned_paths, 'owned_paths');
  const requireVerifyBeforeMerge = raw.require_verify_before_merge === true;
  const warnings = Object.keys(parsed)
    .filter((k) => !KNOWN_PROFILE_KEYS.includes(k))
    .map((k) => `jackalope.toml: unknown key "${k}" ignored.`);
  if (parsed.project && typeof parsed.project === 'object') {
    for (const k of Object.keys(parsed.project)) {
      if (!KNOWN_PROFILE_KEYS.includes(k)) warnings.push(`jackalope.toml: unknown key "project.${k}" ignored.`);
    }
  }
  const team = parseTeam(parsed.team, agents.map((a) => normalizeAgentId(a, registry)), registry);
  if (team) warnings.push(...team.warnings);
  const layout = typeof raw.layout === 'string' && raw.layout.trim() ? raw.layout.trim().slice(0, 80) : null;

  return {
    verifyCommand: verifyCommand.length ? verifyCommand : null,
    verifyTimeoutSeconds,
    modelSuggestions,
    agents,
    protectedPaths,
    ownedPaths,
    requireVerifyBeforeMerge,
    layout,
    team,
    warnings,
  };
}

export function loadProjectProfile(root, options = {}) {
  const file = join(root, 'jackalope.toml');
  if (!existsSync(file)) {
    return {
      found: false,
      path: file,
      verifyCommand: null,
      verifyTimeoutSeconds: 600,
      modelSuggestions: true,
      agents: [],
      protectedPaths: [...DEFAULT_PROTECTED_PATHS],
      ownedPaths: [],
      requireVerifyBeforeMerge: false,
      layout: null,
      team: null,
      warnings: [],
    };
  }
  const content = readFileSync(file, 'utf8');
  return {
    found: true,
    path: file,
    ...parseProjectProfile(content, options),
  };
}

/** Team features are on unless jackalope.toml says `enabled = false`; an unreadable file counts as on. */
export function isOrchestrationEnabled(root) {
  try { return loadProjectProfile(root).team?.enabled !== false; }
  catch { return true; }
}
