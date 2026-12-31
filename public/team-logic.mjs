// @ts-check
// What each agent needs before it can work, and how to say who does what.

/**
 * @typedef {{ id: string, label: string, state: 'ready' | 'signin' | 'install' | 'get', docsUrl: string | null, catalogId: string | null }} TeamAgent
 * @typedef {{ model: string, label: string, effort: string } | null} JobModel
 * @typedef {'lead' | 'builder' | 'reviewer' | 'explorer'} Job
 * @typedef {{ lead: string, builder: string, reviewer: string, explorer: string, models: Record<Job, JobModel>, advisers: string[], roles: Record<string, string | null>, backup: Record<string, string | null> }} Team
 */

// Agents that plan and write code well enough to run a project. Anything else runs the team only when it is alone.
const LEADERS = ['claude', 'codex', 'agy', 'grok', 'gemini'];
/** Chats: they give second opinions and cannot change files. */
export const CHAT_ADVISERS = Object.freeze(['muse-cli', 'dot']);

export const AGENT_ORDER = Object.freeze(['claude', 'codex', 'agy', 'grok', 'muse', 'muse-cli', 'dot']);

export const AGENT_ABOUT = Object.freeze({
  claude: 'Planning, checking and writing',
  codex: 'Building features and running tests',
  agy: 'Research, large cleanups and reviews',
  grok: 'Quick answers and research',
  muse: 'Meta’s coding agent',
  'muse-cli': 'Unofficial. Copies your muse.ai login from the browser you sign in with',
  dot: 'Your ChatGPT assistant. Runs through Codex',
});

const FALLBACK_LINKS = Object.freeze({ grok: 'https://docs.x.ai/build/overview', muse: 'https://dev.meta.ai', 'muse-cli': 'https://muse.ai/' });

/** The catalog's own names for some agents. @type {Record<string, string>} */
const CATALOG_IDS = { 'claude-code': 'claude', antigravity: 'agy', 'gemini-cli': 'gemini' };

/**
 * One agent as setup shows it. `installedNow` holds agents installed on this screen, which still need a
 * sign-in when their tool cannot say; `confirmed` holds agents the person already dealt with.
 * @param {any} entry @param {{ installedNow?: Set<string>, confirmed?: Set<string> }} [seen] @returns {TeamAgent | null}
 */
export function describeAgent(entry, { installedNow = new Set(), confirmed = new Set() } = {}) {
  const id = CATALOG_IDS[entry?.id] ?? String(entry?.id ?? '');
  const state = String(entry?.state ?? '');
  if (!id || state === 'disabled') return null;
  if (id === 'gemini' && entry?.headless?.verified === false) return null;
  const installed = entry.installed === true || ['ready', 'installed', 'installed_unverified', 'needs_signin'].includes(state);
  const links = /** @type {Record<string, string>} */ (FALLBACK_LINKS);
  const base = { id, label: String(entry.label ?? id), docsUrl: entry.docsUrl || links[id] || null, catalogId: entry.catalogId ?? (entry.shipped ? entry.id : null) };
  if (!installed) return { ...base, state: entry.autoInstall ? 'install' : 'get' };
  if (state === 'ready' || confirmed.has(id)) return { ...base, state: 'ready' };
  if (state === 'needs_signin' || installedNow.has(id)) return { ...base, state: 'signin' };
  return { ...base, state: 'ready' };
}

/** Agents that share the work: the coding agents, or whichever one exists when none of them does. @param {string[]} ready */
export function teamCandidates(ready) {
  const leaders = LEADERS.filter((id) => ready.includes(id));
  if (leaders.length) return leaders;
  return ready.filter((id) => !CHAT_ADVISERS.includes(id)).slice(0, 1);
}

/**
 * Turn the recommendation into a team, keeping the jobs the person chose while that agent is still ready.
 * @param {string[]} ready
 * @param {{ team: Record<string, string | null>, backup?: Record<string, string | null>, models?: Record<string, Record<string, JobModel>> } | null} recommended for `teamCandidates(ready)`
 * @param {{ lead?: string, builder?: string, reviewer?: string, explorer?: string }} [picks]
 * @returns {Team | null}
 */
export function buildTeam(ready, recommended, picks = {}) {
  const candidates = teamCandidates(ready);
  if (!candidates.length || !recommended?.team) return null;
  const usable = (/** @type {string | undefined} */ id) => (id && ready.includes(id) && !CHAT_ADVISERS.includes(id) ? id : null);
  const job = (/** @type {string | undefined} */ pick, /** @type {string} */ role) => usable(pick) ?? recommended.team[role] ?? candidates[0];
  const lead = job(picks.lead, 'orchestrator');
  const builder = job(picks.builder, 'builder');
  let reviewer = job(picks.reviewer, 'reviewer');
  // A choice for one job must not leave the builder checking its own work.
  if (!usable(picks.reviewer) && reviewer === builder) reviewer = candidates.find((id) => id !== builder) ?? builder;
  // Research goes to a subscription with no other job, so it does not use up the others.
  const explorer = usable(picks.explorer) ?? candidates.find((id) => ![lead, builder, reviewer].includes(id)) ?? recommended.team.explorer ?? builder;
  const people = { lead, builder, reviewer, explorer };
  const models = /** @type {Record<Job, JobModel>} */ (Object.fromEntries(Object.entries(people).map(([key, id]) => [key, recommended.models?.[id]?.[key] ?? null])));
  return {
    ...people, models,
    advisers: ready.filter((id) => !Object.values(people).includes(id) && (CHAT_ADVISERS.includes(id) || id === 'muse')),
    roles: { ...recommended.team, orchestrator: lead, planner: lead, builder, reviewer, explorer },
    backup: recommended.backup ?? {},
  };
}

/** @type {Job[]} */
const JOBS = ['lead', 'builder', 'reviewer', 'explorer'];
const VERBS = { lead: 'lead', builder: 'build', reviewer: 'review', explorer: 'research' };

/** The agents holding the four jobs, each once. @param {Team} team */
export const teamAgents = (team) => [...new Set(JOBS.map((job) => team[job]))];

/** @param {string[]} words */
const list = (words) => (words.length < 2 ? words.join('') : `${words.slice(0, -1).join(', ')} and ${words[words.length - 1]}`);

/**
 * The whole team in words, as parts so the screen can highlight names.
 * @param {Team} team @param {(id: string) => string} name @param {{ canMessage?: boolean }} [opts]
 * @returns {Array<{ text: string, agent?: boolean }>}
 */
export function teamSentence(team, name, { canMessage = true } = {}) {
  /** @type {Array<{ text: string, agent?: boolean }>} */
  const parts = [];
  const agents = teamAgents(team);
  const oneAccount = agents.length === 1;
  /** Jobs grouped by who does them: a model when one account does everything, otherwise an agent and its model. @type {Map<string, { name: string, model: string, verbs: string[] }>} */
  const people = new Map();
  for (const job of JOBS) {
    const model = team.models[job]?.label ?? '';
    const who = oneAccount ? (model || name(team[job])) : name(team[job]);
    const key = `${who}|${oneAccount ? '' : model}`;
    const person = people.get(key) ?? { name: who, model: oneAccount ? '' : model, verbs: [] };
    person.verbs.push(VERBS[job]);
    people.set(key, person);
  }
  if (oneAccount && (people.size === 1 || !canMessage)) {
    parts.push({ text: name(team.lead), agent: true }, { text: ' will plan, build and check your work.' });
  } else {
    [...people.values()].forEach((person, i, all) => {
      if (i) parts.push({ text: i === all.length - 1 ? ' and ' : ', ' });
      parts.push({ text: person.name, agent: true }, { text: `${person.model ? ` (${person.model})` : ''} will ${list(person.verbs)}` });
    });
    parts.push({ text: oneAccount ? ', all on your ' : '.' });
    if (oneAccount) parts.push({ text: name(team.lead), agent: true }, { text: ' account.' });
  }
  if (team.advisers.length) {
    parts.push({ text: ' ' });
    team.advisers.forEach((id, i) => {
      if (i) parts.push({ text: i === team.advisers.length - 1 ? ' and ' : ', ' });
      parts.push({ text: name(id), agent: true });
    });
    parts.push({ text: ' can give second opinions.' });
  }
  return parts;
}

/** The four jobs with a plain reason each. @param {Team} team @param {(id: string) => string} name */
export function teamJobs(team, name) {
  const reasons = {
    lead: 'Plans the work, hands it out and checks the result.',
    builder: 'Writes the code and runs the tests.',
    reviewer: team.reviewer !== team.builder ? `Looks for mistakes, so ${name(team.builder)} never checks its own work.`
      : 'Looks for mistakes in a fresh session. A second subscription would catch more.',
    explorer: 'Reads code and looks things up, so the others do not spend usage on it.',
  };
  const labels = { lead: 'Leads', builder: 'Builds', reviewer: 'Reviews', explorer: 'Researches' };
  return JOBS.map((key) => ({ key, label: labels[key], agent: team[key], model: team.models[key]?.label ?? '', reason: reasons[key] }));
}

/**
 * The panes a team needs: one per job, each on its own model. Without herdr-core the panes cannot hand
 * work to each other, so each agent gets a single pane on the model of its most important job.
 * @param {Team} team @param {{ canMessage: boolean }} opts
 * @returns {Array<{ id: string, approvalMode: 'ask', job?: { role?: string, model?: string, effort?: string } }>}
 */
export function teamPanes(team, { canMessage }) {
  const jobs = canMessage ? JOBS : JOBS.filter((job, i) => JOBS.findIndex((other) => team[other] === team[job]) === i);
  return jobs.map((job) => {
    const model = team.models[job];
    const settings = { ...(canMessage ? { role: job } : {}), ...(model ? { model: model.model, effort: model.effort } : {}) };
    return { id: team[job], approvalMode: 'ask', ...(Object.keys(settings).length ? { job: settings } : {}) };
  });
}

/** Preferred agents per kind of task, most suitable first. @param {Team} team @returns {Record<string, string[]>} */
export function teamRoutes(team) {
  // The routing table calls Antigravity by its older provider name.
  const order = (/** @type {string[]} */ ...ids) => [...new Set([...ids, ...teamAgents(team)])].map((id) => (id === 'agy' ? 'gemini' : id));
  return {
    architecture: order(team.lead), analysis: order(team.explorer, team.lead), research: order(team.explorer, team.lead),
    implementation: order(team.builder), testing: order(team.builder), review: order(team.reviewer),
  };
}
