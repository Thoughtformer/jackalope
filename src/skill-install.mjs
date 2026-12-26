import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { loadTrustedRegistry } from './agent-registry.mjs';
import { providerEnvironment, resolveAgentCommand } from './providers.mjs';
import { detectMattPocockSkillVersions } from './skill-status.mjs';

export const SKILL_SOURCE = 'mattpocock/skills';
// Claude first: Grok reads Claude Code plugins, so it is often covered once Claude is.
export const SKILL_AGENTS = ['claude', 'codex', 'agy', 'grok', 'gemini'];
// Codex running a local model uses the same skills as Codex itself. Aider has no skill system.
export const SKILL_ALIASES = { ollama: 'codex', lmstudio: 'codex' };

const GIT_URL = `https://github.com/${SKILL_SOURCE}.git`;
const step = (args, optional = false) => ({ args, optional });
// Each agent's own commands, so Jackalope never writes into an agent's folders itself.
// Optional steps may fail: adding a marketplace that is already there reports an error.
export const SKILL_INSTALL_STEPS = {
  claude: [step(['plugin', 'marketplace', 'add', SKILL_SOURCE], true), step(['plugin', 'install', 'mattpocock-skills@mattpocock'])],
  codex: [step(['plugin', 'marketplace', 'add', SKILL_SOURCE], true), step(['plugin', 'add', 'mattpocock-skills@mattpocock'])],
  agy: [step(['plugin', 'install', `https://github.com/${SKILL_SOURCE}`])],
  // --trust is Grok's required confirmation for installing a plugin.
  grok: [step(['plugin', 'install', SKILL_SOURCE, '--trust'])],
  gemini: ['skills/engineering', 'skills/productivity'].map((path) => step(['skills', 'install', GIT_URL, '--path', path, '--consent'])),
};

const defaultResolve = (agent) => resolveAgentCommand(agent, loadTrustedRegistry());

const defaultRun = (command, args) => promisify(execFile)(command, args, { env: providerEnvironment(), windowsHide: true, timeout: 300_000, maxBuffer: 4 * 1024 * 1024 });

/** Read-only: which agents are present and which already have the skills. */
export function skillStatus({ homeDir, resolve = defaultResolve } = {}) {
  const versions = detectMattPocockSkillVersions(homeDir ? { homeDir } : {});
  return SKILL_AGENTS.map((agent) => ({
    agent,
    installed: Boolean(resolve(agent).command),
    version: versions[agent] === 'not found' ? null : versions[agent],
  }));
}

/** Install for every present agent that lacks the skills. One agent failing never stops the others. */
export async function installSkills({ homeDir, resolve = defaultResolve, run = defaultRun } = {}) {
  const results = [];
  for (const agent of SKILL_AGENTS) {
    // Re-read each time: an earlier install can cover a later agent.
    const { installed, version } = skillStatus({ homeDir, resolve }).find((s) => s.agent === agent);
    if (!installed) continue;
    if (version) { results.push({ agent, status: 'already', detail: version }); continue; }
    const { command, prefixArgs } = resolve(agent);
    let failure = null;
    for (const { args, optional } of SKILL_INSTALL_STEPS[agent]) {
      try { await run(command, [...prefixArgs, ...args]); }
      catch (error) {
        if (!optional) { failure = String(error?.stderr || error?.message || error).trim().slice(-400); break; }
      }
    }
    results.push(failure ? { agent, status: 'failed', detail: failure } : { agent, status: 'installed', detail: '' });
  }
  return results;
}
