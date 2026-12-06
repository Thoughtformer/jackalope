import assert from 'node:assert/strict';
import { test } from 'node:test';
import { buildTimeline, summarizeTimeline } from '../src/ledger-timeline.mjs';

test('buildTimeline merges jobs and compare races, filters by query/agent/since, and summarizes per agent', () => {
  const now = Date.now();
  const jobs = [
    {
      id: 'j1',
      noteId: 'n1',
      providerId: 'codex',
      status: 'verified',
      task: 'bugfix',
      createdAt: new Date(now - 3600_000).toISOString(),
      updatedAt: new Date(now - 1800_000).toISOString(),
      output: 'Fixed null pointer in router',
      attempts: [{ usage: { inputTokens: 1200, outputTokens: 450 } }],
      verification: { passed: true, output: 'pass 9' },
    },
    {
      id: 'j2',
      noteId: 'n2',
      providerId: 'claude',
      status: 'failed',
      task: 'review',
      createdAt: new Date(now - 10 * 86400_000).toISOString(),
      updatedAt: new Date(now - 10 * 86400_000).toISOString(),
      output: 'Syntax check failed',
      attempts: [{ usage: { inputTokens: 500, outputTokens: 200 } }],
    },
  ];
  const notes = [
    { id: 'n1', text: 'Fix router crash' },
    { id: 'n2', text: 'Review auth headers' },
  ];
  const races = [
    {
      id: 'r1',
      prompt: 'Optimize parser',
      status: 'applied',
      winnerId: 'b1',
      createdAt: new Date(now - 600_000).toISOString(),
      contenders: [
        { id: 'b1', providerId: 'codex', label: 'Codex', status: 'completed', verify: { passed: true, output: 'OK' }, diff: '+fast()' },
      ],
    },
  ];

  const all = buildTimeline({ jobs, notes, races });
  assert.equal(all.length, 3);
  assert.equal(all[0].id, 'r1'); // newest first

  const lastWeek = buildTimeline({ jobs, notes, races, sinceMs: now - 7 * 86400_000 });
  assert.equal(lastWeek.length, 2);

  const searchHits = buildTimeline({ jobs, notes, races, query: 'null pointer' });
  assert.equal(searchHits.length, 1);
  assert.equal(searchHits[0].id, 'j1');

  const summary = summarizeTimeline(all);
  assert.equal(summary.totalRuns, 3);
  assert.equal(summary.totalVerified, 2);
  assert.equal(summary.totalTokensIn, 1700);
  const codex = summary.agents.find((a) => a.agent === 'codex');
  assert.equal(codex.runs, 2);
  assert.equal(codex.verified, 2);
  assert.equal(codex.passRate, 100);
});
