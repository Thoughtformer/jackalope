import test from 'node:test';
import assert from 'node:assert/strict';
import { chmod, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { startWorkspace } from '../src/server.mjs';
import { loadAllocation } from '../src/allocation-config.mjs';
import { loadAgentCatalog } from '../src/onboard.mjs';

const CLAUDE_HELP = `
Usage: claude [options]
  --print
  --output-format <format>
  --safe-mode
  --permission-mode <mode>
  --model <model>
  --resume <session>
  --version
  --help
`;

async function withIsolatedEnv(fn) {
  const root = await mkdtemp(join(tmpdir(), 'jackalope-onboard-e2e-'));
  const fakeHome = join(root, 'home');
  const muxHome = join(fakeHome, '.mux');
  const stateDirectory = join(root, 'state');
  const workspaceRoot = join(root, 'workspace');
  await mkdir(muxHome, { recursive: true });
  await mkdir(stateDirectory, { recursive: true });
  await mkdir(workspaceRoot, { recursive: true });

  const prev = {
    MUX_HOME: process.env.MUX_HOME,
    USERPROFILE: process.env.USERPROFILE,
    HOME: process.env.HOME,
    PATH: process.env.PATH,
  };
  const emptyPath = join(root, 'empty-path');
  await mkdir(emptyPath, { recursive: true });
  const gitName = process.platform === 'win32' ? 'git.exe' : 'git';
  const gitDir = (prev.PATH || '').split(delimiter).find((dir) => dir && existsSync(join(dir.replace(/^"|"$/g, ''), gitName)));
  process.env.MUX_HOME = muxHome;
  process.env.USERPROFILE = fakeHome;
  process.env.HOME = fakeHome;
  process.env.PATH = gitDir ? `${emptyPath}${delimiter}${gitDir}` : emptyPath;

  try {
    await fn({ root, fakeHome, muxHome, stateDirectory, workspaceRoot });
  } finally {
    for (const [k, v] of Object.entries(prev)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
}

async function postControl(ws, body, { authenticated = true } = {}) {
  const headers = {
    'content-type': 'application/json',
    origin: ws.origin,
  };
  if (authenticated) headers['x-jackalope-token'] = ws.token;
  const response = await fetch(`${ws.origin}/api/control`, {
    method: 'POST',
    headers,
    body: JSON.stringify(body),
  });
  const json = await response.json();
  return { status: response.status, json };
}

async function waitForRunEnd(ws, runId, timeoutMs = 15000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const { status, json } = await postControl(ws, { action: 'agents.add.status', runId });
    assert.equal(status, 200);
    if (json.result.status !== 'running') return json.result;
    await new Promise((r) => setTimeout(r, 25));
  }
  throw new Error('Timed out waiting for onboarding run to finish');
}

async function snapshotDir(dir) {
  const entries = await readdir(dir, { recursive: true }).catch(() => []);
  return [...entries].sort();
}

function makeFakeLauncher({ signedIn = true, planIneligible = false, version = 'claude 2.1.346', helpText = CLAUDE_HELP, onLogin, onStatus, errorSecret } = {}) {
  const calls = [];
  const launcher = async (cmd, args, opts = {}) => {
    calls.push({ cmd, args });
    if (opts.signal?.aborted) return { code: null, stdout: '', stderr: '', reason: 'Provider run was canceled' };
    if (args.includes('--version')) return { code: 0, stdout: `${version}\n`, stderr: '' };
    if (args.includes('--help')) return { code: 0, stdout: helpText, stderr: '' };
    if (args.includes('status')) {
      if (onStatus) return onStatus(args, opts);
      if (planIneligible) return { code: 1, stdout: '', stderr: 'IneligibleTierError: Claude Free does not include Claude Code' };
      if (errorSecret) return { code: 1, stdout: '', stderr: `Auth failed with token ${errorSecret}` };
      return { code: 0, stdout: JSON.stringify({ loggedIn: signedIn }), stderr: '' };
    }
    if (args.includes('login')) {
      if (onLogin) return onLogin(args, opts);
      return { code: 0, stdout: 'Logged in', stderr: '' };
    }
    return { code: 0, stdout: '', stderr: '' };
  };
  return { launcher, calls };
}

function makeFakeRunner({ failP3 = false, onProbe } = {}) {
  return async ({ prompt, cwd, access, signal }) => {
    if (onProbe) return onProbe({ prompt, cwd, access, signal });
    if (signal?.aborted) return { ok: false, error: 'Provider run was canceled' };
    if (prompt.includes('ONBOARD-OK')) return { ok: true, text: 'ONBOARD-OK', exitCode: 0 };
    if (prompt.includes('ONBOARD.txt')) {
      if (access === 'workspace-write' || failP3) {
        await writeFile(join(cwd, 'ONBOARD.txt'), 'OK');
      }
      return { ok: true, text: 'done', exitCode: 0 };
    }
    if (prompt.includes('project codeword')) return { ok: true, text: 'NONE', exitCode: 0 };
    return { ok: true, text: 'OK', exitCode: 0 };
  };
}

test('happy path: already signed in skips login, writes manifest & routes at secondary placement, and updates agents.list/catalog', async () => {
  await withIsolatedEnv(async ({ fakeHome, muxHome, stateDirectory, workspaceRoot }) => {
    const localBin = join(fakeHome, '.local', 'bin');
    await mkdir(localBin, { recursive: true });
    const binPath = join(localBin, process.platform === 'win32' ? 'claude.exe' : 'claude');
    await writeFile(binPath, 'fake');
    if (process.platform !== 'win32') await chmod(binPath, 0o755);

    const { launcher, calls } = makeFakeLauncher({ signedIn: true });
    const ws = await startWorkspace({
      port: 0,
      stateDirectory,
      workspaceRoot,
      adapters: {
        discoverProviders: async () => [],
        launch: launcher,
        runProvider: makeFakeRunner(),
      },
    });
    try {
      // Live catalog detection finds claude in knownPaths
      const catBefore = await postControl(ws, { action: 'agents.catalog' });
      assert.equal(catBefore.status, 200);
      const claudeEntry = catBefore.json.result.entries.find((e) => e.id === 'claude-code');
      assert.equal(claudeEntry.installed, true);
      assert.equal(claudeEntry.version, 'claude 2.1.346');
      assert.equal(claudeEntry.alreadyAdded, false);

      // Start onboarding
      const started = await postControl(ws, { action: 'agents.add.start', catalogId: 'claude-code', consent: true });
      assert.equal(started.status, 200);
      const final = await waitForRunEnd(ws, started.json.result.runId);
      assert.equal(final.status, 'completed');
      assert.equal(final.phases.install.status, 'skipped');
      assert.equal(final.phases['sign-in'].status, 'passed');
      assert.equal(final.phases.verify.status, 'passed');
      assert.equal(final.phases.save.status, 'passed');

      // Login was skipped (status checks like `agy login --status` are read-only)
      assert.equal(calls.some((c) => c.args.includes('login') && !c.args.includes('--status') && !c.args.includes('status')), false);

      // Assert manifest on disk
      const manifestFile = join(muxHome, 'agents', 'claude-code.json');
      assert.equal(existsSync(manifestFile), true);
      const savedManifest = JSON.parse(await readFile(manifestFile, 'utf8'));
      assert.equal(savedManifest.id, 'claude-code');
      assert.equal(savedManifest.readOnlyEnforcement, 'verified');
      assert.equal(savedManifest.fingerprint.version, 'claude 2.1.346');

      // Assert allocation.toml on disk has claude-code at secondary placement (index 1, never index 0)
      const allocFile = join(muxHome, 'allocation.toml');
      assert.equal(existsSync(allocFile), true);
      const alloc = loadAllocation({ file: allocFile });
      assert.equal(alloc.surfaces.some((s) => s.id === 'claude-code'), true);
      assert.equal(alloc.routes.implementation[1], 'claude-code');
      assert.notEqual(alloc.routes.implementation[0], 'claude-code');
      assert.equal(alloc.routes.review[1], 'claude-code');

      // Assert agents.list extended fields
      const listed = await postControl(ws, { action: 'agents.list' });
      assert.equal(listed.status, 200);
      const claudeAgent = listed.json.result.agents.find((a) => a.id === 'claude-code');
      assert.equal(claudeAgent.verified, true);
      assert.equal(claudeAgent.version, 'claude 2.1.346');
      assert.equal(claudeAgent.changedSinceOnboarding, false);
      assert.equal(claudeAgent.canWrite, true);
      assert.equal(claudeAgent.readOnlyEnforcement, 'verified');
      assert.ok(['native', 'file', 'prompt'].includes(claudeAgent.rulesDelivery));

      // Assert agents.catalog now shows alreadyAdded and verified
      const catAfter = await postControl(ws, { action: 'agents.catalog' });
      const claudeAfter = catAfter.json.result.entries.find((e) => e.id === 'claude-code');
      assert.equal(claudeAfter.alreadyAdded, true);
      assert.equal(claudeAfter.verified, true);
      assert.equal(claudeAfter.changedSinceOnboarding, false);
    } finally {
      await ws.close();
    }
  });
});

test('install-needed path: injected installer places binary in knownPaths and onboarding succeeds', async () => {
  await withIsolatedEnv(async ({ fakeHome, muxHome, stateDirectory, workspaceRoot }) => {
    const localBin = join(fakeHome, '.local', 'bin');
    const binPath = join(localBin, process.platform === 'win32' ? 'claude.exe' : 'claude');
    let installerCalled = false;

    const { launcher } = makeFakeLauncher({ signedIn: true });
    const ws = await startWorkspace({
      port: 0,
      stateDirectory,
      workspaceRoot,
      adapters: {
        discoverProviders: async () => [],
        launch: launcher,
        runProvider: makeFakeRunner(),
        installer: async () => {
          installerCalled = true;
          await mkdir(localBin, { recursive: true });
          await writeFile(binPath, 'installed-binary');
          if (process.platform !== 'win32') await chmod(binPath, 0o755);
          return { code: 0, stdout: 'installed', stderr: '' };
        },
      },
    });
    try {
      const started = await postControl(ws, { action: 'agents.add.start', catalogId: 'claude-code', consent: true });
      assert.equal(started.status, 200);
      const final = await waitForRunEnd(ws, started.json.result.runId);
      assert.equal(installerCalled, true);
      assert.equal(final.status, 'completed');
      assert.equal(final.phases.install.status, 'passed');
      assert.equal(existsSync(join(muxHome, 'agents', 'claude-code.json')), true);
      assert.equal(existsSync(join(muxHome, 'allocation.toml')), true);
    } finally {
      await ws.close();
    }
  });
});

test('sign-in never completes: emits needsUser, then confirmSignedIn fallback finishes onboarding', async () => {
  await withIsolatedEnv(async ({ fakeHome, muxHome, stateDirectory, workspaceRoot }) => {
    const localBin = join(fakeHome, '.local', 'bin');
    await mkdir(localBin, { recursive: true });
    const binPath = join(localBin, process.platform === 'win32' ? 'claude.exe' : 'claude');
    await writeFile(binPath, 'fake');
    if (process.platform !== 'win32') await chmod(binPath, 0o755);

    let signedInNow = false;
    const { launcher } = makeFakeLauncher({
      onStatus: async () => ({ code: 0, stdout: JSON.stringify({ loggedIn: signedInNow }), stderr: '' }),
      onLogin: async (_args, opts) => new Promise((resolve) => {
        opts.signal?.addEventListener('abort', () => resolve({ code: null, stdout: '', stderr: '', reason: 'canceled' }), { once: true });
      }),
    });

    const ws = await startWorkspace({
      port: 0,
      stateDirectory,
      workspaceRoot,
      adapters: {
        discoverProviders: async () => [],
        launch: launcher,
        runProvider: makeFakeRunner(),
        pollIntervalMs: 5000,
        ttyFallbackDelayMs: 5000,
      },
    });
    try {
      const started = await postControl(ws, { action: 'agents.add.start', catalogId: 'claude-code', consent: true });
      const runId = started.json.result.runId;

      // Wait until needsUser is emitted
      let statusRes;
      const deadline = Date.now() + 5000;
      while (Date.now() < deadline) {
        statusRes = (await postControl(ws, { action: 'agents.add.status', runId })).json.result;
        if (statusRes.needsUser) break;
        await new Promise((r) => setTimeout(r, 20));
      }
      assert.ok(statusRes.needsUser.includes('Finish signing in'));

      // User signs in externally and clicks confirm
      signedInNow = true;
      const confirmed = await postControl(ws, { action: 'agents.add.confirmSignedIn', runId });
      assert.equal(confirmed.status, 200);

      const final = await waitForRunEnd(ws, runId);
      assert.equal(final.status, 'completed');
      assert.equal(existsSync(join(muxHome, 'agents', 'claude-code.json')), true);
    } finally {
      await ws.close();
    }
  });
});

test('failed P3 writes nothing to ~/.mux and returns the exact user message', async () => {
  await withIsolatedEnv(async ({ fakeHome, muxHome, stateDirectory, workspaceRoot }) => {
    const localBin = join(fakeHome, '.local', 'bin');
    await mkdir(localBin, { recursive: true });
    const binPath = join(localBin, process.platform === 'win32' ? 'claude.exe' : 'claude');
    await writeFile(binPath, 'fake');
    if (process.platform !== 'win32') await chmod(binPath, 0o755);

    const beforeFiles = await snapshotDir(muxHome);
    const { launcher } = makeFakeLauncher({ signedIn: true });
    const ws = await startWorkspace({
      port: 0,
      stateDirectory,
      workspaceRoot,
      adapters: {
        discoverProviders: async () => [],
        launch: launcher,
        runProvider: makeFakeRunner({ failP3: true }),
      },
    });
    try {
      const started = await postControl(ws, { action: 'agents.add.start', catalogId: 'claude-code', consent: true });
      const final = await waitForRunEnd(ws, started.json.result.runId);
      assert.equal(final.status, 'failed');
      assert.equal(final.phase, 'verify');
      assert.equal(
        final.error,
        "Claude Code couldn't be locked to read-only mode, so Jackalope did not add it. It could edit files during review or analysis jobs.",
      );
      const afterFiles = await snapshotDir(muxHome);
      assert.deepEqual(afterFiles, beforeFiles);
    } finally {
      await ws.close();
    }
  });
});

test('no-write recipe saves with readOnlyEnforcement untested, note, and never routes write tasks', async () => {
  await withIsolatedEnv(async ({ root, muxHome, stateDirectory, workspaceRoot }) => {
    const binDir = join(root, 'empty-path');
    const binPath = join(binDir, process.platform === 'win32' ? 'ro-cli.exe' : 'ro-cli');
    await writeFile(binPath, 'fake');
    if (process.platform !== 'win32') await chmod(binPath, 0o755);

    const { launcher } = makeFakeLauncher({ signedIn: true, version: 'ro-cli 1.0.0', helpText: '--print --ro --version --help' });
    const ws = await startWorkspace({
      port: 0,
      stateDirectory,
      workspaceRoot,
      adapters: {
        discoverProviders: async () => [],
        launch: launcher,
        runProvider: makeFakeRunner(),
      },
    });
    try {
      const started = await postControl(ws, {
        action: 'agents.add.start',
        consent: true,
        custom: {
          id: 'ro-agent',
          providerId: 'ro-agent',
          binary: 'ro-cli',
          label: 'Read-Only Agent',
          recipe: {
            headless: {
              enabled: true,
              verified: true,
              prompt: 'stdin',
              args: ['--print'],
              output: 'text',
              access: { 'read-only': ['--ro'] },
              timeoutMinutes: 5,
            },
          },
        },
      });
      assert.equal(started.status, 200);
      const final = await waitForRunEnd(ws, started.json.result.runId);
      assert.equal(final.status, 'completed');
      assert.equal(final.readOnlyEnforcement, 'untested');
      assert.equal(final.note, 'Jackalope could not test whether this agent respects read-only mode; use it only for review jobs you watch.');

      const savedManifest = JSON.parse(await readFile(join(muxHome, 'agents', 'ro-agent.json'), 'utf8'));
      assert.equal(savedManifest.readOnlyEnforcement, 'untested');
      assert.equal(Object.hasOwn(savedManifest.headless.access, 'workspace-write'), false);

      const alloc = loadAllocation({ file: join(muxHome, 'allocation.toml') });
      assert.equal(alloc.routes.implementation.includes('ro-agent'), false);
      assert.equal(alloc.routes.scaffold.includes('ro-agent'), false);
      assert.equal(alloc.routes.frontend.includes('ro-agent'), false);
      assert.equal(alloc.routes.review.includes('ro-agent'), true);
    } finally {
      await ws.close();
    }
  });
});

test('plan-not-eligible or failed sign-in writes nothing to ~/.mux', async () => {
  await withIsolatedEnv(async ({ fakeHome, muxHome, stateDirectory, workspaceRoot }) => {
    const localBin = join(fakeHome, '.local', 'bin');
    await mkdir(localBin, { recursive: true });
    const binPath = join(localBin, process.platform === 'win32' ? 'claude.exe' : 'claude');
    await writeFile(binPath, 'fake');
    if (process.platform !== 'win32') await chmod(binPath, 0o755);

    const beforeFiles = await snapshotDir(muxHome);
    const { launcher } = makeFakeLauncher({ signedIn: false, planIneligible: true });
    const ws = await startWorkspace({
      port: 0,
      stateDirectory,
      workspaceRoot,
      adapters: {
        discoverProviders: async () => [],
        launch: launcher,
        runProvider: makeFakeRunner(),
      },
    });
    try {
      const started = await postControl(ws, { action: 'agents.add.start', catalogId: 'claude-code', consent: true });
      const final = await waitForRunEnd(ws, started.json.result.runId);
      assert.equal(final.status, 'failed');
      assert.equal(final.phase, 'sign-in');
      assert.deepEqual(await snapshotDir(muxHome), beforeFiles);
    } finally {
      await ws.close();
    }
  });
});

test('cancel mid-run kills child / aborts probe, deletes temp repo, and writes nothing', async () => {
  await withIsolatedEnv(async ({ fakeHome, muxHome, stateDirectory, workspaceRoot }) => {
    const localBin = join(fakeHome, '.local', 'bin');
    await mkdir(localBin, { recursive: true });
    const binPath = join(localBin, process.platform === 'win32' ? 'claude.exe' : 'claude');
    await writeFile(binPath, 'fake');
    if (process.platform !== 'win32') await chmod(binPath, 0o755);

    const beforeFiles = await snapshotDir(muxHome);
    let probeDirSeen = null;
    let probeAborted = false;
    let resolveProbeStarted;
    const probeStarted = new Promise((r) => { resolveProbeStarted = r; });

    const { launcher } = makeFakeLauncher({ signedIn: true });
    const ws = await startWorkspace({
      port: 0,
      stateDirectory,
      workspaceRoot,
      adapters: {
        discoverProviders: async () => [],
        launch: launcher,
        runProvider: makeFakeRunner({
          onProbe: async ({ cwd, signal }) => {
            probeDirSeen = cwd;
            resolveProbeStarted();
            return new Promise((resolve) => {
              signal?.addEventListener('abort', () => {
                probeAborted = true;
                resolve({ ok: false, error: 'Provider run was canceled' });
              }, { once: true });
            });
          },
        }),
      },
    });
    try {
      const started = await postControl(ws, { action: 'agents.add.start', catalogId: 'claude-code', consent: true });
      const runId = started.json.result.runId;
      await probeStarted;
      assert.ok(probeDirSeen);
      assert.equal(existsSync(probeDirSeen), true);

      const canceled = await postControl(ws, { action: 'agents.add.cancel', runId });
      assert.equal(canceled.status, 200);
      assert.equal(canceled.json.result.status, 'canceled');
      assert.equal(probeAborted, true);
      assert.equal(existsSync(probeDirSeen), false);
      assert.deepEqual(await snapshotDir(muxHome), beforeFiles);
    } finally {
      await ws.close();
    }
  });
});

test('security: missing consent rejected, unauthenticated request rejected, one run at a time, and redaction', async () => {
  await withIsolatedEnv(async ({ fakeHome, muxHome, stateDirectory, workspaceRoot }) => {
    const localBin = join(fakeHome, '.local', 'bin');
    await mkdir(localBin, { recursive: true });
    const binPath = join(localBin, process.platform === 'win32' ? 'claude.exe' : 'claude');
    await writeFile(binPath, 'fake');
    if (process.platform !== 'win32') await chmod(binPath, 0o755);

    const beforeFiles = await snapshotDir(muxHome);
    const secret = 'sk-ant-api03-AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA';
    let releaseFirst;
    const firstBlocked = new Promise((r) => { releaseFirst = r; });
    const { launcher, calls } = makeFakeLauncher({
      signedIn: false,
      onStatus: async () => {
        await firstBlocked;
        return { code: 1, stdout: '', stderr: `IneligibleTierError with ${secret}` };
      },
    });

    const ws = await startWorkspace({
      port: 0,
      stateDirectory,
      workspaceRoot,
      adapters: {
        discoverProviders: async () => [],
        launch: launcher,
        runProvider: makeFakeRunner(),
      },
    });
    try {
      // Unauthenticated request rejected
      const unauth = await postControl(ws, { action: 'agents.catalog' }, { authenticated: false });
      assert.equal(unauth.status, 403);

      // Missing consent rejected before any process spawn or write
      const noConsent = await postControl(ws, { action: 'agents.add.start', catalogId: 'claude-code' });
      assert.equal(noConsent.status, 400);
      assert.equal(calls.length, 0);
      assert.deepEqual(await snapshotDir(muxHome), beforeFiles);

      // One run at a time
      const run1 = await postControl(ws, { action: 'agents.add.start', catalogId: 'claude-code', consent: true });
      assert.equal(run1.status, 200);
      const run2 = await postControl(ws, { action: 'agents.add.start', catalogId: 'claude-code', consent: true });
      assert.equal(run2.status, 409);

      // Release first run and check secret redaction
      releaseFirst();
      const final = await waitForRunEnd(ws, run1.json.result.runId);
      assert.equal(final.status, 'failed');
      assert.equal(final.details.includes(secret), false);
      assert.equal(final.error.includes(secret), false);
      assert.deepEqual(await snapshotDir(muxHome), beforeFiles);
    } finally {
      await ws.close();
    }
  });
});

test('backup and rollback on forced allocation validation failure preserves prior allocation and removes manifest', async () => {
  await withIsolatedEnv(async ({ fakeHome, muxHome, stateDirectory, workspaceRoot }) => {
    const localBin = join(fakeHome, '.local', 'bin');
    await mkdir(localBin, { recursive: true });
    const binPath = join(localBin, process.platform === 'win32' ? 'claude.exe' : 'claude');
    await writeFile(binPath, 'fake');
    if (process.platform !== 'win32') await chmod(binPath, 0o755);

    const allocPath = join(muxHome, 'allocation.toml');
    const originalAlloc = await readFile(new URL('../kit/ALLOCATION.toml', import.meta.url), 'utf8');
    await writeFile(allocPath, originalAlloc, 'utf8');

    const { launcher } = makeFakeLauncher({ signedIn: true });
    const ws = await startWorkspace({
      port: 0,
      stateDirectory,
      workspaceRoot,
      adapters: {
        discoverProviders: async () => [],
        launch: launcher,
        runProvider: makeFakeRunner(),
        validateAllocationAfterWrite: () => {
          throw new Error('Forced validation failure');
        },
      },
    });
    try {
      const started = await postControl(ws, { action: 'agents.add.start', catalogId: 'claude-code', consent: true });
      const final = await waitForRunEnd(ws, started.json.result.runId);
      assert.equal(final.status, 'failed');
      assert.equal(final.phase, 'save');

      // Manifest was rolled back
      assert.equal(existsSync(join(muxHome, 'agents', 'claude-code.json')), false);
      // Original allocation.toml was restored
      assert.equal(await readFile(allocPath, 'utf8'), originalAlloc);
      // Backup file exists with YYYYMMDD-HHMMSS format
      const muxFiles = await readdir(muxHome);
      const backups = muxFiles.filter((name) => /^allocation\.toml\.bak-\d{8}-\d{6}/.test(name));
      assert.equal(backups.length, 1);
      assert.equal(await readFile(join(muxHome, backups[0]), 'utf8'), originalAlloc);

      // Running a second failing save creates a second backup without overwriting the first
      const started2 = await postControl(ws, { action: 'agents.add.start', catalogId: 'claude-code', consent: true });
      const final2 = await waitForRunEnd(ws, started2.json.result.runId);
      assert.equal(final2.status, 'failed');
      const muxFiles2 = await readdir(muxHome);
      const backups2 = muxFiles2.filter((name) => /^allocation\.toml\.bak-\d{8}-\d{6}/.test(name));
      assert.equal(backups2.length, 2);
    } finally {
      await ws.close();
    }
  });
});

test('agents.change, agents.reverify, and agents.disable update routes and manifests without deleting', async () => {
  await withIsolatedEnv(async ({ fakeHome, muxHome, stateDirectory, workspaceRoot }) => {
    const localBin = join(fakeHome, '.local', 'bin');
    await mkdir(localBin, { recursive: true });
    const binPath = join(localBin, process.platform === 'win32' ? 'claude.exe' : 'claude');
    await writeFile(binPath, 'fake');
    if (process.platform !== 'win32') await chmod(binPath, 0o755);

    let currentVersion = 'claude 2.1.346';
    const { launcher } = makeFakeLauncher({
      signedIn: true,
      onStatus: async () => ({ code: 0, stdout: JSON.stringify({ loggedIn: true }), stderr: '' }),
    });
    const dynamicLauncher = async (cmd, args, opts) => {
      if (args.includes('--version')) return { code: 0, stdout: `${currentVersion}\n`, stderr: '' };
      return launcher(cmd, args, opts);
    };

    const ws = await startWorkspace({
      port: 0,
      stateDirectory,
      workspaceRoot,
      adapters: {
        discoverProviders: async () => [],
        launch: dynamicLauncher,
        runProvider: makeFakeRunner(),
      },
    });
    try {
      // Add first
      const started = await postControl(ws, { action: 'agents.add.start', catalogId: 'claude-code', consent: true });
      const final = await waitForRunEnd(ws, started.json.result.runId);
      assert.equal(final.status, 'completed');

      // Change preset to reviewing + placement primary
      const changed = await postControl(ws, { action: 'agents.change', id: 'claude-code', preset: 'reviewing', placement: 'primary' });
      assert.equal(changed.status, 200);
      const allocAfterChange = loadAllocation({ file: join(muxHome, 'allocation.toml') });
      assert.equal(allocAfterChange.routes.review[0], 'claude-code');
      assert.equal(allocAfterChange.routes.implementation.includes('claude-code'), false);

      // Simulate version bump -> changedSinceOnboarding true -> reverify updates fingerprint
      currentVersion = 'claude 2.2.0';
      const listBeforeReverify = await postControl(ws, { action: 'agents.list' });
      const entryBefore = listBeforeReverify.json.result.agents.find((a) => a.id === 'claude-code');
      assert.equal(entryBefore.changedSinceOnboarding, true);

      const reverify = await postControl(ws, { action: 'agents.reverify', id: 'claude-code' });
      assert.equal(reverify.status, 200);
      const reverifyFinal = await waitForRunEnd(ws, reverify.json.result.runId);
      assert.equal(reverifyFinal.status, 'completed');
      const updatedManifest = JSON.parse(await readFile(join(muxHome, 'agents', 'claude-code.json'), 'utf8'));
      assert.equal(updatedManifest.fingerprint.version, 'claude 2.2.0');

      // Disable renames manifest to .disabled and removes from routes without deleting
      const disabled = await postControl(ws, { action: 'agents.disable', id: 'claude-code' });
      assert.equal(disabled.status, 200);
      assert.equal(existsSync(join(muxHome, 'agents', 'claude-code.json')), false);
      assert.equal(existsSync(join(muxHome, 'agents', 'claude-code.json.disabled')), true);

      const allocAfterDisable = loadAllocation({ file: join(muxHome, 'allocation.toml') });
      for (const route of Object.values(allocAfterDisable.routes)) {
        assert.equal(route.includes('claude-code'), false);
      }
    } finally {
      await ws.close();
    }
  });
});

test('agents.catalog computes true state (not_installed, installed_unverified, ready, disabled), built-in binary check, and claude/claude-code reconciliation', async () => {
  await withIsolatedEnv(async ({ muxHome, stateDirectory, workspaceRoot }) => {
    const installedBins = new Set();
    const ws = await startWorkspace({
      port: 0,
      stateDirectory,
      workspaceRoot,
      adapters: {
        discoverProviders: async () => [],
        resolveProviderCommand: (_providerId, { binaryFor }) => {
          const bin = binaryFor();
          if (installedBins.has(bin)) return { command: `/fake/bin/${bin}`, prefixArgs: [] };
          return { command: null, prefixArgs: [], error: 'not found' };
        },
        launch: async (cmd, args) => {
          if (args.includes('--version')) return { code: 0, stdout: `${cmd.split('/').pop()} 2.1.346\n`, stderr: '' };
          return { code: 0, stdout: '', stderr: '' };
        },
      },
    });
    try {
      // 1. Nothing installed: built-in codex/agy must NOT be ready; aider/gemini-cli/claude-code are not_installed
      const catNone = await postControl(ws, { action: 'agents.catalog' });
      const byIdNone = Object.fromEntries(catNone.json.result.entries.map((e) => [e.id, e]));
      assert.equal(byIdNone.codex.state, 'not_installed');
      assert.equal(byIdNone.codex.alreadyAdded, false);
      assert.equal(byIdNone.codex.builtIn, true);
      assert.equal(byIdNone.agy.state, 'not_installed');
      assert.equal(byIdNone.agy.alreadyAdded, false);
      assert.equal(byIdNone.agy.builtIn, true);
      assert.equal(byIdNone.aider.state, 'not_installed');
      assert.equal(byIdNone.aider.alreadyAdded, false);
      assert.equal(byIdNone['gemini-cli'].state, 'not_installed');
      assert.equal(byIdNone['gemini-cli'].alreadyAdded, false);
      assert.equal(byIdNone['claude-code'].state, 'not_installed');
      assert.equal(byIdNone['claude-code'].alreadyAdded, false);

      // 2. Install codex, agy, claude, aider: codex and agy (both with documented CLI status commands, stub exit 0) become ready;
      //    claude-code & aider stay installed_unverified
      installedBins.add('codex');
      installedBins.add('agy');
      installedBins.add('claude');
      installedBins.add('aider');
      const catInstalled = await postControl(ws, { action: 'agents.catalog' });
      const byIdInstalled = Object.fromEntries(catInstalled.json.result.entries.map((e) => [e.id, e]));
      assert.equal(byIdInstalled.codex.state, 'ready');
      assert.equal(byIdInstalled.codex.alreadyAdded, true);
      assert.equal(byIdInstalled.agy.state, 'ready');
      assert.equal(byIdInstalled.agy.signInState, 'signed_in');
      assert.equal(byIdInstalled.agy.alreadyAdded, true);
      assert.equal(byIdInstalled['claude-code'].state, 'installed_unverified');
      assert.equal(byIdInstalled['claude-code'].alreadyAdded, false);
      assert.equal(byIdInstalled.aider.state, 'installed_unverified');
      assert.equal(byIdInstalled.aider.alreadyAdded, false);

      // 3. Unverified user manifest under id "claude" must NOT make claude-code ready
      const agentsDir = join(muxHome, 'agents');
      await mkdir(agentsDir, { recursive: true });
      await writeFile(join(agentsDir, 'claude.json'), JSON.stringify({
        id: 'claude',
        label: 'Claude',
        providerId: 'claude',
        binary: 'claude',
        headless: { enabled: true, verified: false, prompt: 'stdin', args: ['--print'], output: 'text', access: { 'read-only': [] } },
      }), 'utf8');
      const catUnverified = await postControl(ws, { action: 'agents.catalog' });
      const claudeUnverified = catUnverified.json.result.entries.find((e) => e.id === 'claude-code');
      assert.equal(claudeUnverified.state, 'installed_unverified');
      assert.equal(claudeUnverified.alreadyAdded, false);

      // 4. Verified user manifest under id "claude" reconciles with catalog "claude-code" -> ready
      await writeFile(join(agentsDir, 'claude.json'), JSON.stringify({
        id: 'claude',
        label: 'Claude',
        providerId: 'claude',
        binary: 'claude',
        readOnlyEnforcement: 'verified',
        headless: { enabled: true, verified: true, prompt: 'stdin', args: ['--print'], output: 'text', access: { 'read-only': [] } },
      }), 'utf8');
      const catReconciled = await postControl(ws, { action: 'agents.catalog' });
      const claudeReconciled = catReconciled.json.result.entries.find((e) => e.id === 'claude-code');
      assert.equal(claudeReconciled.state, 'ready');
      assert.equal(claudeReconciled.alreadyAdded, true);
      assert.equal(claudeReconciled.agentId, 'claude');

      // 5. Disabled manifest (.json.disabled) without active verified manifest -> disabled
      await rm(join(agentsDir, 'claude.json'));
      await writeFile(join(agentsDir, 'claude-code.json.disabled'), JSON.stringify({ id: 'claude-code' }), 'utf8');
      const catDisabled = await postControl(ws, { action: 'agents.catalog' });
      const claudeDisabled = catDisabled.json.result.entries.find((e) => e.id === 'claude-code');
      assert.equal(claudeDisabled.state, 'disabled');
      assert.equal(claudeDisabled.alreadyAdded, false);
    } finally {
      await ws.close();
    }
  });
});
