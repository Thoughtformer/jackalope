import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { removeTemp } from './remove-temp.mjs';

const repoRoot = path.resolve('.');
const nodeRuntimeJsonPath = path.join(repoRoot, 'desktop', 'node-runtime.json');
const nodeRuntimeCsPath = path.join(repoRoot, 'desktop', 'NodeRuntime.cs');
const verifyPs1Path = path.join(repoRoot, 'desktop', 'node-runtime-verify.ps1');
const workbenchHostCsPath = path.join(repoRoot, 'desktop', 'WorkbenchHost.cs');
const packageReleasePs1Path = path.join(repoRoot, 'desktop', 'package-release.ps1');
const noticesPath = path.join(repoRoot, 'THIRD_PARTY_NOTICES.md');

test('desktop/node-runtime.json pins Node >= 24 win-x64 on nodejs.org with valid SHA-256', async () => {
  const cfg = JSON.parse(await fs.readFile(nodeRuntimeJsonPath, 'utf8'));
  assert.match(cfg.version, /^(\d+)\.\d+\.\d+$/);
  const major = Number(cfg.version.split('.')[0]);
  assert.ok(major >= 24, `Pinned Node major version must be >= 24, got ${major}`);
  assert.equal(cfg.platform, 'win-x64');
  assert.equal(
    cfg.url,
    `https://nodejs.org/dist/v${cfg.version}/node-v${cfg.version}-win-x64.zip`,
    'URL must match official nodejs.org win-x64 zip path'
  );
  assert.match(cfg.sha256, /^[0-9a-f]{64}$/i, 'sha256 must be a 64-char hex string');
});

test('WorkbenchHost.cs never passes raw exception messages to MessageBox and uses friendly startup dialogs', async () => {
  const hostCs = await fs.readFile(workbenchHostCsPath, 'utf8');

  // No MessageBox.Show call may include error.Message, ex.Message, or .ToString()
  const msgBoxCalls = [...hostCs.matchAll(/MessageBox\.Show\s*\([^;]*\);/g)].map((m) => m[0]);
  for (const call of msgBoxCalls) {
    assert.doesNotMatch(call, /\b(?:ex|error|err)\s*\.\s*(?:Message|ToString)\b/i, `Raw exception in MessageBox: ${call}`);
    assert.doesNotMatch(call, /\.Message\b/, `Raw .Message in MessageBox: ${call}`);
    assert.doesNotMatch(call, /\.ToString\s*\(/, `Raw .ToString() in MessageBox: ${call}`);
  }

  // Must use NodeRuntime resolver, WebView2 check, startup log, and friendly dialog
  assert.match(hostCs, /NodeRuntime\.ResolveNode\s*\(/);
  assert.match(hostCs, /NodeRuntime\.IsWebView2RuntimeInstalled\s*\(/);
  assert.match(hostCs, /NodeRuntime\.ShowStartupErrorDialog\s*\(/);
  assert.match(hostCs, /NodeRuntime\.BuildProcessPath\s*\(/);
  assert.match(hostCs, /NodeRuntime\.AppendStartupLog\s*\(/);
});

test('NodeRuntime.cs implements resolution order, process-only PATH, redaction, and friendly dialog controls', async () => {
  const cs = await fs.readFile(nodeRuntimeCsPath, 'utf8');
  assert.ok(cs.includes('Path.Combine(exeDir, "runtime", "node")'));
  assert.ok(cs.includes('MinimumMajorVersion = 24'));
  assert.ok(cs.includes('GetAvailableBrowserVersionString'));
  assert.ok(cs.includes('https://developer.microsoft.com/microsoft-edge/webview2/'));
  assert.ok(cs.includes('Open the download page'));
  assert.ok(cs.includes('Copy details'));
  assert.ok(cs.includes('%USERPROFILE%'));
  assert.ok(cs.includes('startup.log'));
});

test('NodeRuntime.cs C# unit tests: resolution order, process PATH, and user profile redaction', { skip: process.platform !== 'win32' }, async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'jackalope-node-resolver-'));
  try {
    const runnerCs = path.join(tmpDir, 'Runner.cs');
    const runnerExe = path.join(tmpDir, 'Runner.exe');
    const testSrc = `
using System;
using System.Collections.Generic;
using System.IO;

static class Runner {
    static void AssertEq(string expected, string actual, string label) {
        if (expected != actual) throw new Exception(label + ": expected '" + expected + "', got '" + actual + "'");
    }
    static void AssertInt(int expected, int actual, string label) {
        if (expected != actual) throw new Exception(label + ": expected " + expected + ", got " + actual);
    }

    static int Main(string[] args) {
        var exeDir = @"C:\\App\\Jackalope";
        var bundledExe = Path.Combine(exeDir, "runtime", "node", "node.exe");
        var path24 = @"C:\\Tools\\Node24\\node.exe";
        var path22 = @"C:\\Tools\\Node22\\node.exe";

        // 1. Bundled wins even when PATH has Node 24
        var files1 = new HashSet<string>(StringComparer.OrdinalIgnoreCase) { bundledExe, path24 };
        var r1 = NodeRuntime.ResolveNode(exeDir, @"C:\\Tools\\Node24", files1.Contains, p => p == path24 ? 24 : 24);
        AssertEq("bundled", r1.Status, "bundled wins status");
        AssertEq(bundledExe, r1.NodePath, "bundled wins path");
        AssertEq(Path.Combine(exeDir, "runtime", "node"), r1.BundledDir, "bundled dir");

        // 2. PATH >= 24 used when bundled is absent (git clone)
        var files2 = new HashSet<string>(StringComparer.OrdinalIgnoreCase) { path24 };
        var r2 = NodeRuntime.ResolveNode(exeDir, @"C:\\Tools\\Node22;C:\\Tools\\Node24", files2.Contains, p => p == path24 ? 24 : 22);
        AssertEq("path", r2.Status, "path >= 24 status");
        AssertEq(path24, r2.NodePath, "path >= 24 exe");
        AssertEq(null, r2.BundledDir, "path >= 24 no bundled dir");
        AssertInt(24, r2.MajorVersion, "path >= 24 major");

        // 3. PATH < 24 rejected
        var files3 = new HashSet<string>(StringComparer.OrdinalIgnoreCase) { path22 };
        var r3 = NodeRuntime.ResolveNode(exeDir, @"C:\\Tools\\Node22", files3.Contains, p => 22);
        AssertEq("too-old", r3.Status, "too-old status");
        AssertEq(null, r3.NodePath, "too-old nodePath");
        AssertInt(22, r3.MajorVersion, "too-old major");

        // 4. Nothing found
        var r4 = NodeRuntime.ResolveNode(exeDir, @"C:\\EmptyDir", p => false, p => 0);
        AssertEq("missing", r4.Status, "missing status");
        AssertEq(null, r4.NodePath, "missing nodePath");
        AssertInt(0, r4.MajorVersion, "missing major");

        // 5. BuildProcessPath prepends bundled + tools once
        var builtPath = NodeRuntime.BuildProcessPath(@"C:\\Windows\\System32;C:\\Tools\\bin", @"C:\\App\\runtime\\node", @"C:\\Users\\Test\\AppData\\Local\\Jackalope\\tools");
        if (!builtPath.StartsWith(@"C:\\App\\runtime\\node;C:\\Users\\Test\\AppData\\Local\\Jackalope\\tools;", StringComparison.OrdinalIgnoreCase)) {
            throw new Exception("BuildProcessPath order wrong: " + builtPath);
        }

        // 6. RedactUserProfile replaces profile path case-insensitively
        var redacted = NodeRuntime.RedactUserProfile(@"Error in c:\\users\\alice\\Desktop\\test and C:/Users/Alice/AppData", @"C:\\Users\\Alice");
        AssertEq(@"Error in %USERPROFILE%\\Desktop\\test and %USERPROFILE%/AppData", redacted, "redaction");

        // 7. Startup log writes and redacts
        var logFile = Path.Combine(args[0], "logs", "startup.log");
        NodeRuntime.AppendStartupLog(logFile, "Started from " + Environment.GetFolderPath(Environment.SpecialFolder.UserProfile) + "\\\\test");
        var tail = NodeRuntime.ReadStartupLogTail(logFile, 5);
        if (!tail.Contains("%USERPROFILE%")) throw new Exception("Expected %USERPROFILE% in startup log tail: " + tail);

        Console.WriteLine("OK");
        return 0;
    }
}
`;
    await fs.writeFile(runnerCs, testSrc, 'utf8');

    const csc = path.join(process.env.WINDIR || 'C:\\Windows', 'Microsoft.NET', 'Framework64', 'v4.0.30319', 'csc.exe');
    const desktopBin = path.join(repoRoot, 'output', 'desktop');
    let webviewCore = path.join(desktopBin, 'Microsoft.Web.WebView2.Core.dll');
    try {
      await fs.access(webviewCore);
    } catch {
      // Ensure WebView2 DLLs exist if running on a fresh CI runner before build.ps1
      const tempExe = path.join(tmpDir, 'probe-build.exe');
      execFileSync('pwsh', ['-NoProfile', '-File', path.join(repoRoot, 'desktop', 'build.ps1'), '-OutExe', tempExe], {
        stdio: 'pipe',
        windowsHide: true,
      });
      webviewCore = path.join(tmpDir, 'Microsoft.Web.WebView2.Core.dll');
    }

    execFileSync(
      csc,
      [
        '/nologo',
        '/target:exe',
        '/platform:x64',
        `/out:${runnerExe}`,
        `/reference:${webviewCore}`,
        '/reference:System.Drawing.dll',
        '/reference:System.Windows.Forms.dll',
        nodeRuntimeCsPath,
        runnerCs,
      ],
      { stdio: 'pipe', windowsHide: true }
    );

    const out = execFileSync(runnerExe, [tmpDir], { encoding: 'utf8', windowsHide: true });
    assert.equal(out.trim(), 'OK');
  } finally {
    await removeTemp(tmpDir);
  }
});

test('node-runtime-verify.ps1 SHA-256 helper passes on match and fails closed on mismatch or missing hash', { skip: process.platform !== 'win32' }, async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'jackalope-sha-test-'));
  try {
    const sampleFile = path.join(tmpDir, 'sample.zip');
    await fs.writeFile(sampleFile, 'hello-node-fixture', 'utf8');
    const expectedHash = crypto.createHash('sha256').update('hello-node-fixture').digest('hex');
    const wrongHash = '0'.repeat(64);

    // Exact match passes
    const passOut = execFileSync(
      'pwsh',
      [
        '-NoProfile',
        '-Command',
        `. '${verifyPs1Path.replace(/'/g, "''")}'; Test-FileSha256 -Path '${sampleFile.replace(/'/g, "''")}' -ExpectedSha256 '${expectedHash}'`,
      ],
      { encoding: 'utf8', windowsHide: true }
    );
    assert.match(passOut, /True/i);

    // Mismatch fails closed
    assert.throws(() => {
      execFileSync(
        'pwsh',
        [
          '-NoProfile',
          '-Command',
          `. '${verifyPs1Path.replace(/'/g, "''")}'; Test-FileSha256 -Path '${sampleFile.replace(/'/g, "''")}' -ExpectedSha256 '${wrongHash}'`,
        ],
        { stdio: 'pipe', windowsHide: true }
      );
    }, /SHA-256 mismatch/);

    // Missing/empty hash fails closed
    assert.throws(() => {
      execFileSync(
        'pwsh',
        [
          '-NoProfile',
          '-Command',
          `. '${verifyPs1Path.replace(/'/g, "''")}'; Test-FileSha256 -Path '${sampleFile.replace(/'/g, "''")}' -ExpectedSha256 ''`,
        ],
        { stdio: 'pipe', windowsHide: true }
      );
    }, /missing or invalid/i);
  } finally {
    await removeTemp(tmpDir);
  }
});

test('package-release.ps1 bundles verified local Node fixture into runtime\\node and includes Node license notice', { skip: process.platform !== 'win32' }, async () => {
  const tmpDir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'jackalope-node-pkg-')));
  try {
    const fixtureRoot = path.join(tmpDir, 'node-fixture', 'node-v24.24.0-win-x64');
    const fixtureZip = path.join(tmpDir, 'node-v24.24.0-win-x64.zip');
    const fixtureCfg = path.join(tmpDir, 'node-runtime.json');
    const outDir = path.join(tmpDir, 'out');
    const extractDir = path.join(tmpDir, 'extracted');
    const pwshFixture = path.join(tmpDir, 'pwsh-fixture');
    const pwshZip = path.join(tmpDir, 'pwsh.zip');
    const pwshCfg = path.join(tmpDir, 'pwsh-runtime.json');

    await fs.mkdir(fixtureRoot, { recursive: true });
    await fs.writeFile(path.join(fixtureRoot, 'node.exe'), 'tiny-standin-node', 'utf8');
    await fs.writeFile(path.join(fixtureRoot, 'npm.cmd'), '@echo off\r\n', 'utf8');
    await fs.writeFile(path.join(fixtureRoot, 'npx.cmd'), '@echo off\r\n', 'utf8');
    await fs.writeFile(path.join(fixtureRoot, 'LICENSE'), 'Node.js is licensed for use as follows: MIT', 'utf8');
    await fs.mkdir(pwshFixture, { recursive: true });
    for (const name of ['pwsh.exe', 'LICENSE.txt', 'ThirdPartyNotices.txt']) await fs.writeFile(path.join(pwshFixture, name), 'fixture');
    execFileSync('pwsh', ['-NoProfile', '-Command',
      `Compress-Archive -Path '${path.join(pwshFixture, '*').replace(/'/g, "''")}' -DestinationPath '${pwshZip.replace(/'/g, "''")}' -Force`,
    ], { stdio: 'pipe', windowsHide: true });
    await fs.writeFile(pwshCfg, JSON.stringify({ version: '7.6.11', sha256: crypto.createHash('sha256').update(await fs.readFile(pwshZip)).digest('hex') }));

    execFileSync(
      'pwsh',
      [
        '-NoProfile',
        '-Command',
        `Compress-Archive -Path '${path.join(tmpDir, 'node-fixture', '*').replace(/'/g, "''")}' -DestinationPath '${fixtureZip.replace(/'/g, "''")}' -Force`,
      ],
      { stdio: 'pipe', windowsHide: true }
    );

    const zipBytes = await fs.readFile(fixtureZip);
    const zipSha = crypto.createHash('sha256').update(zipBytes).digest('hex');

    await fs.writeFile(
      fixtureCfg,
      JSON.stringify({
        version: '24.24.0',
        platform: 'win-x64',
        url: 'https://nodejs.org/dist/v24.24.0/node-v24.24.0-win-x64.zip',
        sha256: zipSha,
      }),
      'utf8'
    );

    execFileSync(
      'pwsh',
      [
        '-NoProfile',
        '-File',
        packageReleasePs1Path,
        '-OutputDir',
        outDir,
        '-NodeRuntimeConfig',
        fixtureCfg,
        '-NodeArchivePath',
        fixtureZip,
        '-PowerShellRuntimeConfig',
        pwshCfg,
        '-PowerShellArchivePath',
        pwshZip,
      ],
      { stdio: 'pipe', windowsHide: true }
    );

    const pkg = JSON.parse(await fs.readFile(path.join(repoRoot, 'package.json'), 'utf8'));
    const releaseZip = path.join(outDir, `jackalope-v${pkg.version}-win-x64.zip`);
    await fs.access(releaseZip);

    execFileSync(
      'pwsh',
      [
        '-NoProfile',
        '-Command',
        `Expand-Archive -LiteralPath '${releaseZip.replace(/'/g, "''")}' -DestinationPath '${extractDir.replace(/'/g, "''")}' -Force`,
      ],
      { stdio: 'pipe', windowsHide: true }
    );

    await fs.access(path.join(extractDir, 'runtime', 'node', 'node.exe'));
    await fs.access(path.join(extractDir, 'runtime', 'node', 'npm.cmd'));
    await fs.access(path.join(extractDir, 'runtime', 'node', 'LICENSE'));
    const shippedNotices = await fs.readFile(path.join(extractDir, 'THIRD_PARTY_NOTICES.md'), 'utf8');
    assert.match(shippedNotices, /### Node\.js/);
    assert.ok(shippedNotices.includes('runtime/node/LICENSE'));
  } finally {
    await removeTemp(tmpDir);
  }
});

test('THIRD_PARTY_NOTICES.md documents bundled Node.js license', async () => {
  const text = await fs.readFile(noticesPath, 'utf8');
  assert.match(text, /### Node\.js/);
  assert.ok(text.includes('runtime/node/LICENSE'));
});
