// @ts-check
// First-run setup: find the agents, suggest a team in one sentence, start working.

import { AGENT_ABOUT, AGENT_ORDER, CHAT_ADVISERS, buildTeam, describeAgent, teamCandidates, teamJobs, teamSentence } from './team-logic.mjs';

const SIGN_IN_WAIT_MS = 10 * 60 * 1000;
/** These sign in inside their own terminal, or cannot report that they are signed in. */
const SIGNS_IN_IN_PANE = new Set(['agy', 'grok', 'muse']);

/** @param {string} tag @param {string} [text] @param {string} [className] @returns {HTMLElement} */
export function el(tag, text = '', className = '') {
  const node = document.createElement(tag);
  if (text) node.textContent = text;
  if (className) node.className = className;
  return node;
}

/** @param {string} text @param {() => unknown} action @param {string} [className] */
export function button(text, action, className = 'btn') {
  const node = /** @type {HTMLButtonElement} */ (el('button', text, className));
  node.type = 'button';
  node.addEventListener('click', () => { void action(); });
  return node;
}

/** The team in one sentence, with the agents' names picked out. @param {any} team @param {(id: string) => string} name @param {{ canMessage?: boolean }} [opts] */
export function sentenceNode(team, name, opts) {
  const node = el('p', '', 'setup-sentence');
  node.append(...teamSentence(team, name, opts).map((part) => (part.agent ? el('b', part.text) : document.createTextNode(part.text))));
  return node;
}

/** @param {{ id: string }} agent */
function agentIcon(agent) {
  if (!['claude', 'codex', 'agy', 'grok', 'muse', 'muse-cli', 'gemini'].includes(agent.id)) return el('span', agent.id[0].toUpperCase(), 'setup-icon');
  const img = /** @type {HTMLImageElement} */ (document.createElement('img'));
  img.className = 'setup-icon';
  img.alt = '';
  img.src = `/assets/agents/${agent.id}.svg`;
  return img;
}

/**
 * @param {{
 *   loadHelpers: () => Promise<any[]>,
 *   recommend: (agents: string[]) => Promise<any>,
 *   loadProject: () => Promise<{ root: string, suggested: any, team: Record<string, string> | null }>,
 *   openFolder: (path?: string) => Promise<boolean>,
 *   newProject: () => Promise<boolean>,
 *   canPickFolder: boolean,
 *   loadTools: () => Promise<{ git: boolean, hc: boolean }>,
 *   installGit: () => Promise<any>,
 *   openHcUpdates: () => void,
 *   installHelper: (agent: any, opts: any) => Promise<any>,
 *   connectHelper: (agent: any, opts: any) => Promise<any>,
 *   signInAgent: (agent: any) => Promise<any>,
 *   startTeam: (plan: any, onStep: (text: string) => void) => Promise<void>,
 *   onComplete: (status: 'completed' | 'skipped') => void,
 * }} deps
 */
export function createGuidedSetup(deps) {
  /** @type {HTMLDialogElement | null} */
  let dialog = null;
  /** @type {'scan' | 'team' | 'working'} */
  let view = 'scan';
  let scanStep = 0;
  /** @type {any[]} */
  let entries = [];
  let checkFailed = false;
  /** @type {any} */
  let project = { root: '', suggested: null, team: null };
  let tools = { git: true, hc: true };
  /** @type {any} */
  let team = null;
  /** @type {any} */
  let recommendation = null;
  let changing = false;
  let changingFolder = false;
  let showMore = false;
  let dotChosen = false;
  let message = '';
  let workingText = '';
  /** @type {{ lead?: string, builder?: string, reviewer?: string, explorer?: string }} */
  let picks = {};
  /** @type {Set<string>} */
  let installedNow = new Set();
  /** @type {Set<string>} */
  let confirmed = new Set();
  /** @type {Map<string, { text: string, abort: AbortController }>} */
  let busy = new Map();
  let opening = 0;

  const isOpen = () => Boolean(dialog?.isConnected && dialog.open);

  /** @returns {any[]} */
  function agents() {
    const known = entries.map((entry) => describeAgent(entry, { installedNow, confirmed })).filter((a) => a !== null);
    const codex = known.find((a) => a.id === 'codex');
    if (codex) known.push({ id: 'dot', label: 'Dot', docsUrl: null, catalogId: null, state: dotChosen && codex.state === 'ready' ? 'ready' : 'signin' });
    const rank = (/** @type {string} */ id) => (AGENT_ORDER.includes(id) ? AGENT_ORDER.indexOf(id) : AGENT_ORDER.length);
    return known.sort((a, b) => rank(a.id) - rank(b.id));
  }
  const ready = () => agents().filter((a) => a.state === 'ready').map((a) => a.id);
  const name = (/** @type {string} */ id) => agents().find((a) => a.id === id)?.label ?? id;

  /** A failed check keeps the last complete list: it does not mean the agents are gone. */
  async function findAgents() {
    try { entries = await deps.loadHelpers(); checkFailed = false; } catch { checkFailed = true; }
  }

  async function refresh({ helpers = true } = {}) {
    if (helpers) await findAgents();
    const candidates = teamCandidates(ready());
    recommendation = candidates.length ? await deps.recommend(candidates).catch(() => null) : null;
    team = buildTeam(ready(), recommendation, picks);
  }

  async function loadProject() {
    project = await deps.loadProject().catch(() => project);
    // A project that already has a team keeps it: setup starts from those choices.
    picks = project.team ? { lead: project.team.orchestrator, builder: project.team.builder, reviewer: project.team.reviewer, explorer: project.team.explorer } : {};
  }

  /** @param {'completed' | 'skipped'} status */
  function close(status) {
    opening += 1;
    for (const job of busy.values()) job.abort.abort();
    busy.clear();
    window.removeEventListener('jackalope:agents-changed', onAgentsChanged);
    const closing = dialog;
    dialog = null;
    closing?.close(status);
    closing?.remove();
    deps.onComplete(status);
  }

  /** An agent was added or signed in somewhere else while this screen is open. */
  function onAgentsChanged() {
    if (view !== 'team' || busy.size) return;
    void refresh().then(() => { if (view === 'team') render(); });
  }

  /**
   * Install or sign in to one agent, then work the team out again.
   * @param {any} agent @param {string} text @param {(opts: any) => Promise<any>} work
   */
  async function run(agent, text, work) {
    if (busy.has(agent.id)) return;
    const abort = new AbortController();
    busy.set(agent.id, { text, abort });
    message = '';
    render();
    const before = new Set(ready());
    const result = await work({
      signal: abort.signal,
      onNeedsUser: (/** @type {string} */ need) => { if (message !== need && busy.has(agent.id)) { message = need; render(); } },
    }).catch((/** @type {any} */ error) => ({ ok: false, message: error?.message }));
    busy.delete(agent.id);
    if (!isOpen()) return;
    await refresh();
    if (!isOpen()) return;
    if (abort.signal.aborted) message = '';
    else if (result?.ok === false) message = result.message || `Could not connect ${agent.label}. Try again.`;
    else if (result?.note) message = result.note;
    else if (ready().includes(agent.id) && !before.has(agent.id)) message = `${agent.label} is connected.${team ? ' Your team is up to date.' : ''}`;
    else message = installedNow.has(agent.id) ? `${agent.label} is installed. Sign in to use it.` : '';
    render();
  }

  /** @param {any} agent */
  const install = (agent) => run(agent, 'Installing', async (opts) => {
    const result = await deps.installHelper(agent, opts);
    if (result?.ok) installedNow.add(agent.id);
    return result;
  });

  /** @param {any} agent */
  async function signIn(agent) {
    if (agent.id === 'dot') {
      const codex = agents().find((a) => a.id === 'codex');
      dotChosen = true;
      if (codex?.state === 'ready') { message = 'Dot opens in its own pane when you start.'; await refresh({ helpers: false }); render(); return; }
      if (codex?.state === 'install') { await install(codex); message = message || 'Dot runs through Codex. Sign in to Codex to use it.'; render(); return; }
      if (codex?.state === 'signin') { await signIn(codex); return; }
      message = 'Dot runs through Codex. Install Codex first.';
      render();
      return;
    }
    if (agent.id === 'muse-cli') { await run(agent, 'Signing in', (opts) => deps.connectHelper(agent, opts)); return; }
    if (SIGNS_IN_IN_PANE.has(agent.id)) {
      confirmed.add(agent.id);
      await refresh({ helpers: false });
      message = `${agent.label} signs in inside its own pane. It opens when you start.`;
      render();
      return;
    }
    await run(agent, 'Signing in', async ({ signal, onNeedsUser }) => {
      await deps.signInAgent(agent);
      onNeedsUser(`Finish signing in to ${agent.label} in your browser.`);
      const deadline = Date.now() + SIGN_IN_WAIT_MS;
      while (!signal.aborted && isOpen() && Date.now() < deadline) {
        await new Promise((resolve) => { setTimeout(resolve, 2500); });
        await findAgents();
        const now = entries.map((entry) => describeAgent(entry, { installedNow, confirmed })).find((a) => a?.id === agent.id);
        if (now?.state === 'ready') return { ok: true };
      }
      return { ok: false, message: `${agent.label} is not signed in yet. Try again.` };
    });
  }

  /** @param {any} agent */
  function agentRow(agent) {
    const row = el('div', '', 'setup-row');
    row.dataset.agent = agent.id;
    const about = el('div');
    about.append(el('strong', agent.label), el('span', /** @type {Record<string, string>} */ (AGENT_ABOUT)[agent.id] ?? 'Works in a terminal', 'setup-muted'));
    row.append(agentIcon(agent), about);
    const job = busy.get(agent.id);
    if (job) {
      const cancel = button(job.text, () => job.abort.abort(), 'btn setup-action setup-busy');
      cancel.title = 'Click to stop';
      cancel.setAttribute('aria-label', `${job.text} ${agent.label}. Click to stop.`);
      row.append(cancel);
    } else if (agent.state === 'ready') row.append(el('span', 'Ready', 'setup-action setup-ready'));
    else if (agent.state === 'get') {
      const link = /** @type {HTMLAnchorElement} */ (el('a', 'Get it', 'btn setup-action'));
      link.href = agent.docsUrl ?? '#';
      link.target = '_blank';
      link.rel = 'noopener noreferrer';
      link.setAttribute('aria-label', `Get ${agent.label} from its website`);
      row.append(link);
    } else {
      const chat = CHAT_ADVISERS.includes(agent.id);
      const text = agent.id === 'dot' || (chat && agent.state === 'install') ? 'Connect' : agent.state === 'install' ? 'Install' : 'Sign in';
      const action = button(text, () => (agent.state === 'install' ? install(agent) : signIn(agent)), `btn setup-action${agent.state === 'signin' && installedNow.has(agent.id) ? ' setup-glow' : ''}`);
      action.setAttribute('aria-label', text === 'Sign in' ? `Sign in to ${agent.label}` : `${text} ${agent.label}`);
      row.append(action);
    }
    return row;
  }

  /** @param {string} title @param {any[]} list */
  function agentSection(title, list) {
    const section = el('section');
    section.append(el('h2', title), ...list.map(agentRow));
    return section;
  }

  function folderLine() {
    const wrap = el('div', '', 'setup-folder');
    const line = el('p');
    line.append(el('span', 'Project folder ', 'setup-muted'), el('code', project.suggested?.path ?? project.root),
      button(changingFolder ? 'Cancel' : 'Change folder', () => { changingFolder = !changingFolder; render(); }, 'setup-link'));
    wrap.append(line);
    if (!changingFolder) return wrap;
    const use = async (/** @type {() => Promise<boolean>} */ choose) => {
      try {
        if (!await choose()) return;
        changingFolder = false;
        message = '';
        await loadProject();
        await refresh({ helpers: false });
      } catch (error) { message = error instanceof Error ? error.message : String(error); }
      render();
    };
    const row = el('div', '', 'setup-actions');
    if (deps.canPickFolder) row.append(button('Open a folder', () => use(() => deps.openFolder())));
    else {
      const input = /** @type {HTMLInputElement} */ (document.createElement('input'));
      input.type = 'text';
      input.placeholder = 'C:\\Projects\\my-app';
      input.setAttribute('aria-label', 'Full path of your project folder');
      row.append(input, button('Use folder', () => (input.value.trim() ? use(() => deps.openFolder(input.value.trim())) : input.focus())));
    }
    row.append(button('New project', () => use(() => deps.newProject())));
    wrap.append(row);
    return wrap;
  }

  function jobRows() {
    const wrap = el('section', '', 'setup-jobs');
    const choices = agents().filter((a) => a.state === 'ready' && !CHAT_ADVISERS.includes(a.id));
    for (const job of teamJobs(team, name)) {
      const row = el('label', '', 'setup-row');
      const select = /** @type {HTMLSelectElement} */ (document.createElement('select'));
      select.dataset.job = job.key;
      for (const agent of choices) select.append(new Option(agent.label, agent.id, false, agent.id === job.agent));
      select.addEventListener('change', () => {
        picks = { ...picks, [job.key]: select.value };
        team = buildTeam(ready(), recommendation, picks);
        render();
        /** @type {HTMLElement | null | undefined} */ (dialog?.querySelector(`select[data-job="${job.key}"]`))?.focus();
      });
      const detail = el('span');
      detail.append(select, el('span', `${job.model ? `Runs on ${job.model}. ` : ''}${job.reason}`, 'setup-muted'));
      row.append(agentIcon({ id: job.agent }), el('strong', job.label), detail);
      wrap.append(row);
    }
    return wrap;
  }

  /** Free tools that make a team work better. Shown only when missing. */
  function toolRows() {
    const missing = [];
    const row = (/** @type {string} */ title, /** @type {string} */ about, /** @type {HTMLElement} */ action) => {
      const node = el('div', '', 'setup-row setup-tool');
      const info = el('div');
      info.append(el('strong', title), el('span', about, 'setup-muted'));
      node.append(info, action);
      return node;
    };
    if (!tools.hc) missing.push(row('herdr-core', 'Lets your agents hand work to each other, each on its own model', button('Get it', () => { deps.openHcUpdates(); }, 'btn setup-action')));
    if (!tools.git) missing.push(row('Git', 'Lets you undo what agents change', button('Install', async () => {
      await deps.installGit().catch(() => null);
      tools = await deps.loadTools().catch(() => tools);
      if (isOpen()) render();
    }, 'btn setup-action')));
    if (!missing.length) return null;
    const section = el('section');
    section.append(el('h2', 'Worth adding'), ...missing);
    return section;
  }

  async function start() {
    view = 'working';
    workingText = 'Getting your project ready';
    render();
    try {
      await deps.startTeam({ team, project, picks, dot: dotChosen && ready().includes('dot'), tools, ready: ready() }, (text) => {
        workingText = text;
        if (isOpen()) render();
      });
      if (isOpen()) close('completed');
    } catch (error) {
      if (!isOpen()) return;
      view = 'team';
      message = error instanceof Error ? error.message : String(error);
      render();
    }
  }

  const skipLink = () => button('Skip for now', () => close('skipped'), 'setup-link guided-setup-skip');

  /** @param {HTMLElement} page */
  function teamPage(page) {
    const all = agents();
    const status = message || checkFailed ? el('p', message, 'setup-message') : null;
    if (checkFailed) status?.append(message ? ' ' : '', 'Jackalope could not check your agents. ', button('Check again', async () => { await refresh(); render(); }, 'setup-link'));
    if (!team) {
      const none = !all.some((a) => a.state === 'ready' || a.state === 'signin' && a.id !== 'dot');
      const chatOnly = ready().find((id) => CHAT_ADVISERS.includes(id));
      page.append(el('h1', checkFailed && none ? 'Could not check your agents' : 'One thing needed: an agent'),
        el('p', checkFailed && none ? 'This does not mean they are missing.' : chatOnly ? `${name(chatOnly)} gives second opinions. Add a coding agent to do the work.`
          : none ? 'Jackalope found none on this PC. Pick one you have an account for, and it will do the rest.'
            : 'Sign in to one, and Jackalope will do the rest.', 'setup-muted'));
      if (status) page.append(status);
      page.append(folderLine(),
        agentSection('Coding agents', all.filter((a) => !CHAT_ADVISERS.includes(a.id))),
        agentSection('Optional, for second opinions', all.filter((a) => CHAT_ADVISERS.includes(a.id))));
      const actions = el('div', '', 'setup-actions');
      actions.append(skipLink());
      page.append(actions);
      return;
    }
    page.append(el('h1', 'You’re ready'));
    if (status) page.append(status);
    page.append(sentenceNode(team, name, { canMessage: tools.hc }), folderLine());
    if (changing) page.append(jobRows());
    const actions = el('div', '', 'setup-actions');
    const go = button('Start working', start, 'btn primary setup-start');
    go.disabled = busy.size > 0;
    actions.append(go, button(changing ? 'Done changing' : 'Change team', () => { changing = !changing; render(); }, 'setup-link'), skipLink());
    page.append(actions, el('p', 'This adds team notes to the folder (AGENTS.md and jackalope.toml), Jackalope’s own skills to your agents, and a plan, build, review workflow.', 'setup-muted setup-small'));
    if (changing) return;
    const waiting = all.filter((a) => a.id !== 'dot' && a.state === 'signin');
    if (waiting.length) page.append(agentSection('Installed, but not signed in', waiting));
    const extra = toolRows();
    if (extra) page.append(extra);
    const rest = all.filter((a) => a.state !== 'ready' && !waiting.includes(a));
    if (rest.length) {
      const more = /** @type {HTMLDetailsElement} */ (el('details', '', 'setup-more'));
      more.open = showMore;
      more.addEventListener('toggle', () => { showMore = more.open; });
      more.append(el('summary', 'Add another agent'), ...rest.map(agentRow));
      page.append(more);
    }
  }

  function render() {
    if (!dialog) return;
    const focused = document.activeElement?.getAttribute('aria-label') || document.activeElement?.textContent;
    const scroll = dialog.scrollTop;
    const page = el('div', '', 'setup-page');
    page.append(el('div', '', 'setup-logo'));
    if (view === 'scan') {
      page.append(el('h1', 'Setting up Jackalope'));
      const steps = el('ul', '', 'setup-steps');
      ['Looking for your agents', 'Choosing who does what'].forEach((text, i) => steps.append(el('li', text, i < scanStep ? 'is-done' : i === scanStep ? 'is-now' : '')));
      page.append(steps, skipLink());
    } else if (view === 'working') {
      const steps = el('ul', '', 'setup-steps');
      steps.append(el('li', workingText, 'is-now'));
      page.append(el('h1', 'Starting your team'), steps);
    } else teamPage(page);
    const live = page.querySelector('.setup-message, .setup-steps');
    live?.setAttribute('role', 'status');
    page.querySelector('h1')?.setAttribute('id', 'guided-setup-title');
    dialog.replaceChildren(page);
    dialog.scrollTop = scroll;
    // Redrawing must not lose the keyboard user's place.
    const buttons = [...dialog.querySelectorAll('button, a')];
    const same = focused ? buttons.find((node) => (node.getAttribute('aria-label') || node.textContent) === focused) : null;
    /** @type {HTMLElement | null} */ (same ?? dialog.querySelector('.setup-start:not(:disabled)') ?? dialog.querySelector('button'))?.focus({ preventScroll: true });
  }

  return {
    async open() {
      if (isOpen()) return;
      const run = ++opening;
      dialog = /** @type {HTMLDialogElement} */ (document.createElement('dialog'));
      dialog.id = 'guided-setup-dialog';
      dialog.className = 'setup-dialog';
      dialog.setAttribute('aria-labelledby', 'guided-setup-title');
      dialog.addEventListener('cancel', (event) => { event.preventDefault(); if (view !== 'working') close('skipped'); });
      document.body.append(dialog);
      view = 'scan'; scanStep = 0; changing = false; changingFolder = false; showMore = false; dotChosen = false; message = '';
      installedNow = new Set(); confirmed = new Set(); busy = new Map(); team = null;
      dialog.showModal();
      render();
      const [, foundTools] = await Promise.all([
        findAgents(),
        deps.loadTools().catch(() => tools),
        loadProject(),
      ]);
      if (run !== opening) return;
      tools = foundTools;
      scanStep = 1;
      render();
      await refresh({ helpers: false });
      if (run !== opening) return;
      view = 'team';
      render();
      window.addEventListener('jackalope:agents-changed', onAgentsChanged);
    },
    isOpen,
  };
}
