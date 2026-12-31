// @ts-check
// After setup, notice agents that sign in or drop out and offer a team that fits. Asks once, never changes it alone.

import { button, el, sentenceNode } from './guided-setup.mjs';
import { CHAT_ADVISERS, buildTeam, describeAgent, teamCandidates } from './team-logic.mjs';

const KNOWN = 'jackalope-team-agents';
const PICKS = 'jackalope-team-picks';
// Each check starts every agent's own status command, so they are kept well apart.
const FOCUS_GAP_MS = 2 * 60 * 1000;
const POLL_MS = 10 * 60 * 1000;

/** @param {string} key */
function read(key) {
  try { return JSON.parse(localStorage.getItem(key) ?? 'null'); } catch { return null; }
}
/** @param {string} key @param {unknown} value */
function write(key, value) {
  try { localStorage.setItem(key, JSON.stringify(value)); } catch {}
}

/** Jobs the person chose in setup, per project. @param {string} rangeId */
export const savedPicks = (rangeId) => read(PICKS)?.[rangeId] ?? {};
/** @param {string} rangeId @param {Record<string, string>} picks */
export const savePicks = (rangeId, picks) => write(PICKS, { ...(read(PICKS) ?? {}), [rangeId]: picks });

/** @param {any} folder @param {any} current */
export function teamProject(folder, current) {
  if (!current.hasTeam || folder.suggested) return { ...folder, team: null };
  const team = Object.fromEntries(Object.entries(current.roles).map(([role, value]) => [role, /** @type {any} */ (value).agent]));
  return { ...folder, team, roles: current.roles };
}

/**
 * @param {{
 *   loadHelpers: () => Promise<any[]>,
 *   recommend: (agents: string[]) => Promise<any>,
 *   loadTeam: (rangeId: string) => Promise<any>,
 *   rangeId: () => string | null,
 *   setupOpen: () => boolean,
 *   startTeam: (plan: any, onStep: (text: string) => void) => Promise<void>,
 *   loadTools: () => Promise<{ git: boolean, hc: boolean }>,
 *   tell: (message: string, isError?: boolean) => void,
 * }} deps
 */
export function createTeamWatch(deps) {
  let checking = false;
  let lastCheck = 0;
  let shownFor = '';
  let projectId = deps.rangeId();

  const hide = () => { document.getElementById('team-suggestion')?.remove(); shownFor = ''; };
  const readyAgents = async () => (await deps.loadHelpers()).map((entry) => describeAgent(entry)).filter((a) => a?.state === 'ready');

  /** @param {any[]} agents @param {string[]} ids @param {string[]} added @param {string[]} lost */
  async function suggest(agents, ids, added, lost) {
    const rangeId = deps.rangeId();
    if (!rangeId) return;
    const current = await deps.loadTeam(rangeId);
    if (rangeId !== deps.rangeId()) return;
    // A project with its team switched off has said it does not want one.
    if (current.enabled === false) return;
    const name = (/** @type {string} */ id) => agents.find((a) => a.id === id)?.label ?? ({ claude: 'Claude Code', codex: 'Codex', agy: 'Antigravity', grok: 'Grok Build', muse: 'Muse Code', 'muse-cli': 'muse.ai' })[id] ?? id;
    const candidates = teamCandidates(ids);
    const picks = savedPicks(rangeId);
    const team = buildTeam(ids, candidates.length ? await deps.recommend(candidates) : null, picks);
    if (rangeId !== deps.rangeId()) return;
    const inTeam = Object.values(current.hasTeam ? current.roles : {}).map((/** @type {any} */ role) => role?.agent);
    const settle = () => { write(KNOWN, ids); hide(); };
    const gone = lost.filter((id) => inTeam.includes(id));
    if (!added.length && !gone.length) { settle(); return; }

    const same = team && current.hasTeam && ['orchestrator', 'builder', 'reviewer', 'explorer'].every((role) => current.roles[role]?.agent === team.roles[role]);
    const title = [added.length ? `${added.map(name).join(' and ')} ${added.length > 1 ? 'are' : 'is'} connected` : '', gone.length ? `${gone.map(name).join(' and ')} is no longer available` : ''].filter(Boolean).join('. ');
    hide();
    shownFor = ids.join();
    const bar = el('div', '', 'workflow-upgrade-banner team-suggestion');
    bar.id = 'team-suggestion';
    bar.setAttribute('role', 'status');
    const text = el('div', '', 'workflow-upgrade-text');
    const actions = el('div', '', 'workflow-upgrade-actions');
    text.append(el('strong', title));
    bar.append(text, actions);
    if (!team || same) {
      const chat = !team && added.every((id) => CHAT_ADVISERS.includes(id));
      text.append(el('p', chat ? 'It gives second opinions. Connect a coding agent and Jackalope will suggest a team.'
        : team ? 'Your team stays the same.' : 'Connect another agent to keep working.'));
      actions.append(button('OK', settle, 'btn btn-compact'));
    } else {
      const sentence = sentenceNode(team, name);
      sentence.prepend('Suggested team: ');
      text.append(sentence);
      const update = button(current.hasTeam ? 'Update my team' : 'Use this team', async () => {
        for (const node of actions.querySelectorAll('button')) node.disabled = true;
        try {
          const tools = await deps.loadTools();
          if (rangeId !== deps.rangeId() || !bar.isConnected) return;
          await deps.startTeam({ team, picks, project: teamProject({ rangeId, root: current.root }, current), dot: false, tools, ready: ids }, () => {});
          if (rangeId !== deps.rangeId()) return;
          settle();
          deps.tell('Your team is up to date.');
        } catch (error) {
          for (const node of actions.querySelectorAll('button')) node.disabled = false;
          deps.tell(error instanceof Error ? error.message : String(error), true);
        }
      }, 'btn btn-compact primary');
      actions.append(update, button(current.hasTeam ? 'Keep my team as it is' : 'Not now', settle, 'btn btn-compact'));
    }
    document.getElementById('skipped-next-step')?.remove();
    document.getElementById('view-workbench')?.before(bar);
  }

  /** @param {{ force?: boolean }} [opts] */
  async function check({ force = false } = {}) {
    if (checking || document.hidden || deps.setupOpen() || !deps.rangeId()) return;
    if (!force && Date.now() - lastCheck < FOCUS_GAP_MS) return;
    const rangeId = deps.rangeId();
    checking = true;
    lastCheck = Date.now();
    try {
      let agents = await readyAgents();
      if (rangeId !== deps.rangeId()) return;
      const known = read(KNOWN);
      // The first look only learns what is here; nobody asked for a suggestion yet.
      if (!Array.isArray(known)) { write(KNOWN, agents.map((a) => a?.id)); return; }
      // One slow status command can make an agent look signed out, so look twice before saying so.
      if (known.some((id) => !agents.some((a) => a?.id === id))) agents = await readyAgents();
      if (rangeId !== deps.rangeId()) return;
      const ids = agents.map((a) => /** @type {any} */ (a).id).sort();
      const added = ids.filter((id) => !known.includes(id));
      const lost = known.filter((id) => !ids.includes(id));
      if (!added.length && !lost.length) { hide(); return; }
      if (shownFor !== ids.join() && !deps.setupOpen()) await suggest(agents, ids, added, lost);
    } catch {} finally { checking = false; }
  }

  window.addEventListener('focus', () => { void check(); });
  window.addEventListener('jackalope:agents-changed', () => { void check({ force: true }); });
  setInterval(() => { void check(); }, POLL_MS);

  return {
    check,
    /** @param {string} id */
    rangeChanged(id) {
      if (projectId === id) return;
      projectId = id;
      hide();
      lastCheck = 0;
    },
    /** Setup just dealt with these agents. @param {string[]} [ids] */
    settle(ids) { if (ids) write(KNOWN, ids.filter((id) => id !== 'dot')); hide(); },
  };
}
