import { createHash, randomUUID } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { isAbsolute, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { userDataDir } from './version.mjs';

const DEFAULT_APP_ROOT = fileURLToPath(new URL('../', import.meta.url));

function isInsideOrSame(parentDir, candidateDir, platform = process.platform) {
  if (!parentDir || !candidateDir) return false;
  const norm = (p) => (platform === 'win32' ? resolve(p).toLowerCase() : resolve(p));
  const parent = norm(parentDir);
  const child = norm(candidateDir);
  if (parent === child) return true;
  const rel = relative(parent, child);
  return rel !== '' && !rel.startsWith('..') && !isAbsolute(rel);
}

function assertSafeExecutablePath(value, label) {
  if (typeof value !== 'string' || !value.trim() || /[\x00-\x1f"]/.test(value)) {
    throw new Error(`Invalid ${label} path for CLI shim.`);
  }
}

function escapeCmdDoubleQuoted(value) {
  return value.replaceAll('%', '%%');
}

function quotePosixSingle(value) {
  return `'${value.replaceAll("'", "'\\''")}'`;
}

function buildCmdShim(nodePath, cliPath) {
  const escapedNode = escapeCmdDoubleQuoted(nodePath);
  const escapedCli = escapeCmdDoubleQuoted(cliPath);
  const asciiOnly = /^[\x20-\x7e]+$/.test(nodePath) && /^[\x20-\x7e]+$/.test(cliPath);
  if (asciiOnly) {
    return [
      '@echo off',
      `"${escapedNode}" "${escapedCli}" %*`,
      'exit /b %ERRORLEVEL%',
      '',
    ].join('\r\n');
  }
  return [
    '@echo off',
    'setlocal',
    'for /f "tokens=*" %%a in (\'"%SystemRoot%\\System32\\chcp.com"\') do for %%b in (%%a) do set "_JK_CP=%%~nb"',
    '>nul "%SystemRoot%\\System32\\chcp.com" 65001',
    `"${escapedNode}" "${escapedCli}" %*`,
    'set "_JK_ERR=%ERRORLEVEL%"',
    'if defined _JK_CP >nul "%SystemRoot%\\System32\\chcp.com" %_JK_CP%',
    'endlocal & exit /b %_JK_ERR%',
    '',
  ].join('\r\n');
}

function buildPosixShim(nodePath, cliPath) {
  return `#!/bin/sh\nexec ${quotePosixSingle(nodePath)} ${quotePosixSingle(cliPath)} "$@"\n`;
}

function writeIfChanged(targetPath, content, { executable = false, platform = process.platform } = {}) {
  if (existsSync(targetPath)) {
    try {
      if (readFileSync(targetPath, 'utf8') === content) return;
    } catch {}
  }
  const tmpPath = `${targetPath}.${process.pid}.${randomUUID().slice(0, 8)}.tmp`;
  writeFileSync(tmpPath, content, { encoding: 'utf8', flag: 'wx' });
  if (executable && platform !== 'win32') {
    try { chmodSync(tmpPath, 0o755); } catch {}
  }
  try {
    renameSync(tmpPath, targetPath);
  } catch (error) {
    try { unlinkSync(tmpPath); } catch {}
    if (!existsSync(targetPath)) throw error;
  }
}

export function ensureCliShim({
  appRoot = DEFAULT_APP_ROOT,
  cliPath,
  nodePath = process.execPath,
  baseDir,
  projectRoot,
  env = process.env,
  platform = process.platform,
} = {}) {
  const resolvedNode = resolve(nodePath);
  const resolvedCli = resolve(cliPath ?? join(resolve(appRoot), 'bin', 'jackalope.mjs'));
  assertSafeExecutablePath(resolvedNode, 'Node');
  assertSafeExecutablePath(resolvedCli, 'Jackalope CLI');

  let resolvedBase;
  if (baseDir) {
    resolvedBase = resolve(baseDir);
    if (projectRoot && isInsideOrSame(projectRoot, resolvedBase, platform)) {
      throw new Error('CLI shim directory must not be inside the user project.');
    }
  } else {
    const candidate = join(resolve(userDataDir(env, platform)), 'cli-shims');
    resolvedBase = projectRoot && isInsideOrSame(projectRoot, candidate, platform)
      ? join(resolve(tmpdir()), 'jackalope-cli-shims')
      : candidate;
  }

  const key = createHash('sha256').update(`${resolvedNode}\0${resolvedCli}`).digest('hex').slice(0, 16);
  const shimDir = join(resolvedBase, `jk-${key}`);
  mkdirSync(shimDir, { recursive: true });

  const cmdPath = join(shimDir, 'jackalope.cmd');
  const posixPath = join(shimDir, 'jackalope');
  writeIfChanged(cmdPath, buildCmdShim(resolvedNode, resolvedCli), { platform });
  writeIfChanged(posixPath, buildPosixShim(resolvedNode, resolvedCli), { executable: true, platform });

  return { shimDir, cmdPath, posixPath, nodePath: resolvedNode, cliPath: resolvedCli };
}

export function prependPathEnv(env = process.env, shimDir, { platform = process.platform } = {}) {
  const out = { ...env };
  if (!shimDir) return out;
  const sep = platform === 'win32' ? ';' : ':';
  // Windows variables are case-insensitive: a copy can hold both Path and PATH, so merge them into one.
  const keys = platform === 'win32' ? Object.keys(out).filter((k) => k.toLowerCase() === 'path') : ['PATH'];
  const key = keys[0] ?? 'PATH';
  const entries = [shimDir, ...keys.flatMap((k) => String(out[k] ?? '').split(sep))].filter(Boolean);
  for (const other of keys) delete out[other];
  const fold = (value) => (platform === 'win32' ? value.toLowerCase() : value);
  out[key] = [...new Map(entries.map((entry) => [fold(entry), entry])).values()].join(sep);
  return out;
}

export function appendPathEnv(env = process.env, extraDirs = [], { platform = process.platform } = {}) {
  const out = { ...env };
  const extras = Array.isArray(extraDirs) ? extraDirs.filter(Boolean) : [];
  if (!extras.length) return out;
  const sep = platform === 'win32' ? ';' : ':';
  const keys = platform === 'win32' ? Object.keys(out).filter((k) => k.toLowerCase() === 'path') : ['PATH'];
  const key = keys[0] ?? 'PATH';
  const entries = [...keys.flatMap((k) => String(out[k] ?? '').split(sep)), ...extras].filter(Boolean);
  for (const other of keys) delete out[other];
  const fold = (value) => (platform === 'win32' ? value.toLowerCase() : value);
  out[key] = [...new Map(entries.map((entry) => [fold(entry), entry])).values()].join(sep);
  return out;
}

export function powershellTerminalBootstrap(shimDir, { basePath = '', disablePredictions = false, museTuiDir = null } = {}) {
  // The pane reports itself as Ghostty, so Claude Code would send thumbnails it cannot place.
  const parts = ["$env:CLAUDE_CODE_IMAGE_THUMBNAILS='0'"];
  // Jackalope's panes draw sixel. Left to itself Muse picks coarse text blocks there.
  if (museTuiDir) parts.push(`$env:MUSE_CLI_TUI_DIR='${museTuiDir.replaceAll("'", "''")}'`, "$env:OPENTUI_IMAGE_PROTOCOL='sixel'");
  const mergedInput = [shimDir, basePath].filter(Boolean).join(';');
  if (mergedInput) {
    const b64 = Buffer.from(mergedInput.slice(0, 12000), 'utf8').toString('base64');
    parts.push(
      `$__jk=[Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${b64}'));` +
      '$__seen=[Collections.Generic.HashSet[string]]::new([StringComparer]::OrdinalIgnoreCase);' +
      '$env:PATH=(@($__jk -split \';\')+($env:PATH -split \';\')|Where-Object{$_ -and $__seen.Add($_)}) -join \';\';' +
      'Remove-Variable __jk,__seen',
    );
  }
  if (disablePredictions) {
    parts.push('try { Set-PSReadLineOption -PredictionSource None -ErrorAction Stop } catch {}');
  }
  return parts.join('; ');
}
