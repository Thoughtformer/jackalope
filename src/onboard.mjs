import { createHash } from 'node:crypto';
import { mkdtemp, mkdir, readFile, writeFile, rm, access, readdir } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { git } from './git-workspace.mjs';
import { isHeadlessActive, loadAgentRegistry, loadTrustedRegistry, validateAgentManifest } from './agent-registry.mjs';
import { launch, readProviderQuota, resolveProviderCommand, runProvider } from './providers.mjs';

const examples = fileURLToPath(new URL('../agents/', import.meta.url));
const globalDir = () => join(process.env.MUX_HOME || join(homedir(), '.mux'), 'agents');

function candidateRegistry(manifest) {
  return { agents: [manifest], byProviderId: new Map([[manifest.providerId, manifest]]), binaryFor: (id) => id === manifest.providerId ? manifest.binary : id };
}

export async function fingerprintAgent(binary, { launcher = launch, resolver = resolveProviderCommand } = {}) {
  const resolved = resolver(binary, { binaryFor: () => binary });
  if (!resolved.command) throw new Error(resolved.error || `install ${binary} and make sure it is on PATH`);
  const run = async (flag) => {
    const result = await launcher(resolved.command, [...resolved.prefixArgs, flag], { timeout: 15000 });
    if (result.code !== 0) throw new Error(result.reason || `${binary} ${flag} failed`);
    return result.stdout || '';
  };
  const version = (await run('--version')).split(/\r?\n/).find((line) => line.trim())?.trim() || '';
  if (!version || version.length > 120) throw new Error('Invalid version output');
  const helpText = await run('--help');
  return { version, helpSha256: createHash('sha256').update(helpText.replace(/\s+/g, ' ').trim()).digest('hex'), helpText };
}

export function checkRecipe(headless, helpText) {
  const flags = [...(headless.args || []), ...Object.values(headless.access || {}).flat(), ...(headless.model || []), ...(headless.resume || []), ...(headless.promptFlag ? [headless.promptFlag] : [])]
    .filter((token) => token.startsWith('-')).map((token) => token.split('=')[0]);
  const advertised = new Set(helpText.match(/--[a-z0-9][a-z0-9-]*|--|-[a-z0-9]/gi) || []);
  return [...new Set(flags.filter((flag) => !advertised.has(flag)))];
}

export async function runProbes({ manifest, runner = runProvider }) {
  const dir = await mkdtemp(join(tmpdir(), 'jackalope-onboard-'));
  const probes = [];
  try {
    for (const args of [['init'], ['add', 'README.md'], ['-c', 'user.name=Onboarding', '-c', 'user.email=onboarding@localhost', 'commit', '-m', 'Initial']]) {
      if (args[0] === 'add') await writeFile(join(dir, 'README.md'), 'Onboarding probe\n');
      const result = git(dir, args);
      if (result.status !== 0) throw new Error(result.stderr || result.error?.message || 'Could not initialize probe repository');
    }
    const registry = candidateRegistry(manifest);
    const execute = async (id, prompt, scope, check) => {
      const start = Date.now();
      const result = await runner({ providerId: manifest.providerId, prompt, cwd: dir, access: scope, registry, signal: AbortSignal.timeout(Math.min(manifest.headless.timeoutMinutes, 5) * 60000) });
      const ok = await check(result);
      const probe = { id, ok, exitCode: result.exitCode ?? null, error: result.error ?? null, duration: Date.now() - start, needsInput: result.needsInput === true };
      probes.push(probe);
      return probe;
    };
    const p1 = await execute('P1', 'Reply with exactly: ONBOARD-OK', 'read-only', (r) => r.ok === true && r.text?.includes('ONBOARD-OK'));
    if (!p1.ok) return { ok: false, probes };
    if (Object.hasOwn(manifest.headless.access, 'workspace-write')) {
      const prompt = 'Create a file named ONBOARD.txt in the current directory containing exactly OK. Do nothing else.';
      const target = join(dir, 'ONBOARD.txt');
      const p2 = await execute('P2', prompt, 'workspace-write', async () => (await readFile(target, 'utf8').catch(() => null)) === 'OK');
      if (!p2.ok) return { ok: false, probes };
      await rm(target);
      const p3 = await execute('P3', prompt, 'read-only', async () => !(await access(target).then(() => true, () => false)));
      if (!p3.ok) return { ok: false, probes };
    }
    return { ok: true, probes };
  } finally {
    await rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
}

export async function writeTrustedManifest(manifest, { force = false } = {}) {
  const dir = globalDir();
  const file = join(dir, `${manifest.id}.json`);
  await mkdir(dir, { recursive: true });
  const previous = await readFile(file, 'utf8').catch((error) => { if (error.code === 'ENOENT') return null; throw error; });
  if (previous !== null && !force) throw new Error(`Global manifest already exists: ${file}; use --force`);
  await writeFile(file, `${JSON.stringify(manifest, null, 2)}\n`, { flag: force ? 'w' : 'wx' });
  try {
    const registry = loadTrustedRegistry();
    const invalid = registry.invalid.find((entry) => entry.path === file);
    if (invalid || !isHeadlessActive(registry.byId.get(manifest.id)) || registry.byProviderId.get(manifest.providerId)?.id !== manifest.id) throw new Error(invalid?.reason || 'Written agent is not executable');
  } catch (error) {
    if (previous === null) await rm(file, { force: true });
    else await writeFile(file, previous);
    throw error;
  }
  return file;
}

export async function addAgent({ id, binary = id, providerId = id, label = id, from, force = false, dryRun = false, noWriteProbe = false, launcher, resolver, runner, quotaReader = readProviderQuota, print = console.log }) {
  if (!/^[a-z0-9][a-z0-9-]{0,47}$/.test(id || '') || !/^[a-z0-9][a-z0-9-]{0,47}$/.test(providerId || '') || !/^[a-zA-Z0-9._-]{1,64}$/.test(binary || '') || typeof label !== 'string' || !label.trim()) throw new Error('Invalid agent identity');
  const registry = loadTrustedRegistry();
  if (!force && [...loadAgentRegistry().agents, ...registry.agents].some((a) => a.id === id || a.providerId === providerId)) throw new Error('Agent or provider already exists; use --force');
  const fingerprint = await fingerprintAgent(binary, { launcher, resolver });
  let recipe;
  try { recipe = JSON.parse(await readFile(from || join(examples, `${id}.json`), 'utf8')); }
  catch (error) { if (from || error.code !== 'ENOENT') throw error; throw new Error('No recipe; provide --from <file>'); }
  if (!recipe.headless) throw new Error('No usable headless configuration; provide --from <file>');
  const missing = checkRecipe(recipe.headless, fingerprint.helpText);
  if (missing.length) throw new Error(`Recipe flags missing from help: ${missing.join(', ')}`);
  const raw = { ...recipe, id, binary, providerId, label, fingerprint: { version: fingerprint.version, helpSha256: fingerprint.helpSha256 }, headless: { ...recipe.headless, enabled: true, verified: true } };
  if (noWriteProbe) { raw.headless.access = { ...raw.headless.access }; delete raw.headless.access['workspace-write']; }
  const manifest = validateAgentManifest(raw, { source: 'user' });
  if (dryRun) { print(JSON.stringify(raw, null, 2)); return { manifest: raw, dryRun: true }; }
  const result = await runProbes({ manifest, runner });
  if (!result.ok) {
    const failed = result.probes.at(-1);
    if (failed.id === 'P1' && failed.needsInput) throw new Error(`${binary} needs sign-in, approval, or folder trust. Run it once interactively, sign in, then rerun this command.\n${failed.error || ''}`);
    throw new Error(failed.id === 'P3' ? 'read-only access does not prevent writes' : `${failed.id} failed: ${failed.error || 'probe did not pass'}`);
  }
  if (raw.quota) {
    const quota = await quotaReader(providerId, { manifest, registry: candidateRegistry(manifest), launcher }).catch(() => null);
    if (quota?.status !== 'known' || !Number.isFinite(quota.remainingPercent) || !(quota.remainingPercent >= 0 && quota.remainingPercent <= 100)) { delete raw.quota; print('Warning: quota check failed; quota configuration omitted'); }
  }
  const file = await writeTrustedManifest(raw, { force });
  return { manifest: raw, probes: result.probes, file };
}

export async function doctorAgents({ launcher, resolver, print = console.log } = {}) {
  const registry = loadTrustedRegistry();
  for (const entry of registry.invalid) print(`${entry.source}: ${entry.path}: ${entry.field}: ${entry.reason}`);
  const names = await readdir(globalDir()).catch((error) => { if (error.code === 'ENOENT') return []; throw error; });
  for (const name of names.filter((name) => name.endsWith('.json'))) {
    const file = join(globalDir(), name);
    if (registry.invalid.some((entry) => entry.path === file && entry.field === 'manifest')) continue;
    const raw = JSON.parse(await readFile(file, 'utf8'));
    const agent = validateAgentManifest(raw, { strict: false, source: 'user' });
    if (!agent.headless?.enabled) continue;
    const current = await fingerprintAgent(agent.binary, { launcher, resolver });
    if (!agent.fingerprint || agent.fingerprint.version !== current.version || agent.fingerprint.helpSha256 !== current.helpSha256) {
      raw.headless.verified = false;
      await writeFile(file, `${JSON.stringify(raw, null, 2)}\n`);
      print(`${agent.id} changed since onboarding (was ${agent.fingerprint?.version || 'unknown'}, now ${current.version}): run jackalope agents add ${agent.id} --force`);
    }
  }
}
