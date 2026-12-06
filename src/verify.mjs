import { spawn } from 'node:child_process';
import { loadProjectProfile } from './project-profile.mjs';

const DEFAULT_OUTPUT_LIMIT = 16 * 1024;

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
    const child = spawn(bin, args, { cwd, env, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    let output = '';
    const collect = (chunk) => {
      if (output.length < outputLimit) {
        output += chunk.toString('utf8').slice(0, outputLimit - output.length);
      }
    };
    child.stdout.on('data', collect);
    child.stderr.on('data', collect);
    const timer = setTimeout(() => { try { child.kill(); } catch {} }, timeoutMs);
    child.on('error', (error) => {
      clearTimeout(timer);
      resolve({
        ran: true,
        passed: false,
        exitCode: 1,
        command: argv.join(' '),
        output: error.message,
        durationMs: Date.now() - started,
      });
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      const exitCode = typeof code === 'number' ? code : 1;
      resolve({
        ran: true,
        passed: exitCode === 0,
        exitCode,
        command: argv.join(' '),
        output: output.trim(),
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
