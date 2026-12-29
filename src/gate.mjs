import { execFileSync, spawnSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, join, relative, resolve } from 'node:path';
import { insideTemp, intact, keyStatus, sealed } from './seal.mjs';
import { git as runGit, hasOwnRepository as findOwnRepository } from './git-workspace.mjs';

// Set only while the task list is built: the same question to git or disk is then asked once.
let asked = null;
const once = (key, ask) => {
  if (!asked) return ask();
  if (!asked.has(key)) asked.set(key, ask());
  return asked.get(key);
};
export function withGateCache(fn) {
  if (asked) return fn();
  asked = new Map();
  try { return fn(); } finally { asked = null; }
}
const git = (root, args, options) => once(JSON.stringify([root, args]), () => runGit(root, args, options));
const hasOwnRepository = (root) => once(`own:${root}`, () => findOwnRepository(root));
import { redactSecrets } from './guards.mjs';
import { loadProjectProfile, normalizeAgentId } from './project-profile.mjs';
import { globToRegExp, listProjectFiles, resolveTeam } from './project-team.mjs';
import { runProjectVerify, runVerifyCommand, sliceTailBytes } from './verify.mjs';

const TASK_ID_RE = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/;
const STAGE_NAME_RE = /^[a-z0-9-]{1,32}$/;
const MAX_STORED_OUTPUT_BYTES = 16 * 1024;
const EXTRA_SECRET_RE = /\b(api[_-]?key|secret[_-]?key|access[_-]?token|auth[_-]?token|refresh[_-]?token|client[_-]?secret|private[_-]?key|secret|token|password|passwd|pwd)\s*([:=])\s*(?:'[^'\r\n]{3,}'|"[^"\r\n]{3,}"|[^\s'"\r\n]{3,})/gi;
const TERMINAL_AGENT_ALIASES = {
  'claude-code': 'claude',
  antigravity: 'agy',
  'antigravity-cli': 'agy',
  'gemini-cli': 'gemini',
  'lm-studio': 'lmstudio',
};
const SHELL_NAMES = new Set(['pwsh', 'powershell', 'cmd', 'bash', 'sh', 'zsh', 'fish', 'nu', 'wsl', 'conhost', 'wt']);

export const FULL_REQUIRED_STAGES = ['align', 'spec', 'tickets', 'build', 'verify', 'review'];
export const SMALL_REQUIRED_STAGES = ['scope', 'build', 'verify', 'review'];

export function isValidTaskId(id) {
  return typeof id === 'string' && TASK_ID_RE.test(id);
}

export function assertValidTaskId(id) {
  if (!isValidTaskId(id)) throw new Error(`Invalid task id "${id ?? ''}". Use letters, digits, hyphens or underscores only.`);
  return id;
}

export function gateRecordPath(root, id) {
  assertValidTaskId(id);
  return join(root, '.jackalope', 'gate', `${id}.json`);
}

export function gateArchiveDir(root) {
  return join(root, '.jackalope', 'gate', 'archive');
}

function readGateRecordDisk(root, id) {
  const file = gateRecordPath(root, id);
  if (!existsSync(file)) return { id, approvals: {}, exists: false };
  try {
    const parsed = JSON.parse(readFileSync(file, 'utf8'));
    if (wellFormed(parsed)) return { id, approvals: {}, ...parsed };
  } catch {}
  return { id, approvals: {}, broken: true };
}

export function readGateRecord(root, id) {
  const rec = asked ? once(`record:${root}:${id}`, () => readGateRecordDisk(root, id)) : readGateRecordDisk(root, id);
  if (rec.exists === false) {
    const { exists: _exists, ...empty } = rec;
    return empty;
  }
  return rec;
}

const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

/** Every part of a record is an object; the history is a list of them. */
function wellFormed(record) {
  return isObject(record) && Object.entries(record).every(([key, value]) => {
    if (key === 'id' || key === 'sealedRoot') return typeof value === 'string';
    if (key === 'reviews') return Array.isArray(value) && value.every(isObject);
    if (key === 'approvals') return isObject(value) && Object.values(value).every(isObject);
    return isObject(value);
  });
}

const damagedReason = (root, id) => `Unsealed: the task record is damaged and cannot be read (${gateRecordPath(root, id)}). Delete the file and redo the steps.`;

const sameFolder = (a, b) => resolve(a).toLowerCase() === resolve(b).toLowerCase();

function writeGateRecord(root, id, record) {
  // Writing over it would throw away whatever the damaged file still says.
  if (record.broken) throw new Error(damagedReason(root, id));
  record.sealedRoot ??= resolve(root);
  if (!sameFolder(record.sealedRoot, root)) throw new Error(movedReason(record.sealedRoot));
  const file = gateRecordPath(root, id);
  mkdirSync(dirname(file), { recursive: true });
  const temp = `${file}.${process.pid}.tmp`;
  writeFileSync(temp, `${JSON.stringify(record, null, 2)}\n`, 'utf8');
  renameSync(temp, file);
  return file;
}

/** A reviewer's words: only values that look like secrets go, so "password: refused" stays as written. */
function redactProse(raw) {
  const text = redactSecrets(String(raw ?? '')).replace(EXTRA_SECRET_RE, (match, name, sep) => {
    const value = match.slice(match.indexOf(sep, name.length) + 1).trim().replace(/^['"]|['"]$/g, '');
    return value.length >= 8 && /\d/.test(value) ? `${name}${sep}[credential removed]` : match;
  });
  return sliceTailBytes(text, MAX_STORED_OUTPUT_BYTES);
}

export function redactOutputTail(raw, maxBytes = MAX_STORED_OUTPUT_BYTES) {
  let text = redactSecrets(String(raw ?? ''));
  text = text.replace(EXTRA_SECRET_RE, '$1$2[credential removed]');
  return sliceTailBytes(text, maxBytes);
}

function cachedProfileInfo(root) {
  return once(`profile:${root}`, () => {
    try {
      const profile = loadProjectProfile(root);
      const resolved = resolveTeam({ profile });
      return { ok: true, profile, resolved };
    } catch (error) {
      return { ok: false, error };
    }
  });
}

function isOrchestrationOff(root) {
  const info = cachedProfileInfo(root);
  return info.ok ? info.profile.team?.enabled === false : false;
}

/** Where a task's locked rules live: outside the project, so deleting project files does not remove them. */
export function lockPath(root, id) {
  const full = resolve(root);
  return insideTemp(full)
    ? join(full, '.jackalope', 'locks', `${id}.json`)
    : join(homedir(), '.jackalope', 'locks', createHash('sha256').update(full.toLowerCase()).digest('hex').slice(0, 24), `${id}.json`);
}

function readLock(root, id) {
  return once(`lock:${root}:${id}`, () => readLockFile(lockPath(root, id)));
}

function readLockFile(file) {
  if (!existsSync(file)) return null;
  try {
    const lock = JSON.parse(readFileSync(file, 'utf8'));
    if (lock?.rules && Array.isArray(lock.history)) return lock;
  } catch {}
  return { broken: true, rules: {}, history: [] };
}

function writeLock(root, id, content) {
  const lock = sealed(root, id, 'lock', content);
  const file = lockPath(root, id);
  mkdirSync(dirname(file), { recursive: true });
  const temp = `${file}.${process.pid}.tmp`;
  writeFileSync(temp, `${JSON.stringify(lock, null, 2)}\n`, 'utf8');
  renameSync(temp, file);
}

const RULE_LABELS = {
  enabled: 'orchestration enabled', verify: 'verify_command', timeout: 'verify_timeout_seconds', team: 'team',
  path: 'path', builder: 'builder', risk: 'risk', acceptance: 'acceptance_paths', owned: 'owned_paths', exercise: 'exercise_command',
};
const REMOVED = '\u0000removed';
const TASK_RULES = ['path', 'builder', 'risk', 'acceptance', 'owned', 'exercise'];
const TASK_RULE_LINES = {
  path: /^Path:\s*(.+)$/i,
  builder: /^Builder:\s*(.+)$/i,
  risk: /^Risk:\s*(.*)$/i,
  acceptance: /^(?:Acceptance paths|acceptance_paths):\s*(.*)$/i,
  owned: /^(?:Owned paths|owned_paths):\s*(.*)$/i,
  exercise: /^(?:Exercise command|exercise_command):\s*(.*)$/i,
};

/** The rules as they read right now. A task rule the plan does not state is left out. */
function currentRules(root, id) {
  const rules = {};
  const info = cachedProfileInfo(root);
  if (info.ok) {
    const { profile } = info;
    rules.enabled = String(profile.team?.enabled !== false);
    rules.verify = JSON.stringify(profile.verifyCommand ?? null);
    rules.timeout = String(profile.verifyTimeoutSeconds ?? 600);
    rules.team = JSON.stringify({ team: profile.team ?? null, agents: profile.agents ?? [] });
  } else {
    for (const key of ['enabled', 'verify', 'timeout', 'team']) rules[key] = 'unreadable jackalope.toml';
  }
  let lines = [];
  const rawTask = cachedTaskText(root, id);
  if (rawTask !== null) lines = rawTask.split(/\r?\n/).map((l) => l.trim());
  for (const key of TASK_RULES) {
    // Every such line counts, so adding a second one is a change too.
    const found = lines.map((l) => l.match(TASK_RULE_LINES[key])).filter(Boolean).map((m) => m[1].trim());
    if (found.length) rules[key] = found.join(' | ');
  }
  if (rules.path !== undefined) rules.path = rules.path.toLowerCase();
  else if (lines.some((l) => /^Stage:/i.test(l))) rules.path = 'full';
  if (rules.risk === undefined && lines.some((l) => /^Stage:/i.test(l))) rules.risk = 'no risk stated';
  return rules;
}

/** Lock whatever is not locked yet. A locked rule is never overwritten here.
 * Acceptance ends the lock; redoing any work on the task (not just checking it) brings it back. */
function captureLock(root, id, { reopen = true } = {}) {
  let lock = readLock(root, id);
  if (!lock && isOrchestrationOff(root)) return null;
  // Locking afresh after a move would quietly accept whatever the rules say now.
  const { broken, sealedRoot: from } = readGateRecord(root, id);
  if (broken || (from && !sameFolder(from, root))) return lock;
  if (lock && !intact(root, id, 'lock', lock)) return lock;
  const now = currentRules(root, id);
  if (!lock) {
    writeGateRecord(root, id, readGateRecord(root, id)); // so a later move can be recognised
    lock = { root: resolve(root), at: new Date().toISOString(), rules: {}, history: [] };
  }
  if (lock.closed) {
    if (!reopen) return lock;
    delete lock.closed;
    writeLock(root, id, lock);
  }
  const fresh = Object.keys(now).filter((key) => lock.rules[key] === undefined);
  if (fresh.length) {
    for (const key of fresh) lock.rules[key] = now[key];
    writeLock(root, id, lock);
  }
  return lock;
}

function ruleChanges(root, id) {
  return once(`ruleChanges:${root}:${id}`, () => {
    const lock = readLock(root, id);
    if (!lock || (lock.closed && intact(root, id, 'lock', lock))) return [];
    const now = currentRules(root, id);
    return Object.keys(lock.rules)
      .filter((key) => lock.rules[key] !== (now[key] ?? REMOVED))
      .map((key) => ({ label: RULE_LABELS[key] ?? key, was: shownRule(key, lock.rules[key], now[key]), now: shownRule(key, now[key], lock.rules[key]) }));
  });
}

/** Every team setting as "name=value", so a change to any of them can be named. */
function teamSettings(value) {
  const out = new Map();
  const walk = (node, name) => {
    if (Array.isArray(node)) { if (node.length) out.set(name, node.join(', ')); }
    else if (node && typeof node === 'object') for (const [k, v] of Object.entries(node)) walk(v, name ? `${name}.${k}` : k);
    else if (node !== null && node !== undefined) out.set(name, String(node));
  };
  const { team, agents } = JSON.parse(value);
  walk(team, '');
  walk(agents, 'agents');
  return out;
}

/** A locked value as a person would read it. With `other`, a team shows only what differs from it. */
function shownRule(key, value, other) {
  if (value === undefined || value === REMOVED) return 'removed';
  try {
    if (key === 'verify') return (JSON.parse(value) ?? ['none']).join(' ');
    if (key === 'team') {
      const mine = teamSettings(value);
      const theirs = other === undefined ? null : teamSettings(other);
      const names = [...mine.keys()].filter((k) => !theirs || theirs.get(k) !== mine.get(k));
      return redactProse(names.map((k) => `${k}=${mine.get(k)}`).join('; ') || 'not set');
    }
  } catch {}
  return redactProse(value);
}

const changeReason = (c) => `Locked rule changed: ${c.label} was ${c.was}, now ${c.now}. Only you can approve it, on the Tasks screen.`;

export function startGate(root, id) {
  assertValidTaskId(id);
  if (!readLock(root, id) && isOrchestrationOff(root)) return { ok: false, skipped: true, exitCode: 2, status: 'not checked', id, reasons: ['Orchestration is off (not checked).'] };
  captureLock(root, id);
  return { ok: true, exitCode: 0, status: 'locked', id };
}

/** The user accepting new rules for a task. Only the app offers it. */
export function approveRules(root, id, { confirmed = false, signer = null } = {}) {
  assertValidTaskId(id);
  if (confirmed !== true || !fromApp(root, id, signer)) return refused(id, APP_ONLY);
  const changes = ruleChanges(root, id);
  if (!changes.length) return refused(id, 'No locked rule has changed.');
  const lock = readLock(root, id);
  if (!intact(root, id, 'lock', lock)) return refused(id, `The rule lock was edited or written by hand. Delete ${lockPath(root, id)} to lock the rules again.`);
  lock.history.push(signer(id, 'rules', { at: new Date().toISOString(), changes }));
  const next = currentRules(root, id);
  for (const key of Object.keys(lock.rules)) next[key] ??= REMOVED;
  lock.rules = next;
  writeLock(root, id, lock);
  return { ok: true, exitCode: 0, status: 'approved', id };
}

function otherClaims(root, id) {
  let names = [];
  try { names = readdirSync(join(root, '.agent', 'tasks')); } catch {}
  return names.filter((n) => n.endsWith('.md') && n !== `${id}.md`).map((n) => {
    const other = readTaskParsed(root, n.slice(0, -3));
    return { id: n.slice(0, -3), owned: (other?.ownedPaths ?? []).map(globToRegExp) };
  });
}

/** One page per change: what was asked, who did what, and what nobody checked. Reading writes nothing. */
export function receiptView(root, id) {
  assertValidTaskId(id);
  const file = join(root, '.agent', 'tasks', `${id}.md`);
  if (!existsSync(file)) return { ok: false, id, text: `Task file not found: .agent/tasks/${id}.md` };
  const source = readFileSync(file, 'utf8');
  const task = parseTaskFile(source);
  const record = readGateRecord(root, id);
  const lock = readLock(root, id);
  const changes = ruleChanges(root, id);
  const current = computeDiffHash(root, task.ownedPaths);
  const sure = (r) => (r.identity === 'terminal' ? 'confirmed by terminal' : 'unconfirmed (declared)');
  const review = reviewView(root, id);
  const reviews = review ? [...review.earlier, review] : [];

  // The user's own words, when the task file sets them apart.
  const lines = source.split(/\r?\n/).map((l) => l.trim());
  const from = lines.findIndex((l) => /^#{1,6}\s.*user['’]?s words/i.test(l));
  const rest = from < 0 ? [] : lines.slice(from + 1);
  const end = rest.findIndex((l) => l.startsWith('#'));
  const words = rest.slice(0, end < 0 ? rest.length : end).filter(Boolean).slice(0, 20).map(redactProse);

  const asked = record.ask
    ? [`${record.ask.asked}`, `(second reading by ${record.ask.by}; ${settled(root, id, record) ? 'you settled it' : 'not settled by you'})`]
    : words.length ? words : lines.filter((l) => l && !/^(?:#|[A-Za-z_ ]{2,24}:)/.test(l)).slice(0, 5).map(redactProse);

  const who = [
    `- Built by: ${task.builder ?? 'not stated'} (as written in the task file)`,
    record.ask && `- Second reading: ${record.ask.by}, ${sure(record.ask)}`,
    record.checks && `- Acceptance checks: ${record.checks.by}, ${sure(record.checks)}`,
    ...reviews.map((r) => `- Review: ${r.by}, ${sure(r)}${r.selfReview ? ', self-review' : ''}`),
  ].filter(Boolean);

  const verdicts = reviews.flatMap((r, i) => [`${i === reviews.length - 1 ? 'Latest' : 'Earlier'}: ${r.by} said ${r.verdict}`, r.findings || 'Findings were not recorded.', '']);

  const frozen = record.acceptance?.files ?? Object.keys(record.frozenAcceptance?.files ?? {});
  const notRun = frozen.filter((rel) => !record.acceptance || !/\.(?:mjs|js|cjs)$/i.test(rel));
  const ranFrozen = frozen.length > notRun.length;
  const tests = [['Test command', record.verify], ['Exercise command', record.exercise], ['Frozen checks', ranFrozen ? record.acceptance : null]]
    .filter(([, r]) => r)
    .flatMap(([name, r]) => [
      `- ${name}: ${r.passed ? 'PASS' : 'FAIL'}${r.unapproved ? ', unapproved command' : ''}${r.command ? ` (${redactProse(Array.isArray(r.command) ? r.command.join(' ') : r.command)})` : ''}`,
      ...redactOutputTail(r.output ?? '').split(/\r?\n/).filter(Boolean).slice(-15).map((l) => `    ${l}`),
    ]).concat(notRun.map((rel) => `- Frozen file ${rel}: not run`));

  const rules = [
    ...(lock?.closed ? [`Accepted ${lock.closed.at}; the lock ended then. These are the rules it was accepted under.`] : []),
    ...(lock ? Object.entries(lock.rules).map(([key, value]) => `- ${RULE_LABELS[key] ?? key}: ${shownRule(key, value)}`) : ['No rules are locked for this task.']),
    ...(lock?.history ?? []).flatMap((h) => h.changes.map((c) => `- Approved by you ${h.at}: ${c.label} was ${c.was}, became ${c.now}`)),
    ...changes.map((c) => `- NOT approved: ${c.label} was ${c.was}, now ${c.now}`),
  ];

  const ran = [record.verify, record.exercise, record.acceptance, record.review].filter(Boolean);
  const unsure = [['second reading', record.ask], ['acceptance checks', record.checks], ['review', record.review]].filter(([, r]) => r && r.identity !== 'terminal');
  let outside = 'Changes outside owned paths could not be checked (no git repository).';
  if (hasOwnRepository(root)) {
    const owned = task.ownedPaths.map(globToRegExp);
    const others = otherClaims(root, id);
    const loose = owned.length
      ? listChangedTrackedFiles(root).filter((rel) => !owned.some((re) => re.test(rel))).map((rel) => {
        const by = others.filter((o) => o.owned.some((re) => re.test(rel))).map((o) => o.id);
        return by.length ? `${rel} (claimed by ${by.join(', ')})` : rel;
      })
      : [];
    outside = !task.ownedPaths.length ? 'No owned paths are declared, so changes outside them cannot be named.'
      : loose.length ? `Changes outside owned paths: ${loose.join(', ')}.` : null;
  }
  const problem = trustProblem(root, id, record);
  const tree = computeDiffHash(root, []);
  const moved = ran.some((r) => r.diffHash !== current) || [record.verify, record.review].some((r) => r?.treeHash && r.treeHash !== tree);
  const gaps = [
    problem,
    notRun.length && `Frozen files not run: ${notRun.join(', ')}.`,
    !record.ask && 'No second reading of the request.',
    !record.checks && 'No independent checks are recorded.',
    !record.exercise && 'No exercise command has been run.',
    !record.verify?.passed && 'No passing test run is recorded.',
    !record.review && 'No review is recorded.',
    unsure.length && `Unconfirmed names: ${unsure.map(([what, r]) => `${what} by ${r.by}`).join(', ')}.`,
    moved && 'The code changed after the tests or review ran.',
    outside,
    'New files that git does not track yet are only covered inside owned paths.',
  ].filter(Boolean).map((g) => `- ${g}`);

  const section = (title, lines, empty) => [`## ${title}`, ...(lines.length ? lines : [empty]), ''];
  const text = [
    `# Receipt: ${id}`, '',
    ...section('What was asked', asked, 'Nothing written down.'),
    ...section('Who did what', who, 'Nobody recorded.'),
    ...section('Verdicts', verdicts, 'No verdict recorded.'),
    ...section('Tests', tests, 'No test run recorded.'),
    ...section('Rules', rules, 'None.'),
    ...section('Not checked', gaps, 'Nothing known to be missing.'),
  ].join('\n');
  return { ok: true, id, text };
}

const APP_ONLY = 'Explicit user confirmation is required: use the button on the Tasks screen.';
const UNTRUSTED = 'edited or written by hand (or made before sealing)';

function fromApp(root, id, signer) {
  return typeof signer === 'function' && intact(root, id, 'probe', signer(id, 'probe', { id }), 'app');
}

/** The second reading without the user's decision about it, which the app seals on its own. */
function readingOf(ask) {
  const { settledAt, planHash, settleSeal, settleKid, ...reading } = ask;
  return reading;
}
const settlementOf = (ask) => ({ rid: ask.rid, settledAt: ask.settledAt, planHash: ask.planHash, kid: ask.settleKid, seal: ask.settleSeal });
/** The seal and its key stamp travel together. */
function keepSettlement(ask, { seal, kid }) {
  Object.assign(ask, { settleSeal: seal, settleKid: kid });
}
const settled = (root, id, record, folder) => Boolean(record.ask?.settledAt) && intact(root, id, 'settle', settlementOf(record.ask), 'app', folder);
const vouchedFor = (root, id, record) => new Set(record.vouched && intact(root, id, 'vouch', record.vouched, 'app') ? record.vouched.rids : []);
const approved = (root, id, record, stage, folder) => Boolean(record.approvals?.[stage]?.at) && intact(root, id, `approve:${stage}`, record.approvals[stage], 'app', folder);

/** Each review carries the seal of the one before it, so an earlier one cannot quietly disappear. */
function reviewsIntact(root, id, record, folder) {
  const history = record.reviews ?? [];
  if (!record.review) return !history.length;
  if (history.at(-1)?.seal !== record.review.seal || !intact(root, id, 'review', record.review, 'jk', folder)) return false;
  return history.every((r, i) => intact(root, id, 'review', r, 'jk', folder) && (i ? r.prev === history[i - 1].seal : r.prev === null || history.length === 20));
}

const COMMAND_SECTIONS = ['verify', 'exercise', 'acceptance', 'frozenAcceptance', 'checks', 'accepted'];

/** Names of everything on file for a task whose seal does not hold. */
function tampered(root, id, record, folder = root, lock = readLock(root, id)) {
  const bad = COMMAND_SECTIONS.filter((key) => record[key] && !intact(root, id, key, record[key], 'jk', folder));
  if (record.ask && !intact(root, id, 'ask', readingOf(record.ask), 'jk', folder)) bad.push('second reading');
  if (record.ask?.settledAt && !settled(root, id, record, folder)) bad.push('settlement');
  if (record.vouched && !intact(root, id, 'vouch', record.vouched, 'app', folder)) bad.push('vouch');
  for (const stage of Object.keys(record.approvals ?? {})) if (!approved(root, id, record, stage, folder)) bad.push(`${stage} approval`);
  if (!reviewsIntact(root, id, record, folder)) bad.push('review');
  if (lock && (!intact(root, id, 'lock', lock, 'jk', folder) || lock.history.some((h) => !intact(root, id, 'rules', h, 'app', folder)))) bad.push('rule lock');
  return bad;
}

/** Where the folder was, if it has moved. While the old folder exists this is a copy, not a move. */
function movedFrom(root, record) {
  const from = record.sealedRoot;
  return from && !sameFolder(from, root) && !existsSync(from) ? from : null;
}

function movedReason(from) {
  return `Unsealed: the project folder moved from ${from}. Press "This project moved" on the Tasks screen.`;
}

function recordSections(record) {
  if (!isObject(record) || record.broken) return [];
  const out = [];
  for (const [key, value] of Object.entries(record)) {
    if (key === 'id' || key === 'sealedRoot' || key === 'exists') continue;
    if (key === 'approvals') {
      if (isObject(value)) out.push(...Object.values(value).filter(isObject));
    } else if (key === 'reviews') {
      if (Array.isArray(value)) out.push(...value.filter(isObject));
    } else if (isObject(value)) {
      out.push(value);
    }
  }
  return out;
}

const hasAnySealOrKid = (section) => (
  Object.hasOwn(section, 'seal')
  || Object.hasOwn(section, 'kid')
  || Object.hasOwn(section, 'settleSeal')
  || Object.hasOwn(section, 'settleKid')
);

function gateRecordExists(root, id) {
  if (asked) {
    const rec = once(`record:${root}:${id}`, () => readGateRecordDisk(root, id));
    return rec.exists !== false;
  }
  return existsSync(gateRecordPath(root, id));
}

/** True only when a readable gate record file exists, has at least one section, and no section has any seal or kid at all. */
export function isBeforeSealingRecord(root, id, record = readGateRecord(root, id)) {
  if (!record || record.broken || !gateRecordExists(root, id)) return false;
  if (movedFrom(root, record)) return false;
  const sections = recordSections(record);
  return sections.length > 0 && sections.every((s) => !hasAnySealOrKid(s));
}

/** Why the records cannot be trusted, in words that match what actually happened. */
function trustProblem(root, id, record) {
  if (record.broken) return damagedReason(root, id);
  const from = movedFrom(root, record);
  if (from) return movedReason(from);
  const lock = readLock(root, id);
  if (lock?.broken) return `Unsealed: the rule lock was edited or written by hand and cannot be read (${lockPath(root, id)}). Delete the file and redo the steps.`;
  const bad = tampered(root, id, record, root, lock);
  if (!bad.length) return null;
  const names = bad.join(', ');
  if (!bad.includes('rule lock') && isBeforeSealingRecord(root, id, record)) {
    return `Made before sealing: ${names} may be older records created before sealing. Archive the old record on the Tasks screen and redo the steps.`;
  }
  const anySealedSection = recordSections(record).some((s) => Boolean(s.seal || s.settleSeal));
  const oldRecord = (name) => {
    if (name === 'second reading') return record.ask && !record.ask.seal;
    if (name === 'settlement') return record.ask && !record.ask.settleSeal;
    if (name === 'vouch') return record.vouched && !record.vouched.seal;
    if (name === 'review') return [record.review, ...(record.reviews ?? [])].filter(Boolean).every((entry) => !entry.seal);
    if (name === 'rule lock') return lock && !lock.seal && (lock.history ?? []).every((entry) => !entry.seal);
    if (name.endsWith(' approval')) return !record.approvals?.[name.slice(0, -9)]?.seal;
    return record[name] && !record[name].seal;
  };
  if (!anySealedSection && bad.every(oldRecord)) return `Unsealed: ${names} may be older records created before sealing. Their history cannot be verified.`;
  const key = keyStatus(root);
  if (key.state !== 'ok') return `Unsealed: the seal key is ${key.state} (${key.file}), so these cannot be verified: ${names}.`;
  const stamps = [...COMMAND_SECTIONS.map((k) => record[k]), record.ask, record.review, record.vouched, lock].map((v) => v?.kid).filter(Boolean);
  if (stamps.some((kid) => kid !== key.id)) return `Unsealed: ${names} sealed with a different key (the seal key was replaced). Delete the file and redo the steps.`;
  return `Unsealed: the ${names} ${bad.length > 1 ? 'were' : 'was'} ${UNTRUSTED}. Delete the file and redo the steps.`;
}

const DAY_MS = 24 * 60 * 60 * 1000;
const SEVEN_DAYS_MS = 7 * DAY_MS;

function moveBeforeSealingToArchive(root, id) {
  const src = gateRecordPath(root, id);
  if (!existsSync(src)) return { ok: false, reason: `No gate record found for "${id}".` };
  const record = readGateRecordDisk(root, id);
  if (!isBeforeSealingRecord(root, id, record)) {
    return { ok: false, reason: `Gate record "${id}" has a seal (or is damaged) and cannot be archived.` };
  }
  const dir = gateArchiveDir(root);
  mkdirSync(dir, { recursive: true });
  let dest = join(dir, `${id}.json`);
  if (existsSync(dest)) {
    let n = 1;
    while (existsSync(join(dir, `${id}.${n}.json`))) n += 1;
    dest = join(dir, `${id}.${n}.json`);
  }
  renameSync(src, dest);
  return { ok: true, id, archivedTo: dest };
}

/** App-only action: move one before-sealing gate record to .jackalope/gate/archive/. Never deletes; never archives a record with any seal or kid. */
export function archiveOldGateRecord(root, id, { confirmed = false, signer = null } = {}) {
  assertValidTaskId(id);
  if (confirmed !== true || !fromApp(root, id, signer)) return refused(id, APP_ONLY);
  const moved = moveBeforeSealingToArchive(root, id);
  if (!moved.ok) return refused(id, moved.reason);
  return { ok: true, exitCode: 0, status: 'archived', id, archivedTo: moved.archivedTo };
}

function recordNewestEventMs(record) {
  const stamps = [
    ...taskEvents(record).map((e) => Date.parse(e.at)),
    record.exercise?.at ? Date.parse(record.exercise.at) : NaN,
    record.acceptance?.at ? Date.parse(record.acceptance.at) : NaN,
    record.vouched?.at ? Date.parse(record.vouched.at) : NaN,
  ].filter((ms) => Number.isFinite(ms));
  return stamps.length ? Math.max(...stamps) : NaN;
}

/** At most once a day per project, move every before-sealing record whose newest event is older than 7 days to .jackalope/gate/archive/. */
export function autoArchiveOldGateRecords(root, { now = Date.now() } = {}) {
  const nowMs = typeof now === 'number' ? now : Date.parse(now);
  if (!Number.isFinite(nowMs)) return { ran: false, archived: [], count: 0 };
  const dir = join(root, '.jackalope', 'gate');
  if (!existsSync(dir)) return { ran: false, archived: [], count: 0 };
  const stampFile = join(dir, '.last-archive-sweep');
  try {
    if (existsSync(stampFile)) {
      const lastMs = Date.parse(readFileSync(stampFile, 'utf8').trim());
      if (Number.isFinite(lastMs) && nowMs - lastMs >= 0 && nowMs - lastMs < DAY_MS) {
        return { ran: false, archived: [], count: 0 };
      }
    }
  } catch {}
  let names = [];
  try { names = readdirSync(dir); } catch { return { ran: false, archived: [], count: 0 }; }
  const archived = [];
  for (const name of names) {
    if (!name.endsWith('.json')) continue;
    const id = name.slice(0, -5);
    if (!isValidTaskId(id)) continue;
    const record = readGateRecordDisk(root, id);
    if (!isBeforeSealingRecord(root, id, record)) continue;
    const newestMs = recordNewestEventMs(record);
    if (!Number.isFinite(newestMs) || nowMs - newestMs <= SEVEN_DAYS_MS) continue;
    const moved = moveBeforeSealingToArchive(root, id);
    if (moved.ok) archived.push(id);
  }
  try { writeFileSync(stampFile, `${new Date(nowMs).toISOString()}\n`, 'utf8'); } catch {}
  return { ran: true, archived, count: archived.length };
}

/** The user saying the folder moved: old seals must hold, then everything is sealed for the new one. */
export function confirmMoved(root, { confirmed = false, signer = null } = {}) {
  if (confirmed !== true || !fromApp(root, 'moved', signer)) return refused('moved', APP_ONLY);
  const dir = join(root, '.jackalope', 'gate');
  const moves = [];
  for (const name of existsSync(dir) ? readdirSync(dir) : []) {
    const id = name.replace(/\.json$/, '');
    if (!name.endsWith('.json') || !isValidTaskId(id)) continue;
    const record = readGateRecord(root, id);
    if (record.broken) return refused(id, damagedReason(root, id));
    const from = record.sealedRoot;
    if (!from || sameFolder(from, root)) continue;
    if (existsSync(from)) return refused(id, `${from} still exists, so this is a copy, not a move.`);
    // A project in the temp folder carries its locks with it; others are filed under the old path.
    const oldFile = [lockPath(from, id), lockPath(root, id)].find((file) => existsSync(file)) ?? null;
    const lock = oldFile ? readLockFile(oldFile) : null;
    const bad = lock?.broken ? ['rule lock'] : tampered(root, id, record, from, lock);
    if (bad.length) return refused(id, `The old seal does not hold for ${id}: ${bad.join(', ')}.`);
    moves.push({ id, record, lock, oldFile });
  }
  if (!moves.length) return refused('moved', 'No records from another folder to re-seal.');
  // Everything held, so only now is anything written.
  for (const { id, record, lock, oldFile } of moves) {
    for (const key of COMMAND_SECTIONS) if (record[key]) record[key] = sealed(root, id, key, record[key]);
    if (record.ask) {
      const { settledAt, planHash } = record.ask;
      record.ask = sealed(root, id, 'ask', readingOf(record.ask));
      if (settledAt) {
        Object.assign(record.ask, { settledAt, planHash });
        keepSettlement(record.ask, signer(id, 'settle', settlementOf(record.ask)));
      }
    }
    if (record.vouched) record.vouched = signer(id, 'vouch', record.vouched);
    for (const stage of Object.keys(record.approvals ?? {})) record.approvals[stage] = signer(id, `approve:${stage}`, record.approvals[stage]);
    if (record.review) {
      const history = [];
      for (const r of record.reviews) history.push(sealed(root, id, 'review', { ...r, prev: history.length ? history.at(-1).seal : r.prev }));
      record.reviews = history;
      record.review = history.at(-1);
    }
    record.sealedRoot = resolve(root);
    writeGateRecord(root, id, record);
    if (lock) {
      writeLock(root, id, { ...lock, root: resolve(root), history: lock.history.map((h) => signer(id, 'rules', h)) });
      if (!sameFolder(oldFile, lockPath(root, id))) unlinkSync(oldFile);
    }
  }
  return { ok: true, exitCode: 0, status: 'moved', id: 'moved' };
}

/** The one agent holding every role and backup, or null when the team has two or more. */
function soloAgent(root) {
  const info = cachedProfileInfo(root);
  if (!info.ok || !info.profile.team) return null;
  const ids = new Set(Object.values(info.resolved).flatMap((r) => [r.agent, r.backup]).filter(Boolean));
  return ids.size === 1 ? [...ids][0] : null;
}

function splitList(raw) {
  const clean = String(raw ?? '').trim();
  if (!clean || /^(?:none|\(none\)|-)$/i.test(clean)) return [];
  return clean.split(/[\s,]+/).map((s) => s.trim()).filter(Boolean);
}

function tokenizeArgv(raw) {
  const args = [];
  let cur = '';
  let quote = null;
  let hasToken = false;
  for (let i = 0; i < raw.length; i += 1) {
    const ch = raw[i];
    if (quote) {
      if (ch === '\\' && quote === '"' && (raw[i + 1] === '"' || raw[i + 1] === '\\')) {
        cur += raw[i + 1];
        i += 1;
      } else if (ch === quote) {
        quote = null;
      } else {
        cur += ch;
      }
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      hasToken = true;
    } else if (/\s/.test(ch)) {
      if (hasToken || cur.length) {
        args.push(cur);
        cur = '';
        hasToken = false;
      }
    } else {
      cur += ch;
      hasToken = true;
    }
  }
  if (quote) throw new Error('Unclosed quote in exercise_command.');
  if (hasToken || cur.length) args.push(cur);
  return args;
}

function parseExerciseCommand(raw) {
  const clean = String(raw ?? '').trim();
  if (!clean || /^(?:none|\(none\)|-)$/i.test(clean)) return { argv: null, error: null };
  if (/[\r\n\0]/.test(clean)) return { argv: null, error: 'Invalid control characters in exercise_command.' };
  if (clean.startsWith('[')) {
    try {
      const parsed = JSON.parse(clean);
      if (!Array.isArray(parsed) || !parsed.length || parsed.some((a) => typeof a !== 'string' || !a.length || /[\r\n\0]/.test(a))) {
        return { argv: null, error: 'Invalid exercise_command: expected a non-empty array of strings.' };
      }
      return { argv: parsed, error: null };
    } catch {
      return { argv: null, error: 'Invalid JSON array in exercise_command.' };
    }
  }
  try {
    const argv = tokenizeArgv(clean).filter((a) => a.length > 0);
    if (!argv.length) return { argv: null, error: 'Invalid exercise_command: command cannot be empty.' };
    return { argv, error: null };
  } catch (err) {
    return { argv: null, error: err.message };
  }
}

export function parseTaskFile(text) {
  const result = {
    path: 'full',
    builder: null,
    blockedBy: [],
    ownedPaths: [],
    risky: false,
    hasAcceptanceField: false,
    acceptancePaths: [],
    exerciseCommand: null,
    exerciseCommandError: null,
    gateWaiver: false,
    stages: new Map(),
  };
  for (const rawLine of String(text ?? '').split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    const waiverMatch = line.match(/^Gate waiver:\s*(.+)$/i);
    if (waiverMatch) { result.gateWaiver = !/^(?:no|none|-)$/i.test(waiverMatch[1].trim()); continue; }
    const pathMatch = line.match(/^Path:\s*(.+)$/i);
    if (pathMatch) { result.path = pathMatch[1].trim().toLowerCase(); continue; }
    const riskMatch = line.match(/^Risk:\s*(.*)$/i);
    if (riskMatch) { const value = riskMatch[1].trim(); result.risky = value !== '' && !/^(?:no|none|low|normal|-)(?![a-z])/i.test(value); continue; }
    const builderMatch = line.match(/^Builder:\s*(.+)$/i);
    if (builderMatch) { result.builder = canonicalReviewAgent(builderMatch[1]); continue; }
    const blockedMatch = line.match(/^Blocked by:\s*(.+)$/i);
    if (blockedMatch) { result.blockedBy = splitList(blockedMatch[1]); continue; }
    const ownedMatch = line.match(/^(?:Owned paths|owned_paths):\s*(.+)$/i);
    if (ownedMatch) {
      const clean = ownedMatch[1].trim();
      result.ownedPaths = !clean || /^(?:none|\(none\)|-)$/i.test(clean)
        ? []
        : clean.split(',').map((s) => s.trim()).filter(Boolean);
      continue;
    }
    const accMatch = line.match(/^(?:Acceptance paths|acceptance_paths):\s*(.*)$/i);
    if (accMatch) {
      const clean = accMatch[1].trim();
      if (!/^(?:none|\(none\)|-)$/i.test(clean)) {
        result.hasAcceptanceField = true;
        result.acceptancePaths = clean ? clean.split(',').map((s) => s.trim()).filter(Boolean) : [];
      }
      continue;
    }
    const exMatch = line.match(/^(?:Exercise command|exercise_command):\s*(.*)$/i);
    if (exMatch) {
      const parsed = parseExerciseCommand(exMatch[1]);
      result.exerciseCommand = parsed.argv;
      result.exerciseCommandError = parsed.error;
      continue;
    }
    const stageMatch = line.match(/^Stage:\s*(.+)$/i);
    if (stageMatch) {
      const parts = stageMatch[1].split('|').map((p) => p.trim());
      const name = (parts[0] ?? '').toLowerCase();
      const status = (parts[1] ?? '').toLowerCase();
      const detail = parts.slice(2).join(' | ').trim();
      if (name) result.stages.set(name, { name, status, detail });
    }
  }
  return result;
}

function isInternalPath(relPath) {
  const norm = String(relPath ?? '').replace(/\\/g, '/').replace(/^\.\//, '');
  return !norm || norm.startsWith('.jackalope/') || norm === '.jackalope' || norm.startsWith('.agent/') || norm === '.agent' || norm.startsWith('.git/') || norm === '.git';
}

function matchesOwned(relPath, regexes) {
  const norm = String(relPath ?? '').replace(/\\/g, '/').replace(/^\.\//, '');
  if (isInternalPath(norm)) return false;
  if (!regexes.length) return true;
  return regexes.some((re) => re.test(norm));
}

/** Split a combined `git diff --no-ext-diff --no-textconv HEAD` into per-file sections when every section is a plain in-place modification. */
function parseSimpleGitDiff(stdout) {
  if (stdout === '') return new Map();
  if (typeof stdout !== 'string' || !stdout.startsWith('diff --git ')) return null;
  const map = new Map();
  const starts = [];
  const re = /^diff --git /gm;
  let m;
  while ((m = re.exec(stdout)) !== null) starts.push(m.index);
  for (let i = 0; i < starts.length; i += 1) {
    const chunk = stdout.slice(starts[i], i + 1 < starts.length ? starts[i + 1] : stdout.length);
    const nl = chunk.indexOf('\n');
    if (nl < 0) return null;
    const first = chunk.slice(11, nl);
    if (first.length < 7 || (first.length - 5) % 2 !== 0 || !first.startsWith('a/')) return null;
    const len = (first.length - 5) / 2;
    const rel = first.slice(2, 2 + len);
    if (!rel || rel.startsWith('"') || first.slice(2 + len) !== ` b/${rel}`) return null;
    let pos = nl + 1;
    while (pos < chunk.length) {
      const nextNl = chunk.indexOf('\n', pos);
      const line = chunk.slice(pos, nextNl < 0 ? chunk.length : nextNl);
      if (line.startsWith('--- ') || line.startsWith('@@ ') || line.startsWith('Binary files ')) break;
      if (!line.startsWith('index ') && !line.startsWith('old mode ') && !line.startsWith('new mode ')) return null;
      if (nextNl < 0) break;
      pos = nextNl + 1;
    }
    if (map.has(rel)) return null;
    map.set(rel, chunk);
  }
  return map;
}

function headTreeInfo(root) {
  return once(`headTree:${root}`, () => {
    const tree = git(root, ['ls-tree', '-r', '-z', 'HEAD'], { maxBuffer: 10 * 1024 * 1024 });
    if (tree.status !== 0) return { hasHead: false, blobs: [] };
    const blobs = [];
    for (const rec of (tree.stdout ?? '').split('\0')) {
      if (!rec) continue;
      const tab = rec.indexOf('\t');
      if (tab < 0) continue;
      const rel = rec.slice(tab + 1).replace(/\\/g, '/');
      if (isInternalPath(rel)) continue;
      const oid = rec.slice(0, tab).trim().split(/\s+/)[2] ?? '';
      blobs.push([rel, oid]);
    }
    blobs.sort((a, b) => a[0].localeCompare(b[0]));
    return { hasHead: true, blobs };
  });
}

function simpleHeadDiff(root) {
  if (!asked) return null;
  return once(`simpleHeadDiff:${root}`, () => {
    if (!headTreeInfo(root).hasHead) return null;
    const res = git(root, ['diff', '--no-ext-diff', '--no-textconv', 'HEAD'], { maxBuffer: 10 * 1024 * 1024 });
    if (res.status !== 0 && res.stdout === null) return null;
    const map = parseSimpleGitDiff(res.stdout ?? '');
    if (!map) return null;
    const files = [...map.keys()].filter((f) => !isInternalPath(f)).sort();
    return { map, files };
  });
}

function listChangedTrackedFiles(root) {
  return once(`changedTracked:${root}`, () => {
    const fast = simpleHeadDiff(root);
    if (fast) return fast.files;
    const hasHead = asked ? headTreeInfo(root).hasHead : git(root, ['rev-parse', '--verify', 'HEAD']).status === 0;
    const names = new Set();
    const collect = (args) => {
      const res = git(root, args, { maxBuffer: 10 * 1024 * 1024 });
      if (res.status !== 0 && !res.stdout) return;
      for (const entry of (res.stdout ?? '').split('\0')) {
        const clean = entry.trim().replace(/\\/g, '/');
        if (clean && !isInternalPath(clean)) names.add(clean);
      }
    };
    if (hasHead) {
      collect(['diff', '--name-only', '--no-renames', '-z', 'HEAD']);
    } else {
      collect(['diff', '--name-only', '--no-renames', '-z', '--cached']);
      collect(['diff', '--name-only', '--no-renames', '-z']);
    }
    return [...names].sort();
  });
}

export function computeDiffHash(root, ownedPaths = []) {
  if (asked) return once(`diffHash:${root}\0${JSON.stringify(ownedPaths ?? [])}`, () => computeDiffHashUncached(root, ownedPaths));
  return computeDiffHashUncached(root, ownedPaths);
}

function computeDiffHashUncached(root, ownedPaths = []) {
  const hash = createHash('sha256');
  const regexes = (ownedPaths ?? []).map(globToRegExp);

  if (hasOwnRepository(root)) {
    if (!regexes.length) {
      const head = git(root, ['rev-parse', '--verify', 'HEAD']);
      const headSha = head.status === 0 ? (head.stdout ?? '').trim() : 'NO_HEAD';
      const fast = head.status === 0 ? simpleHeadDiff(root) : null;
      const canUseFastAll = fast && [...fast.map.keys()].every((f) => !f.split('/').some((seg) => seg === '.agent' || seg === '.jackalope'));
      const diff = canUseFastAll
        ? [...fast.map.values()].join('')
        : (head.status === 0
          ? git(root, ['diff', '--no-ext-diff', '--no-textconv', 'HEAD', '--', '.', ':!.agent', ':!.jackalope'], { maxBuffer: 10 * 1024 * 1024 }).stdout
          : `${git(root, ['diff', '--no-ext-diff', '--no-textconv', '--cached', '--', '.', ':!.agent', ':!.jackalope'], { maxBuffer: 10 * 1024 * 1024 }).stdout}\n${git(root, ['diff', '--no-ext-diff', '--no-textconv', '--', '.', ':!.agent', ':!.jackalope'], { maxBuffer: 10 * 1024 * 1024 }).stdout}`);
      hash.update(`HEAD:${headSha}\nTRACKED\n`);
      hash.update(diff ?? '');
    } else {
      const { hasHead, blobs } = headTreeInfo(root);
      if (hasHead) {
        hash.update('OWNED_HEAD_BLOBS\n');
        for (const [rel, oid] of blobs) {
          if (regexes.some((re) => re.test(rel))) hash.update(`${rel}:${oid}\n`);
        }
      } else {
        hash.update('HEAD:NO_HEAD\n');
      }
      const fast = hasHead ? simpleHeadDiff(root) : null;
      const changedFiles = listChangedTrackedFiles(root);
      const changedOwned = changedFiles.filter((f) => matchesOwned(f, regexes));
      hash.update('OWNED_TRACKED_DIFF\n');
      if (fast) {
        for (const f of changedOwned) hash.update(fast.map.get(f) ?? '');
      } else {
        for (let i = 0; i < changedOwned.length; i += 40) {
          const slice = changedOwned.slice(i, i + 40).map((f) => `:(literal)${f}`);
          const diff = hasHead
            ? git(root, ['diff', '--no-ext-diff', '--no-textconv', 'HEAD', '--', ...slice], { maxBuffer: 10 * 1024 * 1024 }).stdout
            : `${git(root, ['diff', '--no-ext-diff', '--no-textconv', '--cached', '--', ...slice], { maxBuffer: 10 * 1024 * 1024 }).stdout}\n${git(root, ['diff', '--no-ext-diff', '--no-textconv', '--', ...slice], { maxBuffer: 10 * 1024 * 1024 }).stdout}`;
          hash.update(diff ?? '');
        }
      }
      const unownedDiff = once(`unownedDiff:${root}`, () => {
        const allOwned = allDeclaredOwnedRegexes(root);
        const changedUnowned = changedFiles.filter((f) => !allOwned.some((re) => re.test(f)));
        if (fast) return changedUnowned.map((f) => fast.map.get(f) ?? '').join('');
        let out = '';
        for (let i = 0; i < changedUnowned.length; i += 40) {
          const slice = changedUnowned.slice(i, i + 40).map((f) => `:(literal)${f}`);
          const diff = hasHead
            ? git(root, ['diff', '--no-ext-diff', '--no-textconv', 'HEAD', '--', ...slice], { maxBuffer: 10 * 1024 * 1024 }).stdout
            : `${git(root, ['diff', '--no-ext-diff', '--no-textconv', '--cached', '--', ...slice], { maxBuffer: 10 * 1024 * 1024 }).stdout}\n${git(root, ['diff', '--no-ext-diff', '--no-textconv', '--', ...slice], { maxBuffer: 10 * 1024 * 1024 }).stdout}`;
          out += diff ?? '';
        }
        return out;
      });
      hash.update('UNOWNED_TRACKED_DIFF\n');
      hash.update(unownedDiff);
    }

    const allUntracked = once(`untrackedList:${root}`, () => (git(root, ['ls-files', '--others', '--exclude-standard']).stdout ?? '')
      .split(/\r?\n/)
      .map((f) => f.trim())
      .filter(Boolean));
    const untracked = allUntracked.filter((f) => matchesOwned(f, regexes)).sort();
    hash.update('\nUNTRACKED\n');
    for (const rel of untracked) {
      hash.update(`FILE:${rel}\n`);
      const buf = once(`untrackedBuf:${root}:${rel}`, () => {
        try { return readFileSync(join(root, rel)); } catch { return null; }
      });
      if (buf) hash.update(buf);
      hash.update('\n');
    }
    return hash.digest('hex');
  }

  // Fallback for non-git project folders: hash files under ownedPaths (or all non-skipped files).
  const files = listProjectFiles(root).filter((f) => matchesOwned(f, regexes)).sort();
  hash.update('FILES\n');
  for (const rel of files) {
    hash.update(`FILE:${rel}\n`);
    try { hash.update(readFileSync(join(root, rel))); } catch {}
    hash.update('\n');
  }
  return hash.digest('hex');
}

function hasLearningLine(root, id) {
  const lines = once(`learnings:${root}`, () => {
    const file = join(root, '.agent', 'learnings.md');
    return existsSync(file) ? readFileSync(file, 'utf8').split(/\r?\n/) : null;
  });
  if (!lines) return false;
  const escaped = id.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const re = new RegExp(`^\\s*(?:[-*]\\s*)?\\[?${escaped}\\]?\\s*[:|-]\\s*\\S`, 'i');
  return lines.some((line) => re.test(line));
}

function allTaskFiles(root) {
  return once(`taskFiles:${root}`, () => {
    const dir = join(root, '.agent', 'tasks');
    const map = new Map();
    if (!existsSync(dir)) return map;
    let entries = [];
    try { entries = readdirSync(dir, { withFileTypes: true }); } catch { return map; }
    for (const entry of entries) {
      if (!entry.isFile() || !entry.name.endsWith('.md')) continue;
      const id = entry.name.slice(0, -3);
      if (!isValidTaskId(id)) continue;
      const full = join(dir, entry.name);
      try {
        const text = readFileSync(full, 'utf8');
        map.set(id, { id, full, text, parsed: parseTaskFile(text), at: null });
      } catch {}
    }
    return map;
  });
}

function cachedTaskText(root, id) {
  if (asked) return allTaskFiles(root).get(id)?.text ?? null;
  const file = join(root, '.agent', 'tasks', `${id}.md`);
  if (!existsSync(file)) return null;
  try { return readFileSync(file, 'utf8'); } catch { return null; }
}

function cachedTaskMtimeIso(root, id) {
  if (asked) {
    const entry = allTaskFiles(root).get(id);
    if (!entry) return null;
    if (!entry.at) {
      try { entry.at = statSync(entry.full).mtime.toISOString(); } catch {}
    }
    return entry.at;
  }
  try { return statSync(join(root, '.agent', 'tasks', `${id}.md`)).mtime.toISOString(); } catch { return null; }
}

function readTaskParsed(root, id) {
  if (asked) return allTaskFiles(root).get(id)?.parsed ?? null;
  const file = join(root, '.agent', 'tasks', `${id}.md`);
  if (!existsSync(file)) return null;
  return parseTaskFile(readFileSync(file, 'utf8'));
}

function allDeclaredOwnedRegexes(root) {
  return once(`allOwned:${root}`, () => {
    const regexes = [];
    for (const { parsed } of allTaskFiles(root).values()) {
      for (const pat of parsed.ownedPaths) regexes.push(globToRegExp(pat));
    }
    return regexes;
  });
}

function safeInsideRoot(root, rel) {
  const clean = String(rel ?? '').trim().replace(/\\/g, '/').replace(/^\.\//, '');
  if (!clean || clean.startsWith('/') || /^[a-zA-Z]:/.test(clean) || clean.split('/').some((p) => !p || p === '.' || p === '..')) {
    return null;
  }
  const absRoot = resolve(root);
  const absTarget = resolve(root, clean);
  const relBack = relative(absRoot, absTarget);
  if (!relBack || relBack.startsWith('..') || /^[a-zA-Z]:/.test(relBack)) return null;
  return clean;
}

const UTF8_FATAL = new TextDecoder('utf-8', { fatal: true });

function hashFileSha256(fullPath) {
  const buf = readFileSync(fullPath);
  if (!buf.includes(0)) {
    try {
      const text = UTF8_FATAL.decode(buf).replace(/\r\n/g, '\n');
      return createHash('sha256').update(text, 'utf8').digest('hex');
    } catch {}
  }
  return createHash('sha256').update(buf).digest('hex');
}

function acceptanceFiles(root, task) {
  const files = {};
  const projectFiles = task.acceptancePaths.some((p) => /[*?]/.test(p)) ? listProjectFiles(root) : null;
  for (const rawPat of task.acceptancePaths) {
    if (/[*?]/.test(rawPat)) {
      const re = globToRegExp(rawPat);
      const hits = (projectFiles ?? []).filter((f) => re.test(f));
      if (!hits.length) {
        return { reason: `Acceptance path pattern "${rawPat}" matched no files.` };
      }
      for (const hit of hits) {
        const safe = safeInsideRoot(root, hit);
        if (!safe) return { reason: `Invalid acceptance path "${rawPat}".` };
        files[safe] = hashFileSha256(join(root, safe));
      }
    } else {
      const safe = safeInsideRoot(root, rawPat);
      if (!safe) {
        return { reason: `Invalid acceptance path "${rawPat}".` };
      }
      const full = join(root, safe);
      if (!existsSync(full) || !statSync(full).isFile()) {
        return { reason: `Acceptance file not found: ${safe}` };
      }
      files[safe] = hashFileSha256(full);
    }
  }
  return { files };
}

export function freezeGate(root, id) {
  assertValidTaskId(id);
  captureLock(root, id);
  if (isOrchestrationOff(root)) {
    return { ok: false, skipped: true, exitCode: 2, status: 'not checked', id, reasons: ['Orchestration is off (not checked).'] };
  }
  const task = readTaskParsed(root, id);
  if (!task) {
    return { ok: false, exitCode: 1, status: 'failed', id, reasons: [`Task file not found: .agent/tasks/${id}.md`] };
  }
  if (!task.hasAcceptanceField || !task.acceptancePaths.length) {
    return { ok: false, exitCode: 1, status: 'failed', id, reasons: [`No acceptance_paths declared in .agent/tasks/${id}.md.`] };
  }
  const { files, reason } = acceptanceFiles(root, task);
  if (reason) return { ok: false, exitCode: 1, status: 'failed', id, reasons: [reason] };
  const record = readGateRecord(root, id);
  record.frozenAcceptance = sealed(root, id, 'frozenAcceptance', {
    patterns: [...task.acceptancePaths],
    files,
    at: new Date().toISOString(),
  });
  writeGateRecord(root, id, record);
  return { ok: true, exitCode: 0, status: 'frozen', id, files: Object.keys(files) };
}

export async function verifyGate(root, id, { runVerify = runProjectVerify, runCommand = runVerifyCommand } = {}) {
  assertValidTaskId(id);
  captureLock(root, id);
  const profile = loadProjectProfile(root);
  if (profile.team?.enabled === false) {
    return { ok: false, skipped: true, exitCode: 2, status: 'not checked', id, reasons: ['Orchestration is off (not checked).'] };
  }
  const timeoutMs = (profile.verifyTimeoutSeconds ?? 600) * 1000;
  const task = readTaskParsed(root, id);
  const beforeHash = computeDiffHash(root, []);
  const res = await runVerify(root, { profile, timeoutMs });
  if (!res.ran) {
    return { ok: false, exitCode: 1, status: 'failed', id, reasons: ['No verify_command configured in jackalope.toml.'] };
  }
  let exRes = null;
  if (task?.exerciseCommandError) {
    exRes = { ran: true, passed: false, exitCode: 1, command: null, output: task.exerciseCommandError };
  } else if (task?.exerciseCommand?.length) {
    exRes = await runCommand(root, task.exerciseCommand, { timeoutMs });
  }
  const diffHash = computeDiffHash(root, task?.ownedPaths ?? []);
  const record = readGateRecord(root, id);
  const nowIso = new Date().toISOString();
  const frozenFiles = record.frozenAcceptance?.files && typeof record.frozenAcceptance.files === 'object'
    ? Object.keys(record.frozenAcceptance.files)
    : [];
  const acceptanceRuns = [];
  for (const rel of frozenFiles) {
    if (!/\.(?:mjs|js|cjs)$/i.test(rel)) continue;
    acceptanceRuns.push(await runCommand(root, [process.execPath, '--test', rel], { timeoutMs }));
  }
  const changedDuringVerify = beforeHash !== computeDiffHash(root, []);
  const acceptancePassed = acceptanceRuns.every((run) => run.passed);
  record.verify = {
    passed: Boolean(res.passed && !changedDuringVerify),
    ...(changedDuringVerify ? { changedFiles: true } : {}),
    exitCode: res.exitCode ?? (res.passed ? 0 : 1),
    command: res.command,
    output: redactOutputTail([res.output ?? '', changedDuringVerify ? 'Files changed while checks were running; run them again.' : ''].filter(Boolean).join('\n')),
    diffHash,
    at: nowIso,
  };
  if (exRes) {
    record.exercise = {
      passed: Boolean(exRes.passed),
      exitCode: exRes.exitCode ?? (exRes.passed ? 0 : 1),
      command: exRes.command,
      output: redactOutputTail(exRes.output ?? ''),
      diffHash,
      at: nowIso,
    };
  }
  if (frozenFiles.length) {
    record.acceptance = {
      passed: acceptancePassed,
      files: frozenFiles,
      output: redactOutputTail(acceptanceRuns.map((run) => run.output ?? '').join('\n')),
      diffHash,
      at: nowIso,
    };
  }
  const altered = new Set(ruleChanges(root, id).map((c) => c.label));
  if (altered.has(RULE_LABELS.verify)) record.verify.unapproved = true;
  if (exRes && altered.has(RULE_LABELS.exercise)) record.exercise.unapproved = true;
  record.verify = sealed(root, id, 'verify', { ...record.verify, treeHash: computeDiffHash(root, []) });
  if (exRes) record.exercise = sealed(root, id, 'exercise', record.exercise);
  if (frozenFiles.length) record.acceptance = sealed(root, id, 'acceptance', record.acceptance);
  writeGateRecord(root, id, record);
  const overallOk = Boolean(res.passed && !changedDuringVerify && (!exRes || exRes.passed) && acceptancePassed);
  const skipped = frozenFiles.filter((rel) => !/\.(?:mjs|js|cjs)$/i.test(rel));
  const combinedOutput = [res.output ?? '', exRes?.output ?? '', ...acceptanceRuns.map((run) => run.output ?? ''), changedDuringVerify ? 'Files changed while checks were running; run them again.' : '', ...skipped.map((rel) => `WARN: Jackalope did not run frozen file ${rel}.`)].filter(Boolean).join('\n');
  return {
    ok: overallOk,
    exitCode: overallOk ? 0 : (!res.passed ? (res.exitCode || 1) : (exRes?.exitCode || 1)),
    status: overallOk ? 'passed' : 'failed',
    id,
    diffHash,
    command: res.command,
    output: combinedOutput,
    ...(exRes ? { exercise: record.exercise } : {}),
  };
}

export function approveGateConfirmed(root, id, stage, { confirmed = false, signer = null } = {}) {
  assertValidTaskId(id);
  const stageName = String(stage ?? '').trim().toLowerCase();
  if (!STAGE_NAME_RE.test(stageName)) throw new Error(`Invalid stage "${stage ?? ''}".`);
  if (isOrchestrationOff(root)) {
    return { ok: false, skipped: true, exitCode: 2, status: 'not checked', id, stage: stageName, reasons: ['Orchestration is off (not checked).'] };
  }
  if (confirmed !== true || !fromApp(root, id, signer)) return { ...refused(id, APP_ONLY), stage: stageName };
  const record = readGateRecord(root, id);
  record.approvals = { ...(record.approvals ?? {}), [stageName]: signer(id, `approve:${stageName}`, { at: new Date().toISOString() }) };
  writeGateRecord(root, id, record);
  return { ok: true, exitCode: 0, status: 'approved', id, stage: stageName };
}

const AGENT_NAMES = new Set(['claude', 'codex', 'agy', 'grok', 'gemini', 'aider', 'ollama', 'lmstudio']);

function canonicalReviewAgent(raw) {
  const key = String(raw ?? '').trim().toLowerCase();
  if (!key) return '';
  if (Object.hasOwn(TERMINAL_AGENT_ALIASES, key)) return TERMINAL_AGENT_ALIASES[key];
  return normalizeAgentId(key);
}

function hcExecutable(env = process.env) {
  if (process.platform === 'win32' && env?.LOCALAPPDATA) {
    const installed = join(env.LOCALAPPDATA, 'Programs', 'herdr-core', 'hc.exe');
    if (existsSync(installed)) return installed;
  }
  return process.platform === 'win32' ? 'hc.exe' : 'hc';
}

function defaultRunHcSync(argv, env = process.env) {
  const childEnv = { ...env };
  delete childEnv.HC_TERMINAL_ID;
  delete childEnv.JACKALOPE_API_TOKEN;
  const res = spawnSync(hcExecutable(env), argv, {
    encoding: 'utf8',
    timeout: 5000,
    maxBuffer: 512000,
    windowsHide: true,
    env: childEnv,
  });
  if (res.error || res.status !== 0) return null;
  return res.stdout ?? '';
}

function resolveTerminalAgent(terminal) {
  const raw = String(terminal?.labels?.jk_agent || terminal?.agent || '').trim();
  if (!raw) return null;
  const base = basename(raw.replace(/\\/g, '/')).toLowerCase().replace(/\.(?:exe|cmd|bat)$/i, '');
  if (!base || SHELL_NAMES.has(base)) return null;
  if (Object.hasOwn(TERMINAL_AGENT_ALIASES, base)) return TERMINAL_AGENT_ALIASES[base];
  return normalizeAgentId(base);
}

/** hc from its install path: a look-alike earlier on PATH must not be able to invent terminals. */
function hostTerminals(args) {
  const exe = process.platform === 'win32' ? join(homedir(), 'AppData', 'Local', 'Programs', 'herdr-core', 'hc.exe') : 'hc';
  return execFileSync(exe, args, { encoding: 'utf8', timeout: 6000, windowsHide: true, maxBuffer: 1024 * 1024 });
}

/** This process and its parents, nearest first. Unlike a variable, a caller cannot choose these. */
function processAncestors() {
  const win = process.platform === 'win32';
  const table = win
    ? execFileSync(join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'),
      ['-NoProfile', '-NonInteractive', '-Command', 'Get-CimInstance Win32_Process | ForEach-Object { "$($_.ProcessId) $($_.ParentProcessId)" }'],
      { encoding: 'utf8', timeout: 15000, windowsHide: true, maxBuffer: 4 * 1024 * 1024 })
    : execFileSync('ps', ['-A', '-o', 'pid=,ppid='], { encoding: 'utf8', timeout: 6000, windowsHide: true });
  const parents = new Map(table.split(/\r?\n/).map((l) => l.trim().split(/\s+/).map(Number)).filter((p) => p.length === 2));
  const chain = [];
  for (let pid = process.pid; pid > 0 && chain.length < 40 && !chain.includes(pid); pid = parents.get(pid)) chain.push(pid);
  return chain;
}

/** Confirmed only when the caller runs inside an agent's terminal; otherwise the name is just declared. */
function identify(root, name, options, label) {
  try {
    const ask = (args) => { const raw = (options.runHc ?? hostTerminals)(args); return typeof raw === 'string' ? JSON.parse(raw) : raw; };
    const parsed = ask(['ls', '--json']);
    // The list carries no process id; each agent terminal has to be asked for its own.
    const terminals = (Array.isArray(parsed) ? parsed : parsed?.terminals ?? [])
      .filter((row) => AGENT_NAMES.has(resolveTerminalAgent(row)))
      .map((row) => (row.pid ? row : { ...row, pid: ask(['get', row.address, '--json'])?.pid }));
    for (const pid of options.ancestors ?? processAncestors()) {
      const terminal = terminals.find((row) => row?.pid === pid);
      if (!terminal) continue;
      const agent = resolveTerminalAgent(terminal);
      if (agent !== name) return { reason: `${label} --by "${name}" refused: this command is running in "${agent}"'s terminal.` };
      return { identity: 'terminal' };
    }
  } catch {}
  return { identity: 'declared' };
}

export function reviewGate(root, id, options = {}) {
  const { by, standards, spec, selfReview = false } = options;
  assertValidTaskId(id);
  captureLock(root, id);
  if (isOrchestrationOff(root)) {
    return { ok: false, skipped: true, exitCode: 2, status: 'not checked', id, reasons: ['Orchestration is off (not checked).'] };
  }
  const reviewer = canonicalReviewAgent(by);
  if (!reviewer) throw new Error('Review requires --by <agent>.');
  const std = String(standards ?? '').trim().toLowerCase();
  const sp = String(spec ?? '').trim().toLowerCase();
  if (!['pass', 'fail'].includes(std)) throw new Error('Review requires --standards pass|fail.');
  if (!['pass', 'fail'].includes(sp)) throw new Error('Review requires --spec pass|fail.');

  const verdict = String(options.verdict ?? (std === 'pass' && sp === 'pass' ? 'accept' : 'send-back')).trim().toLowerCase();
  if (!['accept', 'send-back'].includes(verdict)) throw new Error('Review --verdict is accept or send-back.');
  if (verdict === 'accept' && (std !== 'pass' || sp !== 'pass')) throw new Error('An accept verdict needs --standards pass and --spec pass.');
  const findings = redactProse(String(options.findings ?? '').trim());

  if (selfReview && soloAgent(root) !== reviewer) {
    throw new Error('--self is only for a team where one agent holds every role. Ask a different agent to review.');
  }

  const who = identify(root, reviewer, options, 'Review');
  if (who.reason) return { ok: false, exitCode: 1, status: 'refused', id, reasons: [who.reason] };
  const identity = who.identity;

  const task = readTaskParsed(root, id);
  const diffHash = computeDiffHash(root, task?.ownedPaths ?? []);
  const record = readGateRecord(root, id);
  if (movedFrom(root, record)) return refused(id, movedReason(record.sealedRoot));
  if (!reviewsIntact(root, id, record)) {
    return refused(id, `The review history was ${UNTRUSTED}. Delete ${gateRecordPath(root, id)} and redo the steps.`);
  }
  const earlier = record.reviews ?? [];
  record.review = {
    prev: earlier.at(-1)?.seal ?? null,
    treeHash: computeDiffHash(root, []),
    rid: randomUUID(),
    by: reviewer,
    verdict,
    findings,
    identity,
    standards: std,
    spec: sp,
    ...(selfReview ? { selfReview: true } : {}),
    diffHash,
    at: new Date().toISOString(),
  };
  // Every review is kept, so a later pass cannot hide an earlier send-back.
  record.review = sealed(root, id, 'review', record.review);
  record.reviews = [...earlier, record.review].slice(-20);
  writeGateRecord(root, id, record);
  return { ok: true, exitCode: 0, status: 'recorded', id, review: record.review };
}

export function checkGate(root, id, { readOnly = false } = {}) {
  assertValidTaskId(id);
  if (!readOnly) captureLock(root, id, { reopen: false });
  const changed = ruleChanges(root, id);
  // A locked task cannot be released by switching the gate off.
  if (isOrchestrationOff(root)) {
    if (changed.length) return { ok: false, exitCode: 1, status: 'failed', id, reasons: changed.map(changeReason), warnings: [] };
    return { ok: false, skipped: true, exitCode: 2, status: 'not checked', id, reasons: ['Orchestration is off (not checked).'], warnings: [] };
  }
  const reasons = [];
  const warnings = [];
  const task = readTaskParsed(root, id);
  if (!task) {
    return { ok: false, exitCode: 1, status: 'failed', id, reasons: [`Task file not found: .agent/tasks/${id}.md`], warnings: [] };
  }
  if (!['full', 'small'].includes(task.path)) {
    reasons.push(`Invalid Path "${task.path}" (expected full or small).`);
  }

  // 1. Blockers must be accepted
  for (const blockerId of task.blockedBy) {
    if (!isValidTaskId(blockerId)) {
      reasons.push(`Invalid blocker task id "${blockerId}".`);
      continue;
    }
    const blockerRec = readGateRecord(root, blockerId);
    if (!blockerRec.accepted?.at || !intact(root, blockerId, 'accepted', blockerRec.accepted)) reasons.push(`Blocker "${blockerId}" is not accepted.`);
  }

  // 2. Builder line required; stages: required stages present, done needs detail, skip needs reason
  if (!task.builder) {
    reasons.push(`Missing Builder line in .agent/tasks/${id}.md.`);
  }
  for (const [name, stage] of task.stages.entries()) {
    if (!['done', 'skipped'].includes(stage.status)) {
      reasons.push(`Stage "${name}" has invalid status "${stage.status}".`);
    } else if (stage.status === 'done' && !stage.detail) {
      reasons.push(`Stage "${name}" marked done without evidence detail.`);
    } else if (stage.status === 'skipped' && !stage.detail) {
      reasons.push(`Stage "${name}" skipped without a reason.`);
    }
  }
  const required = task.path === 'small' ? SMALL_REQUIRED_STAGES : FULL_REQUIRED_STAGES;
  for (const name of required) {
    if (!task.stages.has(name)) reasons.push(`Required stage "${name}" is missing.`);
  }

  const record = readGateRecord(root, id);
  const currentDiffHash = computeDiffHash(root, task.ownedPaths);
  let resolved = {};
  let distinct = new Set();
  const profileInfo = cachedProfileInfo(root);
  if (profileInfo.ok) {
    const { profile } = profileInfo;
    resolved = profileInfo.resolved;
    distinct = new Set([
      ...(profile.agents ?? []).map((a) => canonicalReviewAgent(a)),
      ...Object.values(resolved).flatMap((r) => [r.agent, r.backup]).map((a) => (a ? canonicalReviewAgent(a) : '')),
    ].filter(Boolean));
  } else {
    reasons.push(`Cannot read the team settings: ${profileInfo.error.message}`);
  }

  // 2b. Unowned tracked changes are hashed and named, not refused.
  if (task.ownedPaths.length > 0 && hasOwnRepository(root)) {
    const unowned = once(`unownedNames:${root}`, () => {
      const allOwned = allDeclaredOwnedRegexes(root);
      return listChangedTrackedFiles(root).filter((rel) => !allOwned.some((re) => re.test(rel)));
    });
    if (unowned.length) warnings.push(`Tracked files changed and not owned by any task: ${unowned.join(', ')}.`);
  }

  // 2c. Frozen acceptance_paths check
  if (record.frozenAcceptance?.files && !task.hasAcceptanceField) {
    reasons.push(`acceptance_paths were dropped after freeze in .agent/tasks/${id}.md.`);
  }
  if (!task.hasAcceptanceField || !record.frozenAcceptance?.files) {
    (distinct.size >= 3 && task.risky && !task.gateWaiver ? reasons : warnings).push('No frozen checks are recorded for this task.');
  }
  if (task.hasAcceptanceField) {
    const frozenFiles = record.frozenAcceptance?.files;
    if (!frozenFiles || typeof frozenFiles !== 'object' || !Object.keys(frozenFiles).length) {
      reasons.push(`acceptance_paths in .agent/tasks/${id}.md were never frozen (run \`jackalope gate freeze ${id}\`).`);
    } else {
      if (JSON.stringify(record.frozenAcceptance.patterns ?? []) !== JSON.stringify(task.acceptancePaths)) {
        reasons.push(`acceptance_paths changed since freeze (run \`jackalope gate freeze ${id}\`).`);
      }
      for (const [rel, expectedHash] of Object.entries(frozenFiles)) {
        const safe = safeInsideRoot(root, rel);
        if (!safe) {
          reasons.push(`Invalid frozen acceptance path "${rel}".`);
          continue;
        }
        const full = join(root, safe);
        if (!existsSync(full) || !statSync(full).isFile()) {
          reasons.push(`Frozen acceptance file "${safe}" vanished.`);
        } else if (hashFileSha256(full) !== expectedHash) {
          reasons.push(`Frozen acceptance file "${safe}" changed since freeze.`);
        }
      }
    }
  }

  // 3. Full-path approvals for spec and tickets
  if (task.path === 'full') {
    if (!approved(root, id, record, 'spec')) reasons.push('Missing user approval for stage "spec".');
    if (!approved(root, id, record, 'tickets')) reasons.push('Missing user approval for stage "tickets".');
  }

  // 4. Verify record: present, passed, matches current diff
  if (!record.verify) {
    reasons.push('Missing verify record (run `jackalope gate verify <id>`).');
  } else {
    if (record.verify.changedFiles) reasons.push('Files changed while checks were running; run them again.');
    else if (!record.verify.passed) reasons.push(`Verify failed (exit ${record.verify.exitCode}).`);
    if (record.verify.diffHash !== currentDiffHash) reasons.push('Verify record is stale (diff changed since verify).');
  }

  const frozenNames = record.frozenAcceptance?.files && typeof record.frozenAcceptance.files === 'object'
    ? Object.keys(record.frozenAcceptance.files)
    : [];
  const runnable = frozenNames.filter((rel) => /\.(?:mjs|js|cjs)$/i.test(rel));
  for (const rel of frozenNames.filter((name) => !/\.(?:mjs|js|cjs)$/i.test(name))) {
    warnings.push(`Jackalope did not run frozen file ${rel}.`);
  }
  if (runnable.length) {
    if (!record.acceptance) reasons.push('Missing frozen acceptance run (run `jackalope gate verify <id>`).');
    else {
      if (!record.acceptance.passed) reasons.push('Frozen acceptance tests failed.');
      if (record.acceptance.diffHash !== currentDiffHash) reasons.push('Frozen acceptance run is stale (diff changed since verify).');
    }
  }

  // 4b. Exercise command record (when declared in task file)
  if (!task.exerciseCommand?.length && !task.exerciseCommandError) {
    warnings.push('No exercise_command is declared for this task.');
  }
  if (task.exerciseCommandError) {
    reasons.push(task.exerciseCommandError);
  } else if (task.exerciseCommand?.length) {
    if (!record.exercise) {
      reasons.push('Missing exercise record (run `jackalope gate verify <id>`).');
    } else {
      if (!record.exercise.passed) reasons.push(`Exercise command failed (exit ${record.exercise.exitCode}).`);
      if (record.exercise.diffHash !== currentDiffHash) reasons.push('Exercise record is stale (diff changed since verify).');
    }
  }

  // 5. Review record: present, standards+spec pass, matches current diff, reviewer != Builder
  let selfReviewed = false;
  if (!record.review) {
    reasons.push('Missing review record (run `jackalope gate review <id> --by <agent> --standards pass|fail --spec pass|fail`).');
  } else {
    if (record.review.identity !== 'terminal') warnings.push('Reviewer identity is declared rather than confirmed by terminal.');
    if (record.review.verdict === 'send-back') reasons.push(`Reviewer "${record.review.by}" sent this back (run \`jackalope gate verdict ${id}\`).`);
    if (record.review.standards !== 'pass') reasons.push('Review standards check did not pass.');
    if (record.review.spec !== 'pass') reasons.push('Review spec check did not pass.');
    if (record.review.diffHash !== currentDiffHash) reasons.push('Review record is stale (diff changed since review).');
    if (task.builder && record.review.by === task.builder) {
      selfReviewed = record.review.selfReview === true && soloAgent(root) === task.builder;
      if (!selfReviewed) {
        reasons.push(`Review cannot be performed by the Builder ("${task.builder}"). With a one-agent team, review in a fresh session and add --self.`);
      }
    }
    try {
      if (distinct.size >= 3) {
        const shared = ['planner'].filter((role) => canonicalReviewAgent(resolved[role]?.agent) === record.review.by);
        if (shared.length) {
          (task.risky && !task.gateWaiver ? reasons : warnings).push(`Reviewer "${record.review.by}" is also the planner on a ${distinct.size}-agent team; a high-risk task needs an independent reviewer or a Gate waiver.`);
        } else if (canonicalReviewAgent(resolved.orchestrator?.agent) === record.review.by) {
          warnings.push(`Reviewer "${record.review.by}" is also the orchestrator on a ${distinct.size}-agent team; prefer an independent reviewer.`);
        }
      } else if (!selfReviewed) {
        if (canonicalReviewAgent(resolved.planner?.agent) === record.review.by) {
          warnings.push(`Reviewer "${record.review.by}" is also the planner.`);
        } else if (canonicalReviewAgent(resolved.orchestrator?.agent) === record.review.by) {
          warnings.push(`Reviewer "${record.review.by}" is also the orchestrator.`);
        }
      }
    } catch {}
  }

  reasons.push(...changed.map(changeReason));
  const beforeSealing = isBeforeSealingRecord(root, id, record);
  const problem = trustProblem(root, id, record);
  if (problem) reasons.push(problem);
  reasons.push(...riskReasons(root, task, record, id));

  // 6. Learning line in .agent/learnings.md
  if (!hasLearningLine(root, id)) {
    reasons.push(`No learning line for "${id}" in .agent/learnings.md ("none" allowed).`);
  }

  if (reasons.length) {
    return {
      ok: false,
      exitCode: 1,
      status: 'failed',
      id,
      diffHash: currentDiffHash,
      ...(beforeSealing ? { beforeSealing: true } : {}),
      reasons,
      warnings,
    };
  }

  if (readOnly) {
    const alreadyAccepted = record.accepted?.diffHash === currentDiffHash;
    return {
      ok: true,
      exitCode: 0,
      status: alreadyAccepted ? 'accepted' : 'ready',
      selfReview: selfReviewed,
      id,
      diffHash: currentDiffHash,
      acceptedAt: alreadyAccepted ? record.accepted.at : null,
      reasons: [],
      warnings,
    };
  }

  const lock = readLock(root, id);
  if (lock && !lock.closed) writeLock(root, id, { ...lock, closed: { at: new Date().toISOString() } });

  // Idempotent acceptance record
  if (record.accepted?.diffHash !== currentDiffHash) {
    record.accepted = sealed(root, id, 'accepted', { at: new Date().toISOString(), diffHash: currentDiffHash });
    writeGateRecord(root, id, record);
  }
  return { ok: true, exitCode: 0, status: 'accepted', selfReview: selfReviewed, id, diffHash: currentDiffHash, acceptedAt: record.accepted.at, reasons: [], warnings };
}

/** The reviewer's own record, as stored: never a summary written by someone else. */
export function reviewView(root, id) {
  assertValidTaskId(id);
  const record = readGateRecord(root, id);
  if (!record.review) return null;
  const current = computeDiffHash(root, readTaskParsed(root, id)?.ownedPaths ?? []);
  const show = (r) => ({
    by: r.by,
    verdict: r.verdict ?? (r.standards === 'pass' && r.spec === 'pass' ? 'accept' : 'send-back'),
    findings: r.findings ?? '',
    standards: r.standards,
    spec: r.spec,
    identity: r.identity ?? 'declared',
    selfReview: r.selfReview === true,
    stale: r.diffHash !== current,
    at: r.at ?? '',
  });
  return { ...show(record.review), earlier: (record.reviews ?? []).slice(0, -1).map(show) };
}

/** The orchestrator and builder for a task: neither may speak for the second agent. */
function insiders(root, task) {
  let orchestrator = null;
  let builder = task?.builder ?? null;
  const info = cachedProfileInfo(root);
  if (info.ok) {
    orchestrator = canonicalReviewAgent(info.resolved.orchestrator?.agent);
    builder ??= canonicalReviewAgent(info.resolved.builder?.agent);
  }
  return { orchestrator, builder };
}

const refused = (id, reason) => ({ ok: false, exitCode: 1, status: 'refused', id, reasons: [reason] });

/** A second agent's own reading of the request, recorded before any plan exists. */
export function askGate(root, id, options = {}) {
  assertValidTaskId(id);
  captureLock(root, id);
  if (isOrchestrationOff(root)) return { ok: false, skipped: true, exitCode: 2, status: 'not checked', id, reasons: ['Orchestration is off (not checked).'] };
  const by = canonicalReviewAgent(options.by);
  const asked = redactProse(String(options.asked ?? '').trim());
  if (!by || !asked) throw new Error('Ask requires --by <agent> and --asked <text>.');
  const task = readTaskParsed(root, id);
  if (task && (task.ownedPaths.length || task.stages.size)) return refused(id, 'The plan already exists (owned paths or stage lines), so this reading would not be independent.');
  if (by === insiders(root, task).orchestrator) return refused(id, 'The orchestrator cannot record the second reading of its own request.');
  const who = identify(root, by, options, 'Ask');
  if (who.reason) return refused(id, who.reason);
  const record = readGateRecord(root, id);
  if (record.ask) return refused(id, `A second reading by "${record.ask.by}" is already recorded and is not overwritten.`);
  record.ask = sealed(root, id, 'ask', { rid: randomUUID(), by, identity: who.identity, asked, at: new Date().toISOString() });
  writeGateRecord(root, id, record);
  return { ok: true, exitCode: 0, status: 'recorded', id };
}

/** The user's decision that the plan matches what they asked. */
export function settleGate(root, id, { confirmed = false, signer = null } = {}) {
  assertValidTaskId(id);
  if (isOrchestrationOff(root)) return { ok: false, skipped: true, exitCode: 2, status: 'not checked', id, reasons: ['Orchestration is off (not checked).'] };
  if (confirmed !== true || !fromApp(root, id, signer)) return refused(id, APP_ONLY);
  const record = readGateRecord(root, id);
  if (!record.ask) return refused(id, 'There is no second reading to settle.');
  const task = readTaskParsed(root, id);
  if (!task || !(task.ownedPaths.length || task.stages.size)) return refused(id, 'There is no plan to compare the reading with yet.');
  record.ask.settledAt = new Date().toISOString();
  record.ask.planHash = planHash(root, id);
  keepSettlement(record.ask, signer(id, 'settle', settlementOf(record.ask)));
  writeGateRecord(root, id, record);
  return { ok: true, exitCode: 0, status: 'settled', id };
}

function acceptanceHashes(root, task) {
  const { files, reason } = acceptanceFiles(root, task);
  return reason ? null : JSON.stringify(Object.entries(files).sort());
}

/** The task file without its progress lines: what the user compared the reading with. */
function planHash(root, id) {
  const text = cachedTaskText(root, id);
  if (text === null) return null;
  return createHash('sha256').update(text.split(/\r?\n/).filter((l) => !/^\s*Stage:/i.test(l)).join('\n').trim()).digest('hex');
}

/** Who wrote the acceptance checks: someone who neither leads nor builds. */
export function checksGate(root, id, options = {}) {
  assertValidTaskId(id);
  captureLock(root, id);
  if (isOrchestrationOff(root)) return { ok: false, skipped: true, exitCode: 2, status: 'not checked', id, reasons: ['Orchestration is off (not checked).'] };
  const by = canonicalReviewAgent(options.by);
  if (!by) throw new Error('Checks requires --by <agent>.');
  const task = readTaskParsed(root, id);
  if (!task?.acceptancePaths.length) return refused(id, 'The task lists no acceptance_paths.');
  const { orchestrator, builder } = insiders(root, task);
  if (by === orchestrator || by === builder) return refused(id, `The acceptance checks must come from someone other than the orchestrator or the builder, not "${by}".`);
  const who = identify(root, by, options, 'Checks');
  if (who.reason) return refused(id, who.reason);
  const hashes = acceptanceHashes(root, task);
  if (!hashes) return refused(id, 'Every acceptance path must match an existing file.');
  const record = readGateRecord(root, id);
  record.checks = sealed(root, id, 'checks', { rid: randomUUID(), by, identity: who.identity, hashes, at: new Date().toISOString() });
  writeGateRecord(root, id, record);
  return { ok: true, exitCode: 0, status: 'recorded', id };
}

function secondOpinions({ ask, checks }, isSettled) {
  return {
    ask: ask ? { by: ask.by, identity: ask.identity, asked: ask.asked, settled: isSettled } : null,
    checks: checks ? { by: checks.by, identity: checks.identity } : null,
  };
}

/** Risky work on a team: names nobody could confirm, and that the user has not vouched for. */
function unconfirmed(root, id, task, record) {
  if (!task?.risky || soloAgent(root)) return [];
  const vouched = vouchedFor(root, id, record);
  return [['second reading', record.ask], ['acceptance checks', record.checks], ['review', record.review]]
    .filter(([, r]) => r && r.identity !== 'terminal' && !vouched.has(r.rid))
    .map(([what, r]) => ({ what, by: r.by }));
}

/** The user's own word for names Jackalope could not confirm. Only the app offers it. */
export function vouchGate(root, id, { confirmed = false, signer = null } = {}) {
  assertValidTaskId(id);
  if (isOrchestrationOff(root)) return { ok: false, skipped: true, exitCode: 2, status: 'not checked', id, reasons: ['Orchestration is off (not checked).'] };
  if (confirmed !== true || !fromApp(root, id, signer)) return refused(id, APP_ONLY);
  const record = readGateRecord(root, id);
  record.vouched = signer(id, 'vouch', { rids: [record.ask, record.checks, record.review].map((r) => r?.rid).filter(Boolean), at: new Date().toISOString() });
  writeGateRecord(root, id, record);
  return { ok: true, exitCode: 0, status: 'vouched', id };
}

function riskReasons(root, task, record, id) {
  if (!task.risky) return [];
  const reasons = unconfirmed(root, id, task, record).map((u) => `Risky task: the ${u.what} by "${u.by}" is unconfirmed (declared). Vouch for it on the Tasks screen if it is genuine.`);
  if (!record.ask) reasons.push('Risky task: no second reading of the request (`jackalope gate ask`, before the plan).');
  else if (settled(root, id, record) && record.ask.planHash !== planHash(root, id)) reasons.push('Risky task: the plan changed after you settled it; settle again.');
  else if (!settled(root, id, record)) reasons.push('Risky task: you have not settled the second reading (the button on the Tasks screen).');
  if (!task.acceptancePaths.length) reasons.push('Risky task: acceptance_paths are required.');
  else if (!record.checks) reasons.push('Risky task: nobody independent is recorded as author of the checks (`jackalope gate checks`).');
  else if (record.checks.hashes !== acceptanceHashes(root, task)) reasons.push('Risky task: the acceptance checks changed since their author recorded them.');
  return reasons;
}

/** A line of a task file such as "Why: ...", or ''. */
const taskLine = (text, name) => text.match(new RegExp(`^\\s*${name}:[ \\t]*(.+)$`, 'im'))?.[1].trim() ?? '';

/** The task file's "Why:" or "Goal:" line, else its first sentence of prose, kept short. */
function taskWhy(text) {
  const prose = () => text.split(/\r?\n/).map((l) => l.trim()).find((l) => l && !/^(?:[#\-*>|`]|[A-Za-z][A-Za-z_ -]{0,30}:)/.test(l)) ?? '';
  const why = redactProse(taskLine(text, 'Why') || taskLine(text, 'Goal') || prose());
  return why.length > 90 ? `${why.slice(0, 89).trimEnd()}…` : why;
}

/** What happened to a task and when, oldest first, from the records themselves. */
function taskEvents(record) {
  const outcome = (r) => (r.passed ? 'passed' : 'failed');
  return [
    record.ask && [record.ask.at, 'Request read back', record.ask.by],
    record.ask?.settledAt && [record.ask.settledAt, 'Plan settled', 'you'],
    record.frozenAcceptance && [record.frozenAcceptance.at, 'Checks frozen', ''],
    record.checks && [record.checks.at, 'Checks written', record.checks.by],
    record.verify && [record.verify.at, `Tests ${outcome(record.verify)}`, ''],
    ...(record.reviews ?? (record.review ? [record.review] : [])).map((r) => [r.at, `Review: ${r.verdict ?? 'recorded'}`, r.by]),
    ...Object.entries(record.approvals ?? {}).map(([stage, a]) => [a.at, `Approved ${stage}`, 'you']),
    record.accepted && [record.accepted.at, 'Accepted', ''],
  ].filter((e) => e && Date.parse(e[0])).map(([at, what, by]) => ({ at, what, by: by ?? '' }))
    .sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
}

/** Who asked for the work: the task file if it says, else the team's orchestrator. */
function orderedBy(root, text, task) {
  const named = redactProse(taskLine(text, 'Ordered by'));
  if (named) return { name: named, fromTeam: false };
  const { orchestrator } = insiders(root, task);
  return orchestrator ? { name: orchestrator, fromTeam: true } : null;
}

/** The heading of a task or result file without its "Task:" style lead, else ''. */
const heading = (text) => redactProse(text.match(/^#\s+(?:(?:Task|Result|Research)\b[^:\n]*:\s*)?(.+)$/m)?.[1].split(/ \((?:Builder|branch)\b| - branch /)[0].replace(/[*`]/g, '').trim() ?? '');

/** The first line of a result that says something, without list marks. */
const firstFact = (text) => redactProse(text.split(/\r?\n/).map((l) => l.trim().replace(/^(?:[-*>]|\d+\.)\s+/, ''))
  .find((l) => l && !/^(?:#|```|\|)/.test(l)) ?? '').replace(/[*`]/g, '').slice(0, 140);

/** The first few things a result says, as plain sentences. */
const resultSummary = (text) => redactProse(text.split(/\r?\n/).map((l) => l.trim().replace(/^(?:[-*>]|\d+\.)\s+/, ''))
  .filter((l) => l && !/^(?:#|```|\||prompts:)/i.test(l)).slice(0, 3).join(' ')).replace(/[*`]/g, '').slice(0, 320);

/** Title and result of a task, from .agent/tasks and .agent/results. */
export function taskSummary(root, id) {
  const read = (folder, name = `${id}.md`) => {
    const path = join(root, '.agent', folder, name);
    try { return { text: readFileSync(path, 'utf8'), at: statSync(path).mtime.toISOString() }; } catch { return null; }
  };
  const taskText = cachedTaskText(root, id);
  // Audits and reviews write the report their task owns, such as .agent/audit/gaps.md, not a result file.
  const report = taskText?.match(/^owned_paths:\s*\.agent\/((?:audit|review)\/[\w-]+\.md)\s*$/m)?.[1];
  const result = read('results') ?? (report ? read(...report.split('/')) : null);
  const taskAt = cachedTaskMtimeIso(root, id);
  return {
    title: heading(taskText ?? '') || heading(result?.text ?? '') || id,
    result: result ? { at: result.at, line: firstFact(result.text), summary: resultSummary(result.text), text: redactProse(result.text.slice(0, 1500)) } : null,
    taskAt,
    doneBy: (taskLine(taskText ?? '', 'Builder') || (taskText?.match(/^#.*\(Builder:\s*([\w-]+)/m)?.[1] ?? '')).split(/[\s(,]/)[0].toLowerCase(),
    why: taskText !== null ? taskWhy(taskText) : '',
  };
}

/** Task and result files the gate does not check (no Stage lines), so that nothing finished goes missing. */
export function listPlainTasks(root, checked = []) {
  const skip = new Set(checked);
  const ids = new Set(asked ? allTaskFiles(root).keys() : []);
  for (const folder of asked ? ['results'] : ['tasks', 'results']) {
    let names = [];
    try { names = readdirSync(join(root, '.agent', folder)); } catch {}
    for (const name of names) if (name.endsWith('.md')) ids.add(name.slice(0, -3));
  }
  return [...ids].filter((id) => isValidTaskId(id) && !skip.has(id)).map((id) => {
    const summary = taskSummary(root, id);
    return { id, plain: true, ...summary, at: summary.result?.at ?? summary.taskAt ?? cachedTaskMtimeIso(root, id) };
  });
}

export function listGateTasks(root) {
  return withGateCache(() => buildTaskList(root));
}

function buildTaskList(root) {
  const tasks = [];
  for (const { id, text, parsed } of allTaskFiles(root).values()) {
    if (!parsed.stages.size) continue;
    const record = readGateRecord(root, id);
    const gate = checkGate(root, id, { readOnly: true });
    const events = taskEvents(record);
    const at = events.at(-1)?.at ?? cachedTaskMtimeIso(root, id);
    tasks.push({
      id,
      at,
      events,
      why: taskWhy(text),
      orderedBy: orderedBy(root, text, parsed),
      path: parsed.path,
      builder: parsed.builder,
      blockedBy: parsed.blockedBy,
      ownedPaths: parsed.ownedPaths,
      stages: [...parsed.stages.values()],
      approvals: {
        spec: approved(root, id, record, 'spec'),
        tickets: approved(root, id, record, 'tickets'),
      },
      gate,
      beforeSealing: isBeforeSealingRecord(root, id, record),
      moved: movedFrom(root, record),
      ruleChanges: ruleChanges(root, id),
      review: reviewView(root, id),
      risky: parsed.risky,
      unconfirmed: unconfirmed(root, id, parsed, record),
      ...secondOpinions(record, settled(root, id, record)),
    });
  }
  // Newest first.
  return tasks.sort((a, b) => (Date.parse(b.at) || 0) - (Date.parse(a.at) || 0) || a.id.localeCompare(b.id));
}
