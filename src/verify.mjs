import { spawn, spawnSync } from 'node:child_process';
import { loadProjectProfile } from './project-profile.mjs';

const DEFAULT_OUTPUT_LIMIT = 16 * 1024;

function killProcessTree(child) {
  if (!child?.pid) return;
  if (process.platform === 'win32') {
    try {
      spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true, timeout: 3000 });
    } catch {}
    try { child.kill('SIGKILL'); } catch {}
    return;
  }
  try {
    process.kill(-child.pid, 'SIGKILL');
  } catch {
    try { child.kill('SIGKILL'); } catch {}
  }
}

export function runVerifyCommand(cwd, argv, { timeoutMs = 60_000, outputLimit = DEFAULT_OUTPUT_LIMIT } = {}) {
  if (!Array.isArray(argv) || !argv.length || !argv.every((a) => typeof a === 'string' && a.length > 0)) {
    throw new Error('Verify command must be a non-empty array of argument strings.');
  }
  return new Promise((resolve) => {
    const started = Date.now();
    const [bin, ...args] = argv;
    const env = { ...process.env };
    delete env.JACKALOPE_API_TOKEN;
    delete env.NODE_TEST_CONTEXT;
    const child = spawn(bin, args, {
      cwd,
      env,
      windowsHide: true,
      detached: process.platform !== 'win32',
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let output = '';
    let settled = false;
    let timedOut = false;
    let forceTimer = null;
    const finish = (result) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      clearTimeout(forceTimer);
      resolve(result);
    };
    const collect = (chunk) => {
      if (output.length < outputLimit) {
        output += chunk.toString('utf8').slice(0, outputLimit - output.length);
      }
    };
    child.stdout.on('data', collect);
    child.stderr.on('data', collect);
    const timer = setTimeout(() => {
      timedOut = true;
      killProcessTree(child);
      forceTimer = setTimeout(() => {
        try { child.stdout?.destroy(); } catch {}
        try { child.stderr?.destroy(); } catch {}
        finish({
          ran: true,
          passed: false,
          timedOut: true,
          exitCode: 124,
          command: argv.join(' '),
          output: (output.trim() ? `${output.trim()}\n` : '') + `Timed out after ${timeoutMs}ms`,
          durationMs: Date.now() - started,
        });
      }, 500);
    }, timeoutMs);
    child.on('error', (error) => {
      finish({
        ran: true,
        passed: false,
        timedOut: false,
        exitCode: 1,
        command: argv.join(' '),
        output: error.message,
        durationMs: Date.now() - started,
      });
    });
    child.on('close', (code) => {
      const exitCode = timedOut ? 124 : (typeof code === 'number' ? code : 1);
      const text = output.trim();
      finish({
        ran: true,
        passed: !timedOut && exitCode === 0,
        timedOut,
        exitCode,
        command: argv.join(' '),
        output: timedOut ? (text ? `${text}\n` : '') + `Timed out after ${timeoutMs}ms` : text,
        durationMs: Date.now() - started,
      });
    });
  });
}

export async function runProjectVerify(cwd, { profile = loadProjectProfile(cwd), timeoutMs = 60_000 } = {}) {
  if (!profile?.verifyCommand?.length) {
    return { ran: false, passed: false, exitCode: null, command: null, output: '', durationMs: 0 };
  }
  return runVerifyCommand(cwd, profile.verifyCommand, { timeoutMs });
}
