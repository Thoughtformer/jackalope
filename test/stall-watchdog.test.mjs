import { isAgentProcessing, nextOutputStreak, shouldAlertNeedsYou } from '../public/pane-terminal-detect.mjs';
import { spawnSync } from 'node:child_process';
import { herdrExecutable } from '../src/terminal-backends.mjs';

// The shell prompt these tests wait for comes from the hc terminal engine; CI runners do not have it.
const needsTerminalEngine = process.platform !== 'win32' ? 'Windows only'
  : spawnSync(herdrExecutable(), ['--version'], { windowsHide: true }).status !== 0 && 'hc is not installed';
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startWorkspace } from '../src/server.mjs';
import { browserSession } from '../src/test-browser.mjs';
import {
  DEFAULT_STALL_AFTER_NUDGE_MS,
  DEFAULT_STALL_THRESHOLD_MS,
  stallDecision,
} from '../public/pane-terminal-detect.mjs';
import { removeTemp } from './remove-temp.mjs';

test('stallDecision returns none when an approval prompt is on screen', () => {
  const decision = stallDecision({
    now: 200_000,
    lastOutputAt: 10_000,
    hasApprovalPrompt: true,
    taskOpen: true,
    nudgedAt: 0,
  });
  assert.equal(decision, 'none');
});

test('stallDecision returns none when no task is open or silence is below threshold', () => {
  assert.equal(
    stallDecision({
      now: 200_000,
      lastOutputAt: 10_000,
      hasApprovalPrompt: false,
      taskOpen: false,
      nudgedAt: 0,
    }),
    'none',
  );
  assert.equal(
    stallDecision({
      now: 10_000 + DEFAULT_STALL_THRESHOLD_MS - 1,
      lastOutputAt: 10_000,
      hasApprovalPrompt: false,
      taskOpen: true,
      nudgedAt: 0,
    }),
    'none',
  );
});

test('stallDecision nudges once after threshold, does not nudge a second time, and stalls 60s later', () => {
  const lastOutputAt = 10_000;
  const nudgeTime = lastOutputAt + DEFAULT_STALL_THRESHOLD_MS;

  assert.equal(
    stallDecision({
      now: nudgeTime,
      lastOutputAt,
      hasApprovalPrompt: false,
      taskOpen: true,
      nudgedAt: 0,
    }),
    'nudge',
  );

  assert.equal(
    stallDecision({
      now: nudgeTime + DEFAULT_STALL_AFTER_NUDGE_MS - 1,
      lastOutputAt,
      hasApprovalPrompt: false,
      taskOpen: true,
      nudgedAt: nudgeTime,
    }),
    'none',
  );

  assert.equal(
    stallDecision({
      now: nudgeTime + DEFAULT_STALL_AFTER_NUDGE_MS,
      lastOutputAt,
      hasApprovalPrompt: false,
      taskOpen: true,
      nudgedAt: nudgeTime,
    }),
    'stalled',
  );
});

test('stallDecision resets when new output arrives after a nudge', () => {
  const nudgedAt = 100_000;
  const newOutputAt = 110_000;

  assert.equal(
    stallDecision({
      now: 120_000,
      lastOutputAt: newOutputAt,
      hasApprovalPrompt: false,
      taskOpen: true,
      nudgedAt,
    }),
    'none',
  );

  assert.equal(
    stallDecision({
      now: newOutputAt + 30_000,
      lastOutputAt: newOutputAt,
      hasApprovalPrompt: false,
      taskOpen: true,
      nudgedAt,
      thresholdMs: 30_000,
    }),
    'nudge',
  );
});

test('the stall watchdog only alerts; it never types into a terminal', { skip: needsTerminalEngine }, async () => {
  const dir = await mkdtemp(join(tmpdir(), 'jackalope-stall-watchdog-'));
  const workspaceRoot = join(dir, 'workspace');
  const stateDirectory = join(dir, 'state');
  await mkdir(workspaceRoot, { recursive: true });
  await mkdir(stateDirectory, { recursive: true });
  const runtime = await startWorkspace({
    port: 0,
    workspaceRoot,
    stateDirectory,
    adapters: { discoverProviders: async () => [] },
  });
  let browser;
  try {
    browser = await browserSession(join(dir, 'edge'));
    const { cdp, evaluate, wait, clickElement, type, key } = browser;
    const visibleTerminal = '#workbench-panes .workbench-pane[data-kind=terminal]:not([hidden])';
    const waitFor = async (expression, description, timeoutMs = 30_000) => {
      const start = Date.now();
      while (Date.now() - start < timeoutMs) {
        try { if (await evaluate(expression)) return; } catch {}
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
      throw new Error(`Timed out: ${description}`);
    };
    const typeLine = async (text) => {
      await clickElement(`${visibleTerminal} .xterm`);
      await type(text);
      await key('Enter', 'Enter', 13);
    };
    await cdp('Emulation.setDeviceMetricsOverride', { width: 960, height: 720, deviceScaleFactor: 1, mobile: false });
    await cdp('Page.navigate', { url: runtime.bootstrapUrl });
    await wait('Boolean(document.querySelector("#workbench-panes .workbench-pane"))', 'workbench');
    await wait('document.getElementById("guided-setup-dialog")?.open === true', 'welcome');
    await evaluate('document.querySelector("#guided-setup-dialog .guided-setup-skip")?.click()');
    await wait('!document.getElementById("guided-setup-dialog")?.open', 'welcome closed');
    await waitFor(`Boolean(document.querySelector("${visibleTerminal} .xterm-rows")?.textContent?.match(/PS .+>/))`, 'shell prompt');
    await typeLine('claude');
    await waitFor('Boolean(document.querySelector("#dogie-list .dogie-row[data-agent-id=claude]"))', 'claude detected');
    const trustOpen = await evaluate(`/Trust this folder/i.test(document.querySelector("${visibleTerminal} .xterm-rows")?.textContent || "")`);
    if (trustOpen) {
      await clickElement(`${visibleTerminal} .xterm`);
      await key('ArrowDown', 'ArrowDown', 40);
      await key('Enter', 'Enter', 13);
      await waitFor('!document.querySelector("#workbench-panes .workbench-pane[data-kind=terminal][data-attention]")', 'trust prompt answered');
    }
    await typeLine('stay quiet');
    await waitFor('!document.querySelector("#workbench-panes .workbench-pane[data-kind=terminal][data-attention]")', 'no approval prompt');
    await new Promise((resolve) => setTimeout(resolve, 1500));
    const before = await evaluate(`document.querySelector("${visibleTerminal} .xterm-rows")?.textContent || ""`);
    await evaluate(`(() => {
      window.__stallInputs = [];
      const original = window.fetch.bind(window);
      window.fetch = async (url, options = {}) => {
        try {
          const body = typeof options.body === 'string' ? JSON.parse(options.body) : null;
          if (body?.action === 'tool.terminalInput') window.__stallInputs.push(body);
        } catch {}
        return original(url, options);
      };
      const realNow = Date.now.bind(Date);
      Date.now = () => realNow() + 120_000;
    })()`);
    await new Promise((resolve) => setTimeout(resolve, 2500));
    const inputs = await evaluate('window.__stallInputs');
    const after = await evaluate(`document.querySelector("${visibleTerminal} .xterm-rows")?.textContent || ""`);
    const typed = inputs.filter((item) => typeof item.text === 'string' && !item.text.startsWith('\x1b'));
    assert.deepEqual(typed, []);
    assert.equal(after.includes('stay quiet'), before.includes('stay quiet'));
  } finally {
    if (browser) await browser.close();
    await runtime.close();
    await removeTemp(dir);
  }
});

test('processing needs fresh output: lone redraws and stale indicators do not animate', () => {
  let streak = nextOutputStreak({ start: 0, last: 0 }, 10_000);
  assert.equal(isAgentProcessing({ now: 10_100, streak, indicator: false }), false);
  assert.equal(isAgentProcessing({ now: 10_100, streak, indicator: true }), true);
  assert.equal(isAgentProcessing({ now: 20_000, streak, indicator: true }), false);
  for (let at = 11_000; at <= 13_000; at += 1000) streak = nextOutputStreak(streak, at);
  assert.equal(isAgentProcessing({ now: 13_100, streak, indicator: false }), true);
});

test('a flickering needs-you prompt alerts once until input or a long gap', () => {
  assert.equal(shouldAlertNeedsYou({ now: 100_000, alertedAt: 0, lastInputAt: 0 }), true);
  assert.equal(shouldAlertNeedsYou({ now: 101_000, alertedAt: 100_000, lastInputAt: 90_000 }), false);
  assert.equal(shouldAlertNeedsYou({ now: 101_000, alertedAt: 100_000, lastInputAt: 100_500 }), true);
  assert.equal(shouldAlertNeedsYou({ now: 140_000, alertedAt: 100_000, lastInputAt: 0 }), true);
});
