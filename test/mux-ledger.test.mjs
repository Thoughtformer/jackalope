import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { runCli } from '../src/mux/cli.mjs';
import { appendLedgerRow, onFailure } from '../src/mux/ledger.mjs';
import { writeEnvelope } from '../src/mux/envelope.mjs';
import { removeTemp } from './remove-temp.mjs';

const routingPath = new URL('../kit/ROUTING.md', import.meta.url);
const task = {
  id: '20261130-1400-ledger-fixture',
  type: 'Build',
  goal: 'Verify ledger behavior',
  acceptance: ['node --test test/mux-ledger.test.mjs'],
  stop_when: 'Acceptance passes',
  route: { engine: 'codex', tier: 'sol-medium', attempt: 1 },
};

async function fixtureProject(t) {
  const project = await fs.mkdtemp(path.join(os.tmpdir(), 'mux-ledger-'));
  t.after(() => removeTemp(project));
  return project;
}

test('mux ledger computes ECS from fixture rows', async (t) => {
  const project = await fixtureProject(t);
  const routing = path.join(project, 'ROUTING.md');
  await fs.copyFile(routingPath, routing);
  for (const [cost_units, result] of [[2, 'pass'], [4, 'fail'], [6, 'pass'], [8, 'fail'], [10, 'pass']]) {
    await appendLedgerRow(project, { type: 'Build', engine: 'codex', tier: 'sol-medium', cost_units, result });
  }

  const output = [];
  const code = await runCli(['ledger', '--routing', routing], {
    cwd: project,
    stdout: (line) => output.push(line),
  });
  assert.equal(code, 0);
  assert.match(output.join('\n'), /Build\s*\| codex:sol-medium\s*\|\s*5\s*\|\s*60%\s*\|\s*30\.00\s*\|\s*6\.00\s*\|\s*10\.00/);
});

test('insufficient ledger rows use the static retry and escalation order', async (t) => {
  const project = await fixtureProject(t);
  const taskDir = path.join(project, '.agent', 'tasks', task.id);
  await fs.mkdir(taskDir, { recursive: true });
  await fs.writeFile(path.join(taskDir, 'failure.md'), 'Tried: Ran acceptance\nError: Assertion failed\nHypothesis: Wrong result\nSuggest: Inspect the result\n');
  const options = {
    projectDir: project,
    routingConfig: {
      defaults: { min_ledger_rows: 2, retry_per_tier: 1 },
      engines: { codex: { tiers: [{ name: 'sol-medium' }, { name: 'sol-high' }] } },
    },
    ledgerRows: [
      { type: 'Build', engine: 'codex', tier: 'sol-medium', cost_units: 10, result: 'fail' },
      { type: 'Build', engine: 'codex', tier: 'sol-high', cost_units: 1, result: 'pass' },
    ],
    writeChild: false,
  };

  const retry = await onFailure(task, { ...options, attemptsAtTier: 1 });
  assert.equal(retry.ecsNow, null);
  assert.equal(retry.ecsNext, null);
  assert.equal(retry.decision, 'retry-static');
  assert.equal(retry.childEnvelope.route.tier, 'sol-medium');

  const escalation = await onFailure(task, { ...options, attemptsAtTier: 2 });
  assert.equal(escalation.decision, 'escalate-static');
  assert.equal(escalation.childEnvelope.route.tier, 'sol-high');
});

test('mux task never launches a retry without failure.md', async (t) => {
  const project = await fixtureProject(t);
  const routing = path.join(project, 'ROUTING.md');
  await fs.copyFile(routingPath, routing);
  const child = await writeEnvelope(project, {
    ...task,
    id: '20261130-1401-ledger-fixture-retry',
    parent: task.id,
    route: { ...task.route, attempt: 2 },
  });
  const errors = [];
  let launches = 0;
  const code = await runCli(['task', child.path, '--routing', routing], {
    cwd: project,
    stderr: (line) => errors.push(line),
    prelaunch: false,
    runner: async () => {
      launches += 1;
      return { ok: true };
    },
  });

  assert.equal(code, 1);
  assert.equal(launches, 0);
  assert.match(errors.join('\n'), /Missing failure report.*failure\.md/);
});
