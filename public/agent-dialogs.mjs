// @ts-check

/**
 * Pure DOM (createElement + textContent only) dialogs for:
 * - In-app project setup consent (item 8)
 * - Open agent terminals per project (item 3)
 * - Workflow requirements pop-up (item 3b)
 * - Per-agent Auto-approve explicit confirmation (item 4)
 * - Per-project Activity view (item 7)
 */

/**
 * @param {string} tag
 * @param {string} [text]
 * @param {string} [className]
 */
function el(tag, text = '', className = '') {
  const node = document.createElement(tag);
  if (text) node.textContent = text;
  if (className) node.className = className;
  return node;
}

/**
 * @param {string} id
 * @param {string} className
 * @returns {HTMLDialogElement}
 */
function getDialog(id, className) {
  let dialog = /** @type {HTMLDialogElement | null} */ (document.getElementById(id));
  if (!dialog) {
    dialog = document.createElement('dialog');
    dialog.id = id;
    dialog.className = className;
    document.body.append(dialog);
  }
  dialog.replaceChildren();
  return dialog;
}

/**
 * Explicit confirmation before enabling Auto-approve in a project.
 * @param {string} agentLabel
 * @param {string} folderName
 * @returns {Promise<boolean>}
 */
export function confirmAutoApproveDialog(agentLabel, folderName) {
  return new Promise((resolve) => {
    const dialog = getDialog('jackalope-auto-approve-dialog', 'routing-prompt agent-dialog');
    dialog.append(
      el('h3', `Auto-approve for ${agentLabel}`),
      el('p', `This agent will run actions in ${folderName} without asking. You can switch back any time.`),
    );
    const actions = el('div', '', 'dialog-actions');
    const cancelBtn = /** @type {HTMLButtonElement} */ (el('button', 'Cancel', 'btn'));
    cancelBtn.type = 'button';
    const confirmBtn = /** @type {HTMLButtonElement} */ (el('button', 'Enable Auto-approve', 'btn primary'));
    confirmBtn.type = 'button';

    let settled = false;
    /** @param {boolean} val */
    const finish = (val) => {
      if (settled) return;
      settled = true;
      if (dialog.open) dialog.close();
      resolve(val);
    };

    cancelBtn.addEventListener('click', () => finish(false));
    confirmBtn.addEventListener('click', () => finish(true));
    dialog.addEventListener('cancel', (e) => { e.preventDefault(); finish(false); }, { once: true });

    actions.append(cancelBtn, confirmBtn);
    dialog.append(actions);
    dialog.showModal();
  });
}

/**
 * One consent click when adding a folder as a Range, with optional checkboxes
 * for an empty starting commit and a starter jackalope.toml.
 * Nothing is written before the user clicks the confirm button.
 *
 * @param {string} folderName
 * @param {{
 *   needsInitialCommit?: boolean,
 *   gitIdentityConfigured?: boolean,
 *   needsStarterProfile?: boolean,
 *   detectedVerifyCommand?: string[] | null,
 * }} [options]
 * @returns {Promise<{ confirmed: boolean, createInitialCommit: boolean, createStarterProfile: boolean }>}
 */
export function confirmProjectSetupDialog(folderName, options = {}) {
  return new Promise((resolve) => {
    const dialog = getDialog('jackalope-project-setup-dialog', 'routing-prompt agent-dialog');
    dialog.append(
      el('h3', 'Set up team rules for this project?'),
      el('p', `Adds managed team rules to AGENTS.md in ${folderName}. Any existing AGENTS.md content is preserved.`),
    );

    const extras = el('div', '', 'agent-checklist');
    /** @type {HTMLInputElement | null} */
    let commitBox = null;
    /** @type {HTMLInputElement | null} */
    let profileBox = null;

    if (options.needsInitialCommit) {
      const row = el('div', '', 'agent-check-row');
      const label = el('label', '', 'check');
      commitBox = /** @type {HTMLInputElement} */ (document.createElement('input'));
      commitBox.type = 'checkbox';
      commitBox.checked = true;
      label.append(commitBox, document.createTextNode(' Create a first save point (an empty starting commit) so agents can work on branches.'));
      row.append(label);
      if (options.gitIdentityConfigured === false) {
        row.append(el('small', 'Git user.name/email not configured — will skip safely.', 'workflow-req-status'));
      }
      extras.append(row);
    }

    if (options.needsStarterProfile) {
      const row = el('div', '', 'agent-check-row');
      const label = el('label', '', 'check');
      profileBox = /** @type {HTMLInputElement} */ (document.createElement('input'));
      profileBox.type = 'checkbox';
      profileBox.checked = true;
      label.append(profileBox, document.createTextNode(' Create a starter project settings file.'));
      row.append(label);
      extras.append(row);
    }

    if (extras.childElementCount > 0) dialog.append(extras);

    const actions = el('div', '', 'dialog-actions');
    const skipBtn = /** @type {HTMLButtonElement} */ (el('button', 'Not now', 'btn'));
    skipBtn.type = 'button';
    const setupBtn = /** @type {HTMLButtonElement} */ (el('button', 'Set up team rules', 'btn primary'));
    setupBtn.type = 'button';

    let settled = false;
    /** @param {boolean} confirmed */
    const finish = (confirmed) => {
      if (settled) return;
      settled = true;
      if (dialog.open) dialog.close();
      resolve({
        confirmed,
        createInitialCommit: Boolean(confirmed && commitBox?.checked),
        createStarterProfile: Boolean(confirmed && profileBox?.checked),
      });
    };

    skipBtn.addEventListener('click', () => finish(false));
    setupBtn.addEventListener('click', () => finish(true));
    dialog.addEventListener('cancel', (e) => { e.preventDefault(); finish(false); }, { once: true });

    actions.append(skipBtn, setupBtn);
    dialog.append(actions);
    dialog.showModal();
  });
}

/**
 * Build an approval-mode selector for one agent.
 * @param {{
 *   agent: { id: string, label: string, autoApproveAvailable?: boolean, autoApproveReason?: string | null },
 *   initialMode?: string,
 *   folderName: string,
 *   onChange: (mode: 'ask' | 'auto') => void,
 * }} opts
 */
function buildApprovalSelect({ agent, initialMode = 'ask', folderName, onChange }) {
  const wrap = el('span', '', 'approval-select-wrap');
  const select = /** @type {HTMLSelectElement} */ (document.createElement('select'));
  select.setAttribute('aria-label', `Approval mode for ${agent.label}`);
  const askOpt = document.createElement('option');
  askOpt.value = 'ask';
  askOpt.textContent = 'Ask me';
  select.append(askOpt);

  if (agent.autoApproveAvailable) {
    const autoOpt = document.createElement('option');
    autoOpt.value = 'auto';
    autoOpt.textContent = 'Auto-approve in this project';
    select.append(autoOpt);
    select.value = initialMode === 'auto' ? 'auto' : 'ask';
  } else {
    select.value = 'ask';
    select.disabled = true;
    select.title = agent.autoApproveReason || 'Auto-approve is not available for this CLI.';
  }

  let current = /** @type {'ask' | 'auto'} */ (select.value === 'auto' ? 'auto' : 'ask');
  select.addEventListener('change', async () => {
    const next = select.value === 'auto' ? 'auto' : 'ask';
    if (next === 'auto' && current !== 'auto') {
      const ok = await confirmAutoApproveDialog(agent.label, folderName);
      if (!ok) {
        select.value = current;
        return;
      }
    }
    current = next;
    onChange(current);
  });

  wrap.append(select);
  return wrap;
}

/**
 * Item 3: "Open terminals for your agents in this folder?" dialog.
 * @param {{
 *   folderName: string,
 *   agents: Array<{ id: string, label: string, autoApproveAvailable?: boolean, autoApproveReason?: string | null }>,
 *   approvalModes?: Record<string, string>,
 * }} opts
 * @returns {Promise<{ confirmed: boolean, selected: Array<{ id: string, approvalMode: 'ask' | 'auto' }>, dontAskAgain: boolean }>}
 */
export function openAgentTerminalsDialog({ folderName, agents, approvalModes = {} }) {
  return new Promise((resolve) => {
    const dialog = getDialog('jackalope-open-terminals-dialog', 'routing-prompt agent-dialog');
    dialog.append(
      el('h3', 'Open terminals for your agents in this folder?'),
      el('p', `Start visible terminals in ${folderName} for your ready agents.`),
    );

    const list = el('div', '', 'agent-checklist');
    /** @type {Map<string, { checkbox: HTMLInputElement, mode: 'ask' | 'auto' }>} */
    const state = new Map();

    for (const agent of agents) {
      const row = el('div', '', 'agent-check-row');
      const label = el('label', '', 'check');
      const checkbox = /** @type {HTMLInputElement} */ (document.createElement('input'));
      checkbox.type = 'checkbox';
      checkbox.checked = true;
      label.append(checkbox, document.createTextNode(` ${agent.label}`));

      /** @type {'ask' | 'auto'} */
      const initMode = approvalModes[agent.id] === 'auto' && agent.autoApproveAvailable ? 'auto' : 'ask';
      const entry = { checkbox, mode: initMode };
      state.set(agent.id, entry);

      const modeEl = buildApprovalSelect({
        agent,
        initialMode: initMode,
        folderName,
        onChange: (mode) => { entry.mode = mode; },
      });

      row.append(label, modeEl);
      list.append(row);
    }
    dialog.append(list);

    const dontAskLabel = el('label', '', 'check agent-dont-ask');
    const dontAskInput = /** @type {HTMLInputElement} */ (document.createElement('input'));
    dontAskInput.type = 'checkbox';
    dontAskLabel.append(dontAskInput, document.createTextNode(" Don't ask again for this project"));
    dialog.append(dontAskLabel);

    const actions = el('div', '', 'dialog-actions');
    const cancelBtn = /** @type {HTMLButtonElement} */ (el('button', 'Cancel', 'btn'));
    cancelBtn.type = 'button';
    const openBtn = /** @type {HTMLButtonElement} */ (el('button', 'Open terminals', 'btn primary'));
    openBtn.type = 'button';

    let settled = false;
    /** @param {boolean} confirmed */
    const finish = (confirmed) => {
      if (settled) return;
      settled = true;
      if (dialog.open) dialog.close();
      const selected = [];
      if (confirmed) {
        for (const [id, item] of state.entries()) {
          if (item.checkbox.checked) selected.push({ id, approvalMode: item.mode });
        }
      }
      resolve({ confirmed, selected, dontAskAgain: dontAskInput.checked });
    };

    cancelBtn.addEventListener('click', () => finish(false));
    openBtn.addEventListener('click', () => finish(true));
    dialog.addEventListener('cancel', (e) => { e.preventDefault(); finish(false); }, { once: true });

    actions.append(cancelBtn, openBtn);
    dialog.append(actions);
    dialog.showModal();
  });
}

/**
 * Item 3b: "Before this workflow can run" requirements pop-up.
 * @param {{
 *   requirements: {
 *     folderName: string,
 *     canStart: boolean,
 *     agents: Array<{
 *       id: string,
 *       label: string,
 *       status: 'open' | 'not-open' | 'unready',
 *       message?: string,
 *       autoApproveAvailable?: boolean,
 *       autoApproveReason?: string | null,
 *     }>,
 *     missing: Array<{ id: string, label: string }>,
 *     unready: Array<{ id: string, label: string, message: string }>,
 *   },
 *   prompt: {
 *     title: string,
 *     summary: string,
 *     question: string,
 *     primaryLabel: string,
 *     cancelLabel: string,
 *   },
 *   approvalModes?: Record<string, string>,
 *   onOpenAccounts?: () => void,
 * }} opts
 * @returns {Promise<{ confirmed: boolean, approvalModes: Record<string, 'ask' | 'auto'> }>}
 */
export function workflowRequirementsDialog({ requirements, prompt, approvalModes = {}, onOpenAccounts }) {
  return new Promise((resolve) => {
    const dialog = getDialog('jackalope-workflow-req-dialog', 'routing-prompt agent-dialog');
    dialog.append(
      el('h3', prompt.title || 'Before this workflow can run'),
      el('p', prompt.summary),
    );

    /** @type {Record<string, 'ask' | 'auto'>} */
    const chosenModes = {};
    const list = el('ul', '', 'workflow-req-list');

    for (const agent of requirements.agents) {
      const li = el('li', '', `workflow-req-row status-${agent.status}`);
      const mark = el('span', agent.status === 'open' ? '●' : agent.status === 'not-open' ? '○' : '!', 'workflow-req-mark');
      const nameSpan = el('span', agent.label, 'workflow-req-name');
      const statusText = agent.status === 'open'
        ? 'open'
        : agent.status === 'not-open'
          ? 'not open'
          : (agent.message || `needs an agent you haven't set up: ${agent.label}`);
      const statusSpan = el('span', statusText, 'workflow-req-status');
      li.append(mark, nameSpan, statusSpan);

      if (agent.status === 'not-open') {
        const initMode = approvalModes[agent.id] === 'auto' && agent.autoApproveAvailable ? 'auto' : 'ask';
        chosenModes[agent.id] = initMode;
        li.append(buildApprovalSelect({
          agent,
          initialMode: initMode,
          folderName: requirements.folderName,
          onChange: (mode) => { chosenModes[agent.id] = mode; },
        }));
      } else if (agent.status === 'unready' && onOpenAccounts) {
        const link = /** @type {HTMLButtonElement} */ (el('button', 'Accounts > Agents', 'btn btn-compact'));
        link.type = 'button';
        link.addEventListener('click', () => {
          finish(false);
          onOpenAccounts();
        });
        li.append(link);
      }

      list.append(li);
    }
    dialog.append(list);

    if (prompt.question) {
      dialog.append(el('p', prompt.question, 'workflow-req-question'));
    }

    const actions = el('div', '', 'dialog-actions');
    const cancelBtn = /** @type {HTMLButtonElement} */ (el('button', prompt.cancelLabel || 'Cancel', 'btn'));
    cancelBtn.type = 'button';

    let settled = false;
    /** @param {boolean} confirmed */
    const finish = (confirmed) => {
      if (settled) return;
      settled = true;
      if (dialog.open) dialog.close();
      resolve({ confirmed, approvalModes: chosenModes });
    };

    cancelBtn.addEventListener('click', () => finish(false));
    actions.append(cancelBtn);

    if (requirements.canStart && requirements.missing.length > 0 && prompt.primaryLabel) {
      const startBtn = /** @type {HTMLButtonElement} */ (el('button', prompt.primaryLabel, 'btn primary'));
      startBtn.type = 'button';
      startBtn.addEventListener('click', () => finish(true));
      actions.append(startBtn);
    }

    dialog.addEventListener('cancel', (e) => { e.preventDefault(); finish(false); }, { once: true });
    dialog.append(actions);
    dialog.showModal();
  });
}

/**
 * Item 7: Per-project Activity view modal (filter by agent, newest first).
 * @param {{
 *   folderName: string,
 *   rangeId: string,
 *   post: (action: string, payload?: any) => Promise<any>,
 *   tell: (message: string, isError?: boolean) => void,
 *   agentLabels: Record<string, string>,
 * }} opts
 */
export async function showActivityDialog({ folderName, rangeId, post, tell, agentLabels }) {
  const dialog = getDialog('jackalope-activity-dialog', 'routing-prompt agent-dialog activity-dialog');
  const header = el('div', '', 'activity-dialog-header');
  header.append(el('h3', `Activity — ${folderName}`));

  const filterSelect = /** @type {HTMLSelectElement} */ (document.createElement('select'));
  filterSelect.setAttribute('aria-label', 'Filter activity by agent');
  const allOpt = document.createElement('option');
  allOpt.value = '';
  allOpt.textContent = 'All agents';
  filterSelect.append(allOpt);
  for (const [id, label] of Object.entries(agentLabels)) {
    const opt = document.createElement('option');
    opt.value = id;
    opt.textContent = label;
    filterSelect.append(opt);
  }

  const refreshBtn = /** @type {HTMLButtonElement} */ (el('button', 'Refresh', 'btn btn-compact'));
  refreshBtn.type = 'button';
  const closeBtn = /** @type {HTMLButtonElement} */ (el('button', 'Close', 'btn btn-compact'));
  closeBtn.type = 'button';
  header.append(filterSelect, refreshBtn, closeBtn);

  const noteEl = el('p', '', 'activity-note');
  const listEl = el('div', '', 'activity-list');

  dialog.append(header, noteEl, listEl);

  const load = async () => {
    try {
      const res = await post('tool.activityList', { rangeId, agentId: filterSelect.value, limit: 200 });
      noteEl.textContent = res.note || '';
      listEl.replaceChildren();
      const entries = Array.isArray(res.entries) ? res.entries : [];
      if (!entries.length) {
        listEl.append(el('p', 'No activity recorded yet for this project.', 'empty'));
      } else {
        const ul = el('ul', '', 'activity-entries');
        for (const entry of entries) {
          const li = el('li', '', 'activity-entry');
          const time = entry.timestamp ? new Date(entry.timestamp).toLocaleTimeString() : '';
          li.append(
            el('span', time, 'activity-time'),
            el('span', entry.agentId ? (agentLabels[entry.agentId] || entry.agentId) : 'project', 'activity-agent'),
            el('span', entry.paneName || '', 'activity-pane'),
            el('span', entry.eventType, 'activity-type'),
            el('span', entry.detail, 'activity-detail'),
          );
          ul.append(li);
        }
        listEl.append(ul);
      }

      const commits = Array.isArray(res.commits) ? res.commits : [];
      if (commits.length) {
        listEl.append(el('h4', 'Attributed commits (Agent trailers)'));
        const cul = el('ul', '', 'activity-entries');
        for (const commit of commits) {
          const filter = filterSelect.value;
          if (filter && commit.agentId !== filter && commit.committedBy !== filter && commit.reviewedBy !== filter) continue;
          const li = el('li', '', 'activity-entry');
          const meta = [];
          if (commit.committedBy) meta.push(`committed by ${agentLabels[commit.committedBy] || commit.committedBy}`);
          if (commit.reviewedBy) meta.push(`reviewed by ${agentLabels[commit.reviewedBy] || commit.reviewedBy}`);
          const detailText = meta.length ? `${commit.subject} (${meta.join(', ')})` : commit.subject;
          li.append(
            el('span', commit.hash.slice(0, 7), 'activity-time'),
            el('span', agentLabels[commit.agentId] || commit.agentId, 'activity-agent'),
            el('span', '', 'activity-pane'),
            el('span', 'commit', 'activity-type'),
            el('span', detailText, 'activity-detail'),
          );
          cul.append(li);
        }
        if (cul.childElementCount) listEl.append(cul);
      }
    } catch (error) {
      tell(error instanceof Error ? error.message : String(error), true);
    }
  };

  filterSelect.addEventListener('change', () => { void load(); });
  refreshBtn.addEventListener('click', () => { void load(); });
  closeBtn.addEventListener('click', () => { if (dialog.open) dialog.close(); });
  dialog.addEventListener('cancel', () => { if (dialog.open) dialog.close(); }, { once: true });

  dialog.showModal();
  await load();
}
