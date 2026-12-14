import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  generateThemedIcoBytes,
  readIconSettings,
  themedIconFilename,
  writeThemedIcon,
} from '../src/themed-icon.mjs';

test('themed-icon generator is deterministic, differs per theme and chroma, and persists settings safely', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'jackalope-icon-gen-'));
  try {
    // First launch with no settings returns null without errors
    assert.equal(readIconSettings(dir), null);

    const a1 = generateThemedIcoBytes({ theme: 'green-crt', chroma: '#46ff7c', well: '#0a100c' });
    const a2 = generateThemedIcoBytes({ theme: 'green-crt', chroma: '#46ff7c', well: '#0a100c' });
    const diffChroma = generateThemedIcoBytes({ theme: 'green-crt', chroma: '#ff9900', well: '#0a100c' });
    const diffTheme = generateThemedIcoBytes({ theme: 'amber-crt', chroma: '#46ff7c', well: '#0a100c' });

    // Valid ICO header (0,0,1,0,1,0)
    assert.equal(a1.readUInt16LE(0), 0);
    assert.equal(a1.readUInt16LE(2), 1);
    assert.equal(a1.readUInt16LE(4), 1);
    assert.equal(Buffer.compare(a1, a2), 0, 'Same theme+chroma+well must produce identical ICO bytes');
    assert.notEqual(Buffer.compare(a1, diffChroma), 0, 'Different chroma must produce different ICO bytes');
    assert.notEqual(Buffer.compare(a1, diffTheme), 0, 'Different theme must produce different ICO bytes');

    assert.equal(themedIconFilename('Amber CRT', '#FFB347'), 'amber-crt-ffb347.ico');

    const written = writeThemedIcon({ theme: 'amber-crt', chroma: '#ffb347', well: '#120d06', baseDir: dir });
    assert.equal(path.basename(written.icoPath), 'amber-crt-ffb347.ico');
    const saved = readIconSettings(dir);
    assert.equal(saved.theme, 'amber-crt');
    assert.equal(saved.chroma, '#ffb347');
    assert.equal(saved.well, '#120d06');
    assert.equal(saved.iconPath, written.icoPath);

    // Updating theme+chroma writes a new distinct filename and updates icon-settings.json
    const updated = writeThemedIcon({ theme: 'cobalt', chroma: '#38bdf8', well: '#06101c', baseDir: dir });
    assert.notEqual(updated.icoPath, written.icoPath);
    assert.equal(readIconSettings(dir).iconPath, updated.icoPath);
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test('C# ThemedIcon helper reads/writes durable icon settings and handles first-launch + live updates', { skip: process.platform !== 'win32' }, async () => {
  const csc = path.join(process.env.WINDIR || 'C:\\Windows', 'Microsoft.NET', 'Framework64', 'v4.0.30319', 'csc.exe');
  const dir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'jackalope-themed-cs-')));
  try {
    const runnerCs = path.join(dir, 'Runner.cs');
    const runnerExe = path.join(dir, 'Runner.exe');
    await fs.writeFile(runnerCs, `
using System;
using System.IO;

static class Runner {
  static void Check(bool cond, string msg) { if (!cond) throw new Exception(msg); }
  static int Main(string[] args) {
    string dataDir = args[0];
    Check(ThemedIcon.ReadSavedIconPath(dataDir) == null, "first launch should return null");

    string ico1 = ThemedIcon.GetThemedIconPath(dataDir, "green-crt", "#46ff7c");
    Directory.CreateDirectory(Path.GetDirectoryName(ico1));
    File.WriteAllBytes(ico1, new byte[] { 0, 0, 1, 0, 1, 0 });
    ThemedIcon.WriteIconSettings(dataDir, "green-crt", "#46ff7c", "#0a100c", ico1);
    Check(String.Equals(ThemedIcon.ReadSavedIconPath(dataDir), ico1, StringComparison.OrdinalIgnoreCase), "should read saved icon1");

    string ico2 = ThemedIcon.GetThemedIconPath(dataDir, "amber-crt", "#ffb347");
    Check(!String.Equals(ico1, ico2, StringComparison.OrdinalIgnoreCase), "distinct theme/chroma path");
    File.WriteAllBytes(ico2, new byte[] { 0, 0, 1, 0, 1, 0 });
    ThemedIcon.WriteIconSettings(dataDir, "amber-crt", "#ffb347", "#120d06", ico2);
    Check(String.Equals(ThemedIcon.ReadSavedIconPath(dataDir), ico2, StringComparison.OrdinalIgnoreCase), "should update to icon2");
    return 0;
  }
}
`, 'utf8');
    execFileSync(csc, [
      '/nologo',
      '/target:exe',
      '/platform:x64',
      `/out:${runnerExe}`,
      '/reference:System.Web.Extensions.dll',
      path.resolve('desktop/ThemedIcon.cs'),
      runnerCs,
    ], { stdio: 'pipe', windowsHide: true });
    execFileSync(runnerExe, [path.join(dir, 'userdata')], { stdio: 'pipe', windowsHide: true });
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test('repair-taskbar-pin.ps1 prefers themed .ico over default icon and never writes dated build folder icon', { skip: process.platform !== 'win32' }, async () => {
  const dir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'jackalope-themed-pin-')));
  try {
    const userData = path.join(dir, 'user-data');
    const pinDir = path.join(dir, 'pins');
    const backupDir = path.join(dir, 'backups');
    const fakeProject = path.join(dir, 'repo');
    const stableExe = path.join(fakeProject, 'output', 'desktop', 'Jackalope.Desktop.exe');
    const defaultIco = path.join(fakeProject, 'desktop', 'jackalope.ico');
    await fs.mkdir(pinDir, { recursive: true });
    await fs.mkdir(path.dirname(stableExe), { recursive: true });
    await fs.mkdir(path.dirname(defaultIco), { recursive: true });
    await fs.writeFile(stableExe, '');
    await fs.writeFile(defaultIco, '');

    const { icoPath } = writeThemedIcon({ theme: 'cobalt', chroma: '#38bdf8', well: '#06101c', baseDir: userData });

    const repairScript = path.resolve('desktop/repair-taskbar-pin.ps1');
    const psCode = `
$ErrorActionPreference = 'Stop'
. '${repairScript.replace(/'/g, "''")}'
$shell = New-Object -ComObject WScript.Shell
$iconLoc = Resolve-ThemedIconLocation -ProjectRoot '${fakeProject.replace(/'/g, "''")}' -UserDataDir '${userData.replace(/'/g, "''")}' -FallbackIcon '${defaultIco.replace(/'/g, "''")}'

$lnk = '${path.join(pinDir, 'Jackalope.lnk').replace(/'/g, "''")}'
$sc = $shell.CreateShortcut($lnk)
$sc.TargetPath = '${stableExe.replace(/'/g, "''")}'
$sc.IconLocation = '${defaultIco.replace(/'/g, "''")},0'
$sc.Save()

$repaired = Repair-JackalopeTaskbarPins -ProjectRoot '${fakeProject.replace(/'/g, "''")}' -StableExe '${stableExe.replace(/'/g, "''")}' -IconLocation $iconLoc -PinDirectory '${pinDir.replace(/'/g, "''")}' -BackupDirectory '${backupDir.replace(/'/g, "''")}'
@{
  resolvedIcon = $iconLoc
  repairedCount = @($repaired).Count
  pinIcon = $shell.CreateShortcut($lnk).IconLocation
} | ConvertTo-Json -Depth 3
`;
    const raw = execFileSync('pwsh', ['-NoProfile', '-Command', psCode], { encoding: 'utf8', windowsHide: true });
    const parsed = JSON.parse(raw.slice(raw.indexOf('{')));
    assert.equal(parsed.repairedCount, 1);
    assert.equal(parsed.resolvedIcon.toLowerCase(), `${icoPath.toLowerCase()},0`);
    assert.equal(parsed.pinIcon.toLowerCase(), `${icoPath.toLowerCase()},0`);
    assert.doesNotMatch(parsed.pinIcon, /\\\d{17}\\/, 'IconLocation must never point into a dated build folder');
    assert.doesNotMatch(parsed.pinIcon, /jackalope\.ico/i, 'IconLocation must use themed .ico when present');
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test('package-release.ps1 builds self-contained ZIP extractable to path with spaces, no repo paths, no build.ps1', { skip: process.platform !== 'win32' }, async () => {
  const dir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'jackalope-pkg-check-')));
  const outDir = path.join(dir, 'release-out');
  const extractDir = path.join(dir, 'Jackalope Zip Test');
  const fakeNodeStage = path.join(dir, 'fake-node', 'node-v24.0.0-win-x64');
  const fakeNodeZip = path.join(dir, 'node-v24.0.0-win-x64.zip');
  const fakeNodeCfg = path.join(dir, 'node-runtime.json');
  try {
    await fs.mkdir(fakeNodeStage, { recursive: true });
    await fs.writeFile(path.join(fakeNodeStage, 'node.exe'), 'fake-node-binary', 'utf8');
    await fs.writeFile(path.join(fakeNodeStage, 'npm.cmd'), '@echo off\r\n', 'utf8');
    await fs.writeFile(path.join(fakeNodeStage, 'LICENSE'), 'Node.js MIT License fixture\n', 'utf8');
    execFileSync('pwsh', [
      '-NoProfile', '-Command',
      `Compress-Archive -Path '${path.join(dir, 'fake-node', '*').replace(/'/g, "''")}' -DestinationPath '${fakeNodeZip.replace(/'/g, "''")}' -Force`,
    ], { stdio: 'pipe', windowsHide: true });
    const fakeSha = execFileSync('pwsh', [
      '-NoProfile', '-Command',
      `(Get-FileHash -LiteralPath '${fakeNodeZip.replace(/'/g, "''")}' -Algorithm SHA256).Hash.ToLowerInvariant()`,
    ], { encoding: 'utf8', windowsHide: true }).trim();
    await fs.writeFile(fakeNodeCfg, JSON.stringify({
      version: '24.0.0',
      platform: 'win-x64',
      url: 'https://nodejs.org/dist/v24.0.0/node-v24.0.0-win-x64.zip',
      sha256: fakeSha,
    }), 'utf8');

    execFileSync('pwsh', [
      '-NoProfile', '-File', path.resolve('desktop/package-release.ps1'),
      '-OutputDir', outDir,
      '-NodeRuntimeConfig', fakeNodeCfg,
      '-NodeArchivePath', fakeNodeZip,
    ], { stdio: 'pipe', windowsHide: true });

    const pkg = JSON.parse(await fs.readFile(path.resolve('package.json'), 'utf8'));
    const zipPath = path.join(outDir, `jackalope-v${pkg.version}-win-x64.zip`);
    await fs.access(zipPath);

    // Extract into a different temp path with spaces
    execFileSync('pwsh', [
      '-NoProfile', '-Command',
      `Expand-Archive -LiteralPath '${zipPath.replace(/'/g, "''")}' -DestinationPath '${extractDir.replace(/'/g, "''")}' -Force`,
    ], { stdio: 'pipe', windowsHide: true });

    // Core shipped artifacts exist
    await fs.access(path.join(extractDir, 'Jackalope.Desktop.exe'));
    await fs.access(path.join(extractDir, 'WebView2Loader.dll'));
    await fs.access(path.join(extractDir, 'src', 'themed-icon.mjs'));

    // build.ps1 must NOT be shipped in the ZIP
    await assert.rejects(fs.access(path.join(extractDir, 'desktop', 'build.ps1')));

    // Shipped exe contains themed-icon & RelaunchIconResource logic
    const exeBuf = await fs.readFile(path.join(extractDir, 'Jackalope.Desktop.exe'));
    const exeLatin1 = exeBuf.toString('latin1');
    assert.ok(exeLatin1.includes('ThemedIcon'), 'Shipped exe must contain ThemedIcon class');
    assert.ok(exeLatin1.includes('ApplyWindowRelaunchProperties'), 'Shipped exe must set per-window Relaunch properties');
    assert.ok(exeBuf.includes(Buffer.from('icon-settings.json', 'utf16le')), 'Shipped exe must read icon-settings.json');

    // No absolute path of this repo appears in shipped text files (src/, public/, bin/, package.json)
    const repoRoot = path.resolve('.').toLowerCase();
    const repoSlash = repoRoot.replace(/\\/g, '/');
    const checkDirs = ['src', 'public', 'bin'];
    const walk = async (d) => {
      const entries = await fs.readdir(d, { withFileTypes: true }).catch(() => []);
      const files = [];
      for (const e of entries) {
        const full = path.join(d, e.name);
        if (e.isDirectory()) files.push(...await walk(full));
        else if (e.isFile() && /\.(mjs|js|json|html|css|ps1)$/i.test(e.name)) files.push(full);
      }
      return files;
    };
    const textFiles = [
      path.join(extractDir, 'package.json'),
      ...(await Promise.all(checkDirs.map((d) => walk(path.join(extractDir, d))))).flat(),
    ];
    for (const f of textFiles) {
      const text = (await fs.readFile(f, 'utf8')).toLowerCase();
      assert.equal(text.includes(repoRoot), false, `Shipped file ${f} must not contain repo path`);
      assert.equal(text.includes(repoSlash), false, `Shipped file ${f} must not contain repo path`);
    }
    const themedIconSrc = await fs.readFile(path.join(extractDir, 'src', 'themed-icon.mjs'), 'utf8');
    assert.doesNotMatch(themedIconSrc, /build\.ps1|\bgit\b/i, 'themed-icon.mjs must not reference build.ps1 or git');
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});
