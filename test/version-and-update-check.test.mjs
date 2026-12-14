import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  APP_VERSION,
  detectInstallInfo,
  formatAboutDetails,
  formatGitUpdateCommands,
  readAppVersion,
  redactUserProfile,
} from '../src/version.mjs';
import {
  CHECK_INTERVAL_MS,
  RELEASES_API_URL,
  compareSemver,
  createUpdateChecker,
  excerptReleaseNotes,
  isNewerVersion,
  parseStableSemver,
  readUpdateCache,
} from '../src/update-check.mjs';
import { startWorkspace } from '../src/server.mjs';

async function withTempDir(prefix, fn) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
  try {
    return await fn(dir);
  } finally {
    await fs.rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
}

function fakeJsonResponse(body, { ok = true, status = 200 } = {}) {
  return {
    ok,
    status,
    async json() { return body; },
  };
}

test('semver comparison handles numeric segments and rejects pre-releases', () => {
  assert.equal(compareSemver('0.2.0', '0.3.0'), -1);
  assert.equal(isNewerVersion('0.3.0', '0.2.0'), true);
  assert.equal(compareSemver('0.10.0', '0.9.0'), 1);
  assert.equal(isNewerVersion('0.10.0', '0.9.0'), true);
  assert.equal(isNewerVersion('0.9.0', '0.10.0'), false);
  assert.equal(compareSemver('v1.2.3', '1.2.3'), 0);
  assert.equal(isNewerVersion('0.2.0', '0.2.0'), false);

  // Pre-releases are ignored by parseStableSemver
  assert.equal(parseStableSemver('0.3.0-beta.1'), null);
  assert.equal(parseStableSemver('v0.3.0-rc.1'), null);
  assert.equal(isNewerVersion('0.3.0-beta.1', '0.2.0'), false);
});

test('update check ignores drafts, pre-releases, and pre-release tags', async () => {
  await withTempDir('jk-upd-pre-', async (dir) => {
    const cacheFile = path.join(dir, 'update-check.json');
    let payload = { tag_name: 'v0.3.0', draft: true, prerelease: false, html_url: 'https://github.com/Thoughtformer/jackalope/releases/tag/v0.3.0', body: 'Draft' };
    const checker = createUpdateChecker({
      currentVersion: '0.2.0',
      cacheFile,
      fetchFn: async () => fakeJsonResponse(payload),
    });

    let res = await checker.check({ enabled: true, force: true });
    assert.equal(res.updateAvailable, false);
    assert.equal(res.showNotice, false);

    payload = { tag_name: 'v0.3.0', draft: false, prerelease: true, html_url: 'https://github.com/Thoughtformer/jackalope/releases/tag/v0.3.0', body: 'Pre' };
    res = await checker.check({ enabled: true, force: true });
    assert.equal(res.updateAvailable, false);
    assert.equal(res.showNotice, false);

    payload = { tag_name: 'v0.3.0-rc.1', draft: false, prerelease: false, html_url: 'https://github.com/Thoughtformer/jackalope/releases/tag/v0.3.0-rc.1', body: 'RC' };
    res = await checker.check({ enabled: true, force: true });
    assert.equal(res.updateAvailable, false);
    assert.equal(res.showNotice, false);
  });
});

test('update check enforces 24-hour throttle, sends only User-Agent with no auth, and caches result', async () => {
  await withTempDir('jk-upd-throttle-', async (dir) => {
    const cacheFile = path.join(dir, 'update-check.json');
    let clock = Date.parse('2026-12-13T12:00:00.000Z');
    const calls = [];
    const checker = createUpdateChecker({
      currentVersion: '0.2.0',
      cacheFile,
      now: () => clock,
      fetchFn: async (url, init) => {
        calls.push({ url, init });
        return fakeJsonResponse({
          tag_name: 'v0.3.0',
          draft: false,
          prerelease: false,
          html_url: 'https://github.com/Thoughtformer/jackalope/releases/tag/v0.3.0',
          body: Array.from({ length: 25 }, (_, i) => `Line ${i + 1}`).join('\n'),
        });
      },
    });

    const first = await checker.check({ enabled: true });
    assert.equal(calls.length, 1);
    assert.equal(calls[0].url, RELEASES_API_URL);
    assert.equal(calls[0].init.method, 'GET');
    assert.equal(calls[0].init.headers['User-Agent'], 'Jackalope/0.2.0');
    assert.equal('Authorization' in calls[0].init.headers, false);
    assert.equal('authorization' in calls[0].init.headers, false);
    assert.equal(first.checked, true);
    assert.equal(first.updateAvailable, true);
    assert.equal(first.showNotice, true);
    assert.equal(first.latestVersion, '0.3.0');
    assert.equal(first.releaseNotes.split('\n').length, 15);

    // Within 24h: throttled, zero extra requests
    clock += CHECK_INTERVAL_MS - 1000;
    const second = await checker.check({ enabled: true });
    assert.equal(calls.length, 1);
    assert.equal(second.throttled, true);
    assert.equal(second.showNotice, true);

    // After 24h: performs a fresh request
    clock += 2000;
    const third = await checker.check({ enabled: true });
    assert.equal(calls.length, 2);
    assert.equal(third.checked, true);

    const saved = readUpdateCache(cacheFile);
    assert.equal(saved.latestTag, 'v0.3.0');
    assert.equal(saved.releaseUrl, 'https://github.com/Thoughtformer/jackalope/releases/tag/v0.3.0');
  });
});

test('update check fails silently on timeout, 403 rate limit, and malformed JSON', async () => {
  await withTempDir('jk-upd-fail-', async (dir) => {
    const cacheFile = path.join(dir, 'update-check.json');

    // Timeout / abort error
    const timeoutChecker = createUpdateChecker({
      currentVersion: '0.2.0',
      cacheFile,
      fetchFn: async () => {
        const err = new Error('The operation was aborted due to timeout');
        err.name = 'TimeoutError';
        throw err;
      },
    });
    const r1 = await timeoutChecker.check({ enabled: true });
    assert.equal(r1.failed, true);
    assert.equal(r1.checked, false);
    assert.equal(r1.showNotice, false);

    // 403 rate limit
    const rateLimitChecker = createUpdateChecker({
      currentVersion: '0.2.0',
      cacheFile,
      fetchFn: async () => fakeJsonResponse({ message: 'API rate limit exceeded' }, { ok: false, status: 403 }),
    });
    const r2 = await rateLimitChecker.check({ enabled: true });
    assert.equal(r2.failed, true);
    assert.equal(r2.showNotice, false);

    // Malformed JSON
    const badJsonChecker = createUpdateChecker({
      currentVersion: '0.2.0',
      cacheFile,
      fetchFn: async () => ({
        ok: true,
        status: 200,
        async json() { throw new SyntaxError('Unexpected token < in JSON'); },
      }),
    });
    const r3 = await badJsonChecker.check({ enabled: true });
    assert.equal(r3.failed, true);
    assert.equal(r3.showNotice, false);
  });
});

test('toggle off makes zero requests even when forced', async () => {
  await withTempDir('jk-upd-off-', async (dir) => {
    const cacheFile = path.join(dir, 'update-check.json');
    let calls = 0;
    const checker = createUpdateChecker({
      currentVersion: '0.2.0',
      cacheFile,
      fetchFn: async () => { calls += 1; return fakeJsonResponse({ tag_name: 'v0.3.0' }); },
    });

    const r1 = await checker.check({ enabled: false });
    const r2 = await checker.check({ enabled: false, force: true });
    assert.equal(calls, 0);
    assert.equal(r1.disabled, true);
    assert.equal(r2.disabled, true);
  });
});

test('dismissed version stays hidden until a newer version appears', async () => {
  await withTempDir('jk-upd-dismiss-', async (dir) => {
    const cacheFile = path.join(dir, 'update-check.json');
    let tag = 'v0.3.0';
    const checker = createUpdateChecker({
      currentVersion: '0.2.0',
      cacheFile,
      fetchFn: async () => fakeJsonResponse({
        tag_name: tag,
        draft: false,
        prerelease: false,
        html_url: `https://github.com/Thoughtformer/jackalope/releases/tag/${tag}`,
        body: 'Notes',
      }),
    });

    let res = await checker.check({ enabled: true, force: true });
    assert.equal(res.showNotice, true);

    const afterDismiss = checker.dismiss('0.3.0');
    assert.equal(afterDismiss.showNotice, false);
    assert.equal(afterDismiss.dismissedVersion, '0.3.0');

    // Re-checking the same version stays hidden
    res = await checker.check({ enabled: true, force: true });
    assert.equal(res.updateAvailable, true);
    assert.equal(res.showNotice, false);

    // Newer version (0.4.0) shows again
    tag = 'v0.4.0';
    res = await checker.check({ enabled: true, force: true });
    assert.equal(res.updateAvailable, true);
    assert.equal(res.showNotice, true);
    assert.equal(res.latestVersion, '0.4.0');
  });
});

test('install-type detection distinguishes git clone from release ZIP', async () => {
  await withTempDir('jk-install-detect-', async (dir) => {
    const zipDir = path.join(dir, 'zip-install');
    const gitDir = path.join(dir, 'git-install');
    await fs.mkdir(zipDir, { recursive: true });
    await fs.mkdir(path.join(gitDir, '.git'), { recursive: true });

    const zipInfo = await detectInstallInfo(zipDir);
    assert.equal(zipInfo.type, 'zip');
    assert.equal(zipInfo.repoPath, null);
    assert.equal(zipInfo.commit, null);
    assert.equal(zipInfo.branch, null);

    const gitInfo = await detectInstallInfo(gitDir, {
      execGit: async (_root, args) => (args.includes('--short') ? 'abc1234' : 'main'),
    });
    assert.equal(gitInfo.type, 'git');
    assert.equal(gitInfo.repoPath, path.resolve(gitDir));
    assert.equal(gitInfo.commit, 'abc1234');
    assert.equal(gitInfo.branch, 'main');

    const cmds = formatGitUpdateCommands('C:\\Projects\\J.A.C.K.A.L.O.P.E');
    assert.deepEqual(cmds, [
      'git -C C:\\Projects\\J.A.C.K.A.L.O.P.E checkout main',
      'git -C C:\\Projects\\J.A.C.K.A.L.O.P.E pull --ff-only origin main',
      'pwsh -NoProfile -File C:\\Projects\\J.A.C.K.A.L.O.P.E\\desktop\\build.ps1',
    ]);
  });
});

test('Copy details redacts user profile paths to %USERPROFILE% with no usernames or tokens', () => {
  const userProfile = 'C:\\Users\\JaneDoe';
  const redacted = redactUserProfile(
    'C:\\Users\\JaneDoe\\AppData\\Local\\Jackalope and c:/users/janedoe/.mux',
    userProfile,
    'win32',
  );
  assert.equal(redacted, '%USERPROFILE%\\AppData\\Local\\Jackalope and %USERPROFILE%/.mux');
  assert.equal(redacted.toLowerCase().includes('janedoe'), false);

  const text = formatAboutDetails({
    version: '0.2.0',
    install: { type: 'git', branch: 'main', commit: 'deadbee' },
    nodeVersion: 'v24.0.0',
    herdrVersion: '0.1.21',
    settingsDir: 'C:\\Users\\JaneDoe\\Projects\\jackalope\\.jackalope',
    backupsDir: 'C:\\Users\\JaneDoe\\.mux',
    userDataDir: 'C:\\Users\\JaneDoe\\AppData\\Local\\Jackalope',
  }, { userProfile, platform: 'win32' });

  assert.ok(text.includes('Jackalope: v0.2.0'));
  assert.ok(text.includes('Install: git clone (main @ deadbee)'));
  assert.ok(text.includes('Node: v24.0.0'));
  assert.ok(text.includes('herdr-core: 0.1.21'));
  assert.ok(text.includes('Settings folder: %USERPROFILE%\\Projects\\jackalope\\.jackalope'));
  assert.ok(text.includes('Backups folder: %USERPROFILE%\\.mux'));
  assert.ok(text.includes('App data folder: %USERPROFILE%\\AppData\\Local\\Jackalope'));
  assert.equal(text.toLowerCase().includes('janedoe'), false);
});

test('version-drift guard: package.json is the single source of truth across codebase', async () => {
  const pkg = JSON.parse(await fs.readFile(path.resolve('package.json'), 'utf8'));
  assert.equal(APP_VERSION, pkg.version);
  assert.equal(readAppVersion(), pkg.version);

  const filesToCheck = [
    'src/server.mjs',
    'src/providers.mjs',
    'public/app.mjs',
    'desktop/package-release.ps1',
    'docs/WELCOME.md',
  ];
  const literalVersion = new RegExp(`['"\`]${pkg.version.replace(/\./g, '\\.')}['"\`]`);
  for (const rel of filesToCheck) {
    const content = await fs.readFile(path.resolve(rel), 'utf8');
    assert.equal(
      literalVersion.test(content),
      false,
      `${rel} must not hardcode Jackalope version "${pkg.version}"`,
    );
  }

  const welcomeDoc = await fs.readFile(path.resolve('docs/WELCOME.md'), 'utf8');
  assert.equal(/\bVersion\s+\d+\.\d+/i.test(welcomeDoc), false, 'docs/WELCOME.md must not hardcode a release version');

  const releaseScript = await fs.readFile(path.resolve('desktop/package-release.ps1'), 'utf8');
  assert.ok(releaseScript.includes('package.json'), 'desktop/package-release.ps1 must read version from package.json');
  assert.ok(releaseScript.includes('jackalope-v$version-win-x64.zip'), 'desktop/package-release.ps1 must version the ZIP name');
});

test('server /api/about and app.updateCheck / app.dismissUpdate work end-to-end with injected fetch and temp dirs', async () => {
  await withTempDir('jk-srv-upd-', async (dir) => {
    const workspaceRoot = path.join(dir, 'workspace');
    const stateDirectory = path.join(dir, 'state');
    const muxAccountsFile = path.join(dir, 'mux', 'accounts.toml');
    const updateCacheFile = path.join(dir, 'appdata', 'update-check.json');
    const fakeZipAppRoot = path.join(dir, 'zip-app');
    await fs.mkdir(workspaceRoot, { recursive: true });
    await fs.mkdir(stateDirectory, { recursive: true });
    await fs.mkdir(path.dirname(muxAccountsFile), { recursive: true });
    await fs.mkdir(fakeZipAppRoot, { recursive: true });

    let fetchCount = 0;
    const runtime = await startWorkspace({
      port: 0,
      workspaceRoot,
      stateDirectory,
      muxAccountsFile,
      appRoot: fakeZipAppRoot,
      updateCacheFile,
      updateFetch: async () => {
        fetchCount += 1;
        return fakeJsonResponse({
          tag_name: 'v9.9.9',
          draft: false,
          prerelease: false,
          html_url: 'https://github.com/Thoughtformer/jackalope/releases/tag/v9.9.9',
          body: 'Highlights\n- Faster startup\n- Better updates',
        });
      },
      adapters: { discoverProviders: async () => [] },
    });

    try {
      const headers = {
        'x-jackalope-token': runtime.token,
        'content-type': 'application/json',
        origin: runtime.origin,
      };

      const aboutRes = await fetch(`${runtime.origin}/api/about`, {
        headers: { 'x-jackalope-token': runtime.token },
      });
      assert.equal(aboutRes.status, 200);
      const about = await aboutRes.json();
      assert.equal(about.version, APP_VERSION);
      assert.equal(about.install.type, 'zip');
      assert.equal(about.nodeVersion, process.version);
      assert.equal(about.settingsDir, stateDirectory);
      assert.equal(about.backupsDir, path.dirname(muxAccountsFile));
      assert.ok(about.copyText.includes(`Jackalope: v${APP_VERSION}`));

      // Initial check hits injected fetch once
      const checkRes = await fetch(`${runtime.origin}/api/control`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ action: 'app.updateCheck' }),
      });
      const { result: checkData } = await checkRes.json();
      assert.equal(fetchCount, 1);
      assert.equal(checkData.updateAvailable, true);
      assert.equal(checkData.showNotice, true);
      assert.equal(checkData.latestVersion, '9.9.9');
      assert.equal(excerptReleaseNotes(checkData.releaseNotes), 'Highlights\n- Faster startup\n- Better updates');

      // Dismiss hides the notice
      const dismissRes = await fetch(`${runtime.origin}/api/control`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ action: 'app.dismissUpdate', version: '9.9.9' }),
      });
      const { result: dismissData } = await dismissRes.json();
      assert.equal(dismissData.showNotice, false);

      // Turning off checkForUpdates makes zero requests even with force: true
      await fetch(`${runtime.origin}/api/control`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ action: 'preference.save', preferences: { checkForUpdates: false } }),
      });
      const offRes = await fetch(`${runtime.origin}/api/control`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ action: 'app.updateCheck', force: true }),
      });
      const { result: offData } = await offRes.json();
      assert.equal(fetchCount, 1);
      assert.equal(offData.disabled, true);
      assert.equal(offData.enabled, false);
    } finally {
      await runtime.close();
    }
  });
});
