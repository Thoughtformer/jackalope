// Seals on gate records and rule locks, so a hand edit shows.
// This is not a wall: a program running as the user can read the key.
import { execFileSync } from 'node:child_process';
import { createHash, createHmac, randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';

const unlocked = new Map(); // key file text -> key bytes, so Windows unlocks each key once

/** Only really inside the temp folder: another drive gives an absolute relative path. */
export function insideTemp(root) {
  const from = relative(resolve(tmpdir()), resolve(root));
  return from !== '' && !from.startsWith('..') && !isAbsolute(from);
}

export function keyFile(root) {
  return join(insideTemp(root) ? resolve(root) : homedir(), '.jackalope', 'seal.key');
}

/** Windows data protection, tied to the signed-in user. */
function dpapi(method, base64) {
  const exe = join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const script = 'Add-Type -AssemblyName System.Security; [Convert]::ToBase64String('
    + `[Security.Cryptography.ProtectedData]::${method}([Convert]::FromBase64String($env:JK_SEAL_IN), $null, 'CurrentUser'))`;
  return execFileSync(exe, ['-NoProfile', '-NonInteractive', '-Command', script],
    { encoding: 'utf8', timeout: 20000, windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'], env: { ...process.env, JK_SEAL_IN: base64 } }).trim();
}

/** Read every time, so a deleted or replaced key is noticed at once. */
function readKey(root) {
  const file = keyFile(root);
  if (!existsSync(file)) return { state: 'missing', file };
  try {
    const text = readFileSync(file, 'utf8').trim();
    let key = unlocked.get(text);
    if (!key) {
      const [kind, data] = text.split(':');
      if (!['dpapi', 'plain'].includes(kind) || !data) return { state: 'damaged', file };
      key = Buffer.from(kind === 'dpapi' ? dpapi('Unprotect', data) : data, 'base64');
      if (key.length !== 32) return { state: 'damaged', file };
      unlocked.set(text, key);
    }
    return { state: 'ok', file, key, id: createHash('sha256').update(key).digest('hex').slice(0, 12) };
  } catch {
    return { state: 'damaged', file };
  }
}

export const keyStatus = readKey;

function writeKey(root) {
  const file = keyFile(root);
  const raw = randomBytes(32).toString('base64');
  const stored = !insideTemp(root) && process.platform === 'win32' ? `dpapi:${dpapi('Protect', raw)}` : `plain:${raw}`;
  mkdirSync(dirname(file), { recursive: true });
  try { writeFileSync(file, `${stored}\n`, { flag: 'wx', mode: 0o600 }); }
  catch (error) { if (error.code !== 'EEXIST') throw error; }
}

function canonical(value) {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value && typeof value === 'object') {
    return `{${Object.keys(value).sort().map((k) => `${JSON.stringify(k)}:${canonical(value[k])}`).join(',')}}`;
  }
  return JSON.stringify(value);
}

function mac(key, by, folder, id, kind, value) {
  const body = JSON.parse(JSON.stringify(value));
  delete body.seal;
  return createHmac('sha256', key).update(canonical([by, resolve(folder).toLowerCase(), id, kind, body])).digest('hex');
}

/** The record with its seal. `by` is "jk" for commands and "app" for the user's decisions. */
export function sealed(root, id, kind, value, by = 'jk') {
  if (readKey(root).state === 'missing') writeKey(root);
  const now = readKey(root);
  if (now.state !== 'ok') throw new Error(`The seal key is ${now.state}: ${now.file}`);
  const { seal, kid, ...body } = value;
  const marked = { ...body, kid: now.id };
  return { ...marked, seal: mac(now.key, by, root, id, kind, marked) };
}

/** Never creates a key, so reading writes nothing. `folder` is where the record was sealed, if that differs. */
export function intact(root, id, kind, value, by = 'jk', folder = root) {
  if (!value?.seal) return false;
  const now = readKey(root);
  return now.state === 'ok' && value.seal === mac(now.key, by, folder, id, kind, value);
}
