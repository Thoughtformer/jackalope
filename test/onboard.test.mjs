import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, writeFile, rm, readdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, basename } from 'node:path';
import { addAgent, checkRecipe, doctorAgents } from '../src/onboard.mjs';
import { loadAgentRegistry, loadTrustedRegistry } from '../src/agent-registry.mjs';
import { launch, readProviderQuota } from '../src/providers.mjs';

const cleanup = (dir) => rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
const resolver = () => ({ command: process.execPath, prefixArgs: [], installed: true });
const help = '--start --safe --write --model --input --quota';
const launcher = async (_binary, args) => ({ code: 0, stdout: args.at(-1) === '--version' ? 'v1\n' : help });
const config = (arg = false) => ({ headless: { enabled: false, verified: false, prompt: arg ? 'arg' : 'stdin', ...(arg ? { promptFlag: '--input' } : {}), args: ['--start'], output: 'text', access: { 'read-only': ['--safe'], 'workspace-write': ['--write'] }, model: ['--model', '{model}'], timeoutMinutes: 1 } });
const runner = async ({ prompt, access, cwd }) => {
  if (prompt.includes('ONBOARD.txt') && access === 'workspace-write') await writeFile(join(cwd, 'ONBOARD.txt'), 'OK');
  return { ok: true, text: 'ONBOARD-OK', exitCode: 0 };
};

test('recipes require advertised flags', () => {
  assert.deepEqual(checkRecipe(config(true).headless, help), []);
  assert.deepEqual(checkRecipe(config(true).headless, '--start --safe --write --model'), ['--input']);
});

test('onboarding accepts both prompt shapes, rejects failed probes, and doctors changes', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'onboard-tests-'));
  const previous = process.env.MUX_HOME;
  process.env.MUX_HOME = dir;
  try {
    for (const [id, arg] of [['alpha-fixture', false], ['beta-fixture', true]]) {
      const file = join(dir, `${id}-config`);
      await writeFile(file, JSON.stringify(config(arg)));
      const result = await addAgent({ id, from: file, launcher, resolver, runner });
      assert.equal(result.probes.length, 3);
      const loaded = loadTrustedRegistry().byId.get(id);
      assert.equal(loaded.headless.enabled, true);
      assert.equal(loaded.headless.verified, true);
      assert.equal(loaded.fingerprint.version, 'v1');
    }
    const file = join(dir, 'failure-config');
    await writeFile(file, JSON.stringify(config()));
    await assert.rejects(addAgent({ id: 'failure-fixture', from: file, launcher, resolver, runner: async (args) => { if (args.prompt.includes('ONBOARD.txt')) await writeFile(join(args.cwd, 'ONBOARD.txt'), 'OK'); return { ok: true, text: 'ONBOARD-OK' }; } }), /read-only access does not prevent writes/);
    await assert.rejects(readFile(join(dir, 'agents', 'failure-fixture.json')));
    await assert.rejects(addAgent({ id: 'signin-fixture', from: file, launcher, resolver, runner: async () => ({ ok: false, needsInput: true, error: 'Please sign in' }) }), /needs sign-in.*\nPlease sign in/);
    await assert.rejects(readFile(join(dir, 'agents', 'signin-fixture.json')));
    await addAgent({ id: 'dry-fixture', from: file, launcher, resolver, dryRun: true, print: () => {} });
    await assert.rejects(readFile(join(dir, 'agents', 'dry-fixture.json')));
    await assert.rejects(addAgent({ id: 'alpha-fixture', from: file, launcher, resolver, runner }), /already exists/);
    await addAgent({ id: 'readonly-fixture', from: file, launcher, resolver, runner, noWriteProbe: true });
    assert.equal(Object.hasOwn(loadTrustedRegistry().byId.get('readonly-fixture').headless.access, 'workspace-write'), false);
    await doctorAgents({ resolver, launcher, print: () => {} });
    assert.equal(loadTrustedRegistry().byId.get('alpha-fixture').headless.verified, true);
    const invalid = join(dir, 'agents', 'broken.json');
    await writeFile(invalid, '{');
    const messages = [];
    await doctorAgents({ resolver, launcher: async (binary, args) => ({ code: 0, stdout: args.at(-1) === '--version' ? 'v1' : `${help} changed` }), print: (message) => messages.push(message) });
    assert.equal(loadTrustedRegistry().byId.get('alpha-fixture').headless.verified, false);
    assert.ok(messages.some((message) => message.includes('broken.json')));
  } finally {
    if (previous === undefined) delete process.env.MUX_HOME; else process.env.MUX_HOME = previous;
    await cleanup(dir);
  }
});

test('default quota launcher is the exported launcher', { skip: process.platform === 'win32' }, async () => {
  const manifest = { providerId: 'launcher-fixture', binary: basename(process.execPath), label: 'Launcher', quota: { args: ['-p', 'JSON.stringify({remaining:42})'], jsonPath: 'remaining' } };
  const quota = await readProviderQuota(manifest.providerId, { manifest });
  const direct = await launch(process.execPath, manifest.quota.args, {});
  assert.equal(quota.remainingPercent, JSON.parse(direct.stdout).remaining);
});

test('fingerprints respect trust layers and invalid data is reported', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'onboard-registry-'));
  try {
    const userDir = join(dir, 'global'); const projectDir = join(dir, 'project');
    await mkdir(userDir); await mkdir(projectDir);
    await writeFile(join(userDir, 'invalid.json'), JSON.stringify({ id: 'invalid-fixture', label: 'Invalid', fingerprint: { version: 'x', helpSha256: 'bad' } }));
    await writeFile(join(projectDir, 'project.json'), JSON.stringify({ id: 'project-fixture', label: 'Project', fingerprint: { version: 'x', helpSha256: 'a'.repeat(64) } }));
    const registry = loadAgentRegistry({ userDir, projectDir });
    assert.equal(registry.byId.get('project-fixture').fingerprint, null);
    assert.equal(registry.byId.get('invalid-fixture').fingerprint, null);
    assert.ok(registry.invalid.some((entry) => entry.field === 'fingerprint'));
  } finally { await cleanup(dir); }
});

test('candidate quota uses injected launcher and existing unknown path remains unknown', async () => {
  assert.equal(typeof launch, 'function');
  const normal = await readProviderQuota('uninstalled-quota-fixture', { refresh: true });
  assert.equal(normal.status, 'unknown');
  let called = false;
  const manifest = { providerId: 'quota-fixture', binary: basename(process.execPath).replace(/\.exe$/i, ''), label: 'Quota', quota: { args: ['--quota'], jsonPath: 'remaining' } };
  const quota = await readProviderQuota(manifest.providerId, { manifest, launcher: async () => { called = true; return { code: 0, stdout: '{"remaining":75}' }; } });
  assert.equal(called, true);
  assert.equal(quota.remainingPercent, 75);
});

test('candidate quota never populates the ordinary quota cache', async () => {
  const id = 'isolated-quota-fixture';
  const manifest = { providerId: id, binary: basename(process.execPath).replace(/\.exe$/i, ''), label: 'Quota', quota: { args: ['--quota'], jsonPath: 'remaining' } };
  const candidate = await readProviderQuota(id, { manifest, launcher: async () => ({ code: 0, stdout: '{"remaining":33}' }) });
  assert.equal(candidate.remainingPercent, 33);
  const ordinary = await readProviderQuota(id);
  assert.equal(ordinary.status, 'unknown');
});

test('onboarding core contains no shipped agent ids or binary names', async () => {
  const source = await readFile(new URL('../src/onboard.mjs', import.meta.url), 'utf8');
  const dir = new URL('../agents/', import.meta.url);
  for (const file of await readdir(dir)) {
    if (!file.endsWith('.json')) continue;
    const agent = JSON.parse(await readFile(new URL(file, dir), 'utf8'));
    for (const name of [agent.id, agent.binary]) {
      if (!name) continue;
      assert.doesNotMatch(source, new RegExp(`\\b${name.replace(/[.*+?^${}()|[\\]\\\\]/g, '\\$&')}\\b`, 'i'));
    }
  }
});

test('built-in takeovers are rejected by the CLI', { skip: process.platform === 'win32' }, async () => {
  const { spawnSync } = await import('node:child_process');
  for (const id of ['codex', 'agy']) {
    const result = spawnSync(process.execPath, ['bin/jackalope.mjs', 'agents', 'add', id, '--force'], { encoding: 'utf8' });
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /cannot be taken over/);
  }
});

test('provider execution and default quota use the exported launcher binding', async () => {
  const source = await readFile(new URL('../src/providers.mjs', import.meta.url), 'utf8');
  assert.match(source, /export function launch\(/);
  assert.match(source, /launcher = launch/);
  assert.match(source.slice(source.indexOf('export async function runProvider')), /await launch\(/);
});

test('both fixture shapes reach generic provider invocation', async () => {
  const { providerInvocation } = await import('../src/providers.mjs');
  const { validateAgentManifest, isHeadlessActive } = await import('../src/agent-registry.mjs');
  for (const arg of [false, true]) {
    const raw = config(arg);
    const manifest = validateAgentManifest({ ...raw, id: 'shape-fixture', label: 'Shape', headless: { ...raw.headless, enabled: true, verified: true } }, { source: 'user' });
    const registry = { byProviderId: new Map([[manifest.providerId, manifest]]) };
    const invocation = providerInvocation({ providerId: manifest.providerId, prompt: 'hello world', registry });
    assert.equal(isHeadlessActive(manifest), true);
    assert.equal(invocation.input, arg ? '' : 'hello world');
    if (arg) assert.equal(invocation.args.at(-1), '--input=hello world');
  }
});

test('wizard matches equivalent file configurations for both prompt modes and omits instruction questions', async () => {
  const { interactiveWizard } = await import('../src/onboard.mjs');
  const { validateAgentManifest } = await import('../src/agent-registry.mjs');
  const { Readable, Writable } = await import('node:stream');
  for (const arg of [false, true]) {
    const answers = ['', arg ? 'arg' : 'stdin', ...(arg ? ['--input'] : []), '--start', '--safe', '--write', '--model', 'text', 'none', 'yes'];
    let questions = '';
    const output = new Writable({ write(chunk, _encoding, done) { questions += chunk.toString(); done(); } });
    const wizard = await interactiveWizard({ id: 'wizard-fixture', binary: 'wizard-fixture', providerId: 'wizard-fixture', label: 'wizard-fixture', helpText: help, input: Readable.from([`${answers.join('\n')}\n`]), output });
    const equivalent = { ...config(arg), id: 'wizard-fixture', binary: 'wizard-fixture', providerId: 'wizard-fixture', label: 'wizard-fixture' };
    equivalent.headless.enabled = true; equivalent.headless.verified = true; equivalent.headless.timeoutMinutes = 10;
    assert.deepEqual(validateAgentManifest(wizard, { source: 'user' }), validateAgentManifest(equivalent, { source: 'user' }));
    assert.doesNotMatch(questions, /instruction|rules? file/i);
  }
});

test('candidate detection finds options in different help shapes', async () => {
  const { detectCandidates } = await import('../src/onboard.mjs');
  assert.ok(detectCandidates('run --prompt --read-only --yes --model --json').prompt.includes('--prompt'));
  assert.ok(detectCandidates('exec -p --permission-mode plan accept-edits -m --output-format').write.includes('accept-edits'));
  assert.ok(detectCandidates('exec -p --permission-mode plan accept-edits -m --output-format').output.includes('--output-format'));
});

test('allocation append creates a subscription and surface and rolls back invalid additions', async () => {
  const { appendSurface, loadAllocation } = await import('../src/allocation-config.mjs');
  const dir = await mkdtemp(join(tmpdir(), 'onboard-allocation-'));
  const previous = process.env.MUX_HOME;
  process.env.MUX_HOME = dir;
  try {
    const result = appendSurface({ id: 'surface-fixture', label: 'Fixture', subscription: { id: 'subscription-fixture', tier: 'free', headroom: 'FAIR' } });
    assert.ok(result.subscriptions.some((entry) => entry.id === 'subscription-fixture'));
    assert.deepEqual(result.surfaces.find((entry) => entry.id === 'surface-fixture').ratings, {});
    const file = join(dir, 'allocation.toml');
    const before = await readFile(file, 'utf8');
    assert.throws(() => appendSurface({ id: 'surface-fixture', subscription: 'subscription-fixture' }), /duplicate/);
    assert.equal(await readFile(file, 'utf8'), before);
    assert.ok(loadAllocation().surfaces.some((entry) => entry.id === 'surface-fixture'));
  } finally {
    if (previous === undefined) delete process.env.MUX_HOME; else process.env.MUX_HOME = previous;
    await cleanup(dir);
  }
});

test('nonterminal without recipe reports candidates and guidance without writing', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'onboard-nonterminal-'));
  const previous = process.env.MUX_HOME;
  process.env.MUX_HOME = dir;
  try {
    const messages = [];
    await assert.rejects(addAgent({ id: 'missing-recipe-fixture', launcher, resolver, input: { isTTY: false }, print: (message) => messages.push(message) }), /--interactive.*--from/);
    assert.ok(messages.some((message) => message.includes('Detected candidates')));
    await assert.rejects(readFile(join(dir, 'agents', 'missing-recipe-fixture.json')));
  } finally {
    if (previous === undefined) delete process.env.MUX_HOME; else process.env.MUX_HOME = previous;
    await cleanup(dir);
  }
});
