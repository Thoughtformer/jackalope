// Small facts about agents and skill packs shared by several screens.
// @ts-check

export const NO_AGENT_DETECTED_NOTE = 'Install at least one agent to use this. You can do that in Settings > Agents.';

/** Optional workflow packs offered during setup and to existing users. */
export const SKILL_PACK_OPTIONS = [
  { id: 'jackalope', label: 'Jackalope skills', summary: 'Find the next step, shape, plan, investigate, design, review and clean up.', source: 'github.com/Thoughtformer/jackalope-skills' },
  { id: 'mattpocock', label: 'Matt Pocock skills', summary: 'Plan, write specs and tickets, build test-first and review.', source: 'github.com/mattpocock/skills' },
  { id: 'pstack', label: 'pstack (poteto)', summary: 'Rigorous investigate, design, verify and review playbooks.', source: 'github.com/cursor/plugins' },
];

/** @param {string} id */
function defaultHelperDescription(id) {
  if (id === 'claude' || id === 'claude-code') return 'Great for planning, checking work, and writing.';
  if (id === 'codex') return 'Great for building features, fixing bugs, and writing tests.';
  if (id === 'agy') return 'Great for exploring code, research, big cleanups, docs, and reviews.';
  if (id === 'gemini') return 'Google terminal helper (enterprise accounts only).';
  if (id === 'aider') return 'Open-source coding helper in your terminal.';
  if (id === 'grok') return 'xAI helper for trends and quick answers.';
  if (id === 'muse') return 'Meta coding helper in your terminal.';
  if (id === 'muse-cli') return 'Unofficial muse.ai chat helper in your terminal.';
  return 'AI helper that runs inside a terminal.';
}

/**
 * Normalize an agent catalog/registry entry for S1 display without jargon.
 * Unsupported entries cannot be ticked as ready.
 * @param {any} entry
 * @returns {{
 *   id: string,
 *   label: string,
 *   description: string,
 *   found: boolean,
 *   ready: boolean,
 *   unsupported: boolean,
 *   warning: string,
 *   catalogId: string | null,
 *   autoInstall: boolean,
 *   installCommand: string | null,
 *   docsUrl: string | null,
 *   planNote: string,
 * }}
 */
export function normalizeHelperOption(entry) {
  const id = String(entry?.id ?? '').trim().toLowerCase();
  const label = String(entry?.label ?? id);
  const state = String(entry?.state ?? entry?.status ?? '').toLowerCase();
  const unsupported = Boolean(
    entry?.unsupported
    || state === 'unsupported'
    || ((id === 'gemini' || id === 'gemini-cli') && entry?.headless?.verified === false && /no longer sign in/i.test(String(entry?.headless?._note ?? entry?.note ?? '')))
    || /no longer sign in/i.test(String(entry?.warning ?? entry?.note ?? '')),
  );
  const ready = !unsupported && (state === 'ready' || Boolean(entry?.available));
  const found = !unsupported && (ready || state === 'installed' || state === 'installed_unverified' || state === 'needs-signin' || Boolean(entry?.found) || entry?.installed === true);
  const warning = unsupported
    ? (String(entry?.warning || 'This helper is not supported with personal accounts right now.'))
    : '';
  const description = String(entry?.description || defaultHelperDescription(id));
  const catalogId = entry?.catalogId ?? (entry?.shipped ? id : null);
  const autoInstall = entry?.autoInstall !== undefined
    ? Boolean(entry.autoInstall)
    : Boolean(catalogId);
  const installCommand = typeof entry?.installCommand === 'string' && entry.installCommand.trim()
    ? entry.installCommand.trim()
    : null;
  const docsUrl = typeof entry?.docsUrl === 'string' && entry.docsUrl.trim()
    ? entry.docsUrl.trim()
    : null;
  const planNote = typeof entry?.planNote === 'string' ? entry.planNote.trim() : '';
  return {
    id,
    label,
    description,
    found,
    ready,
    unsupported,
    warning,
    catalogId,
    autoInstall,
    installCommand,
    docsUrl,
    planNote,
  };
}

/**
 * Pure check: returns true when at least one agent is installed or available.
 * @param {Array<{ installed?: boolean, available?: boolean, found?: boolean, ready?: boolean, unsupported?: boolean, state?: string, uiState?: string }> | null | undefined} agents
 * @returns {boolean}
 */
export function hasDetectedAgent(agents) {
  if (!Array.isArray(agents) || !agents.length) return false;
  return agents.some((a) => {
    if (!a || typeof a !== 'object' || a.unsupported === true) return false;
    if (a.installed === true || a.available === true || a.found === true || a.ready === true) return true;
    const st = String(a.uiState ?? a.state ?? '').toLowerCase();
    return ['ready', 'signed_in', 'installed', 'needs_signin', 'needs-signin', 'installed_unverified'].includes(st);
  });
}
