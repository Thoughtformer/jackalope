import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFileSync, cpSync, existsSync, linkSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { ensureCliShim, prependPathEnv } from '../src/cli-shim.mjs';
import { APP_VERSION } from '../src/version.mjs';
import { createWorkbench } from '../src/workbench.mjs';

const REPO_ROOT = fileURLToPath(new URL('../', import.meta.url));

async function withTempRoot(prefix, fn) {
  const dir = mkdtempSync(join(resolve(tmpdir()), prefix));
  try {
    return await fn(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 100 });
  }
}

function createUnicodeCheckout(baseDir, version = '9.8.7') {
  const installDir = join(baseDir, 'Jackalope Install Café 日本語');
  mkdirSync(join(installDir, 'bin'), { recursive: true });
  const nodeName = process.platform === 'win32' ? 'node.exe' : 'node';
  const unicodeNode = join(installDir, nodeName);
  try { linkSync(process.execPath, unicodeNode); } catch { copyFileSync(process.execPath, unicodeNode); }
  writeFileSync(
    join(installDir, 'package.json'),
    JSON.stringify({ name: 'jackalope', version, type: 'module' }),
    'utf8',
  );
  copyFileSync(join(REPO_ROOT, 'bin', 'jackalope.mjs'), join(installDir, 'bin', 'jackalope.mjs'));
  cpSync(join(REPO_ROOT, 'src'), join(installDir, 'src'), { recursive: true });
  return { installDir, unicodeNode };
}

async function waitForOutput(workbench, terminalId, predicate, label, ceilingMs = 60000) {
  const start = Date.now();
  while (Date.now() - start < ceilingMs) {
    const snap = await workbench.handle('tool.terminalRead', { id: terminalId });
    if (predicate(snap.output)) return snap.output;
    await delay(80);
  }
  const finalSnap = await workbench.handle('tool.terminalRead', { id: terminalId });
  assert.fail(`Timed out waiting for ${label}. Output:\n${finalSnap.output}`);
}

test('ensureCliShim creates jackalope.cmd outside the project, preserves existing PATH, and runs this checkout bin/jackalope.mjs', async () => {
  await withTempRoot('jk-shim-basic-', async (root) => {
    const projectDir = join(root, 'user-project');
    const extraBinDir = join(root, 'existing-bin');
    const userData = join(projectDir, '.forced-inside-project');
    mkdirSync(projectDir, { recursive: true });
    mkdirSync(extraBinDir, { recursive: true });

    if (process.platform === 'win32') {
      writeFileSync(join(extraBinDir, 'existing-tool.cmd'), '@echo EXISTING-PATH-KEPT\r\n', 'utf8');
    } else {
      writeFileSync(join(extraBinDir, 'existing-tool'), '#!/bin/sh\necho EXISTING-PATH-KEPT\n', { mode: 0o755 });
    }

    // Even if JACKALOPE_USER_DATA_DIR points inside the user's project, nothing may be written inside projectDir.
    const shim = ensureCliShim({
      appRoot: REPO_ROOT,
      nodePath: process.execPath,
      projectRoot: projectDir,
      env: { ...process.env, JACKALOPE_USER_DATA_DIR: userData },
    });

    assert.equal(existsSync(shim.cmdPath), true);
    assert.deepEqual(readdirSync(projectDir), [], 'nothing written inside the user project');

    const baseEnv = { ...process.env, PATH: `${extraBinDir}${delimiter}${process.env.PATH || ''}` };
    const env = prependPathEnv(baseEnv, shim.shimDir);

    const shell = process.platform === 'win32' ? 'pwsh.exe' : '/bin/sh';
    const shellArgs = process.platform === 'win32'
      ? ['-NoLogo', '-NoProfile', '-Command', 'jackalope --version; existing-tool']
      : ['-c', 'jackalope --version && existing-tool'];
    const run = spawnSync(shell, shellArgs, { cwd: projectDir, env, encoding: 'utf8' });
    assert.equal(run.status, 0, run.stderr);
    const lines = run.stdout.trim().split(/\r?\n/).map((l) => l.trim());
    assert.equal(lines[0], APP_VERSION);
    assert.equal(lines[1], 'EXISTING-PATH-KEPT');
    assert.deepEqual(readdirSync(projectDir), [], 'running jackalope --version wrote nothing inside project');
  });
});

test('jackalope --version succeeds when install path, Node binary path, and shim directory contain spaces and non-ASCII characters', async () => {
  await withTempRoot('jk-shim-unicode-', async (root) => {
    const projectDir = join(root, 'User Project Café 日本語');
    const shimBaseDir = join(root, 'Shim Store Café 日本語');
    mkdirSync(projectDir, { recursive: true });
    const { installDir, unicodeNode } = createUnicodeCheckout(root, '9.8.7');

    const shim = ensureCliShim({
      appRoot: installDir,
      nodePath: unicodeNode,
      baseDir: shimBaseDir,
      projectRoot: projectDir,
    });
    assert.equal(existsSync(shim.cmdPath), true);

    const env = prependPathEnv(process.env, shim.shimDir);
    const shell = process.platform === 'win32' ? 'pwsh.exe' : '/bin/sh';
    const shellArgs = process.platform === 'win32'
      ? ['-NoLogo', '-NoProfile', '-Command', 'jackalope --version']
      : ['-c', 'jackalope --version'];
    const run = spawnSync(shell, shellArgs, { cwd: projectDir, env, encoding: 'utf8' });
    assert.equal(run.status, 0, run.stderr);
    assert.equal(run.stdout.trim(), '9.8.7');
    assert.deepEqual(readdirSync(projectDir), []);
  });
});

test('a terminal started by createWorkbench has jackalope.cmd on PATH, keeps existing PATH, writes nothing in project, and works with spaces + non-ASCII install paths', { timeout: 90000 }, async (t) => {
  await withTempRoot('jk-wb-shim-', async (root) => {
    const projectDir = join(root, 'Project Folder Café 日本語');
    const stateDirectory = join(root, 'state');
    const shimBaseDir = join(root, 'App Shims Café 日本語');
    const extraPathDir = join(root, 'Existing Tool Café 日本語');
    mkdirSync(projectDir, { recursive: true });
    mkdirSync(stateDirectory, { recursive: true });
    mkdirSync(extraPathDir, { recursive: true });
    if (process.platform === 'win32') {
      writeFileSync(join(extraPathDir, 'custom-path-probe.cmd'), '@echo PATH-PROBE-OK\r\n', 'utf8');
    } else {
      writeFileSync(join(extraPathDir, 'custom-path-probe'), '#!/bin/sh\necho PATH-PROBE-OK\n', { mode: 0o755 });
    }
    const { installDir, unicodeNode } = createUnicodeCheckout(root, '9.4.2');

    const prevPath = process.env.PATH;
    const prevHc = process.env.HC_TERMINAL_ID;
    const prevClaude = process.env.CLAUDECODE;
    t.after(() => {
      if (prevPath === undefined) delete process.env.PATH;
      else process.env.PATH = prevPath;
      if (prevHc === undefined) delete process.env.HC_TERMINAL_ID;
      else process.env.HC_TERMINAL_ID = prevHc;
      if (prevClaude === undefined) delete process.env.CLAUDECODE;
      else process.env.CLAUDECODE = prevClaude;
    });
    process.env.PATH = `${extraPathDir}${delimiter}${prevPath || ''}`;
    delete process.env.HC_TERMINAL_ID;
    delete process.env.CLAUDECODE;
    const workbench = createWorkbench({
      root: projectDir,
      stateDirectory,
      appRoot: installDir,
      cliNodePath: unicodeNode,
      cliShimBaseDir: shimBaseDir,
    });
    try {
      const term = await workbench.handle('tool.terminalStart', {});
      const cmd = process.platform === 'win32'
        ? "$ver = (jackalope --version); $src = (Get-Command jackalope).Source; $probe = (custom-path-probe); Write-Output ('VER=' + $ver + '|CMD=' + ($src -like '*jackalope.cmd') + '|KEEP=' + $probe)"
        : "printf 'VER=%s|CMD=%s|KEEP=%s\\n' \"$(jackalope --version)\" True \"$(custom-path-probe)\"";
      await workbench.handle('tool.terminalInput', { id: term.id, text: cmd, submit: true });
      const out = await waitForOutput(workbench, term.id, (s) => s.includes('VER=9.4.2|CMD=True|KEEP=PATH-PROBE-OK'), 'jackalope --version in workbench terminal');
      assert.ok(out.includes('VER=9.4.2|CMD=True|KEEP=PATH-PROBE-OK'));
      await workbench.handle('tool.terminalStop', { id: term.id });
      const projectEntries = readdirSync(projectDir);
      assert.deepEqual(projectEntries.filter((name) => name !== '.jackalope'), [], 'no shim or stray files in project root');
      if (projectEntries.includes('.jackalope')) {
        assert.deepEqual(readdirSync(join(projectDir, '.jackalope')), ['activity.jsonl'], 'no shim written inside project .jackalope');
      }
    } finally {
      process.env.PATH = prevPath;
      await workbench.close();
    }
  });
});
