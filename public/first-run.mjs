// @ts-check
// After setup is skipped, offer a way back into the wizard.

import { normalizeHelperOption } from './guided-setup-logic.mjs';

const AGENTS = ['claude', 'codex', 'agy', 'grok', 'muse', 'muse-cli'];
const agentId = (/** @type {string} */ id) => ({ 'claude-code': 'claude', antigravity: 'agy' })[id] ?? id;

/**
 * @param {string} tag @param {string} [text] @param {string} [className]
 */
function el(tag, text = '', className = '') {
  const node = document.createElement(tag);
  if (text) node.textContent = text;
  if (className) node.className = className;
  return node;
}

/**
 * @param {string} text @param {() => unknown} action @param {string} [className] @param {string} [id]
 */
function button(text, action, className = '', id = '') {
  const node = /** @type {HTMLButtonElement} */ (el('button', text, className));
  node.type = 'button';
  if (id) node.id = id;
  node.addEventListener('click', () => { void action(); });
  return node;
}

const NEXT_STEP_DISMISSED = 'jackalope-next-step-dismissed';

/**
 * After setup is skipped no agent is open: say so and offer the two ways on.
 * @param {any} deps loadHelpers, openAgents, hasAgent, reopen
 */
export async function showSkippedNextStep(deps) {
  if (document.getElementById('skipped-next-step') || localStorage.getItem(NEXT_STEP_DISMISSED) || deps.hasAgent()) return;
  const bar = el('div', '', 'workflow-upgrade-banner');
  bar.id = 'skipped-next-step';
  const actions = el('div', '', 'workflow-upgrade-actions');
  let timer = 0;
  const close = () => { clearInterval(timer); bar.remove(); };
  bar.append(el('span', 'No agent is open yet.'), actions);
  actions.append(
    button('Finish setup', () => { close(); deps.reopen(); }, 'btn btn-compact', 'skipped-finish-setup'),
    button('Dismiss', () => { localStorage.setItem(NEXT_STEP_DISMISSED, '1'); close(); }, 'btn btn-compact', 'skipped-dismiss'),
  );
  document.getElementById('view-workbench')?.before(bar);
  timer = window.setInterval(() => { if (deps.hasAgent()) close(); }, 3000);
  const byId = new Map();
  for (const entry of await deps.loadHelpers().catch(() => [])) byId.set(agentId(entry.id), { ...byId.get(agentId(entry.id)), ...entry, id: agentId(entry.id) });
  const ready = AGENTS.flatMap((id) => (byId.has(id) ? normalizeHelperOption(byId.get(id)) : [])).find((helper) => helper.ready);
  if (ready) actions.prepend(button(`Open ${ready.label}`, async () => {
    close();
    await deps.openAgents([{ id: ready.id, approvalMode: 'ask' }]);
  }, 'btn btn-compact primary', 'skipped-open-agent'));
}
