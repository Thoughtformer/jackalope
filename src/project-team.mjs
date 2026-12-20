import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { appendActivity } from './activity-record.mjs';
import { backupConfigFile } from './allocation-config.mjs';
import { runVerifyCommand } from './verify.mjs';
import { inspectManagedFile, readLock } from './mux/kit.mjs';
import { DEFAULT_PROTECTED_PATHS, TEAM_ROLES, loadProjectProfile, normalizeAgentId, parseProjectProfile } from './project-profile.mjs';

export const ROLE_LABELS = { planner: 'Planner', builder: 'Builder', explorer: 'Explorer', reviewer: 'Reviewer' };
export const ROLE_FILES = {
  planner: 'kit/roles/planner-checker.md',
  builder: 'kit/roles/builder.md',
  explorer: 'kit/roles/explorer.md',
  reviewer: 'kit/roles/reviewer.md',
};
/** allocation.toml route names that stand in for each role when no [team] entry exists. */
export const ROLE_TASKS = { planner: 'architecture', builder: 'implementation', explorer: 'research', reviewer: 'review' };
export const WORKFLOWS = ['plan-build-verify-review', 'plan-build-verify', 'build-only'];
export const RESOLUTION_ORDER = [
  '1. Pane assignment in the app',
  '2. [team] in the project jackalope.toml',
  '3. [routes] in ~/.mux/allocation.toml',
  '4. Role/rating defaults and the project agents list',
];

const SKIP_DIRS = new Set(['node_modules', '.git', '.jackalope', 'dist', 'build', 'target']);
const MAX_WALK_FILES = 20000;

/** Translate a profile glob (`src/**`, `docs/`, `*.md`) into a RegExp over forward-slash relative paths. */
export function globToRegExp(pattern) {
  let p = String(pattern).trim().replace(/^\.\//, '');
  if (p.endsWith('/')) p += '**';
  let out = '';
  for (let i = 0; i < p.length; i += 1) {
    const c = p[i];
    if (c === '*') {
      if (p[i + 1] === '*') {
        i += 1;
        if (p[i + 1] === '/') { i += 1; out += '(?:.*/)?'; } else out += '.*';
      } else out += '[^/]*';
    } else if (c === '?') out += '[^/]';
    else out += c.replace(/[.+^${}()|[\]\\]/g, '\\$&');
  }
  return new RegExp(`^${out}$`, 'i');
}

export function listProjectFiles(root, { max = MAX_WALK_FILES } = {}) {
  const files = [];
  const walk = (dir, rel) => {
    if (files.length >= max) return;
    let entries;
    try { entries = readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      if (files.length >= max) return;
      const r = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) { if (!SKIP_DIRS.has(e.name)) walk(join(dir, e.name), r); }
      else if (e.isFile()) files.push(r);
    }
  };
  walk(root, '');
  return files;
}

/** Match count per pattern against the real tree. */
export function matchCounts(root, patterns) {
  const files = listProjectFiles(root);
  return Object.fromEntries(patterns.map((pattern) => {
    const re = globToRegExp(pattern);
    return [pattern, files.reduce((n, f) => n + (re.test(f) ? 1 : 0), 0)];
  }));
}

/** Cheap change token (mtime + size) for jackalope.toml: live apply + stale-pane badge. */
export function profileVersion(root) {
  const file = join(root, 'jackalope.toml');
  if (!existsSync(file)) return 'none';
  try { const st = statSync(file); return `${Math.round(st.mtimeMs)}-${st.size}`; } catch { return 'none'; }
}

function allocationRouteFor(role, allocation, registry) {
  const order = allocation?.explicitRoutes?.[ROLE_TASKS[role]];
  if (!Array.isArray(order)) return null;
  for (const id of order) {
    const agent = normalizeAgentId(id, registry);
    if (!registry?.byId || registry.byId.has(agent)) return agent;
  }
  return null;
}

/**
 * Resolve who plays each role, and which rule decided it.
 * paneAssignments: { planner?: agentId, ... } from the app's open panes.
 */
export function resolveTeam({ profile, allocation = null, registry = null, paneAssignments = {} } = {}) {
  const team = profile?.team ?? null;
  const profileAgents = (profile?.agents ?? []).map((a) => normalizeAgentId(a, registry));
  const roles = {};
  const defaults = { planner: profileAgents[0], builder: profileAgents[1] ?? profileAgents[0], explorer: profileAgents[2] ?? profileAgents[0] };
  defaults.reviewer = profileAgents.find((a) => a !== defaults.builder) ?? profileAgents[0];
  for (const role of TEAM_ROLES) {
    const pane = paneAssignments?.[role] ? normalizeAgentId(paneAssignments[role], registry) : null;
    let agent = null; let rule = 'unassigned'; let why = `No agent is assigned to ${ROLE_LABELS[role]}.`;
    if (pane) { agent = pane; rule = 'pane'; why = 'Chosen by a pane assignment in the app (highest priority).'; }
    else if (team?.[role]) { agent = team[role]; rule = 'team'; why = '[team] in jackalope.toml.'; }
    else {
      const routed = allocationRouteFor(role, allocation, registry);
      if (routed) { agent = routed; rule = 'allocation'; why = `[routes] ${ROLE_TASKS[role]} in allocation.toml.`; }
      else if (defaults[role]) { agent = defaults[role]; rule = 'default'; why = 'Default from the project agents list.'; }
    }
    roles[role] = { role, label: ROLE_LABELS[role], agent, rule, why, charter: ROLE_FILES[role], teamValue: team?.[role] ?? null };
  }
  return roles;
}

// ---- jackalope.toml editing -------------------------------------------------------------

const q = (s) => JSON.stringify(String(s));
const arr = (list) => `[${list.map(q).join(', ')}]`;

/** Set `key = literal` inside `[section]` ('' = top level), preserving everything else. */
export function upsertTomlKey(text, section, key, literal) {
  const nl = text.includes('\r\n') ? '\r\n' : '\n';
  const lines = text.replace(/\r\n/g, '\n').split('\n');
  const header = section ? `[${section}]` : null;
  let start = header ? lines.findIndex((l) => l.trim() === header) : 0;
  const keyRe = new RegExp(`^\\s*${key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*=`);
  if (header && start === -1) {
    while (lines.length && lines.at(-1) === '') lines.pop();
    lines.push('', header, `${key} = ${literal}`, '');
    return lines.join(nl);
  }
  const from = header ? start + 1 : 0;
  let end = lines.length;
  for (let i = from; i < lines.length; i += 1) if (/^\s*\[/.test(lines[i])) { end = i; break; }
  // Multi-line arrays: find the key then swallow continuation lines until brackets balance.
  for (let i = from; i < end; i += 1) {
    if (!keyRe.test(lines[i])) continue;
    let j = i; let bal = 0;
    const count = (s) => { let d = 0; for (const c of s.replace(/"(?:\\.|[^"\\])*"/g, '')) { if (c === '[') d += 1; if (c === ']') d -= 1; } return d; };
    bal = count(lines[i].slice(lines[i].indexOf('=') + 1));
    while (bal > 0 && j + 1 < end) { j += 1; bal += count(lines[j]); }
    lines.splice(i, j - i + 1, `${key} = ${literal}`);
    return lines.join(nl);
  }
  // Insert: top-level keys go before the first section; section keys at the end of the section.
  let at = end;
  if (!header) { at = lines.findIndex((l) => /^\s*\[/.test(l)); if (at === -1) at = lines.length; }
  while (at > from && lines[at - 1] === '') at -= 1;
  lines.splice(at, 0, `${key} = ${literal}`);
  return lines.join(nl);
}

function removeTomlKey(text, section, key) {
  const nl = text.includes('\r\n') ? '\r\n' : '\n';
  const lines = text.replace(/\r\n/g, '\n').split('\n');
  let inSection = !section;
  const keyRe = new RegExp(`^\\s*${key}\\s*=`);
  for (let i = 0; i < lines.length; i += 1) {
    if (/^\s*\[/.test(lines[i])) inSection = Boolean(section) && lines[i].trim() === `[${section}]`;
    else if (inSection && keyRe.test(lines[i])) { lines.splice(i, 1); break; }
  }
  return lines.join(nl);
}

/**
 * Apply panel edits to <root>/jackalope.toml: backup first, validate the result with the real
 * parser, write atomically, log config.changed. Edits: { team:{role:id|null,workflow}, verifyCommand,
 * ownedPaths, protectedPaths, layout }.
 */
export function saveProjectProfile(root, edits = {}, { registry = null, actor = '' } = {}) {
  const file = join(root, 'jackalope.toml');
  let text = existsSync(file) ? readFileSync(file, 'utf8') : '# J.A.C.K.A.L.O.P.E. Project Profile\n';
  const changed = [];
  let current = null;
  try { current = loadProjectProfile(root, { registry }); } catch {}
  const same = (a, b) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
  const set = (section, key, literal, label) => { text = upsertTomlKey(text, section, key, literal); changed.push(label ?? key); };
  const unset = (section, key, label) => { text = removeTomlKey(text, section, key); changed.push(label ?? key); };

  if (edits.team && typeof edits.team === 'object') {
    for (const role of TEAM_ROLES) {
      if (!(role in edits.team)) continue;
      const v = edits.team[role];
      if (same(v ? normalizeAgentId(v, registry) : null, current?.team?.[role])) continue;
      if (v) set('team', role, q(normalizeAgentId(v, registry)), `team.${role}`);
      else unset('team', role, `team.${role}`);
    }
    if ('workflow' in edits.team && !same(edits.team.workflow || null, current?.team?.workflow)) {
      if (edits.team.workflow) set('team', 'workflow', q(String(edits.team.workflow).slice(0, 80)), 'team.workflow');
      else unset('team', 'workflow', 'team.workflow');
    }
  }
  if ('verifyCommand' in edits && !same(edits.verifyCommand?.length ? edits.verifyCommand : null, current?.verifyCommand)) {
    if (Array.isArray(edits.verifyCommand) && edits.verifyCommand.length) set('', 'verify_command', arr(edits.verifyCommand));
    else unset('', 'verify_command');
  }
  if (Array.isArray(edits.ownedPaths) && !same(edits.ownedPaths, current?.ownedPaths ?? [])) set('', 'owned_paths', arr(edits.ownedPaths));
  if (Array.isArray(edits.protectedPaths)) {
    // Built-in protected paths always apply; only customisations belong in the file.
    const custom = edits.protectedPaths.filter((p) => !DEFAULT_PROTECTED_PATHS.includes(p));
    const currentCustom = (current?.protectedPaths ?? []).filter((p) => !DEFAULT_PROTECTED_PATHS.includes(p));
    if (!same(custom, currentCustom)) set('', 'protected_paths', arr(custom));
  }
  if ('layout' in edits && !same(edits.layout || null, current?.layout)) {
    if (edits.layout) set('', 'layout', q(edits.layout)); else unset('', 'layout');
  }
  if (!changed.length) return { changed: [], backup: null, version: profileVersion(root) };

  // Throws (naming the key) before anything is written.
  parseProjectProfile(text, { registry });
  const backup = backupConfigFile(file);
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, text, 'utf8');
  renameSync(tmp, file);
  try {
    appendActivity(root, { agentId: actor, paneName: '', eventType: 'config.changed', detail: `jackalope.toml updated: ${changed.join(', ')}` });
  } catch {}
  return { changed, backup, version: profileVersion(root) };
}

// ---- role preamble ----------------------------------------------------------------------

export function buildRolePreamble({ role, roles, project, profile, update = false }) {
  const list = (roles ?? [role]).filter(Boolean);
  const owned = profile?.ownedPaths?.length ? profile.ownedPaths.join(', ') : '(none set)';
  const verify = profile?.verifyCommand?.length ? profile.verifyCommand.join(' ') : '(none set)';
  const names = list.map((r) => ROLE_LABELS[r]).join(' and ');
  const head = update ? `Settings changed. You are now the ${names} for ${project}.` : `You are the ${names} for ${project}.`;
  return `${head} Charter: ${list.map((r) => ROLE_FILES[r]).join(', ')}. Owned paths: ${owned}. Verify: ${verify}. Reply "ready" and wait for a task.`
    .replace(/[\r\n]+/g, ' ');
}

/** Roles an agent plays in this project (an agent can hold several). */
export function rolesForAgent(roles, agentId) {
  return TEAM_ROLES.filter((r) => roles[r]?.agent && roles[r].agent === agentId);
}

// ---- doctor -----------------------------------------------------------------------------

/**
 * Per-project profile health. Pure of UI. Options: registry, openAgents (ids with an open pane),
 * signedIn (Set of ids, optional), runVerify (default true) for the verify_command check.
 */
export async function doctorProfile(root, { registry = null, openAgents = null, signedIn = null, runVerify = true, kitLock } = {}) {
  const findings = [];
  const add = (level, code, message) => findings.push({ level, code, message });
  const file = join(root, 'jackalope.toml');
  let profile = null;
  if (!existsSync(file)) add('info', 'no-profile', 'No jackalope.toml: defaults apply.');
  else {
    try { profile = loadProjectProfile(root, { registry }); }
    catch (error) { add('error', 'profile-invalid', error.message); }
  }
  if (profile) {
    for (const w of profile.warnings ?? []) add('warn', 'ignored-key', w);
    const ids = new Set([...profile.agents, ...(profile.team ? TEAM_ROLES.map((r) => profile.team[r]).filter(Boolean) : [])]);
    if (registry?.byId) {
      for (const id of ids) {
        if (!registry.byId.has(normalizeAgentId(id, registry))) add('error', 'unknown-agent', `jackalope.toml names agent "${id}" that is not in the agent registry.`);
      }
    }
    if (!profile.ownedPaths.length) add('warn', 'no-owned-paths', 'owned_paths is empty: a Builder has no paths it may change.');
    else {
      const counts = matchCounts(root, profile.ownedPaths);
      for (const [p, n] of Object.entries(counts)) if (!n) add('warn', 'owned-path-empty', `owned_paths entry "${p}" matches no files.`);
    }
    if (!profile.verifyCommand) add('warn', 'no-verify', 'verify_command is not set: needs a verify command.');
    else if (runVerify) {
      try {
        const res = await runVerifyCommand(root, profile.verifyCommand, { timeoutMs: 60_000 });
        if (res.exitCode !== 0) add('warn', 'verify-failed', `verify_command exited ${res.exitCode} on the current tree.`);
      } catch (error) { add('error', 'verify-start', `verify_command could not start: ${error.message}`); }
    }
    if (openAgents) {
      for (const id of ids) {
        const n = normalizeAgentId(id, registry);
        if (!openAgents.includes(n)) add('info', 'no-pane', `Agent "${n}" has no open pane.`);
        if (signedIn && !signedIn.has(n)) add('warn', 'not-signed-in', `Agent "${n}" is not signed in.`);
      }
    }
  }
  // Kit drift: tracked files missing or modified.
  try {
    const lock = kitLock === undefined ? await readLock(root) : kitLock;
    for (const name of Object.keys(lock?.files ?? {})) {
      const p = join(root, name);
      if (!existsSync(p)) { add('warn', 'kit-missing', `${name} is tracked in .agent/kit.lock but missing from the working tree.`); continue; }
      try {
        const info = await inspectManagedFile(root, name, { lock });
        if (info.state === 'drifted') add('warn', 'kit-modified', `${name} differs from the managed kit block recorded in .agent/kit.lock.`);
      } catch {}
    }
  } catch {}
  return { root, ok: !findings.some((f) => f.level === 'error'), findings };
}
