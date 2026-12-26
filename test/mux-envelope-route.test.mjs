import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  parseEnvelope,
  renderEnvelopeMessage,
  serializeEnvelope,
  validateEnvelope,
  writeEnvelope,
} from '../src/mux/envelope.mjs';
import {
  buildEngineInvocation,
  classifyEnvelope,
  launchTask,
  loadRoutingConfig,
  selectRoute,
} from '../src/mux/router.mjs';
import { runCli } from '../src/mux/cli.mjs';

async function makeTempDir(prefix) {
  return fs.mkdtemp(path.join(os.tmpdir(), prefix));
}

test('envelope validation refuses missing stop_when and missing acceptance for Build/Fix', () => {
  const missingStopWhen = validateEnvelope({
    type: 'Fix',
    goal: 'fix overflow',
    acceptance: ['npm test'],
  });
  assert.equal(missingStopWhen.valid, false);
  assert.ok(missingStopWhen.errors.some((e) => e.includes('stop_when')));

  const missingAcceptanceFix = validateEnvelope({
    type: 'Fix',
    goal: 'fix overflow',
    stop_when: 'tests pass',
    acceptance: [],
  });
  assert.equal(missingAcceptanceFix.valid, false);
  assert.ok(missingAcceptanceFix.errors.some((e) => e.includes('acceptance')));

  const missingAcceptanceBuild = validateEnvelope({
    type: 'Build',
    goal: 'add widget',
    stop_when: 'tests pass',
  });
  assert.equal(missingAcceptanceBuild.valid, false);
  assert.ok(missingAcceptanceBuild.errors.some((e) => e.includes('acceptance')));

  const validExplore = validateEnvelope({
    type: 'Explore',
    goal: 'inspect module layout',
    stop_when: 'findings.md written',
  });
  assert.equal(validExplore.valid, true);
});

test('envelope parse, serialize round-trip, and rendered message snapshot', () => {
  const raw = `---
id: 20261130-1412-fix-overflow
type: Fix                  # Build | Fix | Explore | Review
goal: "fix pricing overflow"
own_only: ["src/pricing/**"]
do_not_touch: ["src/shared/**"]
acceptance: ["npm run typecheck", "npm test -- pricing"]
stop_when: "acceptance passes; summarize diff in 10 lines or fewer"
refactor_allowed: null
parallel: false
swarm: false
caps: { max_turns: 15, max_tool_calls: 40, max_minutes: 15 }
route: { engine: codex, tier: sol-medium, attempt: 1 }
parent: 20261130-1300-prior-attempt
---`;

  const parsed = parseEnvelope(raw);
  assert.equal(parsed.id, '20261130-1412-fix-overflow');
  assert.equal(parsed.type, 'Fix');
  assert.deepEqual(parsed.own_only, ['src/pricing/**']);
  assert.deepEqual(parsed.acceptance, ['npm run typecheck', 'npm test -- pricing']);
  assert.deepEqual(parsed.caps, { max_turns: 15, max_tool_calls: 40, max_minutes: 15 });
  assert.deepEqual(parsed.route, { engine: 'codex', tier: 'sol-medium', attempt: 1 });
  assert.equal(parsed.parent, '20261130-1300-prior-attempt');

  const reparsed = parseEnvelope(serializeEnvelope(parsed));
  assert.deepEqual(reparsed, parsed);

  const rendered = renderEnvelopeMessage(parsed);
  const expected = [
    'TASK ENVELOPE',
    'Type: Fix',
    'Goal: fix pricing overflow',
    'Own only: src/pricing/**',
    'Do not touch: src/shared/**',
    'Acceptance: npm run typecheck; npm test -- pricing',
    'Stop when: acceptance passes; summarize diff in 10 lines or fewer',
    'Caps: max 15 turns, 40 tool calls, 15 minutes. Parallel: no. Swarm: no.',
    'Rule: make the smallest change that fully solves the task. No extra abstractions, fallbacks, defensive guards, refactors, or features unless strictly required.',
    'If blocked, or if scope must grow: stop and ask.',
    `Prior failure report: ${path.join('.agent', 'tasks', '20261130-1300-prior-attempt', 'failure.md')}. Start from it. Do not rediscover.`,
  ].join('\n');
  assert.equal(rendered, expected);
});

test('routing selects normal, trivial, architectural, hardest_bug, and capped-engine overflow', async () => {
  const routing = await loadRoutingConfig();
  assert.equal(routing.engines.codex.cmd, 'codex');
  assert.equal(routing.engines.agy.cmd, 'agy');

  // 1. Normal Fix
  const normalEnv = {
    type: 'Fix',
    goal: 'fix overflow in pricing calculation',
    own_only: ['src/pricing/**'],
    acceptance: ['node --test test/pricing.test.mjs'],
    stop_when: 'tests pass',
  };
  assert.equal(classifyEnvelope(normalEnv).signal, 'normal');
  const normalRoute = selectRoute(normalEnv, routing);
  assert.equal(normalRoute.spec, 'codex:sol-medium');
  assert.equal(normalRoute.model, 'gpt-6.2-sol');
  assert.equal(normalRoute.effort, 'medium');
  assert.match(normalRoute.reason, /routes\.Fix\[0\]/);

  // 2. Trivial (single named file + lint/format only)
  const trivialEnv = {
    type: 'Fix',
    goal: 'format imports in header',
    own_only: ['src/header.mjs'],
    acceptance: ['npm run lint'],
    stop_when: 'lint passes',
  };
  assert.equal(classifyEnvelope(trivialEnv).signal, 'trivial');
  const trivialRoute = selectRoute(trivialEnv, routing);
  assert.equal(trivialRoute.spec, 'agy:hydrogen');
  assert.equal(trivialRoute.model, 'gemini-4-hydrogen-medium');
  assert.match(trivialRoute.reason, /pre_route\.trivial/);

  // 3. Architectural (>3 paths)
  const archEnv = {
    type: 'Build',
    goal: 'add tracing across services',
    own_only: ['src/a.mjs', 'src/b.mjs', 'src/c.mjs', 'src/d.mjs'],
    acceptance: ['npm test'],
    stop_when: 'tests pass',
  };
  assert.equal(classifyEnvelope(archEnv).signal, 'architectural');
  const archRoute = selectRoute(archEnv, routing);
  assert.equal(archRoute.spec, 'agy:neon-high');
  assert.equal(archRoute.model, 'gemini-4-neon-high');
  assert.match(archRoute.reason, /pre_route\.architectural/);

  // 4. Hardest bug (explicit tag)
  const hardEnv = {
    type: 'Fix',
    goal: 'resolve race condition in worker queue',
    own_only: ['src/queue.mjs'],
    acceptance: ['npm test'],
    stop_when: 'tests pass',
    tags: ['hardest_bug'],
  };
  const hardRoute = selectRoute(hardEnv, routing);
  assert.equal(hardRoute.spec, 'codex:astra-high');
  assert.equal(hardRoute.model, 'gpt-6.2-astra');
  assert.equal(hardRoute.effort, 'high');

  // 5. Capped engine switches to overflow
  const overflowRoute = selectRoute(normalEnv, routing, {
    accounts: [{ provider: 'codex', capped_until: '2099-01-01T00:00:00Z' }],
    now: new Date('2026-11-30T15:00:00Z'),
  });
  assert.equal(overflowRoute.spec, 'agy:neon-medium');
  assert.equal(overflowRoute.switched, true);
  assert.match(overflowRoute.reason, /overflow/i);
});

test('engine adapters pass verified model and effort flags via src/providers.mjs', async () => {
  const routing = await loadRoutingConfig();
  const fixEnv = {
    type: 'Fix',
    goal: 'fix bug',
    own_only: ['src/a.mjs'],
    acceptance: ['npm test'],
    stop_when: 'tests pass',
  };
  const codexRoute = selectRoute(fixEnv, routing);
  const codexInv = buildEngineInvocation(codexRoute, fixEnv, renderEnvelopeMessage(fixEnv));
  assert.equal(codexInv.providerId, 'codex');
  assert.equal(codexInv.access, 'workspace-write');
  assert.ok(codexInv.args.includes('--model'));
  assert.ok(codexInv.args.includes('gpt-6.2-sol'));
  assert.ok(codexInv.args.includes('model_reasoning_effort="medium"'));

  const exploreEnv = {
    type: 'Explore',
    goal: 'survey codebase',
    own_only: ['src/**'],
    stop_when: 'findings written',
  };
  const agyRoute = selectRoute(exploreEnv, routing);
  const agyInv = buildEngineInvocation(agyRoute, exploreEnv, renderEnvelopeMessage(exploreEnv));
  assert.equal(agyInv.providerId, 'gemini');
  assert.equal(agyInv.access, 'read-only');
  assert.ok(agyInv.args.includes('--model'));
  assert.ok(agyInv.args.includes('gemini-4-neon-medium'));
  assert.ok(agyInv.args.includes('stream-json'));
});

test('wall-clock cap halts a fake agent and records halted ledger row', async () => {
  const projectDir = await makeTempDir('mux-phase3-cap-');
  try {
    const envelope = {
      id: '20261130-1500-slow-fix',
      type: 'Fix',
      goal: 'fix slow operation',
      own_only: ['src/slow.mjs'],
      acceptance: ['npm test'],
      stop_when: 'tests pass',
      caps: { max_turns: 10, max_tool_calls: 20, max_minutes: 0.001 },
    };

    let aborted = false;
    let haltPrompted = null;
    const fakeRunner = ({ signal }) => new Promise((resolve) => {
      const onAbort = () => {
        aborted = true;
        resolve({ ok: false, exitCode: null, error: 'Provider run was canceled' });
      };
      if (signal.aborted) return onAbort();
      signal.addEventListener('abort', onAbort, { once: true });
    });

    const outcome = await launchTask(envelope, {
      projectDir,
      prelaunch: false,
      runner: fakeRunner,
      quotaReader: null,
      maxDurationMs: 40,
      onHalt: async (info) => {
        haltPrompted = info;
        return 'escalate';
      },
    });

    assert.equal(aborted, true);
    assert.equal(outcome.status, 'halted');
    assert.match(outcome.haltedBy, /max_minutes/);
    assert.equal(outcome.haltAction, 'escalate');
    assert.deepEqual(haltPrompted.choices, ['escalate', 'switch', 'abandon']);

    const ledgerRaw = await fs.readFile(path.join(projectDir, '.agent', 'ledger.jsonl'), 'utf8');
    const rows = ledgerRaw.trim().split('\n').map((line) => JSON.parse(line));
    assert.equal(rows.length, 1);
    assert.equal(rows[0].task_id, '20261130-1500-slow-fix');
    assert.equal(rows[0].result, 'halted');
    assert.equal(rows[0].engine, 'codex');
    assert.equal(rows[0].tier, 'sol-medium');
  } finally {
    await fs.rm(projectDir, { recursive: true, force: true });
  }
});

test('CLI mux route explains choice and mux task refuses invalid envelope and launches valid one', async () => {
  const projectDir = await makeTempDir('mux-phase3-cli-');
  try {
    const written = await writeEnvelope(projectDir, {
      id: '20261130-1510-cli-route',
      type: 'Fix',
      goal: 'fix overflow',
      own_only: ['src/pricing/**'],
      acceptance: ['npm test'],
      stop_when: 'tests pass',
    });

    // mux route dry run
    const routeOut = [];
    const routeErr = [];
    const routeCode = await runCli(['route', written.path, '--exhausted', 'codex'], {
      cwd: projectDir,
      stdout: (line) => routeOut.push(line),
      stderr: (line) => routeErr.push(line),
    });
    assert.equal(routeCode, 0);
    assert.equal(routeErr.length, 0);
    assert.ok(routeOut.some((line) => line.includes('Route: agy:neon-medium')));
    assert.ok(routeOut.some((line) => line.includes('Why:') && line.includes('overflow')));

    // mux task refuses missing stop_when / acceptance without launching runner
    let runnerCalled = false;
    const badErr = [];
    const badCode = await runCli(['task', '--type', 'Fix', '--goal', 'missing fields'], {
      cwd: projectDir,
      stdout: () => {},
      stderr: (line) => badErr.push(line),
      runner: async () => {
        runnerCalled = true;
        return { ok: true };
      },
    });
    assert.equal(badCode, 1);
    assert.equal(runnerCalled, false);
    assert.ok(badErr.some((line) => line.includes('stop_when')));
    assert.ok(badErr.some((line) => line.includes('acceptance')));

    // mux task launches valid envelope and writes ledger row
    const okOut = [];
    const okCode = await runCli(
      [
        'task',
        '--type', 'Fix',
        '--goal', 'fix tiny bug',
        '--own-only', 'src/pricing/**',
        '--acceptance', 'npm test',
        '--stop-when', 'tests pass',
      ],
      {
        cwd: projectDir,
        stdout: (line) => okOut.push(line),
        stderr: () => {},
        prelaunch: false,
        quotaReader: null,
        askQuota: async () => '',
        runner: async () => {
          runnerCalled = true;
          return { ok: true, exitCode: 0, text: 'done', turns: 2, toolCalls: 3 };
        },
      },
    );
    assert.equal(okCode, 0);
    assert.equal(runnerCalled, true);
    assert.ok(okOut.some((line) => line.includes('pass via codex:sol-medium')));
  } finally {
    await fs.rm(projectDir, { recursive: true, force: true });
  }
});

test('a swarm envelope goes to the coordinator only when a swarm pays for itself, and the prompt never promises one it dropped', async () => {
  const routing = await loadRoutingConfig();
  const build = { type: 'Build', goal: 'three modules', own_only: ['src/a', 'src/b', 'src/c'], acceptance: ['node --test'], stop_when: 'tests pass', swarm: true };

  const granted = selectRoute(build, routing);
  assert.deepEqual([granted.spec, granted.swarm, granted.signal, granted.workerTier], ['agy:neon-high', true, 'swarm', 'hydrogen']);
  assert.match(renderEnvelopeMessage({ ...build, swarm: granted.swarm }), /Swarm: yes/);

  const cases = [
    [{ ...build, own_only: ['src/a', 'src/b'] }, /owns 2 path/],
    [{ ...build, type: 'Fix' }, /Fix work is never swarmed/],
    [{ ...build, type: 'Explore', acceptance: undefined }, /Explore work is never swarmed/],
    [{ ...build, route: 'codex:sol-high' }, /explicit route/],
  ];
  for (const [envelope, why] of cases) {
    const route = selectRoute(envelope, routing);
    assert.equal(route.swarm, false);
    assert.match(route.swarmDropped, why);
    assert.match(route.reason, /swarm dropped/);
    assert.match(renderEnvelopeMessage({ ...envelope, swarm: route.swarm }), /Swarm: no/);
  }

  // A capped coordinator falls back to the normal route rather than queueing a swarm that cannot run.
  const capped = selectRoute(build, routing, { cappedEngines: ['agy'] });
  assert.equal(capped.swarm, false);
  assert.match(capped.swarmDropped, /coordinator is marked capped/);
  assert.equal(capped.spec, 'codex:sol-medium');

  // Without the swarm flag nothing changes.
  assert.equal(selectRoute({ ...build, swarm: false }, routing).swarm, false);
  assert.equal(selectRoute({ ...build, swarm: false }, routing).spec, 'codex:sol-medium');
});
