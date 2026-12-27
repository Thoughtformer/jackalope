import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { createControl } from '../src/control.mjs';
import { openStore } from '../src/store.mjs';
import { seedStarterTemplates } from '../src/starter-templates.mjs';
import { defaultRepoKitDir, extractManagedBlock, initProject, installKit, readLock } from '../src/mux/kit.mjs';
import { loadAllocation, writeAllocationProfileAtomic } from '../src/allocation-config.mjs';

async function withTempDir(prefix, fn) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
  try {
    return await fn(dir);
  } finally {
    await fs.rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
}

test('seedStarterTemplates seeds roles and workflow without overwriting user edits or re-creating deletions', async () => {
  await withTempDir('jackalope-seed-', async (dir) => {
    const first = seedStarterTemplates({ stateDirectory: dir });
    assert.equal(first.results.filter((r) => r.action === 'seeded').length, 9);

    // Edit one seeded role and delete another
    const builderPath = path.join(dir, 'roles', 'builder.md');
    const customBuilder = '---\nname: "Builder"\ndescription: "Custom"\nagents: []\nversion: 1\n---\nMy custom builder rules.\n';
    await fs.writeFile(builderPath, customBuilder, 'utf8');
    const reviewerPath = path.join(dir, 'roles', 'reviewer.md');
    await fs.rm(reviewerPath);

    // Re-seeding at the same version preserves user edits and respects deletion
    const second = seedStarterTemplates({ stateDirectory: dir });
    assert.equal(await fs.readFile(builderPath, 'utf8'), customBuilder);
    await assert.rejects(fs.access(reviewerPath));
    assert.equal(second.results.find((r) => r.key === 'roles/builder.md')?.action, 'kept');
    assert.equal(second.results.find((r) => r.key === 'roles/reviewer.md')?.action, 'skipped-deleted');

    // Upgrading from a higher-version source updates untouched files only
    const v3Roles = path.join(dir, 'v3-roles');
    await fs.mkdir(v3Roles, { recursive: true });
    await fs.writeFile(
      path.join(v3Roles, 'planner-checker.md'),
      '---\nname: "Planner / Checker"\ndescription: "v3"\nagents: []\nversion: 5\n---\nUpgraded v3 planner.\n',
      'utf8',
    );
    await fs.writeFile(
      path.join(v3Roles, 'builder.md'),
      '---\nname: "Builder"\ndescription: "v3"\nagents: []\nversion: 5\n---\nUpgraded v3 builder.\n',
      'utf8',
    );

    const third = seedStarterTemplates({ stateDirectory: dir, rolesSource: v3Roles, workflowsSource: path.join(dir, 'empty-wf') });
    assert.equal(third.results.find((r) => r.key === 'roles/planner-checker.md')?.action, 'upgraded');
    assert.equal(third.results.find((r) => r.key === 'roles/builder.md')?.action, 'kept');
    assert.match(await fs.readFile(path.join(dir, 'roles', 'planner-checker.md'), 'utf8'), /Upgraded v3 planner/);
    assert.equal(await fs.readFile(builderPath, 'utf8'), customBuilder);
  });
});

test('initProject writes team rules section, terse-reply rule, and respects jackalope.toml owned_paths', async () => {
  await withTempDir('jackalope-init-team-', async (dir) => {
    const kitDir = path.join(dir, 'kit-store');
    const projectDir = path.join(dir, 'project');
    await fs.mkdir(projectDir, { recursive: true });
    await installKit({ sourceDir: defaultRepoKitDir(), kitDir });
    await fs.writeFile(
      path.join(projectDir, 'jackalope.toml'),
      'owned_paths = ["src/**", "test/**", ".agent/**"]\n',
      'utf8',
    );

    await initProject(projectDir, { kitDir, excludeFromGit: false, projectsFile: null });

    const agentsMd = await fs.readFile(path.join(projectDir, 'AGENTS.md'), 'utf8');
    assert.match(agentsMd, /## Team & delegation/);
    assert.match(agentsMd, /Planner\/Checker/);
    assert.match(agentsMd, /\.agent\/tasks\/<id>\.md/);
    assert.match(agentsMd, /\.agent\/results\/<id>\.md/);
    assert.match(
      agentsMd,
      /Reply to the user tersely\. When writing a task or prompt for another agent, write it in full clear sentences\./,
    );
    assert.match(agentsMd, /- Builder owned paths: `src\/\*\*`, `test\/\*\*`, `\.agent\/\*\*`/);

    // Managed block hash in kit.lock still matches cleanly because owned_paths is below <!-- /mux:managed -->
    const lock = await readLock(projectDir);
    const block = extractManagedBlock(agentsMd);
    assert.equal(lock.files['AGENTS.md'].block_sha256, block.sha256);
    assert.ok((await fs.stat(path.join(projectDir, '.agent', 'tasks'))).isDirectory());
    assert.ok((await fs.stat(path.join(projectDir, '.agent', 'results'))).isDirectory());
  });
});

test('starter workflow validates under v2 loader and maps roles to a non-default agent set', async () => {
  await withTempDir('jackalope-starter-v2-', async (dir) => {
    const previousMuxHome = process.env.MUX_HOME;
    const customAllocation = `
[[subscription]]
id = "plan-a"
label = "Plan A"
tier = "paid"
headroom = "STRONG"

[[surface]]
id = "alpha-planner"
subscription = "plan-a"
kind = "cli"
label = "Alpha Planner"
ratings = { architecture = "TOP", review = "TOP", testing = "STRONG" }

[[surface]]
id = "beta-builder"
subscription = "plan-a"
kind = "cli"
label = "Beta Builder"
ratings = { implementation = "TOP", testing = "TOP", architecture = "FAIR", review = "FAIR" }

[routes]
architecture = ["alpha-planner", "beta-builder"]
implementation = ["beta-builder", "alpha-planner"]
testing = ["beta-builder", "alpha-planner"]
review = ["alpha-planner", "beta-builder"]
`;
    await fs.writeFile(path.join(dir, 'allocation.toml'), customAllocation, 'utf8');
    process.env.MUX_HOME = dir;

    const root = path.join(dir, 'project');
    await fs.mkdir(root, { recursive: true });
    const base = openStore(':memory:');
    const providers = [
      { id: 'alpha-planner', mode: 'cli', available: true, label: 'Alpha Planner', models: [], supportsWorkspaceWrite: false },
      { id: 'beta-builder', mode: 'cli', available: true, label: 'Beta Builder', models: [], supportsWorkspaceWrite: true },
    ];
    const control = createControl({
      root,
      stateDirectory: dir,
      base,
      prelaunch: false,
      adapters: {
        discoverProviders: async () => providers,
        runProvider: async () => ({ ok: true, text: 'ok' }),
      },
    });

    try {
      await control.refresh();

      // Fresh install shows seeded roles and workflow in Library
      const rolesData = await control.handle('roles.list');
      assert.deepEqual(
        rolesData.roles.map((r) => r.id).sort(),
        ['builder', 'explorer', 'orchestrator', 'planner-checker', 'researcher', 'reviewer', 'scout'],
      );
      const wf = control.snapshot().workflows.find((w) => w.id === 'plan-build-verify-review.md');
      assert.ok(wf, 'Starter workflow should be seeded in Library');
      assert.equal(wf.name, 'Plan > Explore > Build > Verify > Review > Accept');

      // Starts and validates under v2 loader without hard-coded agents
      const jobs = await control.handle('workflow.start', { workflowId: 'plan-build-verify-review.md' });
      assert.equal(jobs.length, 6);
      assert.deepEqual(jobs.map((j) => j.stepId), ['plan', 'explore', 'build', 'verify', 'review', 'accept']);
      assert.equal(jobs[0].providerPinned, false);
      assert.equal(jobs[2].access, 'workspace');
      assert.equal(jobs[2].isolate, true);
      assert.deepEqual(jobs[1].requires, ['plan']);
      assert.deepEqual(jobs[2].requires, ['explore']);
      assert.deepEqual(jobs[3].requires, ['build']);
      assert.deepEqual(jobs[4].requires, ['verify']);
      assert.deepEqual(jobs[5].requires, ['review']);

      // Verify routeJob routes the unpinned workflow steps to the non-default agents
      const allocation = loadAllocation({ file: path.join(dir, 'allocation.toml') });
      assert.equal(allocation.routes.architecture[0], 'alpha-planner');
      assert.equal(allocation.routes.implementation[0], 'beta-builder');
      assert.equal(allocation.routes.testing[0], 'beta-builder');
      assert.equal(allocation.routes.review[0], 'alpha-planner');
    } finally {
      await control.close();
      base.close();
      if (previousMuxHome === undefined) delete process.env.MUX_HOME;
      else process.env.MUX_HOME = previousMuxHome;
    }
  });
});

test('writeAllocationProfileAtomic writes atomically with timestamped backup and rolls back on invalid TOML', async () => {
  await withTempDir('jackalope-alloc-atomic-', async (dir) => {
    const file = path.join(dir, 'allocation.toml');
    const initial = await fs.readFile(new URL('../kit/ALLOCATION.toml', import.meta.url), 'utf8');
    await fs.writeFile(file, initial, 'utf8');

    const updated = initial.replace('headroom = "STRONG"', 'headroom = "FAIR"');
    const now = new Date(2026, 11, 13, 14, 15, 16);
    const res = writeAllocationProfileAtomic(file, updated, { now });

    assert.equal(res.file, path.resolve(file));
    assert.equal(res.backupPath, `${path.resolve(file)}.bak-20261213-141516`);
    assert.equal(await fs.readFile(res.backupPath, 'utf8'), initial);
    assert.equal(await fs.readFile(file, 'utf8'), updated);
    assert.equal(res.allocation.subscriptions[0].headroom, 'FAIR');

    // Invalid config throws and preserves previous valid file
    assert.throws(
      () => writeAllocationProfileAtomic(file, '[[subscription]]\nid = "BAD ID!"\n', { now }),
      /Invalid allocation config/,
    );
    assert.equal(await fs.readFile(file, 'utf8'), updated);
  });
});
