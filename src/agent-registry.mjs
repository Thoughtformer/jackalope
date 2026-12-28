import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { homedir } from 'node:os';

const DEFAULT_BUILTIN_DIR = fileURLToPath(new URL('../agents', import.meta.url));
const VALID_ID = /^[a-z0-9][a-z0-9-]{0,47}$/;
const VALID_MODEL_ID = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}$/;
const VALID_MODES = new Set(['cli', 'manual']);
const VALID_PROTOCOLS = new Set(['pty', 'json-stream', 'acp', 'manual']);
const VALID_HEADLESS_PROMPTS = new Set(['stdin', 'arg']);
const VALID_HEADLESS_OUTPUTS = new Set(['text', 'codex-jsonl', 'agy-jsonl']);
const VALID_SESSION_STRATEGIES = new Set(['assign', 'codex-jsonl', 'agy-db']);
const VALID_CONVERSATION_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const PLACEHOLDER_PATTERN = /\{[^}]*\}/;
const MAX_HEADLESS_ARGS = 40;
const MAX_ARG_LENGTH = 200;

export function isValidConversationId(id) {
  return typeof id === 'string' && VALID_CONVERSATION_ID.test(id);
}

export function quotaPathValue(value, path) {
  return path.split('.').reduce((current, key) => current != null && Object.hasOwn(Object(current), key) ? current[key] : undefined, value);
}

function validateQuota(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw) || !Array.isArray(raw.args) || raw.args.length > 20 || raw.args.some((arg) => typeof arg !== 'string' || arg.length > 200)) throw new Error('Invalid quota args.');
  const pathPattern = /^[A-Za-z0-9_]+(?:\.[A-Za-z0-9_]+)*$/;
  if (typeof raw.jsonPath !== 'string' || !pathPattern.test(raw.jsonPath) || (raw.resetPath !== undefined && (typeof raw.resetPath !== 'string' || !pathPattern.test(raw.resetPath)))) throw new Error('Invalid quota path.');
  return { args: [...raw.args], jsonPath: raw.jsonPath, ...(raw.resetPath !== undefined ? { resetPath: raw.resetPath } : {}) };
}

function validateStringArray(value, field, allowedPlaceholder = null) {
  if (!Array.isArray(value)) throw new Error(`Headless field "${field}" must be an array of strings.`);
  const result = [];
  for (const item of value) {
    if (typeof item !== 'string' || item.length > MAX_ARG_LENGTH) {
      throw new Error(`Headless field "${field}" entries must be strings of at most ${MAX_ARG_LENGTH} characters.`);
    }
    if (PLACEHOLDER_PATTERN.test(item)) {
      if (!allowedPlaceholder || item !== allowedPlaceholder) {
        throw new Error(`Invalid placeholder in headless field "${field}": ${item}`);
      }
    }
    result.push(item);
  }
  return result;
}

function validateHeadlessBlock(raw, agentId) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error(`Agent "${agentId}" headless block must be an object.`);
  }
  const enabled = raw.enabled === true;
  const verified = raw.verified !== false;
  const prompt = raw.prompt ?? 'stdin';
  if (!VALID_HEADLESS_PROMPTS.has(prompt)) {
    throw new Error(`Agent "${agentId}" has invalid headless prompt mode: ${prompt}`);
  }
  if (prompt === 'arg' && (typeof raw.promptFlag !== 'string' || !/^(?:--|--[a-z0-9][a-z0-9-]{0,40})$/.test(raw.promptFlag))) {
    throw new Error(`Agent "${agentId}" has invalid headless promptFlag.`);
  }
  const output = raw.output ?? 'text';
  if (!VALID_HEADLESS_OUTPUTS.has(output)) {
    throw new Error(`Agent "${agentId}" has invalid headless output mode: ${output}`);
  }
  const args = raw.args === undefined ? [] : validateStringArray(raw.args, 'args');

  const rawAccess = raw.access ?? {};
  if (!rawAccess || typeof rawAccess !== 'object' || Array.isArray(rawAccess)) {
    throw new Error(`Agent "${agentId}" headless access must be an object.`);
  }
  const access = {
    'read-only': rawAccess['read-only'] === undefined ? [] : validateStringArray(rawAccess['read-only'], 'access.read-only'),
  };
  if (Object.hasOwn(rawAccess, 'workspace-write') && rawAccess['workspace-write'] !== undefined && rawAccess['workspace-write'] !== null) {
    access['workspace-write'] = validateStringArray(rawAccess['workspace-write'], 'access.workspace-write');
  }

  const model = raw.model === undefined ? [] : validateStringArray(raw.model, 'model', '{model}');
  const resume = raw.resume === undefined ? [] : validateStringArray(raw.resume, 'resume', '{session}');

  const totalArgs = args.length
    + access['read-only'].length
    + (access['workspace-write']?.length ?? 0)
    + model.length
    + resume.length;
  if (totalArgs > MAX_HEADLESS_ARGS) {
    throw new Error(`Agent "${agentId}" headless block exceeds ${MAX_HEADLESS_ARGS} total args.`);
  }

  const timeoutMinutes = raw.timeoutMinutes === undefined ? 10 : raw.timeoutMinutes;
  if (typeof timeoutMinutes !== 'number' || !Number.isFinite(timeoutMinutes) || timeoutMinutes < 1 || timeoutMinutes > 30) {
    throw new Error(`Agent "${agentId}" headless timeoutMinutes must be between 1 and 30.`);
  }

  const note = typeof raw._note === 'string' ? raw._note : undefined;

  return {
    enabled,
    verified,
    prompt,
    ...(prompt === 'arg' ? { promptFlag: raw.promptFlag } : {}),
    args,
    output,
    access,
    model,
    resume,
    timeoutMinutes,
    ...(note !== undefined ? { _note: note } : {}),
  };
}

function validateAutoApprove(raw, agentId) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error(`Agent "${agentId}" autoApprove block must be an object.`);
  }
  const enabled = raw.enabled === true;
  const verified = raw.verified === true;
  const args = raw.args === undefined ? [] : validateStringArray(raw.args, 'autoApprove.args');
  if (args.length > 10) throw new Error(`Agent "${agentId}" autoApprove.args exceeds 10 entries.`);
  if (enabled && (!verified || args.length === 0)) {
    throw new Error(`Agent "${agentId}" autoApprove requires verified: true and non-empty args when enabled.`);
  }
  const reason = typeof raw.reason === 'string' && raw.reason.trim() ? raw.reason.trim().slice(0, 200) : undefined;
  return {
    enabled: Boolean(enabled && verified && args.length > 0),
    verified,
    args,
    ...(reason ? { reason } : {}),
  };
}

function validateSessionBlock(raw, agentId) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error(`Agent "${agentId}" session block must be an object.`);
  }
  const strategy = raw.strategy;
  if (typeof strategy !== 'string' || !VALID_SESSION_STRATEGIES.has(strategy)) {
    throw new Error(`Agent "${agentId}" has invalid session strategy: ${strategy}`);
  }
  const newArgs = raw.newArgs === undefined ? [] : validateStringArray(raw.newArgs, 'session.newArgs', '{session}');
  const resumeArgs = validateStringArray(raw.resumeArgs, 'session.resumeArgs', '{session}');
  if (newArgs.length > 10 || resumeArgs.length > 10) {
    throw new Error(`Agent "${agentId}" session args exceed 10 entries.`);
  }
  if (strategy === 'assign' && !newArgs.includes('{session}')) {
    throw new Error(`Agent "${agentId}" session.newArgs must include "{session}" for assign strategy.`);
  }
  if (!resumeArgs.includes('{session}')) {
    throw new Error(`Agent "${agentId}" session.resumeArgs must include "{session}".`);
  }
  return { strategy, newArgs, resumeArgs };
}

function validateNeedsYouPatterns(raw, agentId) {
  if (!Array.isArray(raw) || raw.length > 20) {
    throw new Error(`Agent "${agentId}" needsYouPatterns must be an array of at most 20 patterns.`);
  }
  const patterns = [];
  for (const item of raw) {
    if (typeof item !== 'string' || !item || item.length > 200) {
      throw new Error(`Agent "${agentId}" needsYouPatterns entries must be non-empty strings up to 200 chars.`);
    }
    new RegExp(item, 'i');
    patterns.push(item);
  }
  return patterns;
}

function validateLaunchEnv(raw, agentId) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error(`Agent "${agentId}" launchEnv must be an object.`);
  }
  const entries = Object.entries(raw);
  if (entries.length > 20) throw new Error(`Agent "${agentId}" launchEnv exceeds 20 entries.`);
  const out = {};
  for (const [key, value] of entries) {
    if (!/^[A-Za-z_][A-Za-z0-9_]{0,63}$/.test(key)) {
      throw new Error(`Agent "${agentId}" has invalid launchEnv variable name: ${key}`);
    }
    if (typeof value !== 'string' || value.length > MAX_ARG_LENGTH || /[\x00-\x1f\x7f]/.test(value)) {
      throw new Error(`Agent "${agentId}" launchEnv "${key}" must be a printable string up to ${MAX_ARG_LENGTH} chars.`);
    }
    out[key] = value;
  }
  return out;
}

export function isAutoApproveAvailable(manifest) {
  return Boolean(
    manifest?.autoApprove
    && manifest.autoApprove.enabled === true
    && manifest.autoApprove.verified === true
    && Array.isArray(manifest.autoApprove.args)
    && manifest.autoApprove.args.length > 0
    && manifest.source !== 'project',
  );
}

export function isHeadlessActive(manifest) {
  return Boolean(
    manifest?.headless
    && manifest.headless.enabled === true
    && manifest.headless.verified !== false
    && manifest.source !== 'project',
  );
}

export function validateAgentManifest(raw, { strict = true, allowHeadless = true, source = 'builtin', onInvalid = null } = {}) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error('Agent manifest must be a JSON object.');
  }
  const id = typeof raw.id === 'string' ? raw.id.trim().toLowerCase() : '';
  if (!VALID_ID.test(id)) throw new Error(`Invalid agent id: ${raw.id}`);
  const label = typeof raw.label === 'string' && raw.label.trim() ? raw.label.trim().slice(0, 80) : '';
  if (!label) throw new Error(`Agent "${id}" requires a label.`);
  const mode = raw.mode ?? 'cli';
  if (!VALID_MODES.has(mode)) throw new Error(`Invalid mode for "${id}": ${mode}`);
  const protocol = raw.protocol ?? (mode === 'manual' ? 'manual' : 'pty');
  if (!VALID_PROTOCOLS.has(protocol)) throw new Error(`Invalid protocol for "${id}": ${protocol}`);
  const binary = typeof raw.binary === 'string' && /^[a-zA-Z0-9._-]{1,64}$/.test(raw.binary) ? raw.binary : id;
  // A second program the agent needs, e.g. the local model server behind Codex.
  const requires = typeof raw.requires === 'string' && /^[a-zA-Z0-9._-]{1,64}$/.test(raw.requires) ? raw.requires : null;
  const launchArgs = Array.isArray(raw.launchArgs)
    ? raw.launchArgs.filter((a) => typeof a === 'string' && a.length <= 200)
    : [];
  const exitCommand = typeof raw.exitCommand === 'string' && raw.exitCommand.length <= 64 ? raw.exitCommand : '/exit';
  const providerId = typeof raw.providerId === 'string' && VALID_ID.test(raw.providerId) ? raw.providerId : id;
  const url = typeof raw.url === 'string' && /^https?:\/\//i.test(raw.url) ? raw.url : undefined;
  const models = Array.isArray(raw.models)
    ? raw.models.filter((m) => typeof m === 'string' && VALID_MODEL_ID.test(m))
    : [];

  let resumeRegex = null;
  if (typeof raw.resumePattern === 'string' && raw.resumePattern.length > 0 && raw.resumePattern.length <= 200) {
    resumeRegex = new RegExp(raw.resumePattern);
  }
  let bannerRegex = null;
  if (typeof raw.bannerPattern === 'string' && raw.bannerPattern.length > 0 && raw.bannerPattern.length <= 200) {
    bannerRegex = new RegExp(raw.bannerPattern, 'i');
  }

  let headless = null;
  if (allowHeadless && source !== 'project' && raw.headless !== undefined && raw.headless !== null) {
    try {
      headless = validateHeadlessBlock(raw.headless, id);
    } catch (error) {
      if (strict) throw error;
      onInvalid?.('headless', error);
      headless = null;
    }
  }

  let rulesFile = null;
  let rulesDelivery = source === 'project' ? null : 'native';
  let quota = null;
  let fingerprint = null;
  let readOnlyEnforcement = null;
  let autoApprove = null;
  let session = null;
  let launchEnv = null;
  let needsYouPatterns = [];
  if (source !== 'project') {
    try {
      if (raw.launchEnv !== undefined && raw.launchEnv !== null) {
        launchEnv = validateLaunchEnv(raw.launchEnv, id);
      }
    } catch (error) { if (strict) throw error; onInvalid?.('launchEnv', error); }
    try {
      if (raw.autoApprove !== undefined && raw.autoApprove !== null) {
        autoApprove = validateAutoApprove(raw.autoApprove, id);
      }
    } catch (error) { if (strict) throw error; onInvalid?.('autoApprove', error); }
    try {
      if (raw.session !== undefined && raw.session !== null) {
        session = validateSessionBlock(raw.session, id);
      }
    } catch (error) { if (strict) throw error; onInvalid?.('session', error); }
    try {
      if (raw.needsYouPatterns !== undefined && raw.needsYouPatterns !== null) {
        needsYouPatterns = validateNeedsYouPatterns(raw.needsYouPatterns, id);
      }
    } catch (error) { if (strict) throw error; onInvalid?.('needsYouPatterns', error); }
    try {
      if (raw.fingerprint !== undefined && raw.fingerprint !== null) {
        const value = raw.fingerprint;
        if (!value || typeof value !== 'object' || Array.isArray(value) || typeof value.version !== 'string' || value.version.length > 120 || typeof value.helpSha256 !== 'string' || !/^[a-fA-F0-9]{64}$/.test(value.helpSha256)) throw new Error('Invalid fingerprint.');
        fingerprint = { version: value.version, helpSha256: value.helpSha256 };
      }
    } catch (error) { if (strict) throw error; onInvalid?.('fingerprint', error); }
    try {
      if (raw.readOnlyEnforcement !== undefined && raw.readOnlyEnforcement !== null) {
        if (!['verified', 'untested'].includes(raw.readOnlyEnforcement)) throw new Error('Invalid readOnlyEnforcement.');
        readOnlyEnforcement = raw.readOnlyEnforcement;
      }
    } catch (error) { if (strict) throw error; onInvalid?.('readOnlyEnforcement', error); }
    try {
      if (raw.rulesFile !== undefined) {
        if (typeof raw.rulesFile !== 'string' || !/^[A-Za-z0-9._-]{1,64}\.md$/.test(raw.rulesFile) || ['agents.md', 'gemini.md'].includes(raw.rulesFile.toLowerCase())) throw new Error('Invalid rulesFile.');
        rulesFile = raw.rulesFile;
      }
    } catch (error) { if (strict) throw error; onInvalid?.('rulesFile', error); }
    try {
      if (raw.rulesDelivery !== undefined) {
        if (!['native', 'file', 'prompt'].includes(raw.rulesDelivery)) throw new Error('Invalid rulesDelivery.');
        if (raw.rulesDelivery === 'file' && !rulesFile) throw new Error('rulesDelivery file requires rulesFile.');
        rulesDelivery = raw.rulesDelivery;
        if (rulesDelivery !== 'file') rulesFile = null;
      }
    } catch (error) { if (strict) throw error; onInvalid?.('rulesDelivery', error); }
    try { if (raw.quota !== undefined) quota = validateQuota(raw.quota); }
    catch (error) { if (strict) throw error; onInvalid?.('quota', error); }
  }

  if (source !== 'project' && id === 'grok') {
    launchEnv = { GROK_TERMINAL_THEME: '1', GROK_THEME: 'terminal', ...launchEnv };
  }

  return {
    id,
    label,
    providerId,
    mode,
    protocol,
    binary,
    requires,
    launchArgs,
    launchEnv,
    exitCommand,
    resumePattern: raw.resumePattern ?? null,
    resumeRegex,
    bannerPattern: raw.bannerPattern ?? null,
    bannerRegex,
    url,
    models,
    headless,
    rulesFile,
    rulesDelivery,
    quota,
    fingerprint,
    readOnlyEnforcement,
    autoApprove,
    session,
    needsYouPatterns,
    source,
  };
}

const warnedInvalidManifests = new Set();

function readManifestDir(directory, target, invalid, { strict = false, allowHeadless = true, source = 'user' } = {}) {
  if (!directory || !existsSync(directory)) return;
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    if (!entry.isFile() || !entry.name.endsWith('.json')) continue;
    const path = join(directory, entry.name);
    let parsed;
    const record = (id, field, error) => {
      const reason = error.message;
      invalid.push({ path, source, id, field, reason });
      const key = JSON.stringify([path, statSync(path, { throwIfNoEntry: false })?.mtimeMs, field, reason]);
      if (!warnedInvalidManifests.has(key)) {
        warnedInvalidManifests.add(key);
        console.warn(field === 'manifest'
          ? `Ignoring agent manifest ${path}: ${reason}`
          : `Ignoring ${field} in agent manifest ${path}: ${reason}`);
      }
    };
    try {
      try { parsed = JSON.parse(readFileSync(path, 'utf8')); }
      catch (error) {
        if (!strict && error instanceof SyntaxError) error.message = `invalid JSON: ${error.message}`;
        throw error;
      }
      const onInvalid = (field, error) => record(typeof parsed.id === 'string' ? parsed.id : null, field, error);
      let manifest = validateAgentManifest(parsed, { strict, allowHeadless, source, onInvalid });
      if (source === 'project') {
        validateAgentManifest(parsed, { strict: false, allowHeadless: true, source: 'user', onInvalid });
        const existing = target.get(manifest.id);
        const protectedAgent = existing && (existing.headless || existing.quota || existing.session || ['codex', 'agy'].includes(existing.id));
        const protectedProvider = !protectedAgent && [...target.values()].find((agent) => agent.id !== manifest.id && agent.providerId === manifest.providerId && (agent.headless || agent.quota || agent.session || ['codex', 'agy'].includes(agent.id)));
        if (parsed.rulesFile != null || parsed.quota != null) console.warn(`Ignoring rulesFile and quota fields in project agent "${manifest.id}".`);
        if (protectedProvider) {
          console.warn(`Ignoring project agent "${manifest.id}": providerId belongs to trusted agent "${protectedProvider.id}".`);
          continue;
        }
        if (existing) manifest = validateAgentManifest({ ...existing, ...parsed }, { strict, allowHeadless, source });
        if (protectedAgent) {
          if (parsed.headless != null || (parsed.binary !== undefined && manifest.binary !== existing.binary) || (parsed.providerId !== undefined && manifest.providerId !== existing.providerId)) {
            console.warn(`Ignoring execution fields in project agent "${manifest.id}".`);
          }
          manifest = { ...manifest, binary: existing.binary, providerId: existing.providerId, launchEnv: existing.launchEnv, headless: existing.headless, autoApprove: existing.autoApprove, session: existing.session, needsYouPatterns: existing.needsYouPatterns, rulesFile: existing.rulesFile, rulesDelivery: existing.rulesDelivery, quota: existing.quota, fingerprint: existing.fingerprint, readOnlyEnforcement: existing.readOnlyEnforcement, source: existing.source };
        } else if (parsed.headless != null) {
          console.warn(`Ignoring headless block in project agent "${manifest.id}".`);
        }
      }
      target.set(manifest.id, manifest);
    } catch (error) {
      if (strict) throw error;
      record(typeof parsed?.id === 'string' ? parsed.id : null, 'manifest', error);
    }
  }
}

export function loadTrustedRegistry({ stateDir } = {}) {
  const globalDir = join(process.env.MUX_HOME || join(homedir(), '.mux'), 'agents');
  return loadAgentRegistry({ userDir: globalDir, projectDir: stateDir ? join(stateDir, 'agents') : undefined });
}

export function loadAgentRegistry({ builtinDir = DEFAULT_BUILTIN_DIR, userDir, projectDir } = {}) {
  const byId = new Map();
  const invalid = [];
  readManifestDir(builtinDir, byId, invalid, { strict: true, allowHeadless: true, source: 'builtin' });
  readManifestDir(userDir, byId, invalid, { strict: false, allowHeadless: true, source: 'user' });
  if (projectDir) {
    readManifestDir(projectDir, byId, invalid, { strict: false, allowHeadless: false, source: 'project' });
  }

  const agents = [...byId.values()];
  const exitCommands = Object.fromEntries(agents.map((a) => [a.id, a.exitCommand]));
  const labels = Object.fromEntries(agents.map((a) => [a.id, a.label]));
  const byProviderId = new Map(agents.map((a) => [a.providerId, a]));

  return {
    agents,
    invalid,
    byId,
    byProviderId,
    exitCommands,
    labels,
    binaryFor(idOrProviderId) {
      return byProviderId.get(idOrProviderId)?.binary ?? byId.get(idOrProviderId)?.binary ?? idOrProviderId;
    },
    providerIdFor(agentId) {
      return byId.get(agentId)?.providerId ?? agentId;
    },
    matchesResume(command) {
      if (typeof command !== 'string' || !command || /[\r\n]/.test(command)) return false;
      return agents.some((a) => a.resumeRegex?.test(command));
    },
    listPublic() {
      return agents.map(({ resumeRegex, bannerRegex, ...pub }) => pub);
    },
  };
}

export function acpRequest(method, params = {}, id = 1) {
  return JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n';
}

export const defaultAgentRegistry = loadAgentRegistry();
