import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, readdir, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { addAgent, ruleCandidates } from '../src/onboard.mjs';
import { loadAgentRegistry } from '../src/agent-registry.mjs';
import { providerInvocation } from '../src/providers.mjs';
import { initProject, defaultRepoKitDir } from '../src/mux/kit.mjs';

const cleanup = (dir) => rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
const launcher = async (_command, args) => ({ code: 0, stdout: args.at(-1) === '--version' ? 'v1' : '--input EXTRA.md path/BAD.md nope.txt' });
const resolver = () => ({ command: 'fake', prefixArgs: [] });
const prefix = 'Before anything else, read and follow AGENTS.md in the project root if it exists.\n\n';

test('codeword detection selects native, file, and prompt delivery with both invocation shapes', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'rules-test-')); const old = process.env.MUX_HOME; process.env.MUX_HOME = dir;
  try {
    for (const [name, target, arg] of [['native-fixture', 'AGENTS.md', false], ['file-fixture', 'CLAUDE.md', true], ['decoy-fixture', 'decoy', false], ['none-fixture', 'none', true]]) {
      const recipe = join(dir, name + '.json');
      await writeFile(recipe, JSON.stringify({ headless: { prompt: arg ? 'arg' : 'stdin', ...(arg ? { promptFlag: '--input' } : {}), access: { 'read-only': [] } } }));
      const runner = async ({ prompt, cwd }) => {
        if (prompt.startsWith('Without reading')) {
          const names = await readdir(cwd);
          const selected = target === 'decoy' ? names.find((entry) => entry.startsWith('notes-')) : target;
          return { ok: true, text: selected === 'none' ? 'NONE' : await readFile(join(cwd, selected), 'utf8') };
        }
        assert.equal((await readdir(cwd)).some((entry) => entry.endsWith('.md')), false);
        return { ok: true, text: 'ONBOARD-OK' };
      };
      const result = await addAgent({ id: name, from: recipe, launcher, resolver, runner, print: () => {} });
      const manifest = loadAgentRegistry({ userDir: join(dir, 'agents') }).byId.get(name);
      assert.equal(manifest.rulesDelivery, target === 'AGENTS.md' ? 'native' : target === 'CLAUDE.md' ? 'file' : 'prompt');
      if (target === 'CLAUDE.md') {
        assert.equal(manifest.rulesFile, 'CLAUDE.md');
        const project = join(dir, 'project'); await mkdir(project);
        await initProject(project, { kitDir: defaultRepoKitDir(), projectsFile: join(dir, 'projects.json'), excludeFromGit: false });
        assert.match(await readFile(join(project, 'CLAUDE.md'), 'utf8'), /Read and follow AGENTS\.md/);
      } else assert.equal(manifest.rulesFile, null);
      if (manifest.rulesDelivery === 'prompt') {
        const invocation = providerInvocation({ providerId: name, prompt: 'task', registry: { byProviderId: new Map([[name, manifest]]) } });
        assert.equal(arg ? invocation.args.at(-1) : invocation.input, arg ? `--input=${prefix}task` : `${prefix}task`);
      }
      console.log(result.rulesLine);
    }
  } finally { if (old === undefined) delete process.env.MUX_HOME; else process.env.MUX_HOME = old; await cleanup(dir); }
});

test('candidate names merge help and user list with invalid names rejected', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'rules-names-')); const old = process.env.MUX_HOME; process.env.MUX_HOME = dir;
  try {
    await writeFile(join(dir, 'rule-files.txt'), 'custom.md\n../invalid.md\nnot-txt\nagents.md\n');
    const names = await ruleCandidates('Use EXTRA.md; avoid path/BAD.md or other.txt');
    assert.ok(names.includes('EXTRA.md')); assert.ok(names.includes('custom.md'));
    assert.ok(!names.includes('BAD.md')); assert.ok(!names.includes('../invalid.md')); assert.equal(names.filter((n) => n.toLowerCase() === 'agents.md').length, 1);
  } finally { if (old === undefined) delete process.env.MUX_HOME; else process.env.MUX_HOME = old; await cleanup(dir); }
});

test('legacy delivery remains native and invalid global delivery is recorded', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'rules-registry-'));
  try {
    await writeFile(join(dir, 'one.json'), JSON.stringify({ id: 'one', label: 'One', rulesFile: 'ONE.md' }));
    await writeFile(join(dir, 'two.json'), JSON.stringify({ id: 'two', label: 'Two', rulesDelivery: 'bad' }));
    const registry = loadAgentRegistry({ userDir: dir });
    assert.equal(registry.byId.get('one').rulesDelivery, 'native'); assert.equal(registry.byId.get('one').rulesFile, 'ONE.md');
    assert.equal(registry.byId.get('two').rulesDelivery, 'native'); assert.ok(registry.invalid.some((entry) => entry.id === 'two' && entry.field === 'rulesDelivery'));
  } finally { await cleanup(dir); }
});
