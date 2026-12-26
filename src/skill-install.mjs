import { execFile } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { loadTrustedRegistry } from './agent-registry.mjs';
import { providerEnvironment, resolveAgentCommand } from './providers.mjs';
import { detectJackalopeSkillVersions, detectMattPocockSkillVersions } from './skill-status.mjs';

export const SKILL_SOURCE = 'mattpocock/skills';
export const JACKALOPE_SKILL_SOURCE = 'Thoughtformer/jackalope-skills';
export const SKILL_PACKS = ['mattpocock', 'jackalope'];
export const SKILL_OFFER_VERSION = 2;
// Claude first: Grok reads Claude Code plugins, so it is often covered once Claude is.
export const SKILL_AGENTS = ['claude', 'codex', 'agy', 'grok', 'gemini'];
// Codex running a local model uses the same skills as Codex itself. Aider has no skill system.
export const SKILL_ALIASES = { ollama: 'codex', lmstudio: 'codex' };

const MATTPOCOCK_GIT_URL = `https://github.com/${SKILL_SOURCE}.git`;
const JACKALOPE_GIT_URL = `https://github.com/${JACKALOPE_SKILL_SOURCE}.git`;
const step = (args, optional = false) => ({ args, optional });

// Each agent's own commands, so Jackalope never writes into an agent's folders itself.
// Optional steps may fail: adding a marketplace that is already there reports an error.
export const SKILL_PACK_STEPS = {
  mattpocock: {
    claude: [step(['plugin', 'marketplace', 'add', SKILL_SOURCE], true), step(['plugin', 'install', 'mattpocock-skills@mattpocock'])],
    codex: [step(['plugin', 'marketplace', 'add', SKILL_SOURCE], true), step(['plugin', 'add', 'mattpocock-skills@mattpocock'])],
    agy: [step(['plugin', 'install', `https://github.com/${SKILL_SOURCE}`])],
    // --trust is Grok's required confirmation for installing a plugin.
    grok: [step(['plugin', 'install', SKILL_SOURCE, '--trust'])],
    gemini: ['skills/engineering', 'skills/productivity'].map((path) => step(['skills', 'install', MATTPOCOCK_GIT_URL, '--path', path, '--consent'])),
  },
  jackalope: {
    claude: [step(['plugin', 'marketplace', 'add', JACKALOPE_SKILL_SOURCE], true), step(['plugin', 'install', 'jackalope@jackalope'])],
    codex: [step(['plugin', 'marketplace', 'add', JACKALOPE_SKILL_SOURCE], true), step(['plugin', 'add', 'jackalope@jackalope'])],
    agy: [step(['plugin', 'install', `https://github.com/${JACKALOPE_SKILL_SOURCE}`])],
    grok: [step(['plugin', 'install', JACKALOPE_SKILL_SOURCE, '--trust'])],
    gemini: [step(['skills', 'install', JACKALOPE_GIT_URL, '--path', 'skills', '--consent'])],
  },
};

export const SKILL_INSTALL_STEPS = Object.fromEntries(
  SKILL_AGENTS.map((agent) => [agent, [...SKILL_PACK_STEPS.mattpocock[agent], ...SKILL_PACK_STEPS.jackalope[agent]]]),
);

const defaultResolve = (agent) => resolveAgentCommand(agent, loadTrustedRegistry());

const defaultRun = (command, args) => promisify(execFile)(command, args, { env: providerEnvironment(), windowsHide: true, timeout: 300_000, maxBuffer: 4 * 1024 * 1024 });

/** Read-only: whether the current skill offer version was already dismissed. */
export function isSkillOfferDismissed(stateDirectory) {
  const file = join(stateDirectory, 'skills-offer.json');
  if (!existsSync(file)) return false;
  try {
    const parsed = JSON.parse(readFileSync(file, 'utf8'));
    return Number(parsed?.version) >= SKILL_OFFER_VERSION;
  } catch {
    return false;
  }
}

/** Read-only: which agents are present and which skill packs each already has. */
export function skillStatus({ homeDir, resolve = defaultResolve } = {}) {
  const opts = homeDir ? { homeDir } : {};
  const mattpocock = detectMattPocockSkillVersions(opts);
  const jackalope = detectJackalopeSkillVersions(opts);
  return SKILL_AGENTS.map((agent) => {
    const packs = {
      mattpocock: mattpocock[agent] === 'not found' ? null : mattpocock[agent],
      jackalope: jackalope[agent] === 'not found' ? null : jackalope[agent],
    };
    const missing = SKILL_PACKS.filter((pack) => !packs[pack]);
    return {
      agent,
      installed: Boolean(resolve(agent).command),
      packs,
      missing,
      version: missing.length === 0 ? `${packs.mattpocock} + ${packs.jackalope}` : null,
    };
  });
}

/** Install only the packs each present agent lacks. One failure never stops the rest. */
export async function installSkills({ homeDir, resolve = defaultResolve, run = defaultRun } = {}) {
  const results = [];
  for (const agent of SKILL_AGENTS) {
    // Re-read each time: an earlier install can cover a later agent.
    const { installed, version, packs, missing } = skillStatus({ homeDir, resolve }).find((s) => s.agent === agent);
    if (!installed) continue;
    if (!missing.length) { results.push({ agent, status: 'already', detail: version, packs }); continue; }
    const { command, prefixArgs } = resolve(agent);
    const failures = [];
    const packResults = { ...packs };
    for (const pack of missing) {
      let packFailure = null;
      for (const { args, optional } of SKILL_PACK_STEPS[pack][agent]) {
        try { await run(command, [...prefixArgs, ...args]); }
        catch (error) {
          if (!optional) { packFailure = String(error?.stderr || error?.message || error).trim().slice(-400); break; }
        }
      }
      if (packFailure) {
        failures.push(`${pack}: ${packFailure}`);
        packResults[pack] = 'failed';
      } else {
        packResults[pack] = 'installed';
      }
    }
    results.push(failures.length
      ? { agent, status: 'failed', detail: failures.join('; '), packs: packResults }
      : { agent, status: 'installed', detail: missing.join(', '), packs: packResults });
  }
  return results;
}
