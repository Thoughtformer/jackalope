import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { createInterface } from 'node:readline/promises';
import { git, hasOwnRepository } from './git-workspace.mjs';
import { loadProjectProfile, normalizeAgentId } from './project-profile.mjs';
import { globToRegExp, listProjectFiles, resolveTeam } from './project-team.mjs';
import { runProjectVerify } from './verify.mjs';

const TASK_ID_RE = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/;
const STAGE_NAME_RE = /^[a-z0-9-]{1,32}$/;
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

export function readGateRecord(root, id) {
  const file = gateRecordPath(root, id);
  if (!existsSync(file)) return { id, approvals: {} };
  const parsed = JSON.parse(readFileSync(file, 'utf8'));
  return { id, approvals: {}, ...parsed };
}

function writeGateRecord(root, id, record) {
  const file = gateRecordPath(root, id);
  mkdirSync(dirname(file), { recursive: true });
  const temp = `${file}.${process.pid}.tmp`;
  writeFileSync(temp, `${JSON.stringify(record, null, 2)}\n`, 'utf8');
  renameSync(temp, file);
  return file;
}

function isOrchestrationOff(root) {
  try {
    return loadProjectProfile(root).team?.enabled === false;
  } catch {
    return false;
  }
}

/** The one agent holding every role and backup, or null when the team has two or more. */
function soloAgent(root) {
  try {
    const profile = loadProjectProfile(root);
    if (!profile.team) return null;
    const ids = new Set(Object.values(resolveTeam({ profile })).flatMap((r) => [r.agent, r.backup]).filter(Boolean));
    return ids.size === 1 ? [...ids][0] : null;
  } catch {
    return null;
  }
}

function splitList(raw) {
  const clean = String(raw ?? '').trim();
  if (!clean || /^(?:none|\(none\)|-)$/i.test(clean)) return [];
  return clean.split(/[\s,]+/).map((s) => s.trim()).filter(Boolean);
}

export function parseTaskFile(text) {
  const result = {
    path: 'full',
    builder: null,
    blockedBy: [],
    ownedPaths: [],
    stages: new Map(),
  };
  for (const rawLine of String(text ?? '').split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    const pathMatch = line.match(/^Path:\s*(.+)$/i);
    if (pathMatch) { result.path = pathMatch[1].trim().toLowerCase(); continue; }
    const builderMatch = line.match(/^Builder:\s*(.+)$/i);
    if (builderMatch) { result.builder = normalizeAgentId(builderMatch[1]); continue; }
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

function matchesOwned(relPath, regexes) {
  const norm = relPath.replace(/\\/g, '/');
  if (norm.startsWith('.jackalope/') || norm === '.jackalope' || norm.startsWith('.agent/') || norm === '.agent' || norm.startsWith('.git/')) return false;
  if (!regexes.length) return true;
  return regexes.some((re) => re.test(norm));
}

export function computeDiffHash(root, ownedPaths = []) {
  const hash = createHash('sha256');
  const regexes = (ownedPaths ?? []).map(globToRegExp);

  if (hasOwnRepository(root)) {
    const head = git(root, ['rev-parse', '--verify', 'HEAD']);
    const headSha = head.status === 0 ? (head.stdout ?? '').trim() : 'NO_HEAD';
    const diff = head.status === 0
      ? git(root, ['diff', 'HEAD', '--', '.', ':!.agent', ':!.jackalope']).stdout
      : `${git(root, ['diff', '--cached', '--', '.', ':!.agent', ':!.jackalope']).stdout}\n${git(root, ['diff', '--', '.', ':!.agent', ':!.jackalope']).stdout}`;
    hash.update(`HEAD:${headSha}\nTRACKED\n`);
    hash.update(diff ?? '');

    const untracked = (git(root, ['ls-files', '--others', '--exclude-standard']).stdout ?? '')
      .split(/\r?\n/)
      .map((f) => f.trim())
      .filter((f) => f && matchesOwned(f, regexes))
      .sort();
    hash.update('\nUNTRACKED\n');
    for (const rel of untracked) {
      hash.update(`FILE:${rel}\n`);
      try { hash.update(readFileSync(join(root, rel))); } catch {}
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
  const file = join(root, '.agent', 'learnings.md');
  if (!existsSync(file)) return false;
  const escaped = id.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const re = new RegExp(`^\\s*(?:[-*]\\s*)?\\[?${escaped}\\]?\\s*[:|-]\\s*\\S`, 'i');
  return readFileSync(file, 'utf8').split(/\r?\n/).some((line) => re.test(line));
}

function readTaskOwnedPaths(root, id) {
  const file = join(root, '.agent', 'tasks', `${id}.md`);
  if (!existsSync(file)) return [];
  return parseTaskFile(readFileSync(file, 'utf8')).ownedPaths;
}

export async function verifyGate(root, id, { runVerify = runProjectVerify } = {}) {
  assertValidTaskId(id);
  if (isOrchestrationOff(root)) {
    return { ok: false, skipped: true, exitCode: 2, status: 'not checked', id, reasons: ['Orchestration is off (not checked).'] };
  }
  const res = await runVerify(root);
  if (!res.ran) {
    return { ok: false, exitCode: 1, status: 'failed', id, reasons: ['No verify_command configured in jackalope.toml.'] };
  }
  const diffHash = computeDiffHash(root, readTaskOwnedPaths(root, id));
  const record = readGateRecord(root, id);
  record.verify = {
    passed: Boolean(res.passed),
    exitCode: res.exitCode ?? (res.passed ? 0 : 1),
    command: res.command,
    diffHash,
    at: new Date().toISOString(),
  };
  writeGateRecord(root, id, record);
  return {
    ok: Boolean(res.passed),
    exitCode: res.passed ? 0 : (res.exitCode || 1),
    status: res.passed ? 'passed' : 'failed',
    id,
    diffHash,
    command: res.command,
    output: res.output ?? '',
  };
}

export async function approveGate(root, id, stage, {
  isTTY = Boolean(process.stdin.isTTY && process.stdout.isTTY),
  prompt = null,
} = {}) {
  assertValidTaskId(id);
  const stageName = String(stage ?? '').trim().toLowerCase();
  if (!STAGE_NAME_RE.test(stageName)) throw new Error(`Invalid stage "${stage ?? ''}".`);
  if (isOrchestrationOff(root)) {
    return { ok: false, skipped: true, exitCode: 2, status: 'not checked', id, stage: stageName, reasons: ['Orchestration is off (not checked).'] };
  }
  if (!isTTY) {
    return { ok: false, exitCode: 1, status: 'refused', id, stage: stageName, reasons: ['Approval requires an interactive terminal with typed confirmation.'] };
  }
  const question = `Type "approve" to confirm ${stageName} for ${id}: `;
  let answer = '';
  if (prompt) {
    answer = String(await prompt(question) ?? '');
  } else {
    const rl = createInterface({ input: process.stdin, output: process.stdout });
    try { answer = await rl.question(question); }
    finally { rl.close(); }
  }
  if (answer.trim().toLowerCase() !== 'approve') {
    return { ok: false, exitCode: 1, status: 'refused', id, stage: stageName, reasons: ['Confirmation did not match "approve".'] };
  }
  const record = readGateRecord(root, id);
  record.approvals = { ...(record.approvals ?? {}), [stageName]: { at: new Date().toISOString() } };
  writeGateRecord(root, id, record);
  return { ok: true, exitCode: 0, status: 'approved', id, stage: stageName };
}

export function approveGateConfirmed(root, id, stage, { confirmed = false } = {}) {
  assertValidTaskId(id);
  const stageName = String(stage ?? '').trim().toLowerCase();
  if (!['spec', 'tickets'].includes(stageName)) throw new Error(`Invalid approval stage "${stage ?? ''}" (expected spec or tickets).`);
  if (isOrchestrationOff(root)) {
    return { ok: false, skipped: true, exitCode: 2, status: 'not checked', id, stage: stageName, reasons: ['Orchestration is off (not checked).'] };
  }
  if (confirmed !== true) {
    return { ok: false, exitCode: 1, status: 'refused', id, stage: stageName, reasons: ['Explicit user confirmation is required.'] };
  }
  const record = readGateRecord(root, id);
  record.approvals = { ...(record.approvals ?? {}), [stageName]: { at: new Date().toISOString() } };
  writeGateRecord(root, id, record);
  return { ok: true, exitCode: 0, status: 'approved', id, stage: stageName };
}

export function reviewGate(root, id, { by, standards, spec, selfReview = false } = {}) {
  assertValidTaskId(id);
  if (isOrchestrationOff(root)) {
    return { ok: false, skipped: true, exitCode: 2, status: 'not checked', id, reasons: ['Orchestration is off (not checked).'] };
  }
  const reviewer = normalizeAgentId(by);
  if (!reviewer) throw new Error('Review requires --by <agent>.');
  const std = String(standards ?? '').trim().toLowerCase();
  const sp = String(spec ?? '').trim().toLowerCase();
  if (!['pass', 'fail'].includes(std)) throw new Error('Review requires --standards pass|fail.');
  if (!['pass', 'fail'].includes(sp)) throw new Error('Review requires --spec pass|fail.');

  if (selfReview && soloAgent(root) !== reviewer) {
    throw new Error('--self is only for a team where one agent holds every role. Ask a different agent to review.');
  }

  const diffHash = computeDiffHash(root, readTaskOwnedPaths(root, id));
  const record = readGateRecord(root, id);
  record.review = { by: reviewer, standards: std, spec: sp, ...(selfReview ? { selfReview: true } : {}), diffHash, at: new Date().toISOString() };
  writeGateRecord(root, id, record);
  return { ok: true, exitCode: 0, status: 'recorded', id, review: record.review };
}

export function checkGate(root, id, { readOnly = false } = {}) {
  assertValidTaskId(id);
  if (isOrchestrationOff(root)) {
    return { ok: false, skipped: true, exitCode: 2, status: 'not checked', id, reasons: ['Orchestration is off (not checked).'] };
  }
  const reasons = [];
  const taskFile = join(root, '.agent', 'tasks', `${id}.md`);
  if (!existsSync(taskFile)) {
    return { ok: false, exitCode: 1, status: 'failed', id, reasons: [`Task file not found: .agent/tasks/${id}.md`] };
  }
  const task = parseTaskFile(readFileSync(taskFile, 'utf8'));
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
    if (!blockerRec.accepted?.at) reasons.push(`Blocker "${blockerId}" is not accepted.`);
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

  // 3. Full-path approvals for spec and tickets
  if (task.path === 'full') {
    if (!record.approvals?.spec?.at) reasons.push('Missing user approval for stage "spec".');
    if (!record.approvals?.tickets?.at) reasons.push('Missing user approval for stage "tickets".');
  }

  // 4. Verify record: present, passed, matches current diff
  if (!record.verify) {
    reasons.push('Missing verify record (run `jackalope gate verify <id>`).');
  } else {
    if (!record.verify.passed) reasons.push(`Verify failed (exit ${record.verify.exitCode}).`);
    if (record.verify.diffHash !== currentDiffHash) reasons.push('Verify record is stale (diff changed since verify).');
  }

  // 5. Review record: present, standards+spec pass, matches current diff, reviewer != Builder
  let selfReviewed = false;
  if (!record.review) {
    reasons.push('Missing review record (run `jackalope gate review <id> --by <agent> --standards pass|fail --spec pass|fail`).');
  } else {
    if (record.review.standards !== 'pass') reasons.push('Review standards check did not pass.');
    if (record.review.spec !== 'pass') reasons.push('Review spec check did not pass.');
    if (record.review.diffHash !== currentDiffHash) reasons.push('Review record is stale (diff changed since review).');
    if (task.builder && record.review.by === task.builder) {
      selfReviewed = record.review.selfReview === true && soloAgent(root) === task.builder;
      if (!selfReviewed) {
        reasons.push(`Review cannot be performed by the Builder ("${task.builder}"). With a one-agent team, review in a fresh session and add --self.`);
      }
    }
  }

  // 6. Learning line in .agent/learnings.md
  if (!hasLearningLine(root, id)) {
    reasons.push(`No learning line for "${id}" in .agent/learnings.md ("none" allowed).`);
  }

  if (reasons.length) {
    return { ok: false, exitCode: 1, status: 'failed', id, diffHash: currentDiffHash, reasons };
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
    };
  }

  // Idempotent acceptance record
  if (record.accepted?.diffHash !== currentDiffHash) {
    record.accepted = { at: new Date().toISOString(), diffHash: currentDiffHash };
    writeGateRecord(root, id, record);
  }
  return { ok: true, exitCode: 0, status: 'accepted', selfReview: selfReviewed, id, diffHash: currentDiffHash, acceptedAt: record.accepted.at, reasons: [] };
}

export function listGateTasks(root) {
  const dir = join(root, '.agent', 'tasks');
  if (!existsSync(dir)) return [];
  let entries = [];
  try { entries = readdirSync(dir, { withFileTypes: true }); } catch { return []; }
  const tasks = [];
  for (const entry of entries) {
    if (!entry.isFile() || !entry.name.endsWith('.md')) continue;
    const id = entry.name.slice(0, -3);
    if (!isValidTaskId(id)) continue;
    let text = '';
    try { text = readFileSync(join(dir, entry.name), 'utf8'); } catch { continue; }
    const parsed = parseTaskFile(text);
    if (!parsed.stages.size) continue;
    const record = readGateRecord(root, id);
    const gate = checkGate(root, id, { readOnly: true });
    tasks.push({
      id,
      path: parsed.path,
      builder: parsed.builder,
      blockedBy: parsed.blockedBy,
      ownedPaths: parsed.ownedPaths,
      stages: [...parsed.stages.values()],
      approvals: {
        spec: Boolean(record.approvals?.spec?.at),
        tickets: Boolean(record.approvals?.tickets?.at),
      },
      gate,
    });
  }
  return tasks.sort((a, b) => a.id.localeCompare(b.id));
}
