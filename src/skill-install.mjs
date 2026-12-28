import { execFile } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { loadTrustedRegistry } from './agent-registry.mjs';
import { providerEnvironment, resolveAgentCommand } from './providers.mjs';
import { compareSemver, detectJackalopeSkillVersions, detectMattPocockSkillVersions, detectPstackSkillVersions } from './skill-status.mjs';

export const SKILL_SOURCE = 'mattpocock/skills';
export const JACKALOPE_SKILL_SOURCE = 'Thoughtformer/jackalope-skills';
export const PSTACK_SKILL_SOURCE = 'cursor/plugins';
// Full commit ids from `git ls-remote <repo> HEAD` on 2026-12-27 (public read only).
export const SKILL_PACK_COMMITS = {
  mattpocock: 'a4351dd7ce7ab86cc94a183efb05abaccbae2470',
  jackalope: '51c36d2f6d61f4fd6db19611f6828b79ddbc1f07',
  pstack: '3f7f415a493a0d5d42c8a178469f0146e8e7f6a1',
};
export const SKILL_PACKS = ['mattpocock', 'jackalope', 'pstack'];
export const SKILL_OFFER_VERSION = 3;
// Older installs of our own pack lack blaze, tracker, showdown and campfire.
export const MIN_JACKALOPE_SKILLS = '0.3.0';
// Claude first: Grok reads Claude Code plugins, so it is often covered once Claude is.
export const SKILL_AGENTS = ['claude', 'codex', 'agy', 'grok', 'gemini'];
// Codex running a local model uses the same skills as Codex itself. Aider has no skill system.
export const SKILL_ALIASES = { ollama: 'codex', lmstudio: 'codex' };

const MATTPOCOCK_GIT_URL = `https://github.com/${SKILL_SOURCE}.git`;
const JACKALOPE_GIT_URL = `https://github.com/${JACKALOPE_SKILL_SOURCE}.git`;
const PSTACK_URL = `https://github.com/${PSTACK_SKILL_SOURCE}`;
const step = (args, optional = false) => ({ args, optional });
// Gemini skills install clones default HEAD. Agy clones a branch and rejects commit zips
// (checked 2026-12-27), so no Agy step can take a commit.
const unpinned = (args, optional = false) => ({ args, optional, unpinned: true });

// Each agent's own commands, so Jackalope never writes into an agent's folders itself.
// Optional steps may fail: adding a marketplace that is already there reports an error.
export const SKILL_PACK_STEPS = {
  mattpocock: {
    claude: [step(['plugin', 'marketplace', 'add', `${SKILL_SOURCE}@${SKILL_PACK_COMMITS.mattpocock}`], true), step(['plugin', 'install', 'mattpocock-skills@mattpocock'])],
    codex: [step(['plugin', 'marketplace', 'add', SKILL_SOURCE, '--ref', SKILL_PACK_COMMITS.mattpocock], true), step(['plugin', 'add', 'mattpocock-skills@mattpocock'])],
    agy: [unpinned(['plugin', 'install', `https://github.com/${SKILL_SOURCE}`])],
    // --trust is Grok's required confirmation for installing a plugin.
    grok: [step(['plugin', 'install', `${SKILL_SOURCE}@${SKILL_PACK_COMMITS.mattpocock}`, '--trust'])],
    gemini: ['skills/engineering', 'skills/productivity'].map((path) => unpinned(['skills', 'install', MATTPOCOCK_GIT_URL, '--path', path, '--consent'])),
  },
  jackalope: {
    claude: [step(['plugin', 'marketplace', 'add', `${JACKALOPE_SKILL_SOURCE}@${SKILL_PACK_COMMITS.jackalope}`], true), step(['plugin', 'install', 'jackalope@jackalope'])],
    codex: [step(['plugin', 'marketplace', 'add', JACKALOPE_SKILL_SOURCE, '--ref', SKILL_PACK_COMMITS.jackalope], true), step(['plugin', 'add', 'jackalope@jackalope'])],
    agy: [unpinned(['plugin', 'install', `https://github.com/${JACKALOPE_SKILL_SOURCE}`])],
    grok: [step(['plugin', 'install', `${JACKALOPE_SKILL_SOURCE}@${SKILL_PACK_COMMITS.jackalope}`, '--trust'])],
    gemini: [unpinned(['skills', 'install', JACKALOPE_GIT_URL, '--path', 'skills', '--consent'])],
  },
  // pstack lives in a subfolder of Cursor's official plugin repository.
  pstack: {
    claude: [step(['plugin', 'marketplace', 'add', `${PSTACK_SKILL_SOURCE}@${SKILL_PACK_COMMITS.pstack}`], true), step(['plugin', 'install', 'pstack@cursor-plugins'])],
    codex: [step(['plugin', 'marketplace', 'add', PSTACK_SKILL_SOURCE, '--ref', SKILL_PACK_COMMITS.pstack], true), step(['plugin', 'add', 'pstack@cursor-plugins'])],
    agy: [unpinned(['plugin', 'install', `${PSTACK_URL}/tree/main/pstack`])],
    // Grok Build gets pstack through Claude Code's copy.
    grok: [],
    // Not automatic: Gemini keeps skills in one flat folder, so pstack would overwrite Matt Pocock's tdd and teach.
    gemini: [],
  },
};

// An installed but older Jackalope pack is updated in place.
export const JACKALOPE_UPDATE_STEPS = {
  claude: [step(['plugin', 'marketplace', 'update', 'jackalope'], true), step(['plugin', 'update', 'jackalope@jackalope'])],
  codex: [step(['plugin', 'marketplace', 'upgrade', 'jackalope'], true), step(['plugin', 'add', 'jackalope@jackalope'])],
  agy: SKILL_PACK_STEPS.jackalope.agy,
  grok: SKILL_PACK_STEPS.jackalope.grok,
  gemini: SKILL_PACK_STEPS.jackalope.gemini,
};

export const SKILL_INSTALL_STEPS = Object.fromEntries(
  SKILL_AGENTS.map((agent) => [agent, SKILL_PACKS.flatMap((pack) => SKILL_PACK_STEPS[pack][agent])]),
);

const defaultResolve = (agent) => resolveAgentCommand(agent, loadTrustedRegistry());

async function defaultRun(command, args) {
  // Tests drive the real app, so never let them change the machine's agent setup.
  if (process.env.NODE_TEST_CONTEXT) throw new Error('Skill installs are disabled while tests run.');
  return promisify(execFile)(command, args, { env: providerEnvironment(), windowsHide: true, timeout: 300_000, maxBuffer: 4 * 1024 * 1024 });
}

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
  const pstack = detectPstackSkillVersions(opts);
  return SKILL_AGENTS.map((agent) => {
    const packs = {
      mattpocock: mattpocock[agent] === 'not found' ? null : mattpocock[agent],
      jackalope: jackalope[agent] === 'not found' ? null : jackalope[agent],
      pstack: pstack[agent] === 'not found' ? null : pstack[agent],
    };
    const outdated = Boolean(packs.jackalope) && packs.jackalope !== 'installed' && compareSemver(packs.jackalope, MIN_JACKALOPE_SKILLS) < 0;
    const missing = SKILL_PACKS.filter((pack) => (!packs[pack] || (pack === 'jackalope' && outdated)) && SKILL_PACK_STEPS[pack][agent].length);
    return {
      agent,
      installed: Boolean(resolve(agent).command),
      packs,
      missing,
      outdated,
      version: missing.length === 0 ? SKILL_PACKS.map((pack) => packs[pack]).filter(Boolean).join(' + ') : null,
    };
  });
}

/** Install only the chosen packs each present agent lacks. One failure never stops the rest. */
export async function installSkills({ homeDir, resolve = defaultResolve, run = defaultRun, packs: chosen = SKILL_PACKS } = {}) {
  const unknown = chosen.filter((pack) => !SKILL_PACKS.includes(pack));
  if (unknown.length) throw new Error(`Unknown skill pack: ${unknown.join(', ')}. Choose from ${SKILL_PACKS.join(', ')}.`);
  const results = [];
  for (const agent of SKILL_AGENTS) {
    // Re-read each time: an earlier install can cover a later agent.
    const { installed, version, packs, outdated, missing: lacking } = skillStatus({ homeDir, resolve }).find((s) => s.agent === agent);
    const missing = lacking.filter((pack) => chosen.includes(pack));
    if (!installed) continue;
    if (!missing.length) { results.push({ agent, status: 'already', detail: version, packs }); continue; }
    const { command, prefixArgs } = resolve(agent);
    const failures = [];
    const packResults = { ...packs };
    for (const pack of missing) {
      let packFailure = null;
      const steps = pack === 'jackalope' && outdated ? JACKALOPE_UPDATE_STEPS[agent] : SKILL_PACK_STEPS[pack][agent];
      for (const { args, optional } of steps) {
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
