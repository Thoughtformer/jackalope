import { statSync } from 'node:fs';
import { join } from 'node:path';

export const AGENT_SKILL_DIRS = {
  codex: ['%USERPROFILE%/.codex/skills', '%USERPROFILE%/.agents/skills', '<range root>/.agents/skills'],
  claude: ['%USERPROFILE%/.claude/skills', '<range root>/.claude/skills'],
  grok: ['%USERPROFILE%/.agents/skills', '<range root>/.agents/skills'],
  gemini: ['%USERPROFILE%/.gemini/skills', '<range root>/.gemini/skills'],
  agy: ['<range root>/.agents/skills', '%USERPROFILE%/.gemini/antigravity-cli/skills', '%USERPROFILE%/.gemini/config/skills'],
};

const SKILL_AGENT_ALIASES = { 'claude-code': 'claude', antigravity: 'agy' };

export function normalizeSkillAgent(agent) {
  if (typeof agent !== 'string') return '';
  const clean = agent.trim().toLowerCase();
  return SKILL_AGENT_ALIASES[clean] || clean;
}

export function detectedSkillAgents(root, running) {
  const directories = (agent) => AGENT_SKILL_DIRS[agent].map((path) =>
    path.replace('%USERPROFILE%', () => process.env.USERPROFILE ?? '').replace('<range root>', () => root));
  const available = Object.keys(AGENT_SKILL_DIRS).filter((agent) => {
    const paths = agent === 'grok' ? [...directories(agent), ...directories('claude'), ...directories('codex')] : directories(agent);
    const names = agent === 'agy' ? ['agy', 'antigravity'] : [agent];
    const extensions = process.platform === 'win32' ? (process.env.PATHEXT || '.EXE;.CMD;.BAT;.COM').split(';') : [''];
    return paths.some((path) => statSync(path, { throwIfNoEntry: false })?.isDirectory()) || (process.env.PATH || '').split(process.platform === 'win32' ? ';' : ':').some((folder) => names.some((name) => extensions.some((ext) => statSync(join(folder, name + ext), { throwIfNoEntry: false })?.isFile())));
  });
  return [...new Set([...running, ...available])];
}
