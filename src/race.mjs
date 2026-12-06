import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, rmSync } from 'node:fs';
import { createJobWorktree, git, hasOwnRepository } from './git-workspace.mjs';

const DIFF_LIMIT = 200 * 1024;
const VERIFY_OUTPUT_LIMIT = 16 * 1024;

function makeError(statusCode, message) {
  return Object.assign(new Error(message), { statusCode });
}

function runCommandIn(cwd, argv, timeoutMs = 60_000) {
  return new Promise((resolve) => {
    const [bin, ...args] = argv;
    const env = { ...process.env };
    delete env.JACKALOPE_API_TOKEN;
    const child = spawn(bin, args, { cwd, env, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    let output = '';
    const collect = (chunk) => {
      if (output.length < VERIFY_OUTPUT_LIMIT) {
        output += chunk.toString('utf8').slice(0, VERIFY_OUTPUT_LIMIT - output.length);
      }
    };
    child.stdout.on('data', collect);
    child.stderr.on('data', collect);
    const timer = setTimeout(() => { try { child.kill(); } catch {} }, timeoutMs);
    child.on('error', (error) => {
      clearTimeout(timer);
      resolve({ exitCode: 1, passed: false, output: error.message });
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      const exitCode = typeof code === 'number' ? code : 1;
      resolve({ exitCode, passed: exitCode === 0, output: output.trim() });
    });
  });
}

function removeWorktree(root, worktree) {
  if (!worktree) return;
  try {
    if (existsSync(worktree.path)) {
      git(root, ['worktree', 'remove', '--force', worktree.path]);
    }
  } catch {}
  try {
    if (existsSync(worktree.path)) rmSync(worktree.path, { recursive: true, force: true, maxRetries: 4 });
  } catch {}
  try {
    if (worktree.branch) git(root, ['branch', '-D', worktree.branch]);
  } catch {}
}

function captureWorktreeDiff(worktreePath) {
  git(worktreePath, ['add', '-N', '--all']);
  const statRes = git(worktreePath, ['diff', '--stat', '--no-ext-diff', '--no-textconv', 'HEAD']);
  const diffRes = git(worktreePath, ['diff', '--no-ext-diff', '--no-textconv', 'HEAD']);
  const fullDiff = diffRes.stdout || '';
  return {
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
        if (result && result.ok === false) {
          contender.status = 'failed';
          contender.error = result.error || 'Contender run failed.';
        } else {
          contender.status = 'completed';
        }
        const captured = captureWorktreeDiff(contender.worktree.path);
        Object.assign(contender, captured);
        if (verifyArgs) {
          contender.verify = await runCommandIn(contender.worktree.path, verifyArgs);
        }
      } catch (error) {
        contender.status = 'failed';
        contender.error = error instanceof Error ? error.message : String(error);
      }
    }));

    race.status = 'ready';
    return snapshotRace(race);
  }

  function keep({ raceId, contenderId } = {}) {
    const race = races.get(raceId);
    if (!race) throw makeError(404, 'Unknown comparison race.');
    if (race.status === 'applied') throw makeError(409, 'A winner was already applied for this comparison.');
    const winner = race.contenders.find((c) => c.id === contenderId);
    if (!winner) throw makeError(404, 'Unknown contender.');
    if (!winner.worktree || !existsSync(winner.worktree.path)) {
      throw makeError(409, 'Winner worktree is no longer available.');
    }

    git(winner.worktree.path, ['add', '-N', '--all']);
    const patchRes = git(winner.worktree.path, ['diff', '--binary', '--no-ext-diff', '--no-textconv', 'HEAD']);
    if (patchRes.status !== 0) throw makeError(409, 'Could not generate patch from winning worktree.');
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

  function close() {
    for (const race of races.values()) {
      for (const c of race.contenders) removeWorktree(root, c.worktree);
    }
    races.clear();
  }

  return { start, keep, discard, list, close };
}
