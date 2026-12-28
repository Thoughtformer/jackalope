import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { startWorkspace } from '../src/server.mjs';
import {
  GIT_DOWNLOAD_URL,
  GIT_MISSING_CODE,
  GIT_WINGET_COMMAND,
  getGitCapability,
  recheckGitCapability,
  resetGitCapabilityCache,
} from '../src/git-workspace.mjs';
import { getGitInstallPlan, installGitWithWinget } from '../src/git-install.mjs';
import { readActivity } from '../src/activity-record.mjs';
import {
  WIZARD_COPY,
  createInitialWizardState,
  findBannedJargon,
} from '../public/guided-setup-logic.mjs';

async function withTempDir(prefix, fn) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
  try {
    return await fn(dir);
  } finally {
    await fs.rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
}

async function withEmptyPath(fn) {
  const saved = {};
  for (const key of Object.keys(process.env)) {
    if (key.toLowerCase() === 'path') {
      saved[key] = process.env[key];
      process.env[key] = '';
    }
  }
  resetGitCapabilityCache();
  try {
    return await fn();
  } finally {
    for (const [key, value] of Object.entries(saved)) {
      process.env[key] = value;
    }
    resetGitCapabilityCache();
  }
}

async function apiPost(runtime, action, payload = {}) {
  const res = await fetch(`${runtime.origin}/api/control`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      origin: runtime.origin,
      'x-jackalope-token': runtime.token,
    },
    body: JSON.stringify({ action, ...payload }),
  });
  const body = await res.json().catch(() => ({}));
  return { status: res.status, body };
}

test('server starts with empty PATH (missing git, gh, hc, npm), serves Welcome, and returns structured git-missing on git actions', async () => {
  await withTempDir('jk-no-git-', async (dir) => {
    const workspaceRoot = path.join(dir, 'workspace');
    const stateDirectory = path.join(dir, 'state');
    await fs.mkdir(workspaceRoot, { recursive: true });
    await fs.mkdir(stateDirectory, { recursive: true });
    // Create a fake .git marker + sample file + orphaned race worktree dir to exercise startup recovery
    await fs.writeFile(path.join(workspaceRoot, 'hello.txt'), 'hello\n', 'utf8');
    await fs.mkdir(path.join(stateDirectory, 'worktrees', 'race-orphan-1'), { recursive: true });

    await withEmptyPath(async () => {
      const cap = getGitCapability();
      assert.equal(cap.available, false, 'Git should be reported unavailable with empty PATH');

      const runtime = await startWorkspace({
        port: 0,
        workspaceRoot,
        stateDirectory,
        adapters: { discoverProviders: async () => [] },
      });
      try {
        // 1. Serves main HTML page and Welcome doc
        const indexRes = await fetch(`${runtime.origin}/`);
        assert.equal(indexRes.status, 200);
        const indexHtml = await indexRes.text();
        assert.ok(indexHtml.includes('first-run-dialog'));

        const welcomeRes = await fetch(`${runtime.origin}/api/docs/welcome`, {
          headers: { 'x-jackalope-token': runtime.token },
        });
        assert.equal(welcomeRes.status, 200);
        const welcomeJson = await welcomeRes.json();
        assert.equal(welcomeJson.name, 'WELCOME.md');

        // 2. Read-only endpoints degrade cleanly with gitAvailable: false
        const statusRes = await fetch(`${runtime.origin}/api/status`, {
          headers: { 'x-jackalope-token': runtime.token },
        });
        assert.equal(statusRes.status, 200);
        const statusJson = await statusRes.json();
        assert.equal(statusJson.gitAvailable, false);
        assert.equal(statusJson.gitRepository, false);

        const aboutRes = await fetch(`${runtime.origin}/api/about`, {
          headers: { 'x-jackalope-token': runtime.token },
        });
        assert.equal(aboutRes.status, 200);
        const aboutJson = await aboutRes.json();
        assert.equal(aboutJson.gitVersion, null);
        assert.ok(aboutJson.copyText.includes('Git: not installed'));

        const changes = await apiPost(runtime, 'tool.changes', {});
        assert.equal(changes.status, 200);
        assert.equal(changes.body.result.gitAvailable, false);
        assert.equal(changes.body.result.repository, false);
        assert.match(changes.body.result.gitError, /Install Git/i);

        const activity = await apiPost(runtime, 'tool.activityList', {});
        assert.equal(activity.status, 200);
        assert.equal(activity.body.result.gitAvailable, false);
        assert.deepEqual(activity.body.result.commits, []);

        const setupStatus = await apiPost(runtime, 'tool.projectSetupStatus', {});
        assert.equal(setupStatus.status, 200);
        assert.equal(setupStatus.body.result.gitAvailable, false);
        assert.equal(setupStatus.body.result.isGitRepo, false);

        const races = await apiPost(runtime, 'race.list', {});
        assert.equal(races.status, 200);
        assert.equal(races.body.result.gitAvailable, false);

        const ledger = await apiPost(runtime, 'ledger.timeline', { days: 7 });
        assert.equal(ledger.status, 200);
        assert.equal(ledger.body.result.gitAvailable, false);

        // 3. Every git-dependent control action returns structured 409 { code: 'git-missing', error }
        // Register a range + save layout so git.commit reaches commitWorkspaceFiles
        const rangeId = '11111111-1111-4111-8111-111111111111';
        const savedRange = await apiPost(runtime, 'tool.rangeSave', { id: rangeId, name: 'Test', root: workspaceRoot });
        assert.equal(savedRange.status, 200);
        await apiPost(runtime, 'state.save', {
          state: {
            activeRange: rangeId,
            ranges: [{ id: rangeId, layout: { id: '22222222-2222-4222-8222-222222222222', kind: 'changes' } }],
          },
        });

        const initHistory = await apiPost(runtime, 'tool.initVersionHistory', { rangeId });
        assert.equal(initHistory.status, 409);
        assert.equal(initHistory.body.code, GIT_MISSING_CODE);
        assert.match(initHistory.body.error, /Git/i);

        const commitRes = await apiPost(runtime, 'git.commit', { rangeId, paths: ['hello.txt'], message: 'test' });
        assert.equal(commitRes.status, 409);
        assert.equal(commitRes.body.code, GIT_MISSING_CODE);

        const diffRes = await apiPost(runtime, 'tool.diff', { rangeId, path: 'hello.txt' });
        assert.equal(diffRes.status, 409);
        assert.equal(diffRes.body.code, GIT_MISSING_CODE);

        const raceStart = await apiPost(runtime, 'race.start', {
          prompt: 'compare two agents',
          contenders: [
            { id: 'codex', providerId: 'codex', label: 'Codex' },
            { id: 'agy', providerId: 'agy', label: 'Antigravity' },
          ],
        });
        assert.equal(raceStart.status, 409);
        assert.equal(raceStart.body.code, GIT_MISSING_CODE);

        const raceKeep = await apiPost(runtime, 'race.keep', { raceId: 'none', contenderId: 'codex' });
        assert.equal(raceKeep.status, 409);
        assert.equal(raceKeep.body.code, GIT_MISSING_CODE);

        const noteRes = await apiPost(runtime, 'note.add', { text: 'test note' });
        assert.equal(noteRes.status, 200);
        const noteId = noteRes.body.result.id;

        const isolatedJob = await apiPost(runtime, 'job.create', {
          noteId,
          task: 'implementation',
          access: 'workspace',
          isolate: true,
        });
        assert.equal(isolatedJob.status, 409);
        assert.equal(isolatedJob.body.code, GIT_MISSING_CODE);
      } finally {
        await runtime.close();
      }
    });
  });
});

test('recheckGitCapability picks up Git placed at a known location without a restart and updates process PATH only', async () => {
  await withTempDir('jk-git-recheck-', async (dir) => {
    const fakeKnownDir = path.join(dir, 'Programs', 'Git', 'cmd');
    await fs.mkdir(fakeKnownDir, { recursive: true });

    const testEnv = { PATH: '' };
    const before = getGitCapability({ refresh: true, checkKnownLocations: false, env: testEnv, knownDirs: [fakeKnownDir] });
    assert.equal(before.available, false);

    if (process.platform === 'win32') {
      // Place a tiny self-contained batch/exe stub or copy node? Node isn't git --version;
      // On Windows, compile a tiny 4-line C# git.exe stub in the temp dir (offline, no downloads).
      const csc = path.join(process.env.SystemRoot || 'C:\\Windows', 'Microsoft.NET', 'Framework64', 'v4.0.30319', 'csc.exe');
      const stubCs = path.join(dir, 'git_stub.cs');
      const stubExe = path.join(fakeKnownDir, 'git.exe');
      await fs.writeFile(stubCs, 'using System; class P { static void Main() { Console.WriteLine("git version 2.47.1.windows.1"); } }\n', 'utf8');
      execFileSync(csc, ['/nologo', `/out:${stubExe}`, stubCs], { stdio: 'pipe', windowsHide: true });
    } else {
      const stubSh = path.join(fakeKnownDir, 'git');
      await fs.writeFile(stubSh, '#!/bin/sh\necho "git version 2.47.1"\n', { mode: 0o755 });
    }

    const after = recheckGitCapability({ env: testEnv, knownDirs: [fakeKnownDir] });
    assert.equal(after.available, true);
    assert.equal(after.foundInKnownLocation, true);
    assert.match(after.version || '', /^2\.47\.1/);
    assert.ok(testEnv.PATH.includes(fakeKnownDir), 'Process PATH should include discovered known Git dir');
  });
});

test('installGitWithWinget enforces consent, logs Activity on install, and provides download fallback when winget is missing', async () => {
  await withTempDir('jk-git-install-', async (dir) => {
    await assert.rejects(
      () => installGitWithWinget({ consent: false }),
      (err) => err.statusCode === 400,
    );

    const noWingetPlan = getGitInstallPlan({ wingetProbe: () => ({ available: false, version: null }) });
    assert.equal(noWingetPlan.wingetAvailable, false);
    assert.equal(noWingetPlan.command, null);
    assert.equal(noWingetPlan.downloadUrl, GIT_DOWNLOAD_URL);
    assert.ok(noWingetPlan.manualSteps.length >= 2);

    const noWingetRes = await installGitWithWinget({
      consent: true,
      projectRoot: dir,
      wingetProbe: () => ({ available: false, version: null }),
    });
    assert.equal(noWingetRes.ok, false);
    assert.equal(noWingetRes.wingetAvailable, false);
    assert.equal(noWingetRes.downloadUrl, GIT_DOWNLOAD_URL);

    let ranCmd = null;
    const okRes = await installGitWithWinget({
      consent: true,
      projectRoot: dir,
      wingetProbe: () => ({ available: true, version: 'v1.9.0' }),
      runner: async ({ command }) => {
        ranCmd = command;
        return { exitCode: 0, output: 'Successfully installed', error: null };
      },
      recheck: () => ({ available: true, version: '2.47.1.windows.1', path: 'C:\\Program Files\\Git\\cmd\\git.exe' }),
    });
    assert.equal(okRes.ok, true);
    assert.equal(ranCmd, GIT_WINGET_COMMAND);

    const activity = readActivity(dir);
    assert.equal(activity.length, 1);
    assert.equal(activity[0].eventType, 'tool.installed');
    assert.match(activity[0].detail, /Installed Git/);
  });
});

test('guided setup includes skippable Git step when Git is missing and has zero banned jargon', () => {
  const missingState = createInitialWizardState({ helpers: [], gitAvailable: false });
  assert.equal(missingState.showGitStep, true);
  assert.equal(missingState.gitAvailable, false);

  const readyState = createInitialWizardState({ helpers: [], gitAvailable: true });
  assert.equal(readyState.showGitStep, false);
  assert.equal(readyState.gitAvailable, true);

  for (const val of Object.values(WIZARD_COPY.gitStep)) {
    if (typeof val === 'string') {
      assert.deepEqual(findBannedJargon(val), [], `Banned jargon in gitStep: ${val}`);
    }
  }
});

test('NodeRuntime.cs error-dialog message selection (early exit vs timeout) and collapsible technical details', async () => {
  const csPath = path.resolve('desktop', 'NodeRuntime.cs');
  const cs = await fs.readFile(csPath, 'utf8');
  assert.ok(cs.includes('Show technical details'));
  assert.ok(cs.includes('Hide technical details'));
  assert.ok(cs.includes('Open log folder'));
  assert.ok(cs.includes('Copy details'));
  assert.ok(cs.includes('Visible = false'));
  assert.ok(cs.includes('ReadOnly = true'));

  if (process.platform !== 'win32') return;

  await withTempDir('jk-dialog-sel-', async (tmpDir) => {
    const runnerCs = path.join(tmpDir, 'Runner.cs');
    const runnerExe = path.join(tmpDir, 'Runner.exe');
    const src = `
using System;
static class Runner {
    static void Assert(bool cond, string msg) { if (!cond) throw new Exception(msg); }
    static int Main() {
        var profile = @"C:\\Users\\Alice";
        var stack = "[server] C:\\\\Users\\\\Alice\\\\Desktop\\\\Jackalope\\\\src\\\\git-workspace.mjs:22\\n" +
                    "[server] Error: Git is not installed in C:\\\\Users\\\\Alice\\\\project\\n" +
                    "[server]     at hasOwnRepository (file:///C:/Users/Alice/app/src/git-workspace.mjs:28:11)";

        var early = NodeRuntime.DescribeServerStartFailure(true, 1, stack, profile);
        Assert(early.ExitedEarly, "early.ExitedEarly");
        Assert(early.Heading == "Jackalope's server stopped while starting", "early.Heading: " + early.Heading);
        Assert(early.ReasonLine == "Error: Git is not installed in %USERPROFILE%\\\\project", "early.ReasonLine: " + early.ReasonLine);
        Assert(!early.Explanation.Contains("did not respond in time"), "early must not say did not respond in time");
        Assert(!early.Explanation.Contains("Alice"), "early must redact user profile");
        Assert(early.Explanation.Contains("Error: Git is not installed in %USERPROFILE%\\\\project"), "early explanation includes reason");

        var earlyNoError = NodeRuntime.DescribeServerStartFailure(true, 1, "random log line", profile);
        Assert(earlyNoError.Heading == "Jackalope's server stopped while starting", "earlyNoError heading");
        Assert(earlyNoError.ReasonLine == "", "earlyNoError empty reason");
        Assert(!earlyNoError.Explanation.Contains("did not respond in time"), "earlyNoError must not say timeout");

        var timeout = NodeRuntime.DescribeServerStartFailure(false, null, "", profile);
        Assert(!timeout.ExitedEarly, "timeout.ExitedEarly");
        Assert(timeout.Explanation.Contains("did not respond in time"), "timeout explanation: " + timeout.Explanation);
        return 0;
    }
}
`;
    await fs.writeFile(runnerCs, src, 'utf8');
    const csc = path.join(process.env.SystemRoot || 'C:\\Windows', 'Microsoft.NET', 'Framework64', 'v4.0.30319', 'csc.exe');
    const webView2Dll = path.resolve('desktop', 'packages', 'Microsoft.Web.WebView2', 'lib', 'net45', 'Microsoft.Web.WebView2.Core.dll');
    const refs = [
      '/r:System.Windows.Forms.dll',
      '/r:System.Drawing.dll',
    ];
    // Compile NodeRuntime.cs without requiring WebView2 if packages aren't restored yet by checking existence
    try {
      await fs.access(webView2Dll);
      refs.push(`/r:${webView2Dll}`);
    } catch {
      // Fallback: build a tiny stub for CoreWebView2Environment so test works without NuGet restore
      const wv2Stub = path.join(tmpDir, 'Wv2Stub.cs');
      await fs.writeFile(wv2Stub, 'namespace Microsoft.Web.WebView2.Core { public static class CoreWebView2Environment { public static string GetAvailableBrowserVersionString() { return "120.0"; } } }\n', 'utf8');
      refs.push(wv2Stub);
    }
    execFileSync(csc, ['/nologo', '/target:exe', `/out:${runnerExe}`, ...refs, csPath, runnerCs], {
      stdio: 'pipe',
      windowsHide: true,
    });
    execFileSync(runnerExe, [], { stdio: 'pipe', windowsHide: true });
  });
});
