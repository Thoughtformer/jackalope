import { spawn, spawnSync } from 'node:child_process';
import { loadProjectProfile } from './project-profile.mjs';

const DEFAULT_OUTPUT_LIMIT = 16 * 1024;

export function sliceTailBytes(text, maxBytes = DEFAULT_OUTPUT_LIMIT) {
  const str = String(text ?? '');
  if (Buffer.byteLength(str, 'utf8') <= maxBytes) return str;
  const buf = Buffer.from(str, 'utf8');
  let start = buf.length - maxBytes;
  while (start < buf.length && (buf[start] & 0xc0) === 0x80) start += 1;
  return buf.subarray(start).toString('utf8');
}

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
    const collectCap = Math.max(1024, outputLimit * 2);
    const collect = (chunk) => {
      output += chunk.toString('utf8');
      if (Buffer.byteLength(output, 'utf8') > collectCap) {
        output = sliceTailBytes(output, collectCap);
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
        const text = output.trim();
        finish({
          ran: true,
          passed: false,
          timedOut: true,
          exitCode: 124,
          command: argv.join(' '),
          output: sliceTailBytes((text ? `${text}\n` : '') + `Timed out after ${timeoutMs}ms`, outputLimit),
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
        output: sliceTailBytes(error.message, outputLimit),
        durationMs: Date.now() - started,
      });
    });
    child.on('close', (code) => {
      const exitCode = timedOut ? 124 : (typeof code === 'number' ? code : 1);
      const text = output.trim();
      const combined = timedOut ? (text ? `${text}\n` : '') + `Timed out after ${timeoutMs}ms` : text;
      finish({
        ran: true,
        passed: !timedOut && exitCode === 0,
        timedOut,
        exitCode,
        command: argv.join(' '),
        output: sliceTailBytes(combined, outputLimit),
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
