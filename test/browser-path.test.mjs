import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, win32 } from 'node:path';
import test from 'node:test';
import { BROWSER_LABELS, BROWSER_PATHS, findBrowserExecutable } from '../src/browser-path.mjs';
import { browserSession } from '../src/test-browser.mjs';
import { removeTempSync } from './remove-temp.mjs';

const ENV = {
  PROGRAMFILES: 'C:\\Program Files',
  'PROGRAMFILES(X86)': 'C:\\Program Files (x86)',
  LOCALAPPDATA: 'C:\\Users\\Alice\\AppData\\Local',
};

test('findBrowserExecutable finds Edge under PROGRAMFILES, PROGRAMFILES(X86), and LOCALAPPDATA in order', () => {
  const pfEdge = win32.join(ENV.PROGRAMFILES, 'Microsoft', 'Edge', 'Application', 'msedge.exe');
  const x86Edge = win32.join(ENV['PROGRAMFILES(X86)'], 'Microsoft', 'Edge', 'Application', 'msedge.exe');
  const localEdge = win32.join(ENV.LOCALAPPDATA, 'Microsoft', 'Edge', 'Application', 'msedge.exe');

  assert.equal(
    findBrowserExecutable({ env: ENV, exists: (p) => p === pfEdge || p === x86Edge }),
    pfEdge,
  );
  assert.equal(
    findBrowserExecutable({ env: ENV, exists: (p) => p === x86Edge || p === localEdge }),
    x86Edge,
  );
  assert.equal(
    findBrowserExecutable({ env: ENV, exists: (p) => p === localEdge }),
    localEdge,
  );
});

test('findBrowserExecutable falls back to Chrome across all Windows install roots when Edge is missing', () => {
  const pfChrome = win32.join(ENV.PROGRAMFILES, 'Google', 'Chrome', 'Application', 'chrome.exe');
  const x86Chrome = win32.join(ENV['PROGRAMFILES(X86)'], 'Google', 'Chrome', 'Application', 'chrome.exe');
  const localChrome = win32.join(ENV.LOCALAPPDATA, 'Google', 'Chrome', 'Application', 'chrome.exe');

  assert.equal(
    findBrowserExecutable({ env: ENV, exists: (p) => p === pfChrome }),
    pfChrome,
  );
  assert.equal(
    findBrowserExecutable({ env: ENV, exists: (p) => p === x86Chrome }),
    x86Chrome,
  );
  assert.equal(
    findBrowserExecutable({ env: ENV, exists: (p) => p === localChrome }),
    localChrome,
  );
});

test('findBrowserExecutable supports targeted server browser lookups and throws a clear error when none exists', () => {
  assert.ok(BROWSER_PATHS.has('edge') && BROWSER_PATHS.has('chrome'));
  assert.equal(BROWSER_LABELS.edge, 'Edge');
  assert.equal(BROWSER_LABELS.chrome, 'Chrome');

  const bravePath = win32.join(ENV.LOCALAPPDATA, 'BraveSoftware', 'Brave-Browser', 'Application', 'brave.exe');
  assert.equal(
    findBrowserExecutable({ browser: 'brave', env: ENV, exists: (p) => p === bravePath, allowMissing: true }),
    bravePath,
  );
  assert.equal(
    findBrowserExecutable({ browser: 'brave', env: ENV, exists: () => false, allowMissing: true }),
    null,
  );

  assert.throws(
    () => findBrowserExecutable({ env: ENV, exists: () => false }),
    /Microsoft Edge|Google Chrome/i,
  );
  assert.throws(
    () => findBrowserExecutable({ env: {}, exists: () => true }),
    /Microsoft Edge|Google Chrome/i,
  );
});

test('browserSession uses shared browser lookup and fails clearly when no browser is installed', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'jk-browser-missing-'));
  try {
    await assert.rejects(
      () => browserSession(join(dir, 'profile'), { env: ENV, exists: () => false }),
      /Microsoft Edge|Google Chrome/i,
    );
  } finally {
    removeTempSync(dir);
  }
});
