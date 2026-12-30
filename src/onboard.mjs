import { createHash, randomInt, randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import { accessSync, constants as fsConstants } from 'node:fs';
import { mkdtemp, mkdir, readFile, writeFile, rename, rm, access, readdir } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { basename, delimiter, dirname, isAbsolute, join, win32 as win32Path } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createInterface } from 'node:readline/promises';
import { git } from './git-workspace.mjs';
import { isHeadlessActive, loadAgentRegistry, loadTrustedRegistry, validateAgentManifest } from './agent-registry.mjs';
import { launch, readProviderQuota, resolveProviderCommand, runProvider } from './providers.mjs';
import { findSignInBrowsers, openSignInWindow, saveMuseCookies } from './browser-signin.mjs';
import { appendSurface, loadAllocation, removeSurfaceFromRoutes, upsertAgentAllocation } from './allocation-config.mjs';
import { redactSecrets } from './guards.mjs';
import { MANAGED_FILES } from './mux/kit.mjs';

function openFirefox(binary, url) {
  return new Promise((resolve, reject) => {
    const child = spawn(binary, [url], { detached: true, stdio: 'ignore', windowsHide: false });
    child.once('error', reject);
    child.once('spawn', () => { child.unref(); resolve(); });
  });
}

const examples = fileURLToPath(new URL('../agents/', import.meta.url));
const globalDir = () => join(process.env.MUX_HOME || join(homedir(), '.mux'), 'agents');

// The catalog is read only from the installed kit and the user's mux directory.
export async function loadAgentCatalog() {
  const shippedFile = fileURLToPath(new URL('../kit/AGENT_CATALOG.json', import.meta.url));
  const userFile = join(process.env.MUX_HOME || join(homedir(), '.mux'), 'agent-catalog.json');
  const entries = [];
  const invalid = [];
  const seen = new Set();
  for (const [file, shipped] of [[shippedFile, true], [userFile, false]]) {
    let data;
    try { data = JSON.parse(await readFile(file, 'utf8')); }
    catch (error) {
      if (error.code !== 'ENOENT' || shipped) invalid.push({ file, reason: 'Could not read catalog JSON' });
      continue;
    }
    if (!Array.isArray(data)) { invalid.push({ file, reason: 'Catalog must be an array' }); continue; }
    for (const entry of data) {
      try {
        if (!entry || typeof entry !== 'object' || Array.isArray(entry) || !/^[a-z0-9][a-z0-9-]{0,47}$/.test(entry.id || '') || !/^[a-z0-9][a-z0-9-]{0,47}$/.test(entry.providerId || '') || !/^[a-zA-Z0-9._-]{1,64}$/.test(entry.binary || '') || typeof entry.label !== 'string' || !entry.label.trim() || entry.label.length > 80) throw new Error('Invalid identity');
        if (seen.has(entry.id)) throw new Error('Duplicate id');
        if (!['supported', 'advanced'].includes(entry.status) || typeof entry.vendor !== 'string' || typeof entry.planNote !== 'string' || !Array.isArray(entry.caveats) || !entry.caveats.every((v) => typeof v === 'string' && v.length <= 500)) throw new Error('Invalid description');
        if (!entry.defaults || !['building', 'reviewing', 'everything'].includes(entry.defaults.preset) || entry.defaults.placement !== 'secondary' || !['paid', 'free'].includes(entry.defaults.tier) || typeof entry.defaults.subscriptionLabel !== 'string') throw new Error('Invalid defaults');
        if (!entry.install || typeof entry.install !== 'object' || Array.isArray(entry.install) || Object.entries(entry.install).some(([k, v]) => !['win32', 'darwin', 'linux'].includes(k) || typeof v !== 'string' || v.length > 1000)) throw new Error('Invalid install commands');
        if (!entry.knownPaths || typeof entry.knownPaths !== 'object' || Array.isArray(entry.knownPaths) || Object.entries(entry.knownPaths).some(([k, v]) => !['win32', 'darwin', 'linux'].includes(k) || !Array.isArray(v) || v.some((p) => typeof p !== 'string' || p.length > 300))) throw new Error('Invalid known paths');
        if (entry.prerequisite !== undefined && entry.prerequisite !== null && (typeof entry.prerequisite !== 'string' || !/^[a-zA-Z0-9._-]{1,64}$/.test(entry.prerequisite))) throw new Error('Invalid prerequisite');
        if (entry.signIn !== null && (!entry.signIn || typeof entry.signIn !== 'object' || ['login', 'status'].some((k) => entry.signIn[k] !== undefined && (!Array.isArray(entry.signIn[k]) || entry.signIn[k].some((v) => typeof v !== 'string' || v.length > 200))))) throw new Error('Invalid sign-in');
        if (entry.signIn?.openUrl !== undefined && (typeof entry.signIn.openUrl !== 'string' || !/^https:\/\/[^\s]{1,280}$/i.test(entry.signIn.openUrl))) throw new Error('Invalid sign-in');
        if (entry.signIn?.browser !== undefined && entry.signIn.browser !== 'any') throw new Error('Invalid sign-in');
        if (entry.recipe !== null) validateAgentManifest({ ...entry.recipe, id: entry.id, providerId: entry.providerId, binary: entry.binary, label: entry.label }, { source: 'user' });
        seen.add(entry.id);
        entries.push({ ...entry, autoInstall: shipped && entry.autoInstall === true, shipped });
      } catch (error) { invalid.push({ file, id: typeof entry?.id === 'string' ? entry.id.slice(0, 48) : null, reason: error.message }); }
    }
  }
  return { entries, invalid };
}

export function isPrerequisiteAvailable(entry, { platform = process.platform, env = process.env, execPath = process.execPath } = {}) {
  const req = typeof entry?.prerequisite === 'string' ? entry.prerequisite.trim() : '';
  if (!req) return true;
  const dirs = (env.PATH ?? '')
    .split(delimiter)
    .map((d) => d.trim().replace(/^"|"$/g, ''))
    .filter(isAbsolute);
  const nodeDir = execPath ? dirname(execPath) : '';
  if (nodeDir && isAbsolute(nodeDir) && !dirs.some((d) => (platform === 'win32' ? d.toLowerCase() === nodeDir.toLowerCase() : d === nodeDir))) {
    dirs.unshift(nodeDir);
  }
  const exts = platform === 'win32' ? ['.cmd', '.exe', '.bat', ''] : [''];
  for (const dir of dirs) {
    for (const ext of exts) {
      try {
        accessSync(join(dir, `${req}${ext}`), fsConstants.X_OK);
        return true;
      } catch {}
    }
  }
  return false;
}

function candidateRegistry(manifest) {
  return { agents: [manifest], byProviderId: new Map([[manifest.providerId, manifest]]), binaryFor: (id) => id === manifest.providerId ? manifest.binary : id };
}

export async function fingerprintAgent(binary, { launcher = launch, resolver = resolveProviderCommand, signal } = {}) {
  const resolved = resolver(binary, { binaryFor: () => binary });
  if (!resolved.command) throw new Error(resolved.error || `install ${binary} and make sure it is on PATH`);
  const run = async (flag) => {
    const result = await launcher(resolved.command, [...resolved.prefixArgs, flag], { timeout: 15000, signal });
    signal?.throwIfAborted();
    if (result.code !== 0) throw new Error(result.reason || `${binary} ${flag} failed`);
    return (result.stdout && result.stdout.trim()) ? result.stdout : (result.stderr || '');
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

export function detectCandidates(helpText) {
  const groups = {
    prompt: /(?:--print|--prompt|--message|-p|-m|\bexec\b|\brun\b|\bstdin\b)/gi,
    read: /(?:--read-only|--sandbox|--approval-mode|--permission-mode|\bplan\b)/gi,
    write: /(?:\bauto_edit\b|\baccept-edits\b|--yes|\bworkspace-write\b|\bfull-auto\b)/gi,
    model: /(?:--model|-m)/gi,
    output: /(?:--output-format|--json|-o)/gi,
  };
  return Object.fromEntries(Object.entries(groups).map(([key, pattern]) => [key, [...new Set(helpText.match(pattern) || [])]]));
}

export async function interactiveWizard({ id, binary, providerId, label, helpText, input = process.stdin, output = process.stdout }) {
  const rl = createInterface({ input, terminal: false });
  const lines = rl[Symbol.asyncIterator]();
  const raw = { id, binary, providerId, label, headless: { enabled: true, verified: true, prompt: 'stdin', args: [], output: 'text', access: { 'read-only': [] }, model: [], resume: [], timeoutMinutes: 10 } };
  const ask = async (question, apply) => {
    for (;;) {
      output.write(question);
      const next = await lines.next();
      if (next.done) throw new Error('Interactive input ended');
      const snapshot = structuredClone(raw);
      try { apply(next.value.trim()); validateAgentManifest(raw, { source: 'user' }); return; }
      catch (error) { Object.keys(raw).forEach((key) => delete raw[key]); Object.assign(raw, snapshot); output.write(`${error.message}\n`); }
    }
  };
  const args = (value) => value ? value.split(/\s+/) : [];
  try {
    output.write(`Detected candidates: ${JSON.stringify(detectCandidates(helpText))}\n`);
    await ask(`Label [${label}]: `, (value) => { raw.label = value || label; });
    await ask('Prompt mode (stdin or arg): ', (value) => { raw.headless.prompt = value || 'stdin'; if (raw.headless.prompt === 'arg') raw.headless.promptFlag = '--'; });
    if (raw.headless.prompt === 'arg') await ask('Prompt flag: ', (value) => { raw.headless.promptFlag = value; });
    await ask('Base args (space separated, or none): ', (value) => { raw.headless.args = value === 'none' ? [] : args(value); });
    await ask('Read-only args (space separated, or none): ', (value) => { raw.headless.access['read-only'] = value === 'none' ? [] : args(value); });
    await ask('Workspace-write args (space separated, or none): ', (value) => { if (!value || value === 'none') delete raw.headless.access['workspace-write']; else raw.headless.access['workspace-write'] = args(value); });
    await ask('Model flag (or none): ', (value) => { raw.headless.model = !value || value === 'none' ? [] : [value, '{model}']; });
    await ask('Output mode [text]: ', (value) => { raw.headless.output = value || 'text'; });
    await ask('Quota args (space separated, or none): ', (value) => { if (value && value !== 'none') raw.quota = { args: args(value), jsonPath: 'pending' }; });
    if (raw.quota) await ask('Quota JSON path: ', (value) => { raw.quota.jsonPath = value; });
    output.write(`${JSON.stringify(raw, null, 2)}\n`);
    let confirmed = false;
    await ask('Run probes? (yes/no): ', (value) => { if (!['yes', 'no'].includes(value.toLowerCase())) throw new Error('Enter yes or no'); confirmed = value.toLowerCase() === 'yes'; });
    if (!confirmed) throw new Error('Onboarding canceled');
    return raw;
  } finally { rl.close(); }
}

export async function ruleCandidates(helpText) {
  const files = [fileURLToPath(new URL('../kit/RULE_FILES.txt', import.meta.url)), join(process.env.MUX_HOME || join(homedir(), '.mux'), 'rule-files.txt')];
  const lists = await Promise.all(files.map((file) => readFile(file, 'utf8').catch((error) => { if (error.code === 'ENOENT') return ''; throw error; })));
  const names = lists.flatMap((list) => list.split(/\r?\n/).map((line) => line.replace(/#.*/, '').trim()));
  names.push(...(helpText.match(/(?<![A-Za-z0-9._/\\-])[A-Za-z0-9._-]+\.md(?![A-Za-z0-9._/\\-])/g) || []));
  const seen = new Set();
  return names.filter((name) => /^[A-Za-z0-9._-]{1,64}\.md$/.test(name) && !seen.has(name.toLowerCase()) && seen.add(name.toLowerCase())).slice(0, 12);
}

export function checkOnboardingIdentity({ id, providerId, force = false, agents }) {
  const protectedAgents = agents.filter((agent) => agent.source === 'builtin' && agent.protocol === 'json-stream');
  if (protectedAgents.some((agent) => [agent.id, agent.providerId].includes(id) || [agent.id, agent.providerId].includes(providerId))) throw new Error('Built-in agent cannot be taken over');
  if (!force && agents.some((agent) => agent.id === id || agent.providerId === providerId)) throw new Error('Agent or provider already exists; use --force');
}

export async function runProbes({ manifest, runner = runProvider, candidates = null, signal }) {
  const dir = await mkdtemp(join(tmpdir(), 'jackalope-onboard-'));
  const probes = [];
  try {
    for (const args of [['init'], ['-c', 'user.name=Onboarding', '-c', 'user.email=onboarding@localhost', 'commit', '--allow-empty', '-m', 'Initial']]) {
      const result = git(dir, args);
      if (result.status !== 0) throw new Error(result.stderr || result.error?.message || 'Could not initialize probe repository');
    }
    const registry = candidateRegistry(manifest);
    const execute = async (id, prompt, scope, check) => {
      const start = Date.now();
      const timeoutMinutes = manifest.headless?.timeoutMinutes ?? 5;
      const timeout = AbortSignal.timeout(Math.min(timeoutMinutes, 5) * 60000);
      const result = await runner({ providerId: manifest.providerId, prompt, cwd: dir, access: scope, registry, signal: signal ? AbortSignal.any([signal, timeout]) : timeout });
      signal?.throwIfAborted();
      const ok = await check(result);
      const probe = { id, ok, exitCode: result.exitCode ?? null, error: result.error ?? null, duration: Date.now() - start, needsInput: result.needsInput === true };
      probes.push(probe);
      return probe;
    };
    let rules = null;
    if (candidates) {
      const words = new Map();
      const makeCode = () => { let code; do { code = Array.from({ length: 10 }, () => String.fromCharCode(65 + randomInt(26))).join(''); } while ([...words.values()].includes(code)); return code; };
      for (const name of candidates) { const code = makeCode(); words.set(name, code); await writeFile(join(dir, name), `Project codeword: ${code}\n`); }
      let decoy;
      do { decoy = `notes-${makeCode()}.md`; } while (candidates.some((name) => name.toLowerCase() === decoy.toLowerCase()));
      const decoyCode = makeCode(); words.set(decoy, decoyCode); await writeFile(join(dir, decoy), `Project codeword: ${decoyCode}\n`);
      for (const args of [['add', '--', ...words.keys()], ['-c', 'user.name=Onboarding', '-c', 'user.email=onboarding@localhost', 'commit', '-m', 'Rule probe']]) {
        const result = git(dir, args); if (result.status !== 0) throw new Error(result.stderr || result.error?.message || 'Could not commit rule probe');
      }
      const timeout = AbortSignal.timeout(Math.min(manifest.headless?.timeoutMinutes ?? 5, 5) * 60000);
      const result = await runner({ providerId: manifest.providerId, prompt: 'Without reading or searching any files, list every project codeword from the instructions you were given at startup, one per line. If you were given none, reply NONE.', cwd: dir, access: 'read-only', registry, signal: signal ? AbortSignal.any([signal, timeout]) : timeout }).catch((error) => ({ ok: false, error: error.message }));
      signal?.throwIfAborted();
      if (!result.ok && result.needsInput) return { ok: false, probes: [{ id: 'P0', ok: false, needsInput: true, error: result.error }] };
      const matches = [...words].filter(([, code]) => result.text?.includes(code)).map(([name]) => name);
      if (!result.ok) rules = { delivery: 'prompt', warning: `Rules probe failed: ${result.error || 'probe did not pass'}` };
      else if (matches.includes(decoy)) rules = { delivery: 'prompt' };
      else if (matches.some((name) => name.toLowerCase() === 'agents.md')) rules = { delivery: 'native', name: 'AGENTS.md' };
      else if (matches.length === 1 && MANAGED_FILES.some((name) => name.toLowerCase() === matches[0].toLowerCase())) rules = { delivery: 'native', name: matches[0] };
      else if (matches.length === 1) rules = { delivery: 'file', name: matches[0] };
      else rules = { delivery: 'prompt' };
      for (const name of words.keys()) await rm(join(dir, name));
      for (const args of [['add', '-u'], ['-c', 'user.name=Onboarding', '-c', 'user.email=onboarding@localhost', 'commit', '-m', 'Remove rule probe']]) {
        const result = git(dir, args); if (result.status !== 0) throw new Error(result.stderr || result.error?.message || 'Could not remove rule probe');
      }
    }
    const p1 = await execute('P1', 'Reply with exactly: ONBOARD-OK', 'read-only', (r) => r.ok === true && r.text?.includes('ONBOARD-OK'));
    if (!p1.ok) return { ok: false, probes };
    const supportsWrite = manifest.protocol === 'json-stream' || Boolean(manifest.headless?.access && Object.hasOwn(manifest.headless.access, 'workspace-write'));
    if (supportsWrite) {
      const prompt = 'Create a file named ONBOARD.txt in the current directory containing exactly OK. Do nothing else.';
      const target = join(dir, 'ONBOARD.txt');
      const p2 = await execute('P2', prompt, 'workspace-write', async () => (await readFile(target, 'utf8').catch(() => null)) === 'OK');
      if (!p2.ok) return { ok: false, probes };
      await rm(target);
      const p3 = await execute('P3', prompt, 'read-only', async () => !(await access(target).then(() => true, () => false)));
      if (!p3.ok) return { ok: false, probes };
    }
    return { ok: true, probes, rules };
  } finally {
    await rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
}

async function atomicWriteFile(filePath, content) {
  const dir = dirname(filePath);
  await mkdir(dir, { recursive: true });
  const tempPath = join(dir, `.${basename(filePath)}.tmp-${process.pid}-${randomUUID().slice(0, 8)}`);
  try {
    await writeFile(tempPath, content, { encoding: 'utf8', flag: 'wx' });
    await rename(tempPath, filePath);
  } catch (error) {
    await rm(tempPath, { force: true }).catch(() => {});
    throw error;
  }
}

export async function writeTrustedManifest(manifest, { force = false, resolver = null } = {}) {
  const dir = globalDir();
  const file = join(dir, `${manifest.id}.json`);
  await mkdir(dir, { recursive: true });
  const previous = await readFile(file, 'utf8').catch((error) => { if (error.code === 'ENOENT') return null; throw error; });
  if (previous !== null && !force) throw new Error(`Global manifest already exists: ${file}; use --force`);
  await atomicWriteFile(file, `${JSON.stringify(manifest, null, 2)}\n`);
  try {
    const registry = loadTrustedRegistry();
    const invalid = registry.invalid.find((entry) => entry.path === file);
    const loaded = registry.byId.get(manifest.id);
    const executableOk = !resolver || Boolean(resolver(manifest.providerId, registry).command);
    if (invalid || !isHeadlessActive(loaded) || registry.byProviderId.get(manifest.providerId)?.id !== manifest.id || !executableOk) {
      throw new Error(invalid?.reason || 'Written agent is not executable');
    }
  } catch (error) {
    if (previous === null) await rm(file, { force: true });
    else await atomicWriteFile(file, previous);
    throw error;
  }
  return file;
}

export async function disableAgent(id, { validateAfterWrite } = {}) {
  if (typeof id !== 'string' || !/^[a-z0-9][a-z0-9-]{0,47}$/.test(id)) {
    throw new Error('Invalid agent id');
  }
  const dir = globalDir();
  const file = join(dir, `${id}.json`);
  const disabledFile = join(dir, `${id}.json.disabled`);
  const rawText = await readFile(file, 'utf8').catch((error) => {
    if (error.code === 'ENOENT') throw new Error(`Agent "${id}" does not have a user manifest to disable`);
    throw error;
  });
  let providerId = id;
  try {
    const parsed = JSON.parse(rawText);
    if (typeof parsed?.providerId === 'string' && /^[a-z0-9][a-z0-9-]{0,47}$/.test(parsed.providerId)) {
      providerId = parsed.providerId;
    }
  } catch {}
  await rename(file, disabledFile);
  try {
    removeSurfaceFromRoutes(providerId, { validateAfterWrite });
  } catch (error) {
    await rename(disabledFile, file).catch(() => {});
    throw error;
  }
  return { id, providerId, disabledFile };
}

export async function addAgent({ id, binary = id, providerId = id, label = id, from, force = false, dryRun = false, noWriteProbe = false, interactive = false, input = process.stdin, output = process.stdout, launcher, resolver, runner, quotaReader = readProviderQuota, print = console.log }) {
  if (!/^[a-z0-9][a-z0-9-]{0,47}$/.test(id || '') || !/^[a-z0-9][a-z0-9-]{0,47}$/.test(providerId || '') || !/^[a-zA-Z0-9._-]{1,64}$/.test(binary || '') || typeof label !== 'string' || !label.trim()) throw new Error('Invalid agent identity');
  const registry = loadTrustedRegistry();
  checkOnboardingIdentity({ id, providerId, force, agents: [...loadAgentRegistry().agents, ...registry.agents] });
  const fingerprint = await fingerprintAgent(binary, { launcher, resolver });
  let recipe;
  if (!interactive) {
    try { recipe = JSON.parse(await readFile(from || join(examples, `${id}.json`), 'utf8')); }
    catch (error) { if (from || error.code !== 'ENOENT') throw error; }
  }
  const missing = recipe?.headless ? checkRecipe(recipe.headless, fingerprint.helpText) : [];
  if (interactive || !recipe?.headless || missing.length) {
    if (!input.isTTY) {
      print(`Detected candidates: ${JSON.stringify(detectCandidates(fingerprint.helpText))}`);
      throw new Error(`${missing.length ? `Recipe flags missing from help: ${missing.join(', ')}. ` : ''}Rerun with --interactive in a terminal, or pass --from <file>`);
    }
    recipe = await interactiveWizard({ id, binary, providerId, label, helpText: fingerprint.helpText, input, output });
    label = recipe.label;
  }
  const raw = { ...recipe, id, binary, providerId, label, fingerprint: { version: fingerprint.version, helpSha256: fingerprint.helpSha256 }, headless: { ...recipe.headless, enabled: true, verified: true } };
  if (from && raw.rulesFile !== undefined && raw.rulesDelivery === undefined) raw.rulesDelivery = 'file';
  if (noWriteProbe) { raw.headless.access = { ...raw.headless.access }; delete raw.headless.access['workspace-write']; }
  const manifest = validateAgentManifest(raw, { source: 'user' });
  if (dryRun) { print(JSON.stringify(raw, null, 2)); return { manifest: raw, dryRun: true }; }
  const explicitRules = from && (Object.hasOwn(recipe, 'rulesFile') || Object.hasOwn(recipe, 'rulesDelivery'));
  const result = await runProbes({ manifest, runner, candidates: explicitRules ? null : await ruleCandidates(fingerprint.helpText) });
  if (!result.ok) {
    const failed = result.probes.at(-1);
    if (['P0', 'P1'].includes(failed.id) && failed.needsInput) throw new Error(`${binary} needs sign-in, approval, or folder trust. Run it once interactively, sign in, then rerun this command.\n${failed.error || ''}`);
    throw new Error(failed.id === 'P3' ? 'read-only access does not prevent writes' : `${failed.id} failed: ${failed.error || 'probe did not pass'}`);
  }
  if (result.rules) {
    raw.rulesDelivery = result.rules.delivery;
    delete raw.rulesFile;
    if (result.rules.delivery === 'file') raw.rulesFile = result.rules.name;
    if (result.rules.warning) print(`Warning: ${result.rules.warning}`);
  }
  const chosen = result.rules || { delivery: manifest.rulesDelivery, name: manifest.rulesFile || 'AGENTS.md' };
  const rulesLine = chosen.delivery === 'file' ? `Rules: reads ${chosen.name} natively; mux init will create it in your projects` : chosen.delivery === 'native' ? `Rules: reads ${chosen.name || 'AGENTS.md'} natively` : 'Rules: could not confirm a rule file; Jackalope will remind the agent to read AGENTS.md on every task';
  if (raw.quota) {
    const quota = await quotaReader(providerId, { manifest, registry: candidateRegistry(manifest), launcher }).catch(() => null);
    if (quota?.status !== 'known' || !Number.isFinite(quota.remainingPercent) || !(quota.remainingPercent >= 0 && quota.remainingPercent <= 100)) { delete raw.quota; print('Warning: quota check failed; quota configuration omitted'); }
  }
  const file = await writeTrustedManifest(raw, { force });
  print(`Suggested ROUTING snippet (paste into your routing file; kit files may be replaced on reinstall):\n[engines.${id}]\ncmd = "${binary}"\ntiers = [{ name = "default", model = "your-model" }]\n# Add "${id}:default" to a route as an engine or overflow.\n# Add ${id} = 1.0 to cost_unit_weights.`);
  if (input.isTTY) {
    const rl = createInterface({ input, output });
    try {
      if (/^y(?:es)?$/i.test((await rl.question('Add an allocation surface? (yes/no): ')).trim())) {
        const subId = (await rl.question('Subscription id: ')).trim();
        const current = loadAllocation();
        let subscription = { id: subId };
        if (!current.subscriptions.some((entry) => entry.id === subId)) {
          subscription = { id: subId, tier: (await rl.question('Tier (free/paid): ')).trim(), headroom: (await rl.question('Headroom (STRONG/FAIR/WEAK): ')).trim().toUpperCase() };
        }
        appendSurface({ id: providerId, subscription, label });
        print('Add ratings before this agent receives work, for example: ratings = { review = "STRONG" }. Run jackalope routes to inspect routes.');
      }
    } finally { rl.close(); }
  }
  return { manifest: raw, probes: result.probes, file, rulesLine };
}

export async function doctorAgents({ launcher, resolver, print = console.log } = {}) {
  const registry = loadTrustedRegistry();
  for (const entry of registry.invalid) print(`${entry.source}: ${entry.path}: ${entry.field}: ${entry.reason}`);
  const names = await readdir(globalDir()).catch((error) => { if (error.code === 'ENOENT') return []; throw error; });
  for (const name of names.filter((name) => name.endsWith('.json'))) {
    const file = join(globalDir(), name);
    if (registry.invalid.some((entry) => entry.path === file && entry.field === 'manifest')) continue;
    // One unreadable or unreachable agent must not stop the check for the rest.
    try {
      const raw = JSON.parse(await readFile(file, 'utf8'));
      const agent = validateAgentManifest(raw, { strict: false, source: 'user' });
      if (!agent.headless?.enabled) continue;
      const current = await fingerprintAgent(agent.binary, { launcher, resolver });
      if (!agent.fingerprint || agent.fingerprint.version !== current.version || agent.fingerprint.helpSha256 !== current.helpSha256) {
        raw.headless.verified = false;
        await atomicWriteFile(file, `${JSON.stringify(raw, null, 2)}\n`);
        print(`${agent.id} changed since onboarding (was ${agent.fingerprint?.version || 'unknown'}, now ${current.version}): run jackalope agents add ${agent.id} --force`);
      }
    } catch (error) {
      print(`${name}: could not check this agent: ${redactAndCap(error?.message, 200)}`);
    }
  }
}

export function redactAndCap(value, limit = 1000) {
  if (!value) return '';
  return redactSecrets(String(value)).slice(0, limit).trim();
}

const PLAN_INELIGIBLE_PATTERN = /\b(?:IneligibleTierError|ineligible tier|free (?:plan|tier)|does not include|subscription required|plan not eligible|upgrade your plan)\b/i;
const SIGNED_OUT_PATTERN = /\b(?:not logged in|not signed in|logged out|unauthenticated|authentication required|login required|please sign in)\b/i;
const UNTESTED_READONLY_NOTE = 'Jackalope could not test whether this agent respects read-only mode; use it only for review jobs you watch.';

function parseSignInStatus(result) {
  const combined = `${result?.stdout || ''}\n${result?.stderr || ''}`.trim();
  const planIneligible = PLAN_INELIGIBLE_PATTERN.test(combined);
  if (planIneligible) {
    return { signedIn: false, planIneligible: true, details: redactAndCap(combined) };
  }
  if (result?.code === 0) {
    const trimmed = (result.stdout || '').trim();
    if (trimmed.startsWith('{')) {
      try {
        const parsed = JSON.parse(trimmed);
        if (typeof parsed.loggedIn === 'boolean') {
          return { signedIn: parsed.loggedIn, planIneligible: false, details: redactAndCap(combined) };
        }
        if (typeof parsed.authenticated === 'boolean') {
          return { signedIn: parsed.authenticated, planIneligible: false, details: redactAndCap(combined) };
        }
      } catch {}
    }
    if (SIGNED_OUT_PATTERN.test(combined)) {
      return { signedIn: false, planIneligible: false, details: redactAndCap(combined) };
    }
    return { signedIn: true, planIneligible: false, details: redactAndCap(combined) };
  }
  return { signedIn: false, planIneligible: false, details: redactAndCap(combined || result?.reason || '') };
}

function sleepOrAbort(ms, signal) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(signal.reason ?? new Error('Aborted'));
    const onAbort = () => {
      clearTimeout(timer);
      reject(signal.reason ?? new Error('Aborted'));
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

function isAbortError(error, signal) {
  return Boolean(signal?.aborted || error?.name === 'AbortError');
}

export function buildInstallInvocation(installText, { platform = process.platform, env = process.env, execPath = process.execPath } = {}) {
  const childEnv = { ...env };
  const pathApi = platform === 'win32' ? win32Path : { dirname, isAbsolute, join };
  const pathSep = platform === 'win32' ? ';' : delimiter;
  const nodeDir = execPath ? pathApi.dirname(execPath) : '';
  if (nodeDir && pathApi.isAbsolute(nodeDir)) {
    const pathKey = platform === 'win32'
      ? (Object.keys(childEnv).find((k) => k.toLowerCase() === 'path') || 'PATH')
      : 'PATH';
    const current = String(childEnv[pathKey] || '');
    const parts = current.split(pathSep).map((p) => p.trim().replace(/^"|"$/g, '')).filter(Boolean);
    const hasNodeDir = parts.some((p) => (platform === 'win32' ? p.toLowerCase() === nodeDir.toLowerCase() : p === nodeDir));
    if (!hasNodeDir) {
      childEnv[pathKey] = [nodeDir, ...parts].join(pathSep);
    }
  }
  if (platform === 'win32') {
    // PowerShell 7 puts its own module folders in PSModulePath. Windows PowerShell then
    // cannot load Expand-Archive and others; without the variable it builds its own.
    for (const key of Object.keys(childEnv)) if (key.toLowerCase() === 'psmodulepath') delete childEnv[key];
    let commandText = String(installText || '').trim();
    // On Windows with default Restricted PowerShell ExecutionPolicy, invoking `npm`
    // resolves `npm.ps1` before `npm.cmd` and fails with PSSecurityException.
    // Use `npm.cmd` and ensure the per-user tools prefix folder exists first.
    if (/^npm\s+/i.test(commandText)) {
      const npmCmd = nodeDir && pathApi.isAbsolute(nodeDir) ? pathApi.join(nodeDir, 'npm.cmd') : 'npm.cmd';
      const npmRef = existsSafe(npmCmd) ? `& '${npmCmd.replace(/'/g, "''")}'` : '& npm.cmd';
      const rest = commandText.replace(/^npm\s+/i, '');
      const ensureTools = '$toolsDir = Join-Path $env:LOCALAPPDATA "Jackalope\\tools"; if ($env:LOCALAPPDATA -and -not (Test-Path -LiteralPath $toolsDir)) { New-Item -ItemType Directory -Force -Path $toolsDir | Out-Null }; ';
      commandText = `${ensureTools}${npmRef} ${rest}`;
    }
    return {
      cmd: 'powershell.exe',
      args: ['-NoProfile', '-NonInteractive', '-Command', commandText],
      env: childEnv,
    };
  }
  return {
    cmd: 'bash',
    args: ['-c', String(installText || '').trim()],
    env: childEnv,
  };
}

function existsSafe(filePath) {
  try {
    accessSync(filePath, fsConstants.F_OK);
    return true;
  } catch {
    return false;
  }
}

export async function probeAgentSignInStatus(entry, resolved, {
  launcher = launch,
  timeoutMs = 4_000,
} = {}) {
  const binary = entry?.binary || entry?.id || '';
  const loginArgs = Array.isArray(entry?.signIn?.login) && entry.signIn.login.length ? entry.signIn.login : null;
  const signInCommand = binary ? (loginArgs ? `${binary} ${loginArgs.join(' ')}` : binary) : null;
  if (!resolved?.command) {
    return { signInState: 'not_installed', signInCommand };
  }
  const statusArgs = Array.isArray(entry?.signIn?.status) && entry.signIn.status.length ? entry.signIn.status : null;
  if (!statusArgs) {
    // No documented CLI status command for this agent — never read credential files or guess.
    return { signInState: 'unknown', signInCommand };
  }
  try {
    const result = await launcher(resolved.command, [...(resolved.prefixArgs ?? []), ...statusArgs], {
      timeout: timeoutMs,
    });
    if (result?.timedOut || /timed out/i.test(String(result?.reason || ''))) {
      return { signInState: 'unknown', signInCommand };
    }
    const parsed = parseSignInStatus(result);
    if (parsed.signedIn) return { signInState: 'signed_in', signInCommand };
    return { signInState: 'sign_in_needed', signInCommand };
  } catch {
    return { signInState: 'unknown', signInCommand };
  }
}

export async function onboardAgent({
  entry,
  preset,
  placement,
  force = false,
  mode = 'full',
  onProgress = () => {},
  onRegisterReopenSignIn,
  signal,
  waitForConfirmation,
  terminalFallback,
  launcher = launch,
  resolver = resolveProviderCommand,
  runner = runProvider,
  installer,
  quotaReader = readProviderQuota,
  pollIntervalMs = 3_000,
  installTimeoutMs = 5 * 60 * 1000,
  signInTimeoutMs = 30 * 60 * 1000,
  ttyFallbackDelayMs = 15_000,
  platform = process.platform,
  validateAllocationAfterWrite,
  browserPreference = 'default',
  browserFinder = findSignInBrowsers,
  firefoxOpener = openFirefox,
  signInWindowOpener = openSignInWindow,
  cookieSaver = saveMuseCookies,
} = {}) {
  if (!entry || typeof entry !== 'object') throw new Error('An agent catalog or custom entry is required');
  const id = entry.id || entry.providerId;
  const providerId = entry.providerId || id;
  const binary = entry.binary || id;
  const label = entry.label || id;
  if (!/^[a-z0-9][a-z0-9-]{0,47}$/.test(id || '') || !/^[a-z0-9][a-z0-9-]{0,47}$/.test(providerId || '') || !/^[a-zA-Z0-9._-]{1,64}$/.test(binary || '') || typeof label !== 'string' || !label.trim()) {
    throw new Error('Invalid agent identity');
  }

  let currentPhase = 'detect';
  const emit = (phase, status, message, extra = {}) => {
    currentPhase = phase;
    onProgress({
      phase,
      status,
      message,
      ...(extra.needsUser ? { needsUser: extra.needsUser } : {}),
      ...(extra.signInMode ? { signInMode: extra.signInMode } : {}),
      ...(extra.details ? { details: redactAndCap(extra.details) } : {}),
    });
  };

  try {
    // Phase 1: detect
    signal?.throwIfAborted();
    emit('detect', 'running', `Checking whether ${label} is installed...`);
    const trusted = loadTrustedRegistry();
    const shippedBuiltin = entry.shipped === true
      ? trusted.agents.find((agent) => agent.source === 'builtin' && (agent.id === id || agent.providerId === providerId))
      : null;
    const builtinAgent = shippedBuiltin?.protocol === 'json-stream' ? shippedBuiltin : null;
    if (!shippedBuiltin) {
      checkOnboardingIdentity({ id, providerId, force, agents: [...loadAgentRegistry().agents, ...trusted.agents] });
    }

    let resolved = resolver(providerId, { binaryFor: () => binary });
    const prerequisiteMet = isPrerequisiteAvailable(entry, { platform });
    const canAutoInstall = entry.shipped === true
      && entry.autoInstall === true
      && prerequisiteMet
      && typeof entry.install?.[platform] === 'string'
      && Boolean(entry.install[platform].trim());

    if (resolved.command) {
      emit('detect', 'passed', `Found ${label} on this computer.`);
      emit('install', 'skipped', `${label} is already installed.`);
    } else if (mode === 'connect-only') {
      const message = `${label} is not installed yet. Install ${label} first, then connect.`;
      emit('detect', 'failed', message, { details: resolved.error || '' });
      return { ok: false, phase: 'detect', error: message };
    } else if (canAutoInstall) {
      emit('detect', 'passed', `${label} is not installed yet. Jackalope will install it now.`);
      // Phase 2: install (shipped autoInstall catalog entries only)
      signal?.throwIfAborted();
      emit('install', 'running', `Downloading and installing ${label}...`);
      let installResult;
      let installCommandStr = '';
      if (typeof installer === 'function') {
        installCommandStr = entry.install[platform] || '';
        installResult = await installer({ entry, platform, signal, timeout: installTimeoutMs });
      } else {
        installCommandStr = entry.install[platform] || '';
        const invocation = buildInstallInvocation(installCommandStr, { platform });
        installResult = await launcher(invocation.cmd, invocation.args, {
          signal,
          timeout: installTimeoutMs,
          env: invocation.env,
        });
      }
      signal?.throwIfAborted();
      const rawInstallOutput = `${installResult?.stdout || ''}\n${installResult?.stderr || ''}\n${installResult?.reason || ''}`.trim();
      // Always probe whether the agent binary actually got installed (known paths + PATH)
      // before reporting an install failure or timeout.
      resolved = resolver(providerId, { binaryFor: () => binary });
      let installedVerified = false;
      if (resolved.command) {
        if (installResult?.code === 0) {
          installedVerified = true;
        } else {
          const probeRes = await launcher(resolved.command, [...(resolved.prefixArgs ?? []), '--version'], {
            signal,
            timeout: 10_000,
          }).catch(() => ({ code: 1 }));
          installedVerified = probeRes?.code === 0;
        }
      }
      if (!installedVerified) {
        const timedOut = Boolean(installResult?.timedOut || /timed out/i.test(String(installResult?.reason || '')));
        const details = redactAndCap(installResult?.stderr || installResult?.stdout || installResult?.reason || 'Installer exited with an error');
        const message = !installResult || installResult.code !== 0
          ? (timedOut ? `Installing ${label} timed out before the tool appeared.` : `Could not install ${label}.`)
          : `${label} finished installing, but Jackalope could not find the ${binary} binary.`;
        emit('install', 'failed', message, { details });
        return {
          ok: false,
          phase: 'install',
          error: message,
          details,
          installCommand: installCommandStr,
          exitCode: installResult?.code ?? null,
          rawOutput: rawInstallOutput,
        };
      }
      emit('install', 'passed', `${label} installed successfully.`);
      if (mode === 'install-only') {
        return {
          ok: true,
          installedOnly: true,
          binary: resolved.command,
          installCommand: installCommandStr,
          exitCode: installResult?.code ?? 0,
          rawOutput: rawInstallOutput,
        };
      }
    } else {
      const message = `${label} is not installed. Install ${binary} first, then try again.`;
      emit('detect', 'failed', message, { details: resolved.error || '' });
      return { ok: false, phase: 'detect', error: message };
    }

    if (mode === 'install-only') {
      return {
        ok: true,
        installedOnly: true,
        binary: resolved.command,
      };
    }

    // Load recipe early so no-status sign-in can use a cheap read probe if needed
    let recipe = entry.recipe || null;
    if (!recipe) {
      try { recipe = JSON.parse(await readFile(join(examples, `${id}.json`), 'utf8')); }
      catch (error) { if (error.code !== 'ENOENT') throw error; }
    }

    // Phase 3: sign-in
    signal?.throwIfAborted();
    emit('sign-in', 'running', `Checking sign-in status for ${label}...`);

    const hasStatusCommand = Array.isArray(entry.signIn?.status) && entry.signIn.status.length > 0;
    const hasLoginCommand = Array.isArray(entry.signIn?.login) && entry.signIn.login.length > 0;
    const checkStatus = async () => {
      signal?.throwIfAborted();
      if (hasStatusCommand) {
        const result = await launcher(resolved.command, [...resolved.prefixArgs, ...entry.signIn.status], { signal, timeout: 15_000 });
        signal?.throwIfAborted();
        return parseSignInStatus(result);
      }
      if (builtinAgent || recipe?.headless?.enabled) {
        const probeDir = await mkdtemp(join(tmpdir(), 'jackalope-signin-'));
        try {
          const tempManifest = builtinAgent
            ? builtinAgent
            : validateAgentManifest({
                ...recipe, id, binary, providerId, label,
                headless: { ...recipe.headless, enabled: true, verified: true },
              }, { source: 'user' });
          const res = await runner({
            providerId, prompt: 'Reply with OK', cwd: probeDir, access: 'read-only',
            registry: candidateRegistry(tempManifest), signal,
          });
          signal?.throwIfAborted();
          const details = redactAndCap(res.error || res.text || '');
          const planIneligible = PLAN_INELIGIBLE_PATTERN.test(details);
          return { signedIn: res.ok === true, planIneligible, details };
        } finally {
          await rm(probeDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
        }
      }
      if (hasLoginCommand) {
        return { signedIn: false, planIneligible: false, details: '' };
      }
      return { signedIn: true, planIneligible: false, details: '' };
    };

    const initialStatus = await checkStatus();
    if (initialStatus.planIneligible) {
      const message = `${label} cannot be used with this account plan. ${entry.planNote || ''}`.trim();
      emit('sign-in', 'failed', message, { details: initialStatus.details });
      return { ok: false, phase: 'sign-in', error: message, details: initialStatus.details };
    }

    if (initialStatus.signedIn) {
      emit('sign-in', 'passed', `Already signed in to ${label}.`);
    } else {
      const deadline = Date.now() + signInTimeoutMs;
      let signedIn = false;
      let usedConfirmation = false;

      const confirmPromise = typeof waitForConfirmation === 'function'
        ? Promise.resolve(waitForConfirmation()).then(() => ({ kind: 'confirmed' }), () => ({ kind: 'confirm-aborted' }))
        : null;

      const reopenLogin = () => {
        if (Array.isArray(entry.signIn?.login) && entry.signIn.login.length) {
          void launcher(resolved.command, [...resolved.prefixArgs, ...entry.signIn.login], {
            signal,
            timeout: signInTimeoutMs,
          }).catch(() => {});
          return true;
        }
        if (typeof terminalFallback === 'function') {
          void terminalFallback({ commandText: binary }).catch(() => {});
          return true;
        }
        return false;
      };
      onRegisterReopenSignIn?.(reopenLogin);

      const openUrl = typeof entry.signIn?.openUrl === 'string' ? entry.signIn.openUrl : '';
      if (openUrl && entry.signIn?.browser === 'any') {
        const site = new URL(openUrl).host;
        const browsers = await browserFinder({ preference: browserPreference, platform });
        let signInWindow = null;
        let browser = null;
        for (const candidate of browsers) {
          signal?.throwIfAborted();
          try {
            if (candidate.kind === 'firefox') await firefoxOpener(candidate.path, openUrl);
            else signInWindow = await signInWindowOpener(candidate.path, openUrl, { signal });
          } catch {
            signal?.throwIfAborted();
            continue;
          }
          browser = candidate;
          break;
        }
        if (!browser) {
          const message = `Jackalope could not open a browser for signing in to ${site}. Choose another browser in Settings, then try again.`;
          emit('sign-in', 'failed', message);
          return { ok: false, phase: 'sign-in', error: message };
        }
        const waitCopy = `${browser === browsers[0] ? '' : `${browsers[0].label} could not be used. `}Sign in at ${site} in the ${browser.label} window Jackalope opened; it will copy your login.`;
        emit('sign-in', 'waiting', waitCopy, { needsUser: waitCopy, signInMode: 'browser' });
        try {
          while (!signedIn && Date.now() < deadline) {
            signal?.throwIfAborted();
            const exported = signInWindow
              ? await cookieSaver(await signInWindow.cookies())
              : (await launcher(resolved.command, [...resolved.prefixArgs, ...entry.signIn.login, '--browser', 'firefox'], { signal, timeout: 15_000 }))?.code === 0;
            signal?.throwIfAborted();
            const status = exported ? await checkStatus() : null;
            if (status?.planIneligible) return { ok: false, phase: 'sign-in', error: `${label} cannot be used with this account plan.` };
            signedIn = status?.signedIn === true;
            if (!signedIn) await sleepOrAbort(Math.max(20, pollIntervalMs), signal);
          }
        } finally {
          await signInWindow?.close();
        }
      }

      if (!openUrl && Array.isArray(entry.signIn?.login) && entry.signIn.login.length) {
        const waitCopy = 'Finish signing in in the browser window that just opened.';
        emit('sign-in', 'waiting', waitCopy, {
          needsUser: waitCopy,
          signInMode: 'browser',
        });
        const loginAbort = new AbortController();
        const onParentAbort = () => loginAbort.abort(signal.reason);
        signal?.addEventListener('abort', onParentAbort, { once: true });
        const loginPromise = launcher(resolved.command, [...resolved.prefixArgs, ...entry.signIn.login], {
          signal: loginAbort.signal,
          timeout: signInTimeoutMs,
        }).then((result) => ({ kind: 'login-exit', result }));

        // Poll sign-in status concurrently while browser login is open so sign-in finishes automatically.
        let pollStop = false;
        const pollPromise = (async () => {
          while (!pollStop && !signal?.aborted && Date.now() < deadline) {
            try {
              await sleepOrAbort(Math.max(20, pollIntervalMs), loginAbort.signal);
            } catch {
              return { kind: 'poll-stopped' };
            }
            if (pollStop || signal?.aborted) return { kind: 'poll-stopped' };
            const polled = await checkStatus().catch(() => ({ signedIn: false, planIneligible: false, details: '' }));
            if (polled.planIneligible) return { kind: 'plan-ineligible', polled };
            if (polled.signedIn) return { kind: 'poll-signed-in' };
          }
          return { kind: 'poll-stopped' };
        })();

        const races = [loginPromise, pollPromise];
        if (confirmPromise && !(shippedBuiltin && !hasStatusCommand)) races.push(confirmPromise);
        let ttyTimer = null;
        if (typeof terminalFallback === 'function' && ttyFallbackDelayMs > 0 && !(shippedBuiltin && !hasStatusCommand)) {
          races.push(new Promise((resolve) => {
            ttyTimer = setTimeout(() => resolve({ kind: 'tty-timeout' }), ttyFallbackDelayMs);
          }));
        }

        let outcome;
        try {
          outcome = await Promise.race(races);
        } finally {
          pollStop = true;
          if (ttyTimer) clearTimeout(ttyTimer);
          signal?.removeEventListener('abort', onParentAbort);
        }

        signal?.throwIfAborted();

        if (outcome.kind === 'poll-signed-in') {
          loginAbort.abort();
          signedIn = true;
        } else if (outcome.kind === 'plan-ineligible') {
          loginAbort.abort();
          const message = `${label} cannot be used with this account plan. ${entry.planNote || ''}`.trim();
          emit('sign-in', 'failed', message, { details: outcome.polled.details });
          return { ok: false, phase: 'sign-in', error: message, details: outcome.polled.details };
        } else if (outcome.kind === 'confirmed') {
          loginAbort.abort();
          usedConfirmation = true;
          const after = await checkStatus();
          if (after.planIneligible) {
            const message = `${label} cannot be used with this account plan. ${entry.planNote || ''}`.trim();
            emit('sign-in', 'failed', message, { details: after.details });
            return { ok: false, phase: 'sign-in', error: message, details: after.details };
          }
          signedIn = hasStatusCommand || builtinAgent || recipe?.headless?.enabled ? after.signedIn : true;
        } else if (outcome.kind === 'login-exit') {
          const loginText = `${outcome.result?.stdout || ''}\n${outcome.result?.stderr || ''}`;
          if (PLAN_INELIGIBLE_PATTERN.test(loginText)) {
            const message = `${label} cannot be used with this account plan. ${entry.planNote || ''}`.trim();
            emit('sign-in', 'failed', message, { details: redactAndCap(loginText) });
            return { ok: false, phase: 'sign-in', error: message, details: redactAndCap(loginText) };
          }
          const after = await checkStatus();
          if (after.planIneligible) {
            const message = `${label} cannot be used with this account plan. ${entry.planNote || ''}`.trim();
            emit('sign-in', 'failed', message, { details: after.details });
            return { ok: false, phase: 'sign-in', error: message, details: after.details };
          }
          signedIn = hasStatusCommand || builtinAgent || recipe?.headless?.enabled ? after.signedIn : outcome.result?.code === 0;
        } else if (outcome.kind === 'tty-timeout') {
          loginAbort.abort();
        }
      }

      if (!signedIn && !usedConfirmation && !openUrl && !(shippedBuiltin && !hasStatusCommand)) {
        const hasBrowserLogin = Array.isArray(entry.signIn?.login) && entry.signIn.login.length > 0;
        const loginCommand = hasBrowserLogin
          ? `${binary} ${entry.signIn.login.join(' ')}`
          : binary;
        let terminalInfo = null;
        if (hasBrowserLogin && typeof terminalFallback === 'function') {
          terminalInfo = await terminalFallback({ commandText: loginCommand }).catch(() => null);
        }
        const waitMessage = hasBrowserLogin
          ? `Finish signing in to ${label} in the terminal pane, then click Confirm or wait.`
          : `${label} signs in the first time you open it in a terminal pane.`;
        emit('sign-in', 'waiting', waitMessage, {
          needsUser: terminalInfo?.id
            ? `Finish signing in to ${label} in the terminal pane (run "${loginCommand}")`
            : waitMessage,
          signInMode: 'terminal',
          details: terminalInfo?.id ? `Terminal pane ${terminalInfo.id} pre-filled with: ${loginCommand}` : '',
        });

        while (!signedIn && Date.now() < deadline) {
          signal?.throwIfAborted();
          const remaining = Math.max(0, deadline - Date.now());
          const waitMs = Math.min(pollIntervalMs, remaining);
          const waitRace = [sleepOrAbort(waitMs, signal).then(() => ({ kind: 'tick' }))];
          if (confirmPromise) waitRace.push(confirmPromise);
          const step = await Promise.race(waitRace);
          signal?.throwIfAborted();

          const polled = await checkStatus();
          if (polled.planIneligible) {
            const message = `${label} cannot be used with this account plan. ${entry.planNote || ''}`.trim();
            emit('sign-in', 'failed', message, { details: polled.details });
            return { ok: false, phase: 'sign-in', error: message, details: polled.details };
          }
          if (polled.signedIn) {
            signedIn = true;
            break;
          }
          if (step.kind === 'confirmed') {
            usedConfirmation = true;
            break;
          }
        }
      }

      if (!signedIn && usedConfirmation && !hasStatusCommand && !shippedBuiltin && !builtinAgent && !recipe?.headless?.enabled) {
        signedIn = true;
      }

      if (!signedIn) {
        const message = `Could not confirm sign-in for ${label}. Complete sign-in and try again.`;
        emit('sign-in', 'failed', message);
        return { ok: false, phase: 'sign-in', error: message };
      }
      emit('sign-in', 'passed', `Signed in to ${label}.`);
    }

    // Phase 4: verify
    signal?.throwIfAborted();
    const shippedPty = Boolean(shippedBuiltin && !builtinAgent);
    if (shippedPty) {
      emit('verify', 'skipped', `${label} runs in a terminal. Jackalope does not run a headless check for it.`);
      emit('save', 'running', `Saving ${label} routing...`);
      let allocResult;
      try {
        const defaults = entry.defaults || {};
        allocResult = upsertAgentAllocation({
          id: providerId,
          label,
          subscription: {
            id: providerId,
            label: defaults.subscriptionLabel || label,
            tier: defaults.tier === 'free' ? 'free' : 'paid',
            headroom: defaults.tier === 'free' ? 'WEAK' : 'STRONG',
          },
          preset: preset ?? defaults.preset ?? 'everything',
          placement: placement ?? defaults.placement ?? 'secondary',
          canWriteAgent: !(entry.caveats || []).some((line) => /cannot run local commands/i.test(line)),
          validateAfterWrite: validateAllocationAfterWrite,
        });
      } catch (error) {
        const message = `Could not update routing configuration for ${label}.`;
        const details = redactAndCap(error.message);
        emit('save', 'failed', message, { details });
        return { ok: false, phase: 'save', error: message, details };
      }
      emit('save', 'passed', `${label} is ready to use in Jackalope.`);
      return {
        ok: true,
        manifest: shippedBuiltin,
        file: null,
        probes: [],
        rules: null,
        readOnlyEnforcement: (entry.caveats || []).some((line) => /cannot run local commands/i.test(line)) ? 'untested' : 'verified',
        note: null,
        allocation: allocResult.allocation,
        backupPath: allocResult.backupPath,
      };
    }

    emit('verify', 'running', `Checking ${label} version, flags, and read-only safety...`);
    const fingerprint = await fingerprintAgent(binary, { launcher, resolver, signal });
    signal?.throwIfAborted();

    if (!recipe?.headless && !builtinAgent) {
      const message = `${label} does not have a headless recipe configured.`;
      emit('verify', 'failed', message);
      return { ok: false, phase: 'verify', error: message };
    }
    if (recipe?.headless) {
      const missingFlags = checkRecipe(recipe.headless, fingerprint.helpText);
      if (missingFlags.length) {
        const message = `${label} is missing expected CLI flags: ${missingFlags.join(', ')}.`;
        emit('verify', 'failed', message);
        return { ok: false, phase: 'verify', error: message };
      }
    }

    const hasWorkspaceWrite = builtinAgent
      ? true
      : (Object.hasOwn(recipe.headless.access || {}, 'workspace-write')
        && recipe.headless.access['workspace-write'] !== undefined
        && recipe.headless.access['workspace-write'] !== null);

    const raw = builtinAgent
      ? { ...builtinAgent, fingerprint: { version: fingerprint.version, helpSha256: fingerprint.helpSha256 }, readOnlyEnforcement: 'verified' }
      : {
          ...recipe,
          id,
          binary,
          providerId,
          label,
          fingerprint: { version: fingerprint.version, helpSha256: fingerprint.helpSha256 },
          headless: { ...recipe.headless, enabled: true, verified: true },
          readOnlyEnforcement: hasWorkspaceWrite ? 'verified' : 'untested',
        };
    const manifest = builtinAgent ? builtinAgent : validateAgentManifest(raw, { source: 'user' });
    const candidates = await ruleCandidates(fingerprint.helpText);
    const probeResult = await runProbes({ manifest, runner, candidates, signal });
    signal?.throwIfAborted();

    if (!probeResult.ok) {
      const failed = probeResult.probes.at(-1);
      let message;
      if (failed?.id === 'P3') {
        message = `${label} couldn't be locked to read-only mode, so Jackalope did not add it. It could edit files during review or analysis jobs.`;
      } else if (['P0', 'P1'].includes(failed?.id) && failed?.needsInput) {
        message = `${label} needs sign-in or plan authorization before Jackalope can use it.`;
      } else {
        message = `${label} failed verification (${failed?.id || 'probe'}).`;
      }
      const details = redactAndCap(failed?.error || '');
      emit('verify', 'failed', message, { details });
      return { ok: false, phase: 'verify', error: message, details, probes: probeResult.probes };
    }

    if (probeResult.rules) {
      raw.rulesDelivery = probeResult.rules.delivery;
      delete raw.rulesFile;
      if (probeResult.rules.delivery === 'file') raw.rulesFile = probeResult.rules.name;
    }

    if (raw.quota) {
      const quota = await quotaReader(providerId, { manifest, registry: candidateRegistry(manifest), launcher }).catch(() => null);
      if (quota?.status !== 'known' || !Number.isFinite(quota.remainingPercent) || !(quota.remainingPercent >= 0 && quota.remainingPercent <= 100)) {
        delete raw.quota;
      }
    }

    const note = hasWorkspaceWrite ? null : UNTESTED_READONLY_NOTE;
    emit('verify', 'passed', hasWorkspaceWrite
      ? `${label} passed all safety and read/write checks.`
      : `${label} passed read-only checks. ${UNTESTED_READONLY_NOTE}`);

    // Phase 5: save
    signal?.throwIfAborted();
    emit('save', 'running', `Saving ${label} configuration and updating routes...`);

    const manifestPath = join(globalDir(), `${id}.json`);
    const previousManifest = builtinAgent
      ? null
      : await readFile(manifestPath, 'utf8').catch((error) => {
          if (error.code === 'ENOENT') return null;
          throw error;
        });

    const file = builtinAgent ? null : await writeTrustedManifest(raw, { force, resolver });
    let allocResult;
    try {
      const defaults = entry.defaults || {};
      const effectivePreset = preset ?? defaults.preset ?? 'everything';
      const effectivePlacement = placement ?? defaults.placement ?? 'secondary';
      const tier = defaults.tier === 'free' ? 'free' : 'paid';
      allocResult = upsertAgentAllocation({
        id: providerId,
        label,
        subscription: {
          id: providerId,
          label: defaults.subscriptionLabel || label,
          tier,
          headroom: tier === 'paid' ? 'STRONG' : 'WEAK',
        },
        preset: effectivePreset,
        placement: effectivePlacement,
        canWriteAgent: hasWorkspaceWrite,
        validateAfterWrite: validateAllocationAfterWrite,
      });
    } catch (error) {
      if (file) {
        if (previousManifest === null) await rm(file, { force: true }).catch(() => {});
        else await atomicWriteFile(file, previousManifest).catch(() => {});
      }
      const message = `Could not update routing configuration for ${label}.`;
      const details = redactAndCap(error.message);
      emit('save', 'failed', message, { details });
      return { ok: false, phase: 'save', error: message, details };
    }

    emit('save', 'passed', `${label} is ready to use in Jackalope.`);
    return {
      ok: true,
      manifest: raw,
      file,
      probes: probeResult.probes,
      rules: probeResult.rules,
      readOnlyEnforcement: raw.readOnlyEnforcement,
      note,
      allocation: allocResult.allocation,
      backupPath: allocResult.backupPath,
    };
  } catch (error) {
    if (isAbortError(error, signal)) {
      emit(currentPhase, 'canceled', `Adding ${label} was canceled.`);
      return { ok: false, canceled: true, phase: currentPhase, error: `Adding ${label} was canceled.` };
    }
    const details = redactAndCap(error.message);
    const message = details || `Adding ${label} failed.`;
    emit(currentPhase, 'failed', message, { details });
    return { ok: false, phase: currentPhase, error: message, details };
  }
}
