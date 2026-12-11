import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { loadAgentRegistry, quotaPathValue, validateAgentManifest } from '../src/agent-registry.mjs';
import { installKit, initProject, inspectProject, applyManagedAction } from '../src/mux/kit.mjs';
import { readProviderQuota } from '../src/providers.mjs';

const base = { id: 'example', label: 'Example' };
const headless = { enabled: true, verified: true, args: [], access: { 'read-only': [] }, prompt: 'stdin' };
const cleanup = (dir) => fs.rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });

test('quota paths and manifest fields validate on every platform', () => {
  assert.equal(quotaPathValue({ a: { b: 42 } }, 'a.b'), 42);
  assert.equal(quotaPathValue({ a: {} }, 'a.b'), undefined);
  for (const rulesFile of ['../x.md', 'AGENTS.md', 'GEMINI.md', 'x.txt']) {
    assert.throws(() => validateAgentManifest({ ...base, rulesFile }));
    assert.equal(validateAgentManifest({ ...base, rulesFile }, { strict: false }).rulesFile, null);
  }
  for (const quota of [{ args: [], jsonPath: 'a..b' }, { args: Array(21).fill('a'), jsonPath: 'a' }, { args: ['x'.repeat(201)], jsonPath: 'a' }, { args: [], jsonPath: 'a', resetPath: '../x' }]) {
    assert.throws(() => validateAgentManifest({ ...base, quota }));
    assert.equal(validateAgentManifest({ ...base, quota }, { strict: false }).quota, null);
  }
});

test('only active trusted agents supply managed rule files and quota', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'agent-rules-'));
  const oldHome = process.env.MUX_HOME;
  try {
    process.env.MUX_HOME = path.join(dir, 'home');
    const global = path.join(process.env.MUX_HOME, 'agents');
    const project = path.join(dir, 'project');
    const projectAgents = path.join(dir, 'project-agents');
    const kitDir = path.join(dir, 'kit');
    await fs.mkdir(global, { recursive: true });
    await fs.mkdir(projectAgents, { recursive: true });
    await fs.mkdir(project);
    await installKit({ kitDir });
    await fs.writeFile(path.join(global, 'claude.json'), JSON.stringify({ id: 'claude', label: 'Claude', rulesFile: 'CLAUDE.md', headless }));
    await fs.writeFile(path.join(projectAgents, 'claude.json'), JSON.stringify({ id: 'claude', label: 'Changed', binary: 'bad', rulesFile: 'EVIL.md', quota: { args: [], jsonPath: 'x' } }));
    await fs.writeFile(path.join(projectAgents, 'evil.json'), JSON.stringify({ ...base, rulesFile: 'EVIL.md', quota: { args: [], jsonPath: 'x' } }));
    const registry = loadAgentRegistry({ userDir: global, projectDir: projectAgents });
    assert.equal(registry.byId.get('claude').rulesFile, 'CLAUDE.md');
    assert.equal(registry.byId.get('claude').binary, 'claude');
    assert.equal(registry.byId.get('claude').quota, null);
    assert.equal(registry.byId.get('example').rulesFile, null);
    assert.equal(registry.byId.get('example').quota, null);
    await initProject(project, { kitDir, excludeFromGit: false });
    const target = path.join(project, 'CLAUDE.md');
    const content = await fs.readFile(target, 'utf8');
    assert.match(content, /Read and follow AGENTS\.md/);
    await fs.writeFile(target, `before\n${content.replace('Read and follow', 'Changed')}after\n`);
    assert.equal((await inspectProject(project, { kitDir })).files.find((f) => f.file === 'CLAUDE.md').state, 'drifted');
    await applyManagedAction(project, 'CLAUDE.md', 'overwrite', { kitDir });
    assert.match(await fs.readFile(target, 'utf8'), /^before\n[\s\S]*after\n$/);
    await fs.writeFile(path.join(global, 'claude.json'), JSON.stringify({ id: 'claude', label: 'Claude', rulesFile: 'CLAUDE.md', headless: { ...headless, enabled: false } }));
    assert.equal((await inspectProject(project, { kitDir })).files.some((f) => f.file === 'CLAUDE.md'), false);
  } finally {
    if (oldHome === undefined) delete process.env.MUX_HOME; else process.env.MUX_HOME = oldHome;
    await cleanup(dir);
  }
});

test('trusted quota command parses JSON and rejects invalid values', { skip: process.platform === 'win32' }, async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'agent-quota-'));
  const oldHome = process.env.MUX_HOME;
  const oldPath = process.env.PATH;
  try {
    process.env.MUX_HOME = dir;
    process.env.PATH = `${dir}${path.delimiter}${oldPath}`;
    await fs.mkdir(path.join(dir, 'agents'));
    await fs.writeFile(path.join(dir, 'agents', 'example.json'), JSON.stringify({ ...base, binary: 'fixture-quota', quota: { args: [], jsonPath: 'usage.remaining', resetPath: 'usage.reset' } }));
    const command = path.join(dir, 'fixture-quota');
    for (const [output, expected] of [['{"usage":{"remaining":5,"reset":"2099-01-01T00:00:00Z"}}', 5], ['bad', null], ['{"usage":{"remaining":101}}', null], ['{}', null]]) {
      await fs.writeFile(command, `#!/bin/sh\nprintf '%s' '${output}'\n`, { mode: 0o755 });
      const result = await readProviderQuota('example', { refresh: true });
      assert.equal(result.remainingPercent, expected);
      assert.equal(result.status, expected === null ? 'unknown' : 'known');
      if (expected === 5) assert.equal(result.windows[0].resetAt, '2099-01-01T00:00:00.000Z');
    }
  } finally {
    if (oldHome === undefined) delete process.env.MUX_HOME; else process.env.MUX_HOME = oldHome;
    process.env.PATH = oldPath;
    await cleanup(dir);
  }
});
