import { readFileSync } from 'node:fs';
import { isAgentProcessing, nextOutputStreak, shouldAlertNeedsYou } from '../public/pane-terminal-detect.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_STALL_AFTER_NUDGE_MS,
  DEFAULT_STALL_THRESHOLD_MS,
  stallDecision,
} from '../public/pane-terminal-detect.mjs';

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

  // At threshold -> nudge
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

  // After nudge, before 60s -> none (no second nudge)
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

  // 60s after nudge with still no output -> stalled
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

  // If silent again past custom threshold after new output, nudges fresh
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

test('the stall watchdog only alerts; it never types into a terminal', () => {
  const source = readFileSync(new URL('../public/pane-terminal.mjs', import.meta.url), 'utf8');
  const branch = source.slice(source.indexOf("decision === 'nudge'"), source.indexOf("decision === 'stalled'"));
  assert.ok(branch.length > 0);
  assert.doesNotMatch(branch, /terminalInput|terminalKeys|inputQueue/);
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
