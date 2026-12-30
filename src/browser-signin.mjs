// Signs in to a website in whichever browser the user has, and reads that site's login cookie.
// Chromium-family browsers encrypt their cookie files, so Jackalope opens its own window with a
// temporary profile and asks that browser for the cookie. Firefox cookies are read by the CLI itself.
import { execFile, spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { promisify } from 'node:util';
import { BROWSER_LABELS, BROWSER_PATHS, findBrowserExecutable, findFirefoxExecutable } from './browser-path.mjs';

const execFileAsync = promisify(execFile);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const OTHER_PLATFORM_PATHS = {
  darwin: {
    chrome: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    edge: '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
    brave: '/Applications/Brave Browser.app/Contents/MacOS/Brave Browser',
    chromium: '/Applications/Chromium.app/Contents/MacOS/Chromium',
  },
  linux: {
    chrome: '/usr/bin/google-chrome',
    edge: '/usr/bin/microsoft-edge',
    brave: '/usr/bin/brave-browser',
    chromium: '/usr/bin/chromium',
  },
};

/** The program Windows opens https links with, or null. */
async function windowsDefaultBrowser(run) {
  const value = async (args) => (await run('reg.exe', ['query', ...args], { windowsHide: true })).stdout.match(/REG_(?:EXPAND_)?SZ\s+(.+)/)?.[1].trim();
  try {
    const progId = await value(['HKCU\\Software\\Microsoft\\Windows\\Shell\\Associations\\UrlAssociations\\https\\UserChoice', '/v', 'ProgId']);
    const command = progId && await value([`HKCR\\${progId}\\shell\\open\\command`, '/ve']);
    return command?.match(/^"([^"]+\.exe)"|^(\S+\.exe)/i)?.slice(1).find(Boolean) ?? null;
  } catch { return null; }
}

/**
 * Browsers to try, best first: the one selected in Jackalope (or the system default),
 * then every other installed one.
 */
export async function findSignInBrowsers({
  preference = 'default', platform = process.platform, env = process.env, exists = existsSync, run = execFileAsync,
} = {}) {
  const installed = (id) => {
    if (platform === 'win32') return findBrowserExecutable({ browser: id, env, exists, allowMissing: true });
    const path = OTHER_PLATFORM_PATHS[platform]?.[id];
    return path && exists(path) ? path : null;
  };
  const chosen = preference !== 'default' ? installed(preference)
    : platform === 'win32' ? await windowsDefaultBrowser(run) : null;
  const found = [chosen, ...['edge', 'chrome', 'brave', 'chromium'].map(installed), findFirefoxExecutable({ platform, env, exists })];
  return [...new Set(found.filter(Boolean))].map((path) => {
    const id = [...BROWSER_PATHS.keys()].find((key) => installed(key) === path);
    const name = basename(path.replaceAll('\\', '/')).replace(/\.exe$/i, '');
    const firefox = /^firefox$/i.test(name);
    return { path, kind: firefox ? 'firefox' : 'chromium', label: firefox ? 'Firefox' : BROWSER_LABELS[id] ?? name };
  });
}

/** Opens `url` in a separate browser window that Jackalope can read cookies from. */
export async function openSignInWindow(executable, url, { signal, startTimeoutMs = 15_000, args = [] } = {}) {
  const profile = await mkdtemp(join(tmpdir(), 'jackalope-login-'));
  const child = spawn(executable, [
    '--remote-debugging-port=0', `--user-data-dir=${profile}`, '--no-first-run', '--no-default-browser-check', ...args, url,
  ], { stdio: 'ignore', windowsHide: false });
  let failed = false;
  child.once('error', () => { failed = true; });
  let socket;
  const pending = new Map();
  let nextId = 0;
  const send = (method) => new Promise((resolve, reject) => {
    if (socket?.readyState !== 1) { reject(new Error('The sign-in window was closed before sign-in finished.')); return; }
    const id = ++nextId;
    const timer = setTimeout(() => { pending.delete(id); reject(new Error('The sign-in window stopped answering.')); }, 10_000);
    pending.set(id, { resolve, reject, timer });
    socket.send(JSON.stringify({ id, method }));
  });
  const close = async () => {
    if (socket?.readyState === 1) await send('Browser.close').catch(() => {});
    socket?.close();
    child.kill();
    // The profile holds the login, so it is removed once the browser lets go of it.
    await rm(profile, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 }).catch(() => {});
  };
  try {
    const deadline = Date.now() + startTimeoutMs;
    let endpoint;
    while (!endpoint) {
      signal?.throwIfAborted();
      if (failed || Date.now() > deadline) throw new Error('The browser did not open a window Jackalope can read.');
      try {
        const [port, path] = (await readFile(join(profile, 'DevToolsActivePort'), 'utf8')).trim().split(/\r?\n/);
        if (port && path) endpoint = `ws://127.0.0.1:${port}${path}`;
      } catch {}
      if (!endpoint) await sleep(100);
    }
    socket = new WebSocket(endpoint);
    await new Promise((resolve, reject) => { socket.onopen = resolve; socket.onerror = () => reject(new Error('Could not connect to the sign-in window.')); });
    socket.onmessage = (event) => {
      const data = JSON.parse(event.data);
      const call = pending.get(data.id);
      if (!call) return;
      pending.delete(data.id);
      clearTimeout(call.timer);
      if (data.error) call.reject(new Error(data.error.message));
      else call.resolve(data.result);
    };
  } catch (error) {
    await close();
    throw error;
  }
  return { cookies: async () => (await send('Storage.getCookies')).cookies, close };
}

/** Saves the muse.ai login where muse-cli looks for it. Returns false when `cookies` hold no login yet. */
export async function saveMuseCookies(cookies, { file = join(homedir(), '.config', 'muse-cli', 'cookies.txt'), now = Date.now() } = {}) {
  const site = cookies.filter(({ domain }) => domain === 'muse.ai' || domain.endsWith('.muse.ai'));
  if (!site.some((c) => c.name === 'hatch_sess' && c.value && (!(c.expires > 0) || c.expires * 1000 > now))) return false;
  await mkdir(dirname(file), { recursive: true });
  await writeFile(`${file}.tmp`, `${site.map((c) => `${c.name}=${c.value}`).join('; ')}\n`, { mode: 0o600 });
  await rename(`${file}.tmp`, file);
  return true;
}
