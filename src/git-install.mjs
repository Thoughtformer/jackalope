import { spawn, spawnSync } from 'node:child_process';
import {
  GIT_DOWNLOAD_URL,
  GIT_WINGET_ARGS,
  GIT_WINGET_COMMAND,
  recheckGitCapability,
} from './git-workspace.mjs';
import { appendActivity } from './activity-record.mjs';
import { redactSecrets } from './guards.mjs';

export function checkWingetAvailable({ env = process.env, platform = process.platform } = {}) {
  if (platform !== 'win32') return { available: false, version: null };
  const result = spawnSync('winget', ['--version'], {
    encoding: 'utf8',
    timeout: 5000,
    windowsHide: true,
    env,
  });
  if (result.error || result.status !== 0) {
    return { available: false, version: null };
  }
  const version = String(result.stdout || '').split(/\r?\n/).find((line) => line.trim())?.trim() || null;
  return { available: true, version };
}

export function getGitInstallPlan({ env = process.env, platform = process.platform, wingetProbe } = {}) {
  const winget = typeof wingetProbe === 'function'
    ? wingetProbe({ env, platform })
    : checkWingetAvailable({ env, platform });
  return {
    platform,
    wingetAvailable: Boolean(winget?.available),
    wingetVersion: winget?.version ?? null,
    command: winget?.available ? GIT_WINGET_COMMAND : null,
    downloadUrl: GIT_DOWNLOAD_URL,
    manualSteps: [
      `Open the Git download page (${GIT_DOWNLOAD_URL}) and run the 64-bit Windows installer.`,
      'Accept the default options and finish the installer.',
      'Return to Jackalope and click "Check again" — no restart needed.',
    ],
  };
}

function runWingetGitInstall({ env = process.env, timeoutMs = 300_000 } = {}) {
  return new Promise((resolve) => {
    const child = spawn('winget', [...GIT_WINGET_ARGS], {
      env,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let output = '';
    let timedOut = false;
    const capture = (chunk) => {
      output = (output + String(chunk ?? '')).slice(-8000);
    };
    child.stdout?.setEncoding('utf8').on('data', capture);
    child.stderr?.setEncoding('utf8').on('data', capture);
    child.once('error', (error) => {
      clearTimeout(timer);
      resolve({ exitCode: null, output: redactSecrets(error.message), error: error.message });
    });
    const timer = setTimeout(() => {
      timedOut = true;
      try { child.kill(); } catch {}
    }, timeoutMs);
    child.once('close', (code) => {
      clearTimeout(timer);
      if (timedOut) {
        resolve({ exitCode: null, output: redactSecrets(output), error: 'Git installation timed out.' });
        return;
      }
      resolve({ exitCode: code, output: redactSecrets(output), error: null });
    });
  });
}

// A second click while winget is still working must not start a second installer.
let gitInstallInFlight = null;

export function installGitWithWinget(options = {}) {
  if (gitInstallInFlight) return gitInstallInFlight;
  const run = installGitWithWingetOnce(options);
  gitInstallInFlight = run;
  const clear = () => { if (gitInstallInFlight === run) gitInstallInFlight = null; };
  run.then(clear, clear);
  return run;
}

async function installGitWithWingetOnce({
  consent = false,
  projectRoot = null,
  env = process.env,
  platform = process.platform,
  wingetProbe,
  runner = runWingetGitInstall,
  recheck = recheckGitCapability,
} = {}) {
  if (consent !== true) {
    throw Object.assign(new Error('Explicit user consent is required before installing Git.'), { statusCode: 400 });
  }
  const plan = getGitInstallPlan({ env, platform, wingetProbe });
  if (!plan.wingetAvailable) {
    return {
      ok: false,
      wingetAvailable: false,
      downloadUrl: GIT_DOWNLOAD_URL,
      manualSteps: plan.manualSteps,
      error: `winget is not available on this computer. Open ${GIT_DOWNLOAD_URL} to install Git, then click Check again.`,
    };
  }
  const run = await runner({ env, platform, command: GIT_WINGET_COMMAND, args: [...GIT_WINGET_ARGS] });
  const git = recheck({ env, platform });
  const ok = Boolean(git.available);
  if (projectRoot) {
    try {
      appendActivity(projectRoot, {
        agentId: '',
        paneName: '',
        eventType: 'tool.installed',
        detail: ok
          ? `Installed Git${git.version ? ` (${git.version})` : ''} via winget`
          : `Git install via winget finished (exit ${run.exitCode ?? 'error'}), Git not yet detected`,
      });
    } catch {}
  }
  return {
    ok,
    wingetAvailable: true,
    command: GIT_WINGET_COMMAND,
    exitCode: run.exitCode ?? null,
    output: run.output || '',
    git,
    error: ok ? null : (run.error || 'Git install finished, but Git was not found yet. Try "Check again" or use the download page.'),
  };
}
