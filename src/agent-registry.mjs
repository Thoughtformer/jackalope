import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const DEFAULT_BUILTIN_DIR = fileURLToPath(new URL('../agents', import.meta.url));
const VALID_ID = /^[a-z0-9][a-z0-9-]{0,47}$/;
const VALID_MODES = new Set(['cli', 'manual']);
const VALID_PROTOCOLS = new Set(['pty', 'json-stream', 'acp', 'manual']);

export function validateAgentManifest(raw) {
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
  const launchArgs = Array.isArray(raw.launchArgs)
    ? raw.launchArgs.filter((a) => typeof a === 'string' && a.length <= 200)
    : [];
  const exitCommand = typeof raw.exitCommand === 'string' && raw.exitCommand.length <= 64 ? raw.exitCommand : '/exit';
  const providerId = typeof raw.providerId === 'string' && VALID_ID.test(raw.providerId) ? raw.providerId : id;
  const url = typeof raw.url === 'string' && /^https?:\/\//i.test(raw.url) ? raw.url : undefined;

  let resumeRegex = null;
  if (typeof raw.resumePattern === 'string' && raw.resumePattern.length > 0 && raw.resumePattern.length <= 200) {
    resumeRegex = new RegExp(raw.resumePattern);
  }
  let bannerRegex = null;
  if (typeof raw.bannerPattern === 'string' && raw.bannerPattern.length > 0 && raw.bannerPattern.length <= 200) {
    bannerRegex = new RegExp(raw.bannerPattern, 'i');
  }

  return {
    id,
    label,
    providerId,
    mode,
    protocol,
    binary,
    launchArgs,
    exitCommand,
    resumePattern: raw.resumePattern ?? null,
    resumeRegex,
    bannerPattern: raw.bannerPattern ?? null,
    bannerRegex,
    url,
  };
}

function readManifestDir(directory, target, { strict = false } = {}) {
  if (!directory || !existsSync(directory)) return;
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    if (!entry.isFile() || !entry.name.endsWith('.json')) continue;
    try {
      const parsed = JSON.parse(readFileSync(join(directory, entry.name), 'utf8'));
      const manifest = validateAgentManifest(parsed);
      target.set(manifest.id, manifest);
    } catch (error) {
      if (strict) throw error;
    }
  }
}

export function loadAgentRegistry({ builtinDir = DEFAULT_BUILTIN_DIR, userDir } = {}) {
  const byId = new Map();
  readManifestDir(builtinDir, byId, { strict: true });
  readManifestDir(userDir, byId, { strict: false });

  const agents = [...byId.values()];
  const exitCommands = Object.fromEntries(agents.map((a) => [a.id, a.exitCommand]));
  const labels = Object.fromEntries(agents.map((a) => [a.id, a.label]));
  const byProviderId = new Map(agents.map((a) => [a.providerId, a]));

  return {
    agents,
    byId,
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
