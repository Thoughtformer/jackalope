import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { generateRoutes, loadAllocation } from '../src/allocation-config.mjs';
import { initialPreferences, routeJob, taskRoutes } from '../src/workflows.mjs';
import { createControl } from '../src/control.mjs';
import { openStore } from '../src/store.mjs';
import { rm } from 'node:fs/promises';
import { taskLabelFor } from '../src/workflows.mjs';
import { canWrite } from '../src/allocation-config.mjs';
import { readFileSync } from 'node:fs';

const cliPath = fileURLToPath(new URL('../bin/jackalope.mjs', import.meta.url));
const defaultTomlPath = fileURLToPath(new URL('../kit/ALLOCATION.toml', import.meta.url));

test('custom tasks route, create jobs, and accept skills', async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'jackalope-custom-'));
  const previous = process.env.MUX_HOME;
  let control;
  let base;
  try {
    const file = path.join(dir, 'allocation.toml');
    writeFileSync(file, `[tasks]\ncopy_review = { label = "Copy review" }\nempty_task = { label = "Empty" }\n[[subscription]]\nid = "paid"\nlabel = "Paid"\ntier = "paid"\nheadroom = "STRONG"\n[[surface]]\nid = "codex"\nlabel = "Codex"\nkind = "cli"\nsubscription = "paid"\nratings = { copy_review = "TOP" }\n`);
    process.env.MUX_HOME = dir;
    const allocation = loadAllocation();
    assert.deepEqual(allocation.routes.copy_review, ['codex']);
    assert.deepEqual(allocation.routes.empty_task, []);
    const cli = JSON.parse(execFileSync(process.execPath, [cliPath, 'routes', '--json', '--allocation', file], { encoding: 'utf8' }));
    assert.deepEqual(cli.routes.copy_review, { order: ['codex'], source: 'ratings' });
    base = openStore(':memory:');
    control = createControl({ root: dir, stateDirectory: dir, base, adapters: { discoverProviders: async () => [] } });
    const note = await control.handle('note.add', { text: 'Review copy' });
    const skill = await control.handle('skills.create', { name: 'Copy', task: 'copy_review', text: 'Check copy.' });
    await control.handle('skills.install', { id: skill.id });
    const job = await control.handle('job.create', { noteId: note.id, task: 'copy_review', skillIds: [skill.id] });
    assert.equal(job.owner, 'Copy review');
    assert.deepEqual(job.skillIds, [skill.id]);
  } finally {
    if (control) await control.close();
    if (base) base.close();
    if (previous === undefined) delete process.env.MUX_HOME; else process.env.MUX_HOME = previous;
    await rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

test('custom task validation reports the allocation path', () => {
  withTempDir((dir) => {
    const file = path.join(dir, 'allocation.toml');
    for (const entry of ['analysis = { label = "Collision" }', 'Bad = { label = "Invalid" }', 'missing = { other = "No label" }']) {
      writeFileSync(file, `[tasks]\n${entry}\n`);
      assert.throws(() => loadAllocation({ file }), (error) => error.message.includes(file));
    }
  });
});

test('custom task labels can use valid inherited-property names', () => {
  assert.equal(taskLabelFor('constructor', { tasks: { constructor: { label: 'Constructor' } } }), 'Constructor');
});

test('custom task writes must be boolean and default to false', () => {
  withTempDir((dir) => {
    const file = path.join(dir, 'allocation.toml');
    const config = readFileSync(defaultTomlPath, 'utf8');
    for (const [value, expected] of [['true', true], ['false', false], ['', false]]) {
      writeFileSync(file, config.replace('[routes]', `[tasks]\nwrite_tests = { label = "Write tests"${value ? `, writes = ${value}` : ''} }\n[routes]`));
      const allocation = loadAllocation({ file });
      assert.equal(canWrite('write_tests', allocation), expected);
      assert.equal(canWrite('analysis', allocation), false);
      assert.equal(canWrite('implementation', allocation), true);
    }
    writeFileSync(file, config.replace('[routes]', '[tasks]\nwrite_tests = { label = "Write tests", writes = "yes" }\n[routes]'));
    assert.throws(() => loadAllocation({ file }), (error) => error.message.includes(file) && /writes must be a boolean/.test(error.message));
  });
});


function withTempDir(fn) {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'jackalope-alloc-'));
  try {
    return fn(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test('default kit/ALLOCATION.toml reproduces taskRoutes exactly for every task', () => {
  const loaded = loadAllocation({ file: defaultTomlPath });
  const generated = generateRoutes(loaded);

  assert.equal(loaded.source, defaultTomlPath);
  assert.deepEqual(Object.keys(generated.routes), Object.keys(taskRoutes));
  for (const task of Object.keys(taskRoutes)) {
    assert.deepEqual(generated.routes[task], taskRoutes[task], `mismatch on task "${task}"`);
    assert.deepEqual(loaded.routes[task], taskRoutes[task], `loaded mismatch on task "${task}"`);
    assert.equal(generated.routeSources[task], 'routes table');
  }

  const manual = loaded.surfaces.filter((s) => s.kind === 'manual');
  assert.equal(manual.length, 9);
  assert.deepEqual(
    manual.map(({ id, label, url }) => [id, label, url]),
    [
      ['claude', 'Claude', 'https://claude.ai/new'],
      ['grok', 'Grok', 'https://grok.com/'],
      ['chatgpt-web', 'ChatGPT', 'https://chatgpt.com/'],
      ['chatgpt-images', 'ChatGPT Images', 'https://chatgpt.com/images'],
      ['gemini-web', 'Gemini', 'https://gemini.google.com/app'],
      ['gemini-deep-research', 'Gemini Deep Research', 'https://gemini.google.com/app'],
      ['nano-banana', 'Gemini image generation', 'https://gemini.google.com/app'],
      ['notebooklm', 'NotebookLM', 'https://notebooklm.google.com/'],
      ['flow', 'Google Flow', 'https://labs.google/fx/tools/flow'],
    ],
  );
});

test('fixture stack without [routes] sorts by rating, headroom, paid-first, then declaration order', () => {
  withTempDir((dir) => {
    const file = path.join(dir, 'allocation.toml');
    writeFileSync(file, `
[[subscription]]
id = "claude-pro"
label = "Claude Pro"
tier = "paid"
headroom = "FAIR"

[[subscription]]
id = "gemini-free"
label = "Gemini Free"
tier = "free"
headroom = "FAIR"

[[subscription]]
id = "ollama-local"
label = "Ollama Local"
tier = "free"
headroom = "STRONG"

[[surface]]
id = "claude-code"
subscription = "claude-pro"
kind = "cli"
label = "Claude Code"
ratings = { implementation = "TOP", review = "TOP", research = "STRONG", strategy = "FAIR", writing = "STRONG" }

[[surface]]
id = "gemini-web"
subscription = "gemini-free"
kind = "manual"
label = "Gemini Web"
url = "https://gemini.google.com/app"
ratings = { implementation = "NONE", review = "FAIR", research = "TOP", strategy = "FAIR", writing = "STRONG" }

[[surface]]
id = "aider-ollama"
subscription = "ollama-local"
kind = "cli"
label = "Aider (Ollama)"
ratings = { implementation = "STRONG", review = "STRONG", research = "STRONG", strategy = "WEAK", writing = "FAIR" }

[[surface]]
id = "claude-chat"
subscription = "claude-pro"
kind = "manual"
label = "Claude Chat"
url = "https://claude.ai/new"
ratings = { writing = "STRONG" }
`, 'utf8');

    const loaded = loadAllocation({ file });
    const { routes, routeSources } = generateRoutes(loaded);

    // Rating descending; NONE excluded
    assert.deepEqual(routes.implementation, ['claude-code', 'aider-ollama']);
    assert.equal(routeSources.implementation, 'ratings');

    // Rating descending (TOP > STRONG > FAIR)
    assert.deepEqual(routes.review, ['claude-code', 'aider-ollama', 'gemini-web']);

    // Tie-break #2: headroom descending (ollama-local STRONG beats claude-pro FAIR when both STRONG)
    assert.deepEqual(routes.research, ['gemini-web', 'aider-ollama', 'claude-code']);

    // Tie-break #3: paid before free when rating & headroom tie (claude-pro FAIR paid > gemini-free FAIR free)
    assert.deepEqual(routes.strategy, ['claude-code', 'gemini-web', 'aider-ollama']);

    // Tie-break #4: declaration order when rating, headroom & tier all tie (claude-code before claude-chat, both before free gemini-web)
    assert.deepEqual(routes.writing, ['claude-code', 'claude-chat', 'gemini-web', 'aider-ollama']);

    // Task with no rated candidates gets []
    assert.deepEqual(routes.video, []);
  });
});

test('validation errors include file path for invalid task, unknown subscription, bad rating, and malformed TOML', () => {
  withTempDir((dir) => {
    const cases = [
      {
        name: 'invalid-task-in-ratings.toml',
        content: `
[[subscription]]
id = "sub1"
tier = "paid"
headroom = "STRONG"

[[surface]]
id = "agent1"
subscription = "sub1"
kind = "cli"
ratings = { bogus_task = "TOP" }
`,
        match: /bogus_task/,
      },
      {
        name: 'invalid-task-in-routes.toml',
        content: `
[[subscription]]
id = "sub1"
tier = "paid"
headroom = "STRONG"

[[surface]]
id = "agent1"
subscription = "sub1"
kind = "cli"

[routes]
not_a_task = ["agent1"]
`,
        match: /not_a_task/,
      },
      {
        name: 'unknown-sub.toml',
        content: `
[[subscription]]
id = "sub1"
tier = "paid"
headroom = "STRONG"

[[surface]]
id = "agent1"
subscription = "missing-sub"
kind = "cli"
`,
        match: /missing-sub/,
      },
      {
        name: 'bad-rating.toml',
        content: `
[[subscription]]
id = "sub1"
tier = "paid"
headroom = "STRONG"

[[surface]]
id = "agent1"
subscription = "sub1"
kind = "cli"
ratings = { review = "AMAZING" }
`,
        match: /AMAZING/,
      },
      {
        name: 'malformed.toml',
        content: `
[[subscription]]
id = "sub1"
tier = "paid"
headroom = "STRONG"
ratings = { broken = "unterminated
`,
        match: /malformed TOML/,
      },
    ];

    for (const tc of cases) {
      const file = path.join(dir, tc.name);
      writeFileSync(file, tc.content, 'utf8');
      assert.throws(
        () => loadAllocation({ file }),
        (err) => {
          assert.ok(err instanceof Error);
          assert.ok(err.message.includes(file), `expected file path "${file}" in "${err.message}"`);
          assert.match(err.message, tc.match);
          return true;
        },
        `expected throw for ${tc.name}`,
      );
    }
  });
});

test('routeJob uses injected routes while preserving quota and access filtering', () => {
  const now = Date.parse('2026-12-10T12:00:00Z');
  const providers = [
    { id: 'aider-ollama', mode: 'cli', available: true, supportsWorkspaceWrite: true, models: [] },
    { id: 'claude-code', mode: 'cli', available: true, supportsWorkspaceWrite: true, models: [] },
    { id: 'gemini-web', mode: 'manual', available: true, supportsWorkspaceWrite: false, models: [] },
  ];
  const injectedRoutes = {
    implementation: ['gemini-web', 'claude-code', 'aider-ollama'],
    research: ['gemini-web', 'claude-code'],
  };

  // Access filtering: workspace skips manual gemini-web and picks claude-code
  const workspaceRoute = routeJob(
    { task: 'implementation', access: 'workspace', priority: 'normal' },
    providers,
    {},
    initialPreferences,
    now,
    injectedRoutes,
  );
  assert.equal(workspaceRoute.providerId, 'claude-code');
  assert.equal(workspaceRoute.mode, 'cli');

  // Quota filtering: limited claude-code falls through to aider-ollama
  const freshLimit = { observedAt: '2026-12-10T11:30:00Z', resetsAt: '2026-12-10T16:00:00Z', limited: true };
  const afterQuota = routeJob(
    { task: 'implementation', access: 'workspace', priority: 'normal' },
    providers,
    { 'claude-code': freshLimit },
    initialPreferences,
    now,
    injectedRoutes,
  );
  assert.equal(afterQuota.providerId, 'aider-ollama');

  // Read-only picks first eligible from injected order (manual gemini-web)
  const readOnly = routeJob(
    { task: 'research', access: 'read-only', priority: 'normal' },
    providers,
    {},
    initialPreferences,
    now,
    injectedRoutes,
  );
  assert.equal(readOnly.providerId, 'gemini-web');
  assert.equal(readOnly.mode, 'manual');
});

test('MUX_HOME/allocation.toml takes precedence over default and CLI routes prints expected JSON', () => {
  withTempDir((dir) => {
    const file = path.join(dir, 'allocation.toml');
    writeFileSync(file, `
[[subscription]]
id = "local"
tier = "free"
headroom = "STRONG"

[[surface]]
id = "aider-local"
subscription = "local"
kind = "cli"
ratings = { implementation = "TOP" }
`, 'utf8');

    const prevMuxHome = process.env.MUX_HOME;
    try {
      process.env.MUX_HOME = dir;
      const loaded = loadAllocation();
      assert.equal(loaded.source, file);
      assert.deepEqual(loaded.routes.implementation, ['aider-local']);
      assert.equal(loaded.routeSources.implementation, 'ratings');
    } finally {
      if (prevMuxHome === undefined) delete process.env.MUX_HOME;
      else process.env.MUX_HOME = prevMuxHome;
    }

    const out = execFileSync(process.execPath, [cliPath, 'routes', '--json', '--allocation', file], { encoding: 'utf8' });
    const json = JSON.parse(out);
    assert.equal(json.source, file);
    assert.deepEqual(json.routes.implementation, { order: ['aider-local'], source: 'ratings' });
    assert.deepEqual(json.routes.video, { order: [], source: 'ratings' });
  });
});
