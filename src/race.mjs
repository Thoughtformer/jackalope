import { randomUUID } from 'node:crypto';
import { existsSync, readdirSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { createJobWorktree, getGitCapability, git, hasOwnRepository, requireGitAvailable } from './git-workspace.mjs';
import { checkMergeGuards, redactSecrets } from './guards.mjs';
import { loadProjectProfile } from './project-profile.mjs';
import { runVerifyCommand } from './verify.mjs';

const DIFF_LIMIT = 200 * 1024;

function redactDiagnostic(value, limit) {
  return value == null ? null : redactSecrets(value).replace(/[A-Za-z0-9_-]{40,}/g, '[credential removed]').slice(0, limit);
}

function runDiagnostics(result) {
  return {
    ok: result?.ok ?? null,
    exitCode: result?.exitCode ?? null,
    durationMs: result?.durationMs ?? null,
    text: redactDiagnostic(result?.text, 4000),
    error: redactDiagnostic(result?.error, 500),
    needsInput: result?.needsInput ?? null,
    quotaLimited: result?.quotaLimited ?? null,
  };
}

function makeError(statusCode, message) {
  return Object.assign(new Error(message), { statusCode });
}

function removeWorktree(root, worktree) {
  if (!worktree) return;
  const gitAvailable = getGitCapability().available;
  try {
    if (gitAvailable && existsSync(worktree.path)) {
      git(root, ['worktree', 'remove', '--force', worktree.path]);
    }
  } catch {}
  try {
    if (existsSync(worktree.path)) rmSync(worktree.path, { recursive: true, force: true, maxRetries: 4 });
  } catch {}
  try {
    if (gitAvailable && worktree.branch) git(root, ['branch', '-D', worktree.branch]);
  } catch {}
}

function captureWorktreeDiff(worktreePath) {
  git(worktreePath, ['add', '-N', '--all']);
  const statusRes = git(worktreePath, ['status', '--porcelain=v1', '-z']);
  const changedPaths = [];
  const rows = (statusRes.stdout || '').split('\0').filter(Boolean);
  for (let i = 0; i < rows.length; i++) {
    const row = rows[i];
    const status = row.slice(0, 2);
    const filePath = row.slice(3).replaceAll('\\', '/');
    if (/^[RC]|^.[RC]/.test(status)) i += 1;
    if (filePath) changedPaths.push(filePath);
  }
  const statRes = git(worktreePath, ['diff', '--stat', '--no-ext-diff', '--no-textconv', 'HEAD']);
  const diffRes = git(worktreePath, ['diff', '--no-ext-diff', '--no-textconv', 'HEAD']);
  const fullDiff = diffRes.stdout || '';
  return {
    changedPaths,
    stat: (statRes.stdout || '').trim(),
    diff: fullDiff.slice(0, DIFF_LIMIT),
    truncated: fullDiff.length > DIFF_LIMIT,
    hasChanges: Boolean(fullDiff.trim()),
  };
}

export function createRaceManager({ root, stateDirectory, runContender }) {
  const races = new Map();

  function snapshotRace(race) {
    return {
      id: race.id,
      prompt: race.prompt,
      status: race.status,
      winnerId: race.winnerId,
      createdAt: race.createdAt,
      contenders: race.contenders.map((c) => ({
        id: c.id,
        providerId: c.providerId,
        label: c.label,
        status: c.status,
        error: c.error,
        diagnostics: c.diagnostics,
        verify: c.verify,
        stat: c.stat,
        diff: c.diff,
        truncated: c.truncated,
        hasChanges: c.hasChanges,
      })),
    };
  }

  async function start({ prompt, contenders, verifyArgs } = {}) {
    if (typeof prompt !== 'string' || !prompt.trim()) throw makeError(400, 'Enter a task prompt to compare.');
    if (!Array.isArray(contenders) || contenders.length < 2 || contenders.length > 4) {
      throw makeError(400, 'Choose 2 to 4 contenders to compare.');
    }
    if (verifyArgs !== undefined && (!Array.isArray(verifyArgs) || !verifyArgs.length || !verifyArgs.every((a) => typeof a === 'string' && a.length > 0 && a.length <= 200))) {
      throw makeError(400, 'Verify command must be a non-empty array of argument strings.');
    }
    const profile = loadProjectProfile(root);
    const effectiveVerify = verifyArgs ?? profile.verifyCommand ?? undefined;
    if (!hasOwnRepository(root, { requireGit: true })) {
      throw makeError(409, 'Initialize Git version history before running parallel comparisons.');
    }

    const raceId = randomUUID().slice(0, 8);
    const race = {
      id: raceId,
      prompt: prompt.trim(),
      status: 'running',
      winnerId: null,
      createdAt: new Date().toISOString(),
      contenders: [],
    };

    try {
      for (let i = 0; i < contenders.length; i++) {
        const spec = contenders[i];
        const cid = typeof spec.id === 'string' && /^[\w-]{1,40}$/.test(spec.id) ? spec.id : `agent-${i + 1}`;
        const worktree = createJobWorktree(root, stateDirectory, `race-${raceId}-${cid}`);
        race.contenders.push({
          id: cid,
          providerId: spec.providerId || cid,
          label: spec.label || spec.providerId || cid,
          worktree,
          status: 'running',
          error: null,
          diagnostics: null,
          verify: null,
          stat: '',
          diff: '',
          truncated: false,
          hasChanges: false,
        });
      }
    } catch (error) {
      for (const c of race.contenders) removeWorktree(root, c.worktree);
      throw error;
    }

    races.set(raceId, race);

    await Promise.all(race.contenders.map(async (contender) => {
      try {
        const result = await runContender({
          raceId,
          contender: { id: contender.id, providerId: contender.providerId, label: contender.label },
          worktree: contender.worktree.path,
          prompt: race.prompt,
        });
        contender.diagnostics = runDiagnostics(result);
        if (result && result.ok === false) {
          contender.status = 'failed';
          contender.error = contender.diagnostics.error || 'Contender run failed.';
        } else {
          contender.status = 'completed';
        }
        const captured = captureWorktreeDiff(contender.worktree.path);
        Object.assign(contender, captured);
        if (effectiveVerify) {
          contender.verify = await runVerifyCommand(contender.worktree.path, effectiveVerify);
        }
      } catch (error) {
        contender.status = 'failed';
        const message = error instanceof Error ? error.message : String(error);
        contender.diagnostics ??= runDiagnostics({ ok: false, error: message });
        contender.error = redactDiagnostic(message, 500);
      }
    }));

    race.status = 'ready';
    return snapshotRace(race);
  }

  function keep({ raceId, contenderId } = {}) {
    requireGitAvailable();
    const race = races.get(raceId);
    if (!race) throw makeError(404, 'Unknown comparison race.');
    if (race.status === 'applied') throw makeError(409, 'A winner was already applied for this comparison.');
    const winner = race.contenders.find((c) => c.id === contenderId);
    if (!winner) throw makeError(404, 'Unknown contender.');
    if (!winner.worktree || !existsSync(winner.worktree.path)) {
      throw makeError(409, 'Winner worktree is no longer available.');
    }

    const fresh = captureWorktreeDiff(winner.worktree.path);
    const patchRes = git(winner.worktree.path, ['diff', '--binary', '--no-ext-diff', '--no-textconv', 'HEAD'], { maxBuffer: 10 * 1024 * 1024 });
    if (patchRes.error?.code === 'ENOBUFS') throw makeError(409, 'Merge guard blocked: winning diff exceeds scan buffer limit.');
    if (patchRes.status !== 0) throw makeError(409, 'Could not generate patch from winning worktree.');
    const guard = checkMergeGuards({
      changedPaths: fresh.changedPaths,
      diffText: patchRes.stdout,
      profile: loadProjectProfile(root),
      verifyResult: winner.verify,
    });
    if (!guard.ok) {
      throw makeError(409, `Merge guard blocked: ${guard.violations.join('; ')}`);
    }

    const patch = patchRes.stdout;
    if (patch.trim()) {
      const commitRes = git(winner.worktree.path, [
        '-c', 'user.name=J.A.C.K.A.L.O.P.E.',
        '-c', 'user.email=jackalope@localhost',
        'add', '--all',
      ]);
      if (commitRes.status !== 0) throw makeError(409, 'Could not stage winning worktree changes.');
      const committed = git(winner.worktree.path, [
        '-c', 'user.name=J.A.C.K.A.L.O.P.E.',
        '-c', 'user.email=jackalope@localhost',
        'commit', '--no-verify', '-m', `Compare winner (${winner.label})`,
      ]);
      if (committed.status !== 0) throw makeError(409, 'Could not commit winning worktree snapshot.');
      const cherry = git(root, ['cherry-pick', '--no-commit', winner.worktree.branch]);
      if (cherry.status !== 0) {
        git(root, ['cherry-pick', '--abort']);
        throw makeError(409, `Could not apply winner cleanly: ${(cherry.stderr || '').trim()}`);
      }
    }

    for (const c of race.contenders) removeWorktree(root, c.worktree);
    race.status = 'applied';
    race.winnerId = winner.id;
    return snapshotRace(race);
  }

  function discard({ raceId } = {}) {
    const race = races.get(raceId);
    if (!race) throw makeError(404, 'Unknown comparison race.');
    for (const c of race.contenders) removeWorktree(root, c.worktree);
    races.delete(raceId);
    return { discarded: true, raceId };
  }

  function list() {
    return [...races.values()].map(snapshotRace);
  }

  function pruneOrphans() {
    const activePaths = new Set();
    const activeBranches = new Set();
    for (const race of races.values()) {
      for (const c of race.contenders) {
        if (c.worktree?.path) activePaths.add(resolve(c.worktree.path));
        if (c.worktree?.branch) activeBranches.add(c.worktree.branch);
      }
    }
    let removedDirs = 0;
    let removedBranches = 0;
    const worktreesDir = join(stateDirectory, 'worktrees');
    if (existsSync(worktreesDir)) {
      for (const entry of readdirSync(worktreesDir, { withFileTypes: true })) {
        if (!entry.isDirectory() || !entry.name.startsWith('race-')) continue;
        const fullPath = resolve(worktreesDir, entry.name);
        if (activePaths.has(fullPath)) continue;
        removeWorktree(root, { path: fullPath, branch: '' });
        removedDirs += 1;
      }
    }
    if (getGitCapability().available && hasOwnRepository(root)) {
      try {
        git(root, ['worktree', 'prune']);
      } catch {}
      try {
        const listRes = git(root, ['branch', '--list', 'jackalope/race-*']);
        const branches = (listRes.stdout || '')
          .split(/\r?\n/)
          .map((line) => line.replace(/^[*+\s]+/, '').trim())
          .filter(Boolean);
        for (const branch of branches) {
          if (activeBranches.has(branch)) continue;
          const del = git(root, ['branch', '-D', branch]);
          if (del.status === 0) removedBranches += 1;
        }
      } catch {}
    }
    return { removedDirs, removedBranches };
  }

  function close() {
    for (const race of races.values()) {
      for (const c of race.contenders) removeWorktree(root, c.worktree);
    }
    races.clear();
  }

  return { start, keep, discard, list, pruneOrphans, close };
}
