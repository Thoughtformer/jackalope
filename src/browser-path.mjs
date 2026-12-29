import { existsSync } from 'node:fs';
import { join, win32 } from 'node:path';

export const BROWSER_PATHS = new Map([
  ['edge', 'Microsoft/Edge/Application/msedge.exe'],
  ['chrome', 'Google/Chrome/Application/chrome.exe'],
  ['brave', 'BraveSoftware/Brave-Browser/Application/brave.exe'],
  ['chromium', 'Chromium/Application/chrome.exe'],
]);

export const BROWSER_LABELS = Object.freeze({
  brave: 'Brave',
  chrome: 'Chrome',
  edge: 'Edge',
  chromium: 'Chromium',
});

function joinInstallPath(rootDir, relativeExe) {
  const useWin = /^[A-Za-z]:[\\/]|^\\\\/.test(rootDir);
  return (useWin ? win32.join : join)(rootDir, relativeExe);
}

/**
 * Locate an installed Chromium-family browser executable across Windows install roots.
 * Defaults to checking Microsoft Edge first, then Google Chrome, across
 * PROGRAMFILES, PROGRAMFILES(X86), and LOCALAPPDATA.
 */
export function findBrowserExecutable({
  browser,
  browsers,
  env = process.env,
  exists = existsSync,
  allowMissing = false,
} = {}) {
  if (typeof exists !== 'function') throw new TypeError('exists must be a function.');
  const order = browser
    ? [browser]
    : (Array.isArray(browsers) && browsers.length ? browsers : ['edge', 'chrome']);
  const roots = [];
  const seenRoots = new Set();
  for (const raw of [env?.PROGRAMFILES, env?.['PROGRAMFILES(X86)'], env?.LOCALAPPDATA]) {
    if (typeof raw !== 'string') continue;
    const dir = raw.trim();
    if (!dir) continue;
    const key = dir.toLowerCase();
    if (seenRoots.has(key)) continue;
    seenRoots.add(key);
    roots.push(dir);
  }
  for (const id of order) {
    const rel = BROWSER_PATHS.get(id);
    if (!rel) continue;
    for (const dir of roots) {
      const candidate = joinInstallPath(dir, rel);
      if (exists(candidate)) return candidate;
    }
  }
  if (allowMissing) return null;
  const named = order.map((id) => (id === 'edge' ? 'Microsoft Edge' : id === 'chrome' ? 'Google Chrome' : (BROWSER_LABELS[id] || id))).join(' or ');
  throw new Error(
    `Could not find ${named} under PROGRAMFILES, PROGRAMFILES(X86), or LOCALAPPDATA. Install Microsoft Edge or Google Chrome and try again.`,
  );
}

/** Locate Firefox for muse.ai cookie export. Returns null when it is not installed. */
export function findFirefoxExecutable({
  platform = process.platform,
  env = process.env,
  exists = existsSync,
} = {}) {
  const candidates = platform === 'win32'
    ? [
      join(env?.PROGRAMFILES || '', 'Mozilla Firefox', 'firefox.exe'),
      join(env?.['PROGRAMFILES(X86)'] || '', 'Mozilla Firefox', 'firefox.exe'),
      join(env?.LOCALAPPDATA || '', 'Mozilla Firefox', 'firefox.exe'),
    ]
    : [
      '/usr/bin/firefox',
      '/usr/local/bin/firefox',
      '/Applications/Firefox.app/Contents/MacOS/firefox',
    ];
  for (const candidate of candidates) {
    if (candidate && exists(candidate)) return candidate;
  }
  return null;
}
