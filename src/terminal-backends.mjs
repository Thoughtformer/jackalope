import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { existsSync } from 'node:fs';
import { isAbsolute, join, resolve } from 'node:path';
import { StringDecoder } from 'node:string_decoder';
import { fileURLToPath } from 'node:url';
import { CoreStream, kind } from './core-stream.mjs';
import { pidAlive } from './pid-alive.mjs';
import { execute, windows, TERMINAL_NAME, outputLimit, fault } from './workbench-common.mjs';

const appDirectory = fileURLToPath(new URL('../', import.meta.url));
const bundledPowerShellDir = join(appDirectory, 'runtime', 'pwsh');

// Other server actions also start pwsh by name. Append the portable runtime so an
// installed PowerShell remains first and the server's children inherit the fallback.
if (windows && existsSync(join(bundledPowerShellDir, 'pwsh.exe'))) {
  const key = Object.keys(process.env).find((name) => name.toLowerCase() === 'path') ?? 'PATH';
  const entries = String(process.env[key] ?? '').split(';').filter(Boolean);
  if (!entries.some((entry) => entry.replace(/^"|"$/g, '').toLowerCase() === bundledPowerShellDir.toLowerCase())) {
    process.env[key] = [...entries, bundledPowerShellDir].join(';');
  }
}

// Herdr's daemon may have a different PATH, so pass it a resolved executable.
export function powerShellExecutable({ env = process.env, appRoot = appDirectory } = {}) {
  const key = Object.keys(env).find((name) => name.toLowerCase() === 'path') ?? 'PATH';
  for (const entry of String(env[key] ?? '').split(';')) {
    const directory = entry.trim().replace(/^"|"$/g, '');
    if (!directory || !isAbsolute(directory)) continue;
    const candidate = join(directory, 'pwsh.exe');
    if (existsSync(candidate)) return candidate;
  }
  const bundled = join(appRoot, 'runtime', 'pwsh', 'pwsh.exe');
  return existsSync(bundled) ? bundled : 'pwsh.exe';
}

export const TERMINAL_ESCAPE_SEQ = /(?:\x1b\]|\x9d)[^\x07\x1b\x9c]*(?:\x07|\x1b\\|\x9c|(?=\x1b)|$)|(?:\x1b[PX^_]|[\x90\x98\x9e\x9f])[\s\S]*?(?:\x1b\\|\x9c|$)|(?:\x1b\[|\x9b)[0-?]*[ -/]*[@-~]|\x1b[\s\S]?|[\x00-\x08\x0b\x0c\x0e-\x1a\x1c-\x1f\x7f-\x9f]/g;

export function stripTerminalEscapes(text) {
  if (typeof text !== 'string') return '';
  return text.replace(TERMINAL_ESCAPE_SEQ, '');
}

export function shellIdentity(pid) {
  if (!windows || !Number.isSafeInteger(pid) || pid <= 0) return Promise.resolve(null);
  return execute(powerShellExecutable(), ['-NoProfile', '-NonInteractive', '-WindowStyle', 'Hidden', '-Command',
    "(Get-Process -Id " + pid + " -ErrorAction Stop).StartTime.ToUniversalTime().Ticks.ToString()"],
    { timeout: 1500, windowsHide: true })
    .then(({ stdout }) => /^\d+$/.test(stdout.trim()) ? { pid, ticks: stdout.trim() } : null)
    .catch(() => null);
}

export async function killOwnedPid(identity) {
  if (!identity) return;
  const { pid, ticks } = identity;
  await execute(powerShellExecutable(), ['-NoProfile', '-NonInteractive', '-WindowStyle', 'Hidden', '-Command',
    "$shellProcess = Get-Process -Id " + pid + " -ErrorAction SilentlyContinue; " +
    "if ($shellProcess -and $shellProcess.StartTime.ToUniversalTime().Ticks -eq " + ticks + ") { Stop-Process -Id " + pid + " -Force -ErrorAction SilentlyContinue }"],
    { timeout: 1500, windowsHide: true });
}

export function sessionLog(trackResume = false) {
  let output = '';
  let firstOffset = 0;
  let lastOutputAt = 0;
  let resume;
  let pendingLine = '';
  const listeners = new Set();
  const notify = () => {
    for (const fn of [...listeners]) fn();
  };
  return {
    append(value) {
      if (!value) return;
      if (trackResume) {
        const lines = (pendingLine + value).split(/[\r\n]/);
        pendingLine = lines.pop().slice(-4096);
        for (const line of lines) {
          const detected = line.replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, '')
            .match(/\b(?:codex resume|claude (?:--resume|-r)) [^\s\x00-\x1f\x7f]+/)?.[0];
          if (detected) resume = detected;
        }
      }
      output += value;
      lastOutputAt = Date.now();
      const trim = Math.max(0, output.length - outputLimit);
      output = output.slice(trim);
      firstOffset += trim;
      notify();
    },
    notify,
    subscribe(fn) {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    get listenerCount() { return listeners.size; },
    get resume() { return resume; },
    tail(limit = 512) {
      return output.slice(-limit);
    },
    get lastOutputAt() {
      return lastOutputAt;
    },
    read(offset = 0) {
      if (!Number.isSafeInteger(offset) || offset < 0) throw fault(400, 'Invalid output cursor.');
      const nextOffset = firstOffset + output.length;
      return { output: output.slice(Math.max(0, Math.min(offset, nextOffset) - firstOffset)), nextOffset, truncated: offset < firstOffset };
    },
  };
}

/** @param {any} record */
export function parseHostStatus(record) {
  const raw = record && typeof record === 'object' ? record.status : null;
  if (!raw || typeof raw !== 'object') return null;
  const state = typeof raw.state === 'string' ? raw.state.toLowerCase() : '';
  if (!['blocked', 'working', 'done', 'idle', 'error'].includes(state)) return null;
  return { state, kind: typeof raw.kind === 'string' ? raw.kind : null };
}

const HOST_STATUS_TTL_MS = 500;

/** Cached `hc get` status.state for herdr sessions. Refresh is throttled. */
export function refreshHostStatus(session, { call = callHerdr, now = Date.now() } = {}) {
  if (session?.transport !== 'herdr' || typeof session.address !== 'string') return session?.hostStatus ?? null;
  if (!session.hostStatusPending && (!session.hostStatusAt || now - session.hostStatusAt >= HOST_STATUS_TTL_MS)) {
    session.hostStatusPending = true;
    call(['get', '--json', session.address]).then((record) => {
      session.hostStatus = parseHostStatus(record);
      session.hostStatusAt = Date.now();
    }).catch(() => {
      session.hostStatus = null;
      session.hostStatusAt = Date.now();
    }).finally(() => { session.hostStatusPending = false; });
  }
  return session.hostStatus ?? null;
}

export function terminalState(session) {
  if (!session.active) return 'done';
  const clean = session.log.tail(512).replace(/\x1b\[[0-9;?]*[ -/]*[@-~]/g, '').replace(/\r/g, '');
  const trimmed = clean.trimEnd();
  const lastLine = trimmed.split('\n').at(-1)?.trim() ?? '';
  if (/(?:(?:enter|input|password|continue|proceed|confirm|approve|prompt)[^:\n]*:|\[(?:y\/n|yes\/no)\]\s*:?)$/i.test(lastLine)) {
    return 'blocked';
  }
  if (!session.lastInputAt) return 'idle';
  if (/^(?:PS\s+[^>]*>|[^>\n]*[$#>])$/.test(lastLine)) return 'idle';
  return 'working';
}

export function recordOutput(child, log) {
  for (const stream of [child.stdout, child.stderr]) stream?.setEncoding('utf8').on('data', (data) => log.append(data));
  child.on('error', (error) => log.append(`\n${error.message}\n`));
}

export function herdrExecutable() {
  if (process.env.LOCALAPPDATA) {
    const installed = join(process.env.LOCALAPPDATA, 'Programs', 'herdr-core', 'hc.exe');
    if (existsSync(installed)) return installed;
  }
  return windows ? 'hc.exe' : 'hc';
}

export function callHerdr(argv) {
  const env = { ...process.env };
  delete env.HC_TERMINAL_ID;
  delete env.JACKALOPE_API_TOKEN;
  return execute(herdrExecutable(), argv, { env, timeout: 6000, maxBuffer: 512000, windowsHide: true })
    .then(({ stdout }) => JSON.parse(stdout));
}

export const sameFolder = (a, b) => typeof a === 'string' && typeof b === 'string' &&
  (windows ? resolve(a).toLowerCase() === resolve(b).toLowerCase() : resolve(a) === resolve(b));

// A terminal left running in the herdr daemon by a Jackalope window that has since died.
// Safe to take over only if it is live, in this folder, was started by Jackalope (owner label),
// and that owner process no longer exists.
export async function findAdoptableTerminal(ref, root, { call = callHerdr, alive = pidAlive, self = process.pid } = {}) {
  if (typeof ref !== 'string' || !TERMINAL_NAME.test(ref)) return null;
  let record;
  try { record = await call(['get', '--json', ref]); } catch { return null; }
  if (!record || record.name !== ref || record.state !== 'live' || !sameFolder(record.cwd, root)) return null;
  const owner = Number(record.labels?.jk_owner);
  if (!Number.isSafeInteger(owner) || owner <= 0 || owner === self || alive(owner)) return null;
  return record;
}

// Names are unique among live terminals, and one left by an earlier window still holds its name.
export async function freeTerminalName(wanted, { call = callHerdr } = {}) {
  let name = wanted;
  for (let i = 2; i <= 99; i += 1) {
    const taken = await call(['get', '--json', name]).then((record) => record.state === 'live', () => false);
    if (!taken) break;
    name = `${wanted.slice(0, 32 - `-${i}`.length)}-${i}`;
  }
  return name;
}

export async function startHerdrTerminal(root, shell, args, log, cols, rows, { terminalName, agentId, approvalMode, dot } = {}) {
  const name = typeof terminalName === 'string' && TERMINAL_NAME.test(terminalName)
    ? await freeTerminalName(terminalName)
    : `jk-${randomUUID().slice(0, 12)}`;
  const labels = ['--label', `jk_owner=${process.pid}`, ...(agentId ? ['--label', `jk_agent=${agentId}`, '--label', `jk_mode=${approvalMode === 'auto' ? 'auto' : 'ask'}`] : [])];
  if (dot) labels.push('--label', 'jk_dot=1');
  const target = await callHerdr(['run', '--bg', '--json', '--no-parent', '--no-notify', '--name', name, ...labels, '--cwd', root, '--', shell, ...args]);
  const address = target.address;
  if (typeof address !== 'string' || !/^t[a-z0-9]+$/i.test(address)) throw new Error('Herdr did not return an owned local terminal.');
  // The `run` reply has no process id, and Codex conversation capture needs it.
  const record = await callHerdr(['get', '--json', address]).catch(() => ({}));
  return attachHerdrSession({ name, address, target: { ...target, ...record }, log, cols, rows, adopted: false });
}

// Take over an orphaned terminal. Writing our pid into the owner label is what claims it;
// reading it back makes a second window that raced us back off.
export async function adoptHerdrTerminal(record, log, cols, rows) {
  await callHerdr(['label', '--json', record.address, `jk_owner=${process.pid}`]);
  const check = await callHerdr(['get', '--json', record.address]);
  if (check.name !== record.name || check.state !== 'live' || Number(check.labels?.jk_owner) !== process.pid) {
    throw new Error('Another window took this terminal.');
  }
  return attachHerdrSession({ name: check.name, address: check.address, target: check, log, cols, rows, adopted: true });
}

export async function attachHerdrSession({ name, address, target, log, cols, rows, adopted }) {
  async function killOwned() {
    const terminal = await callHerdr(['get', '--json', address]);
    if (terminal.name !== name) throw new Error('The terminal no longer belongs to this workspace.');
    if (terminal.state === 'live') await callHerdr(['kill', '--json', address]);
  }

  const connection = new CoreStream(herdrExecutable());
  const decoder = new StringDecoder('utf8');
  const early = [];
  const shellPid = target.shell_pid ?? target.pid;
  const identity = Number.isSafeInteger(shellPid) ? shellIdentity(shellPid) :
    callHerdr(['get', '--json', address]).then((record) =>
      record.name === name ? shellIdentity(record.shell_pid ?? record.pid) : null).catch(() => null);
  const session = { transport: 'herdr', format: 'ansi', active: true, identity, log, name, address, adopted, labels: target.labels ?? {}, shellPid: Number.isSafeInteger(shellPid) ? shellPid : undefined };
  let channel;
  function accept(message) {
    if (channel === undefined) {
      early.push(message);
      return;
    }
    if (message.channel !== channel) return;
    if (message.type === kind.DATA) {
      log.append(decoder.write(message.body));
      const credit = Buffer.alloc(4);
      credit.writeUInt32LE(message.body.length);
      connection.send(channel, kind.CREDIT, credit);
    }
    if (message.type === kind.CLOSE) {
      session.active = false;
      log.append(decoder.end());
      log.notify();
    }
  }
  connection.on('frame', accept);
  connection.on('disconnect', () => { session.active = false; log.notify(); });
  try {
    ({ channel } = await connection.call('terminal.attach', { terminal: address, cols, rows, history: 300 }));
    for (const message of early) accept(message);
    connection.drain();
    connection.send(channel, kind.FOCUS, Buffer.from([1]));
  } catch (error) {
    connection.close();
    // Never kill a terminal we were only trying to take over.
    if (!adopted) await killOwned().catch(() => {});
    throw error;
  }
  session.input = (bytes) => connection.send(channel, kind.DATA, Buffer.from(bytes));
  session.resize = (cols, rows) => {
    const size = Buffer.alloc(4);
    size.writeUInt16LE(cols, 0);
    size.writeUInt16LE(rows, 2);
    connection.send(channel, kind.RESIZE, size);
  };
  session.stop = async () => {
    connection.close();
    await killOwned();
  };
  return session;
}

export function sanitizedEnv(extra = {}) {
  const env = { ...process.env, ...extra };
  delete env.JACKALOPE_API_TOKEN;
  return env;
}

export async function startPipeTerminal(root, shell, args, log, env = sanitizedEnv()) {
  const child = spawn(shell, windows ? [...args, '-Command', '-'] : args, { cwd: root, env, windowsHide: true });
  const session = { transport: 'pipe', format: 'text', active: true, log };
  recordOutput(child, log);
  await once(child, 'spawn');
  session.identity = shellIdentity(child.pid);
  session.shellPid = child.pid;
  child.stdin.on('error', () => { session.active = false; log.notify(); });
  const closed = new Promise((resolveClose) => child.once('close', () => {
    session.active = false;
    log.notify();
    resolveClose();
  }));
  session.input = (bytes) => child.stdin.write(bytes.replace(/\r/g, '\n'));
  session.resize = () => { throw fault(409, 'This shell does not support terminal resizing.'); };
  session.stop = async () => {
    // A broken input marks the session inactive while the shell is still running.
    if (child.exitCode === null && child.signalCode === null) child.kill();
    await closed;
  };
  return session;
}
