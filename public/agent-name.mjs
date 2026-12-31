// @ts-check
// Personal agents have names of their own, and the lists show those instead of the program's.

/**
 * The dot's name on a Codex screen. Null on a Codex screen that is not a dot, undefined when the
 * screen has no Codex footer to tell by (a popup, say), so the last answer should be kept.
 * @param {string[]} rows
 */
export function dotName(rows) {
  const footer = rows.map((row) => row.includes('← for agents')).lastIndexOf(true);
  if (footer < 0) return undefined;
  // A narrow pane drops the word "Dot" from the footer, so the dot's own hints and message rows count too.
  const isDot = /·\s*Dot\s*(·|$)|react to latest/.test(rows[footer]) || rows.some((row) => /^\s*\d\d:\d\d (dot|you)\s+│/.test(row));
  if (!isDot) return null;
  const above = rows.slice(0, footer).filter((row) => row.trim()).pop();
  const name = above?.trim().split('·')[0].trim();
  return name && name.length <= 40 && !name.startsWith('›') ? name : undefined;
}

/**
 * What the recent list and pane reuse know an agent as: a dot is not an ordinary Codex.
 * @param {string | undefined} agent
 * @param {{ dot?: string } | undefined} pane
 */
export const recentKey = (agent, pane) => (agent === 'codex' && pane?.dot ? 'codex-dot' : agent);

/** @param {{dot?: string, startedAgent?: string, job?: object, conversation?: {agentId: string, id: string, approvalMode?: string}}} pane */
export function resumeOptions(pane) {
  const conv = pane.conversation;
  const agent = conv?.agentId || pane.startedAgent;
  if (recentKey(agent, pane) === 'codex-dot') return { agent: 'codex', dot: true, approvalMode: 'ask' };
  if (!conv?.id || !agent) return null;
  return { agent, conversationId: conv.id, approvalMode: conv.approvalMode ?? 'ask', resumeConversation: true, ...(pane.job ? { job: pane.job } : {}) };
}

/** @type {Record<string, string>} */
const JOB_NAMES = { lead: 'Lead', builder: 'Builder', reviewer: 'Reviewer', explorer: 'Research' };

/**
 * @param {{ agent?: string, dotName?: string | null, museName?: string | null } | undefined} state
 * @param {Record<string, string>} labels
 * @param {string | undefined} agent
 * @param {{ dot?: string | null, muse?: string | null, job?: { role?: string } } | undefined} [pane]
 */
export function shownAgentName(state, labels, agent = state?.agent, pane = undefined) {
  if (agent === 'codex' && (state?.dotName || pane?.dot)) return state?.dotName || pane?.dot;
  const label = agent ? labels[agent] : undefined;
  const name = (agent === 'muse-cli' && (state?.museName || pane?.muse)) || label;
  // One subscription can fill several panes, so the job tells them apart.
  const job = JOB_NAMES[pane?.job?.role ?? ''];
  return name && job ? `${name} · ${job}` : name;
}
