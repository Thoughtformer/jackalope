// @ts-check
// The first-run screens: one question each, then the workbench already set up.

import { CHAT_CHOICES, normalizeHelperOption, suggestRoleLists, suggestRoutingFromRoles } from './guided-setup-logic.mjs';

const AGENTS = ['claude', 'codex', 'agy', 'grok', 'muse', 'muse-cli'];
const agentId = (/** @type {string} */ id) => ({ 'claude-code': 'claude', antigravity: 'agy' })[id] ?? id;

export const LAYOUT_CHOICES = Object.freeze([
  { id: 'crew', label: 'Team', note: 'plan, build, review' },
  { id: 'face-off', label: 'Side by side', note: 'compare two' },
  { id: 'solo', label: 'Solo', note: 'one agent, files' },
  { id: 'quad', label: 'Quad', note: 'Best for watching four agents at once' },
  { id: 'empty', label: 'My own', note: 'start empty' },
]);

/** @param {number} agents */
export const recommendedLayout = (agents) => (agents > 1 ? 'crew' : 'solo');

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

/** @param {string} id @param {string} text */
function tick(id, text) {
  const label = el('label', '', 'first-run-tick');
  const box = /** @type {HTMLInputElement} */ (el('input'));
  box.type = 'checkbox';
  box.id = id;
  box.checked = true;
  label.append(box, el('span', text));
  return { label, box };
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
  for (const entry of await deps.loadHelpers()) byId.set(agentId(entry.id), { ...byId.get(agentId(entry.id)), ...entry, id: agentId(entry.id) });
  const ready = AGENTS.flatMap((id) => (byId.has(id) ? normalizeHelperOption(byId.get(id)) : [])).find((helper) => helper.ready);
  if (ready) actions.prepend(button(`Open ${ready.label}`, async () => {
    close();
    await deps.openAgents([{ id: ready.id, approvalMode: 'ask' }]);
  }, 'btn btn-compact primary', 'skipped-open-agent'));
}

/** @param {any} deps */
export function createFirstRun(deps) {
  const dialog = /** @type {HTMLDialogElement} */ (document.getElementById('first-run-dialog'));
  const history = tick('first-run-history', 'Keep a history of changes, so agent work can be undone');
  const workflow = tick('first-run-workflow', 'Add the Engineering loop workflow (writes a few files to the folder)');
  let step = 0;
  let connection = null;
  let firefoxRequired = false;
  /** @type {ReturnType<typeof normalizeHelperOption>[] | null} */
  let helpers = null;
  const agents = new Set();
  const chats = new Set();
  let layout = '';
  let note = '';
  let busy = false;

  /** @param {string} status */
  function close(status) {
    connection?.abort();
    connection = null;
    if (dialog.open) dialog.close();
    deps.onComplete?.(status);
  }

  /** Runs one action at a time and shows a failure on the screen it happened on. @param {() => Promise<unknown>} action */
  async function run(action) {
    if (busy) return;
    busy = true;
    note = '';
    try { await action(); } catch (error) { note = error instanceof Error ? error.message : String(error); }
    busy = false;
    if (dialog.open) render();
  }

  async function loadHelpers() {
    // The install catalog and the agent registry name some agents differently; the catalog wins.
    const byId = new Map();
    for (const entry of await deps.loadHelpers()) {
      const id = agentId(entry.id);
      byId.set(id, { ...byId.get(id), ...entry, id });
    }
    helpers = AGENTS.flatMap((id) => (byId.has(id) ? normalizeHelperOption(byId.get(id)) : []))
      .filter((helper) => !helper.unsupported);
    for (const helper of helpers) if (helper.ready) agents.add(helper.id);
  }

  /** @param {Promise<boolean>} chosen */
  async function projectChosen(chosen) {
    if (!await chosen) return;
    if (history.box.checked) await deps.startHistory().catch(() => {});
    step = 1;
  }

  async function finish() {
    const picked = [...agents];
    await deps.useLayout(layout || recommendedLayout(picked.length));
    for (const id of chats) {
      const label = CHAT_CHOICES.find((choice) => choice.id === id)?.label ?? id;
      await deps.addChatProfile({ provider: id, label, tier: 'free', role: 'reviewer' });
    }
    if (picked.length) await deps.saveRouting(suggestRoutingFromRoles(suggestRoleLists(picked), picked));
    if (workflow.box.checked) await deps.addWorkflow(picked);
    close('completed');
    if (picked.length) await deps.openAgents(picked.map((id) => ({ id, approvalMode: 'ask' })));
  }

  /** @param {HTMLElement} body */
  function projectStep(body) {
    body.append(el('h2', 'What are you working on?'));
    const row = el('div', '', 'first-run-row');
    // Only the desktop app has a folder picker; a browser starts with the folder it was opened on.
    row.append(deps.canPickFolder
      ? button('Open a folder', () => run(() => projectChosen(deps.openFolder())), 'primary', 'first-run-open')
      : button('Use this folder', () => run(() => projectChosen(Promise.resolve(true))), 'primary', 'first-run-open'),
    button('New project', () => run(() => projectChosen(deps.newProject())), '', 'first-run-new'));
    body.append(row, history.label);
  }

  /** @param {HTMLElement} body */
  function agentStep(body) {
    body.append(el('h2', 'Which agents?'));
    if (!helpers) { body.append(el('p', 'Looking for agents on this computer…', 'muted')); return; }
    const list = el('div', '', 'first-run-list');
    for (const helper of helpers) {
      const row = el('div', '', 'first-run-item');
      const picked = agents.has(helper.id);
      const choose = button(helper.label, () => { if (picked) agents.delete(helper.id); else agents.add(helper.id); render(); });
      choose.dataset.agent = helper.id;
      choose.setAttribute('aria-pressed', String(picked));
      choose.disabled = !helper.found;
      row.append(choose);
      const museConnect = helper.id === 'muse' || helper.id === 'muse-cli';
      if (museConnect && (helper.found || helper.autoInstall) || !helper.found && helper.autoInstall) {
        const action = museConnect && typeof deps.connectHelper === 'function' ? deps.connectHelper : deps.installHelper;
        row.append(button(museConnect ? 'Connect' : 'Install', () => run(async () => {
          if (connection) return;
          const controller = new AbortController();
          connection = controller;
          firefoxRequired = false;
          note = museConnect
            ? (helper.id === 'muse-cli'
              ? `Connecting muse.ai (unofficial). Sign in at muse.ai in Firefox; Jackalope copies that login and never types your password.`
              : `Connecting ${helper.label}… Sign in on Meta’s page. Jackalope never types your password.`)
            : `Installing ${helper.label}…`;
          render();
          const result = await action(helper, { signal: controller.signal, onNeedsUser: (message) => {
            if (controller.signal.aborted) return;
            firefoxRequired = message.startsWith('Firefox required:');
            note = message;
            render();
          } });
          if (connection === controller) connection = null;
          if (controller.signal.aborted) return;
          firefoxRequired = false;
          if (result?.ok === false) throw new Error(result.message);
          agents.add(helper.id);
          await loadHelpers();
          note = '';
          if (museConnect && typeof deps.openAgents === 'function') {
            await deps.openAgents([{ id: helper.id, approvalMode: 'ask' }]);
          }
        }), 'link'));
      } else if (helper.ready) row.append(el('span', 'ready', 'muted'));
      else if (helper.found) row.append(el('span', 'signs in when it opens', 'muted'));
      else row.append(el('span', 'not installed', 'muted'));
      list.append(row);
    }
    body.append(list, button(agents.size ? 'Continue' : 'Continue without an agent', () => { step = 2; render(); }, 'primary', 'first-run-next'));
  }

  /** @param {HTMLElement} body */
  function chatStep(body) {
    body.append(el('h2', 'Any web chats alongside?'));
    const row = el('div', '', 'first-run-row');
    for (const choice of CHAT_CHOICES.filter((entry) => entry.id !== 'other')) {
      const toggle = button(choice.label, () => { if (chats.has(choice.id)) chats.delete(choice.id); else chats.add(choice.id); render(); });
      toggle.dataset.chat = choice.id;
      toggle.setAttribute('aria-pressed', String(chats.has(choice.id)));
      row.append(toggle);
    }
    body.append(row, el('p', 'You sign in inside each chat. Free accounts work.', 'muted'),
      button(chats.size ? 'Continue' : 'Skip', () => { step = 3; render(); }, 'primary', 'first-run-next'));
  }

  /** @param {HTMLElement} body */
  function layoutStep(body) {
    const suggested = recommendedLayout(agents.size);
    const chosen = layout || suggested;
    const name = LAYOUT_CHOICES.find((entry) => entry.id === suggested)?.label;
    body.append(el('h2', 'How should it be laid out?'),
      el('p', `Recommended for ${agents.size > 1 ? `your ${agents.size} agents` : 'one agent'}: ${name}`, 'muted'));
    const row = el('div', '', 'first-run-row');
    for (const entry of LAYOUT_CHOICES) {
      const card = button('', () => { layout = entry.id; render(); }, 'first-run-card');
      card.dataset.layout = entry.id;
      card.setAttribute('aria-pressed', String(entry.id === chosen));
      const picture = el('span', '', `first-run-picture first-run-picture-${entry.id}`);
      for (let i = 0; i < ({ crew: 3, 'face-off': 2, solo: 2, quad: 4, empty: 1 })[entry.id]; i += 1) picture.append(el('i'));
      card.append(picture, el('strong', entry.label), el('span', entry.note, 'muted'));
      row.append(card);
    }
    body.append(row, workflow.label, button('Start', () => run(finish), 'primary', 'first-run-start'));
  }

  function render() {
    const progress = el('div', '', 'first-run-progress');
    progress.setAttribute('aria-label', `Step ${step + 1} of 4`);
    for (let i = 0; i < 4; i += 1) progress.append(el('i', '', i <= step ? 'on' : ''));
    const body = el('div', '', 'first-run-body');
    [projectStep, agentStep, chatStep, layoutStep][step](body);
    if (note) {
      const line = el('p', note, 'first-run-note');
      line.setAttribute('role', 'status');
      body.append(line);
    }
    if (firefoxRequired) body.append(button('Get Firefox', () => deps.openFirefoxInstall(), 'link'));
    if (connection) body.append(button('Cancel connection', () => { connection?.abort(); connection = null; firefoxRequired = false; note = 'Connection canceled.'; render(); }, 'link'));
    const foot = el('div', '', 'first-run-foot');
    if (step > 0) foot.append(button('Back', () => { step -= 1; render(); }, 'link'));
    foot.append(button('Skip setup', () => close('skipped'), 'link', 'first-run-skip'));
    dialog.replaceChildren(progress, body, foot);
  }

  dialog.addEventListener('cancel', () => { connection?.abort(); connection = null; deps.onComplete?.('skipped'); });

  return {
    open() {
      step = 0;
      note = '';
      render();
      if (!dialog.open) dialog.showModal();
      dialog.focus();
      loadHelpers().catch(() => { helpers = []; }).then(() => { if (dialog.open) render(); });
    },
  };
}
