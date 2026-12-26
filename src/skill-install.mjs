import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { providerEnvironment, resolveProviderCommand } from './providers.mjs';
import { detectMattPocockSkillVersions } from './skill-status.mjs';

export const SKILL_SOURCE = 'mattpocock/skills';
export const SKILL_AGENTS = ['claude', 'codex', 'agy'];

// Each agent's own plugin commands, so Jackalope never writes into an agent's folders itself.
export const SKILL_INSTALL_STEPS = {
  claude: [['plugin', 'marketplace', 'add', SKILL_SOURCE], ['plugin', 'install', 'mattpocock-skills@mattpocock']],
  codex: [['plugin', 'marketplace', 'add', SKILL_SOURCE], ['plugin', 'add', 'mattpocock-skills@mattpocock']],
  agy: [['plugin', 'install', `https://github.com/${SKILL_SOURCE}`]],
};

const defaultRun = (command, args) => promisify(execFile)(command, args, { env: providerEnvironment(), windowsHide: true, timeout: 300_000, maxBuffer: 4 * 1024 * 1024 });

/** Read-only: which agents are present and which already have the skills. */
export function skillStatus({ homeDir, resolve = resolveProviderCommand } = {}) {
  const versions = detectMattPocockSkillVersions(homeDir ? { homeDir } : {});
  return SKILL_AGENTS.map((agent) => ({
    agent,
    installed: Boolean(resolve(agent).command),
    version: versions[agent] === 'not found' ? null : versions[agent],
  }));
}

/** Install for every present agent that lacks the skills. One agent failing never stops the others. */
export async function installSkills({ homeDir, resolve = resolveProviderCommand, run = defaultRun } = {}) {
  const results = [];
  for (const { agent, installed, version } of skillStatus({ homeDir, resolve })) {
    if (!installed) continue;
    if (version) { results.push({ agent, status: 'already', detail: version }); continue; }
    const { command, prefixArgs } = resolve(agent);
    let failure = null;
    for (const args of SKILL_INSTALL_STEPS[agent]) {
      // Only the last step decides: adding a marketplace that is already there may report an error.
      try { await run(command, [...prefixArgs, ...args]); failure = null; }
      catch (error) { failure = String(error?.stderr || error?.message || error).trim().slice(-400); }
    }
    results.push(failure ? { agent, status: 'failed', detail: failure } : { agent, status: 'installed', detail: '' });
  }
  return results;
}
