import { closeSync, openSync, readFileSync, rmSync, writeSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { pidAlive } from './pid-alive.mjs';

function readOwner(file) {
  try {
    const owner = JSON.parse(readFileSync(file, 'utf8'));
    return Number.isInteger(owner?.pid) ? owner : null;
  } catch {
    return null;
  }
}

function pidReused(owner) {
  const lockStarted = Date.parse(owner.startedAt);
  if (!Number.isFinite(lockStarted)) return false;
  try {
    let processStarted;
    let tolerance = 0;
    if (owner.pid === process.pid) {
      processStarted = Date.now() - process.uptime() * 1000;
      tolerance = 1000;
    } else if (process.platform === 'win32') {
      const output = execFileSync('powershell.exe', [
        '-NoProfile', '-NonInteractive', '-Command',
        `(Get-Process -Id ${owner.pid} -ErrorAction Stop).StartTime.ToUniversalTime().ToString('o')`,
      ], { encoding: 'utf8', timeout: 20_000, windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] }); // Windows PowerShell can take over 5 s to start on a busy PC.
      processStarted = Date.parse(output.trim());
    } else {
      const output = execFileSync('ps', ['-o', 'etimes=', '-p', String(owner.pid)], { encoding: 'utf8', timeout: 5000, windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] });
      const seconds = Number(output.trim());
      if (!Number.isFinite(seconds)) return false;
      processStarted = Date.now() - seconds * 1000;
      tolerance = 1000;
    }
    return Number.isFinite(processStarted) && processStarted > lockStarted + tolerance;
  } catch {
    return false;
  }
}

/**
 * Claims primary ownership of a state directory. Several instances may share
 * one state directory, but only the primary may run startup recovery
 * (marking running jobs interrupted, pruning race worktrees); a secondary
 * instance doing so would destroy work the primary is still running.
 * A lock whose owner process is gone is taken over.
 */
export function acquireInstanceLock(stateDirectory) {
  const file = join(stateDirectory, 'instance.lock');
  let primary = false;
  for (let attempt = 0; attempt < 3 && !primary; attempt += 1) {
    try {
      const fd = openSync(file, 'wx');
      try { writeSync(fd, JSON.stringify({ pid: process.pid, startedAt: new Date().toISOString() })); } finally { closeSync(fd); }
      primary = true;
    } catch (error) {
      if (error?.code !== 'EEXIST') break;
      const owner = readOwner(file);
      if (owner && pidAlive(owner.pid) && !pidReused(owner)) break;
      rmSync(file, { force: true });
    }
  }
  let released = false;
  const release = () => {
    if (released || !primary) return;
    released = true;
    if (readOwner(file)?.pid === process.pid) rmSync(file, { force: true });
  };
  if (primary) process.once('exit', release);
  return { primary, release };
}
