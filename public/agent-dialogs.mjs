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
 *   gitAvailable?: boolean,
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

    if (options.gitAvailable === false) {
      const row = el('div', '', 'agent-check-row');
      row.append(el('small', "Git isn't installed, so branch and commit setup steps are off. You can install Git later in Settings.", 'workflow-req-status'));
      extras.append(row);
    } else if (options.needsInitialCommit) {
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

let infoPopoverSeq = 0;

/**
 * Reusable circled "i" icon button + anchored info popover.
 * Pure DOM (createElement + textContent only).
 *
 * @param {{
 *   label: string,
 *   paragraphs: string[],
 *   container?: HTMLElement,
 *   id?: string,
 * }} opts
 * @returns {{
 *   button: HTMLButtonElement,
 *   popover: HTMLDivElement,
 *   open: () => void,
 *   close: (restoreFocus?: boolean) => void,
 *   destroy: () => void,
 * }}
 */
export function createInfoPopover({ label, paragraphs, container, id }) {
  const popoverId = id || `jackalope-info-popover-${++infoPopoverSeq}`;

  const button = /** @type {HTMLButtonElement} */ (el('button', 'i', 'btn btn-icon btn-compact info-popover-trigger'));
  button.type = 'button';
  button.setAttribute('aria-label', label);
  button.title = label;
  button.setAttribute('aria-expanded', 'false');
  button.setAttribute('aria-controls', popoverId);

  const popover = /** @type {HTMLDivElement} */ (el('div', '', 'info-popover'));
  popover.id = popoverId;
  popover.setAttribute('role', 'region');
  popover.setAttribute('aria-label', label);
  popover.hidden = true;
  for (const text of paragraphs) {
    popover.append(el('p', text));
  }

  let isOpen = false;
  /** @type {HTMLDialogElement | null} */
  let boundDialog = null;

  const position = () => {
    const pad = 8;
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const dialogEl = button.closest('dialog');
    const dRect = dialogEl ? dialogEl.getBoundingClientRect() : null;
    const minLeft = dRect ? Math.max(pad, dRect.left + pad) : pad;
    const maxRight = dRect ? Math.min(vw - pad, dRect.right - pad) : (vw - pad);
    const maxWidth = Math.max(180, maxRight - minLeft);
    popover.style.maxWidth = `${Math.min(380, maxWidth)}px`;

    const btnRect = button.getBoundingClientRect();
    const popRect = popover.getBoundingClientRect();

    let left = btnRect.left;
    if (left + popRect.width > maxRight) {
      left = btnRect.right - popRect.width;
    }
    left = Math.max(minLeft, Math.min(left, Math.max(minLeft, maxRight - popRect.width)));

    let top = btnRect.bottom + 6;
    if (top + popRect.height > vh - pad) {
      const above = btnRect.top - 6 - popRect.height;
      top = above >= pad ? above : Math.max(pad, vh - pad - popRect.height);
    }

    popover.style.left = `${Math.round(left)}px`;
    popover.style.top = `${Math.round(top)}px`;
  };

  /** @param {KeyboardEvent} e */
  const onKeyDown = (e) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      close(true);
    }
  };

  /** @param {MouseEvent} e */
  const onDocClick = (e) => {
    const target = /** @type {Node | null} */ (e.target);
    if (!target || popover.contains(target) || button.contains(target)) return;
    const interactive = target instanceof Element && Boolean(target.closest('button, select, input, textarea, a[href], [tabindex]'));
    close(!interactive);
  };

  const onResize = () => {
    if (isOpen) position();
  };

  const onDialogClose = () => {
    close(false);
  };

  /** @param {boolean} [restoreFocus] */
  const close = (restoreFocus = false) => {
    if (!isOpen) return;
    isOpen = false;
    popover.hidden = true;
    button.setAttribute('aria-expanded', 'false');
    document.removeEventListener('keydown', onKeyDown, true);
    document.removeEventListener('click', onDocClick, true);
    window.removeEventListener('resize', onResize);
    if (boundDialog) {
      boundDialog.removeEventListener('close', onDialogClose);
      boundDialog = null;
    }
    if (restoreFocus && button.isConnected) {
      button.focus();
    }
  };

  const open = () => {
    if (isOpen) return;
    const host = container || button.closest('dialog') || document.body;
    if (popover.parentElement !== host) {
      host.append(popover);
    }
    isOpen = true;
    popover.hidden = false;
    button.setAttribute('aria-expanded', 'true');
    position();
    document.addEventListener('keydown', onKeyDown, true);
    document.addEventListener('click', onDocClick, true);
    window.addEventListener('resize', onResize);
    boundDialog = button.closest('dialog');
    if (boundDialog) {
      boundDialog.addEventListener('close', onDialogClose);
    }
  };

  const destroy = () => {
    close(false);
    popover.remove();
  };

  button.addEventListener('click', (e) => {
    e.stopPropagation();
    if (isOpen) close(true);
    else open();
  });

  return { button, popover, open, close, destroy };
}

const ACTIVITY_RECORDING_INFO = [
  'Recorded: terminals opened or closed, approval mode changes, workflows started, tasks sent, results received, needs-you prompts shown or answered (the event only, never the prompt text or typed answers), file changes inside each task\'s owned paths (from git status snapshots), and commits that carry an "Agent: <id>" trailer.',
  'Not recorded: prompts, replies, secrets, file contents, or individual tool calls inside an agent unless that agent provides hooks. Watch live output in each agent\'s terminal tab.',
];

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
  const titleGroup = el('div', '', 'activity-dialog-title');
  const info = createInfoPopover({
    label: 'What is recorded?',
    paragraphs: ACTIVITY_RECORDING_INFO,
    container: dialog,
    id: 'jackalope-activity-info-popover',
  });
  titleGroup.append(el('h3', `Activity — ${folderName}`), info.button);
  header.append(titleGroup);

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

  const listEl = el('div', '', 'activity-list');

  dialog.append(header, listEl);

  const load = async () => {
    try {
      const res = await post('tool.activityList', { rangeId, agentId: filterSelect.value, limit: 200 });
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
          if (entry.why) {
            li.append(el('span', `Why: ${entry.why}`, 'activity-why'));
          }
          ul.append(li);
        }
        listEl.append(ul);
      }

      const commits = Array.isArray(res.commits) ? res.commits : [];
      if (res.gitAvailable === false) {
        listEl.append(createGitMissingNotice({
          message: "Git isn't installed, so commit tracking is off. Install Git to turn it on.",
          onInstallGit: async () => {
            await showInstallGitDialog({ post, tell });
            await load();
          },
        }));
      } else if (commits.length) {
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

export const GIT_MISSING_DEFAULT_MESSAGE = "Git isn't installed, so change tracking is off. Install Git to turn it on.";

/**
 * Compact inline notice for any feature that degrades when Git is not installed.
 * @param {{
 *   message?: string,
 *   onInstallGit: () => any,
 * }} opts
 * @returns {HTMLElement}
 */
export function createGitMissingNotice({ message = GIT_MISSING_DEFAULT_MESSAGE, onInstallGit }) {
  const box = el('div', '', 'git-missing-notice');
  box.setAttribute('role', 'status');
  const text = el('p', message, 'git-missing-notice-text');
  const installBtn = /** @type {HTMLButtonElement} */ (el('button', 'Install Git', 'btn btn-compact'));
  installBtn.type = 'button';
  installBtn.addEventListener('click', () => { void onInstallGit(); });
  box.append(text, installBtn);
  return box;
}

/**
 * Consent-gated one-click Git installer dialog (winget when available, download fallback otherwise).
 * Pure DOM + textContent only. Re-detects Git without restarting Jackalope.
 *
 * @param {{
 *   post: (action: string, payload?: any) => Promise<any>,
 *   tell?: (message: string, isError?: boolean) => void,
 * }} opts
 * @returns {Promise<{ available: boolean, version?: string | null }>}
 */
export function showInstallGitDialog({ post, tell }) {
  return new Promise((resolve) => {
    const dialog = getDialog('jackalope-install-git-dialog', 'routing-prompt agent-dialog');
    let settled = false;
    /** @type {{ available: boolean, version?: string | null }} */
    let lastStatus = { available: false, version: null };

    /** @param {{ available: boolean, version?: string | null }} status */
    const finish = (status) => {
      if (settled) return;
      settled = true;
      if (dialog.open) dialog.close();
      resolve(status);
    };

    const emitGitChanged = (/** @type {any} */ gitInfo) => {
      try {
        window.dispatchEvent(new CustomEvent('jackalope:git-changed', { detail: gitInfo }));
      } catch {}
    };

    /** @param {any} status @param {{ note?: string, isError?: boolean }} [extra] */
    const render = (status, extra = {}) => {
      dialog.replaceChildren();
      lastStatus = { available: Boolean(status?.available), version: status?.version ?? null };
      const install = status?.install || {};
      const downloadUrl = install.downloadUrl || 'https://git-scm.com/download/win';

      dialog.append(el('h3', status?.available ? 'Git is ready' : 'Install Git'));

      if (status?.available) {
        const versionLabel = status.version ? ` (${status.version})` : '';
        dialog.append(el('p', `Git${versionLabel} is installed and ready. Change tracking, Compare, and branch features are now on — no restart needed.`));
        const actions = el('div', '', 'dialog-actions');
        const closeBtn = /** @type {HTMLButtonElement} */ (el('button', 'Close', 'btn primary'));
        closeBtn.type = 'button';
        closeBtn.addEventListener('click', () => finish(lastStatus));
        actions.append(closeBtn);
        dialog.append(actions);
        closeBtn.focus();
        return;
      }

      dialog.append(el('p', 'Git lets Jackalope track file changes, run side-by-side comparisons, and let helpers work safely on branches.'));

      const statusMsg = el('p', extra.note || '', extra.isError ? 'guided-setup-warning' : 'guided-setup-note');
      statusMsg.hidden = !extra.note;
      statusMsg.setAttribute('aria-live', 'polite');

      const actions = el('div', '', 'dialog-actions');
      const cancelBtn = /** @type {HTMLButtonElement} */ (el('button', 'Close', 'btn'));
      cancelBtn.type = 'button';
      cancelBtn.addEventListener('click', () => finish(lastStatus));

      const checkAgainBtn = /** @type {HTMLButtonElement} */ (el('button', 'Check again', 'btn btn-compact'));
      checkAgainBtn.type = 'button';
      checkAgainBtn.addEventListener('click', async () => {
        checkAgainBtn.disabled = true;
        statusMsg.hidden = false;
        statusMsg.className = 'guided-setup-note';
        statusMsg.textContent = 'Checking for Git...';
        try {
          const next = await post('git.recheck', {});
          if (next?.available) {
            emitGitChanged(next);
            tell?.('Git detected — change tracking is now on.');
            render(next);
          } else {
            render(next, { note: 'Git was not found yet. Finish the installer, then click Check again.' });
          }
        } catch (error) {
          render(status, { note: error instanceof Error ? error.message : String(error), isError: true });
        } finally {
          checkAgainBtn.disabled = false;
        }
      });

      if (install.wingetAvailable && install.command) {
        dialog.append(el('p', 'Click Install Git to run this command:', 'guided-setup-note'));
        dialog.append(el('pre', install.command, 'update-commands'));
        dialog.append(statusMsg);

        const installBtn = /** @type {HTMLButtonElement} */ (el('button', 'Install Git', 'btn primary'));
        installBtn.type = 'button';
        installBtn.addEventListener('click', async () => {
          installBtn.disabled = true;
          cancelBtn.disabled = true;
          checkAgainBtn.disabled = true;
          statusMsg.hidden = false;
          statusMsg.className = 'guided-setup-note';
          statusMsg.textContent = 'Installing Git via winget... This may take a minute.';
          try {
            const res = await post('git.install', { consent: true });
            if (res?.ok && res?.git?.available) {
              emitGitChanged(res.git);
              tell?.('Git installed and ready — no restart needed.');
              render({ ...res.git, install });
            } else {
              const latest = await post('git.recheck', {}).catch(() => status);
              if (latest?.available) {
                emitGitChanged(latest);
                render(latest);
              } else {
                render(latest, {
                  note: res?.error || 'Could not finish installing Git automatically. You can install it from the download page and click Check again.',
                  isError: true,
                });
              }
            }
          } catch (error) {
            render(status, { note: error instanceof Error ? error.message : String(error), isError: true });
          }
        });
        actions.append(cancelBtn, checkAgainBtn, installBtn);
      } else {
        dialog.append(el('p', 'Windows Package Manager (winget) is not available here. Follow these steps to install Git:', 'guided-setup-note'));
        const steps = Array.isArray(install.manualSteps) && install.manualSteps.length
          ? install.manualSteps
          : [
              `Open the Git download page (${downloadUrl}) and run the 64-bit Windows installer.`,
              'Accept the default options and finish the installer.',
              'Return to Jackalope and click "Check again" — no restart needed.',
            ];
        const ol = el('ol', '', 'guided-setup-checklist');
        for (const step of steps) ol.append(el('li', step));
        dialog.append(ol, statusMsg);

        const downloadBtn = /** @type {HTMLButtonElement} */ (el('button', 'Open the Git download page', 'btn primary'));
        downloadBtn.type = 'button';
        downloadBtn.addEventListener('click', () => {
          post('tool.openExternal', { url: downloadUrl }).catch(() => {});
        });
        actions.append(cancelBtn, checkAgainBtn, downloadBtn);
      }

      dialog.append(actions);
    };

    dialog.addEventListener('cancel', (e) => {
      e.preventDefault();
      finish(lastStatus);
    }, { once: true });

    dialog.append(el('h3', 'Install Git'), el('p', 'Checking Git availability...'));
    dialog.showModal();

    post('git.status', {}).then(
      (status) => render(status),
      (error) => render({ available: false, install: {} }, { note: error instanceof Error ? error.message : String(error), isError: true }),
    );
  });
}
