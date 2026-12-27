// Seals on gate records and rule locks, so a hand edit shows.
// This is not a wall: a program running as the user can read the key.
import { execFileSync } from 'node:child_process';
import { createHmac, randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';

const keys = new Map();

/** Only really inside the temp folder: another drive gives an absolute relative path. */
export function insideTemp(root) {
  const from = relative(resolve(tmpdir()), resolve(root));
  return from !== '' && !from.startsWith('..') && !isAbsolute(from);
}

/** Windows data protection, tied to the signed-in user. */
function dpapi(method, base64) {
  const exe = join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const script = 'Add-Type -AssemblyName System.Security; [Convert]::ToBase64String('
    + `[Security.Cryptography.ProtectedData]::${method}([Convert]::FromBase64String($env:JK_SEAL_IN), $null, 'CurrentUser'))`;
  return execFileSync(exe, ['-NoProfile', '-NonInteractive', '-Command', script],
    { encoding: 'utf8', timeout: 20000, windowsHide: true, env: { ...process.env, JK_SEAL_IN: base64 } }).trim();
}

function loadKey(root, create) {
  const temp = insideTemp(root);
  const file = join(temp ? resolve(root) : homedir(), '.jackalope', 'seal.key');
  if (keys.has(file)) return keys.get(file);
  if (!existsSync(file)) {
    if (!create) return null;
    const raw = randomBytes(32).toString('base64');
    const stored = !temp && process.platform === 'win32' ? `dpapi:${dpapi('Protect', raw)}` : `plain:${raw}`;
    mkdirSync(dirname(file), { recursive: true });
    try { writeFileSync(file, `${stored}\n`, { flag: 'wx', mode: 0o600 }); }
    catch (error) { if (error.code !== 'EEXIST') throw error; }
  }
  const [kind, data] = readFileSync(file, 'utf8').trim().split(':');
  const key = Buffer.from(kind === 'dpapi' ? dpapi('Unprotect', data) : data, 'base64');
  keys.set(file, key);
  return key;
}

function canonical(value) {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value && typeof value === 'object') {
    return `{${Object.keys(value).sort().map((k) => `${JSON.stringify(k)}:${canonical(value[k])}`).join(',')}}`;
  }
  return JSON.stringify(value);
}

function mac(key, by, root, id, kind, value) {
  const body = JSON.parse(JSON.stringify(value));
  delete body.seal;
  return createHmac('sha256', key).update(canonical([by, resolve(root).toLowerCase(), id, kind, body])).digest('hex');
}

/** The record with its seal. `by` is "jk" for commands and "app" for the user's decisions. */
export function sealed(root, id, kind, value, by = 'jk') {
  return { ...value, seal: mac(loadKey(root, true), by, root, id, kind, value) };
}

/** Never creates a key, so reading writes nothing. */
export function intact(root, id, kind, value, by = 'jk') {
  const key = value?.seal ? loadKey(root, false) : null;
  return Boolean(key) && value.seal === mac(key, by, root, id, kind, value);
}
