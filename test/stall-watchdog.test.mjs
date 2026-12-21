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
