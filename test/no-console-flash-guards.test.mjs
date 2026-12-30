import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { providerEnvironment } from '../src/providers.mjs';
import { removeTemp } from './remove-temp.mjs';

// Explicit, commented exception list for child_process calls that intentionally omit windowsHide: true.
// Format: 'src/file.mjs:<fn>:<snippet>' -> 'reason'
const WINDOWS_HIDE_EXCEPTIONS = [
  {
    file: 'src/server.mjs',
    fn: 'spawn',
    match: /spawn\(executable,\s*fullArgs,/,
    reason: 'Launches the GUI chat browser (Edge/Chrome/Brave/Chromium) whose top-level window must be visible for docking.',
  },
  {
    file: 'src/workbench-files.mjs',
    fn: 'spawn',
    match: /windowsHide: !windows, windowsVerbatimArguments: windows/,
    reason: 'Opens File Explorer, whose window is the point of the action.',
  },
  {
    file: 'src/onboard.mjs',
    fn: 'spawn',
    match: /spawn\(binary, \[url\], \{ detached: true/,
    reason: 'Opens Firefox for the muse.ai sign-in; a GUI program whose window the user needs.',
  },
  {
    file: 'src/browser-signin.mjs',
    fn: 'spawn',
    match: /spawn\(executable,\s*\[/,
    reason: 'Opens the muse.ai sign-in window; a GUI browser whose window the user needs.',
  },
];

async function collectMjsFiles(dir) {
  const out = [];
  const entries = await fs.readdir(dir, { withFileTypes: true }).catch(() => []);
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...await collectMjsFiles(full));
    else if (entry.isFile() && entry.name.endsWith('.mjs')) out.push(full);
  }
  return out;
}

function findMatchingParen(source, openIndex) {
  let depth = 0;
  let quote = null;
  for (let i = openIndex; i < source.length; i += 1) {
    const ch = source[i];
    if (quote) {
      if (ch === '\\') { i += 1; continue; }
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === '\'' || ch === '"' || ch === '`') { quote = ch; continue; }
    if (ch === '(') depth += 1;
    else if (ch === ')') {
      depth -= 1;
      if (depth === 0) return i;
    }
  }
  return -1;
}

test('every child_process call in src/ and bin/ sets windowsHide: true', async () => {
  const roots = ['src', 'bin'];
  const files = (await Promise.all(roots.map((r) => collectMjsFiles(path.resolve(r))))).flat();
  const missing = [];

  for (const file of files) {
    const content = await fs.readFile(file, 'utf8');
    const importMatch = content.match(/import\s*\{([^}]+)\}\s*from\s*['"](?:node:)?child_process['"]/);
    if (!importMatch) continue;

    const imported = importMatch[1]
      .split(',')
      .map((part) => part.trim())
      .filter(Boolean)
      .map((part) => {
        const asMatch = part.match(/^(\w+)\s+as\s+(\w+)$/);
        return asMatch ? asMatch[2] : part;
      });

    const callNames = new Set(imported);
    for (const name of imported) {
      const aliasRe = new RegExp(`const\\s+(\\w+)\\s*=\\s*promisify\\(\\s*${name}\\s*\\)`, 'g');
      let m;
      while ((m = aliasRe.exec(content)) !== null) callNames.add(m[1]);
    }

    const rel = path.relative(process.cwd(), file).replace(/\\/g, '/');
    for (const fn of callNames) {
      const callRe = new RegExp(`(?<!\\.)\\b${fn}\\s*\\(`, 'g');
      let m;
      while ((m = callRe.exec(content)) !== null) {
        // Ignore the import/promisify declaration itself
        const lineStart = content.lastIndexOf('\n', m.index) + 1;
        const prefix = content.slice(lineStart, m.index);
        if (/\b(?:import|promisify)\b/.test(prefix)) continue;

        const openIdx = content.indexOf('(', m.index);
        const closeIdx = findMatchingParen(content, openIdx);
        assert.ok(closeIdx > openIdx, `Unmatched paren in ${rel} for ${fn}(`);
        const callText = content.slice(m.index, closeIdx + 1);
        const hasInline = /windowsHide\s*:\s*true/.test(callText);
        // Also allow passing a local `options` object declared within 15 lines above with `windowsHide: true`
        const contextBefore = content.slice(Math.max(0, m.index - 600), m.index);
        const hasOptionsVar = /,\s*options\s*\)$/.test(callText)
          && /const\s+options\s*=\s*\{[^}]*windowsHide\s*:\s*true/.test(contextBefore);

        if (!hasInline && !hasOptionsVar) {
          const line = content.slice(0, m.index).split('\n').length;
          const allowed = WINDOWS_HIDE_EXCEPTIONS.some((entry) => entry.file === rel && entry.fn === fn && entry.match.test(callText));
          if (!allowed) {
            missing.push(`${rel}:${line} -> ${callText.slice(0, 100).replace(/\s+/g, ' ')}`);
          }
        }
      }
    }
  }

  assert.deepEqual(missing, [], `child_process calls missing windowsHide: true:\n${missing.join('\n')}`);
});

test('desktop/build.ps1 compiles as winexe to stable path and never points shortcuts at shells or dated folders', async () => {
  const buildPs1 = await fs.readFile(path.resolve('desktop/build.ps1'), 'utf8');
  const openPs1 = await fs.readFile(path.resolve('desktop/Open JACKALOPE.ps1'), 'utf8');
  const hostCs = await fs.readFile(path.resolve('desktop/WorkbenchHost.cs'), 'utf8');

  assert.match(buildPs1, /\/target:winexe/, 'build.ps1 must compile with /target:winexe');
  assert.match(buildPs1, /\$program\s*=\s*Join-Path\s+\$desktop\s+'Jackalope\.Desktop\.exe'/, 'build.ps1 must compile to stable output/desktop/Jackalope.Desktop.exe');
  assert.match(buildPs1, /Set-ShortcutAppUserModelId/, 'build.ps1 must set System.AppUserModel.ID on shortcuts');

  // Verify no shortcut assignment targets powershell/pwsh/cmd or a dated folder
  for (const [name, text] of [['desktop/build.ps1', buildPs1], ['desktop/Open JACKALOPE.ps1', openPs1]]) {
    const targetLines = text.split(/\r?\n/).filter((l) => /\.TargetPath\s*=/.test(l));
    for (const line of targetLines) {
      assert.doesNotMatch(line, /powershell|pwsh|cmd\.exe|\$release|\\d\{17\}/i, `${name} must not point shortcuts at shell or dated folder: ${line}`);
    }
  }

  // Verify WorkbenchHost.cs sets AppUserModelID and starts node.exe hidden with redirected stdio
  assert.match(hostCs, /SetCurrentProcessExplicitAppUserModelID\s*\(/);
  assert.match(hostCs, /UseShellExecute\s*=\s*false/);
  assert.match(hostCs, /CreateNoWindow\s*=\s*true/);
  assert.match(hostCs, /WindowStyle\s*=\s*ProcessWindowStyle\.Hidden/);
  assert.match(hostCs, /RedirectStandardOutput\s*=\s*true/);
  assert.match(hostCs, /RedirectStandardError\s*=\s*true/);

  // Verify providerEnvironment disables agy background auto-updater
  const env = providerEnvironment();
  assert.equal(env.AGY_CLI_DISABLE_AUTO_UPDATE, 'true');
  assert.equal(env.DISABLE_AUTOUPDATER, '1');
  assert.equal(env.NO_UPDATE_NOTIFIER, '1');
});

test('repair-taskbar-pin.ps1 backs up and repairs only Jackalope pins, leaving other pins untouched', { skip: process.platform !== 'win32' }, async () => {
  const dir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'jackalope-pin-test-')));
  try {
    const pinDir = path.join(dir, 'pins');
    const backupDir = path.join(dir, 'backups');
    const fakeProject = path.join(dir, 'repo');
    const stableExe = path.join(fakeProject, 'output', 'desktop', 'Jackalope.Desktop.exe');
    const datedExe = path.join(fakeProject, 'output', 'desktop', '20261213000000000', 'Jackalope.Desktop.exe');
    await fs.mkdir(pinDir, { recursive: true });
    await fs.mkdir(path.dirname(datedExe), { recursive: true });
    await fs.writeFile(stableExe, '');
    await fs.writeFile(datedExe, '');

    const repairScript = path.resolve('desktop/repair-taskbar-pin.ps1');
    const psCode = `
$ErrorActionPreference = 'Stop'
. '${repairScript.replace(/'/g, "''")}'
$shell = New-Object -ComObject WScript.Shell

$s1 = $shell.CreateShortcut('${path.join(pinDir, 'JackalopeDated.lnk').replace(/'/g, "''")}')
$s1.TargetPath = '${datedExe.replace(/'/g, "''")}'
$s1.Save()

$s2 = $shell.CreateShortcut('${path.join(pinDir, 'JackalopePwsh.lnk').replace(/'/g, "''")}')
$s2.TargetPath = 'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe'
$s2.Arguments = '-File "${path.join(fakeProject, 'desktop', 'Open JACKALOPE.ps1').replace(/'/g, "''")}"'
$s2.Save()

$s3 = $shell.CreateShortcut('${path.join(pinDir, 'Notepad.lnk').replace(/'/g, "''")}')
$s3.TargetPath = 'C:\\Windows\\System32\\notepad.exe'
$s3.Save()

$repaired = Repair-JackalopeTaskbarPins -ProjectRoot '${fakeProject.replace(/'/g, "''")}' -StableExe '${stableExe.replace(/'/g, "''")}' -PinDirectory '${pinDir.replace(/'/g, "''")}' -BackupDirectory '${backupDir.replace(/'/g, "''")}'
$out = @{
  repairedCount = @($repaired).Count
  datedTarget = $shell.CreateShortcut('${path.join(pinDir, 'JackalopeDated.lnk').replace(/'/g, "''")}').TargetPath
  datedAppId = [ShortcutAppIdHelper]::GetAppUserModelId('${path.join(pinDir, 'JackalopeDated.lnk').replace(/'/g, "''")}')
  pwshTarget = $shell.CreateShortcut('${path.join(pinDir, 'JackalopePwsh.lnk').replace(/'/g, "''")}').TargetPath
  pwshArgs = $shell.CreateShortcut('${path.join(pinDir, 'JackalopePwsh.lnk').replace(/'/g, "''")}').Arguments
  notepadTarget = $shell.CreateShortcut('${path.join(pinDir, 'Notepad.lnk').replace(/'/g, "''")}').TargetPath
  backupFiles = @(Get-ChildItem -LiteralPath '${backupDir.replace(/'/g, "''")}' -File | Select-Object -ExpandProperty Name)
}
$out | ConvertTo-Json -Depth 4
`;
    const raw = execFileSync('pwsh', ['-NoProfile', '-Command', psCode], { encoding: 'utf8', windowsHide: true });
    const jsonStart = raw.indexOf('{');
    const result = JSON.parse(raw.slice(jsonStart));
    assert.equal(result.repairedCount, 2);
    assert.equal(result.datedTarget.toLowerCase(), stableExe.toLowerCase());
    assert.equal(result.datedAppId, 'Thoughtformer.Jackalope.Desktop');
    assert.equal(result.pwshTarget.toLowerCase(), stableExe.toLowerCase());
    assert.equal(result.pwshArgs, '');
    assert.equal(result.notepadTarget.toLowerCase(), 'c:\\windows\\system32\\notepad.exe');
    assert.equal(result.backupFiles.length, 2);
    assert.ok(result.backupFiles.every((f) => !f.includes('Notepad')));
  } finally {
    await removeTemp(dir);
  }
});
