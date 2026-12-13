// @ts-check

import {
  CHAT_CHOICES,
  STARTER_JOBS,
  TOTAL_STEPS,
  WIZARD_COPY,
  applyWizardPlan,
  buildReviewChecklist,
  createInitialWizardState,
  normalizeHelperOption,
  suggestRoleAssignments,
} from './guided-setup-logic.mjs';
import { keybindingDefs } from './keybindings.mjs';
import { presets } from './theme-editor.mjs';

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
 * Trap Tab focus within an open dialog element.
 * @param {HTMLDialogElement} dialog
 * @param {KeyboardEvent} event
 */
function trapFocus(dialog, event) {
  if (event.key !== 'Tab') return;
  const focusable = /** @type {HTMLElement[]} */ ([...dialog.querySelectorAll(
    'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
  )].filter((node) => /** @type {HTMLElement} */ (node).offsetParent !== null));
  if (!focusable.length) return;
  const first = focusable[0];
  const last = focusable[focusable.length - 1];
  if (event.shiftKey && document.activeElement === first) {
    event.preventDefault();
    last.focus();
  } else if (!event.shiftKey && document.activeElement === last) {
    event.preventDefault();
    first.focus();
  }
}

/**
 * Create the Guided First-Run Setup modal controller.
 * Pure DOM (createElement + textContent only). Writes nothing until Apply.
 *
 * @param {{
 *   loadHelpers: () => Promise<any[]>,
 *   loadSkills: () => Promise<Array<{ name: string, source: string, summary?: string }>>,
 *   getKeybindings: () => Record<string, string>,
 *   getCurrentThemeId: () => string,
 *   previewTheme: (themeId: string) => void,
 *   saveTheme: (themeId: string) => Promise<void>,
 *   onboardHelper: (
 *     helper: { id: string, label: string, catalogId: string | null, customBinary?: string },
 *     onSignInPrompt: (info: { label: string, onConfirm: () => Promise<void>, onSkip?: () => void }) => void,
 *     opts?: { signal?: AbortSignal },
 *   ) => Promise<{ ok: boolean, message?: string }>,
 *   addChatProfile: (chat: { provider: string, label: string, tier: 'free' | 'paid', role: string }) => Promise<{ docked?: boolean } | void>,
 *   saveRouting: (routes: Record<string, string[]>) => Promise<void>,
 *   installSkill: (skillName: string, helpers: string[]) => Promise<void>,
 *   onOpenProject: () => void,
 *   onComplete?: (status: 'completed' | 'skipped') => void,
 *   stepTimeoutMs?: number,
 * }} deps
 */
export function createGuidedSetup(deps) {
  /** @type {HTMLDialogElement | null} */
  let dialog = null;
  /** @type {ReturnType<typeof createInitialWizardState> | null} */
  let state = null;
  /** @type {Array<{ name: string, source: string, summary?: string }>} */
  let availableSkills = [];
  let applying = false;
  let finished = false;
  let themePreviewActive = false;
  /** @type {HTMLElement | null} */
  let previousFocus = null;
  /** @type {AbortController | null} */
  let applyAbort = null;

  /** @param {KeyboardEvent} event */
  function onDialogKeyDown(event) {
    if (dialog) trapFocus(dialog, event);
  }

  /** @param {Event} event */
  function onDialogCancel(event) {
    event.preventDefault();
    closeWizard(finished ? 'completed' : 'skipped');
  }

  function ensureDialog() {
    if (dialog && dialog.isConnected) return dialog;
    const existing = /** @type {HTMLDialogElement | null} */ (document.getElementById('guided-setup-dialog'));
    if (existing) {
      if (existing.open) existing.close();
      existing.remove();
    }
    dialog = document.createElement('dialog');
    dialog.id = 'guided-setup-dialog';
    dialog.className = 'guided-setup-dialog';
    dialog.setAttribute('aria-labelledby', 'guided-setup-title');
    dialog.addEventListener('keydown', onDialogKeyDown);
    dialog.addEventListener('cancel', onDialogCancel);
    document.body.append(dialog);
    return dialog;
  }

  function revertThemePreviewIfNeeded() {
    if (themePreviewActive && state) {
      try {
        deps.previewTheme(state.initialThemeId);
      } catch {}
      themePreviewActive = false;
    }
  }

  function restoreAppFocus() {
    const candidate = previousFocus;
    previousFocus = null;
    if (candidate && candidate.isConnected && !candidate.hasAttribute('disabled')) {
      candidate.focus();
      return;
    }
    const fallback = /** @type {HTMLElement | null} */ (
      document.querySelector('main button:not([disabled]), header button:not([disabled]), #workbench-panes button:not([disabled])')
      || document.body
    );
    if (fallback) {
      if (fallback === document.body && !fallback.hasAttribute('tabindex')) {
        fallback.setAttribute('tabindex', '-1');
      }
      fallback.focus();
    }
  }

  /** @param {'completed' | 'skipped'} status */
  function closeWizard(status) {
    if (applyAbort) {
      applyAbort.abort();
      applyAbort = null;
    }
    applying = false;
    if (status !== 'completed') revertThemePreviewIfNeeded();
    const dlg = dialog || /** @type {HTMLDialogElement | null} */ (document.getElementById('guided-setup-dialog'));
    dialog = null;
    if (dlg) {
      dlg.removeEventListener('keydown', onDialogKeyDown);
      dlg.removeEventListener('cancel', onDialogCancel);
      try {
        if (dlg.open) dlg.close();
      } catch {}
      dlg.remove();
    }
    restoreAppFocus();
    try {
      deps.onComplete?.(status);
    } catch {}
  }

  function makeHeaderCloseButton() {
    const btn = /** @type {HTMLButtonElement} */ (el('button', '×', 'btn btn-icon btn-compact guided-setup-close'));
    btn.type = 'button';
    btn.setAttribute('aria-label', 'Close setup');
    btn.title = 'Close';
    btn.addEventListener('click', () => closeWizard(finished ? 'completed' : 'skipped'));
    return btn;
  }

  /** @param {HTMLDialogElement} dlg */
  function renderErrorState(dlg) {
    applying = false;
    const shell = el('div', '', 'guided-setup-shell guided-setup-error');
    const header = el('header', '', 'guided-setup-head');
    header.append(el('span', 'Setup', 'guided-setup-progress-text'), makeHeaderCloseButton());
    const title = el('h2', WIZARD_COPY.errorTitle, 'guided-setup-title');
    title.id = 'guided-setup-title';
    const body = el('div', '', 'guided-setup-body');
    body.append(el('p', WIZARD_COPY.errorMessage, 'guided-setup-text'));
    const footer = el('footer', '', 'guided-setup-foot');
    const closeBtn = /** @type {HTMLButtonElement} */ (el('button', WIZARD_COPY.closeButton, 'btn primary'));
    closeBtn.type = 'button';
    closeBtn.addEventListener('click', () => closeWizard('skipped'));
    footer.append(closeBtn);
    shell.append(header, title, body, footer);
    dlg.replaceChildren(shell);
    if (!dlg.open) dlg.showModal();
    closeBtn.focus();
  }

  /**
   * Safety net: never leave an open modal with an empty or zero-height body.
   * @param {HTMLDialogElement} dlg
   * @param {HTMLElement} body
   */
  function ensureBodyVisible(dlg, body) {
    if (!dlg.isConnected || !dlg.open) return;
    const dlgRect = dlg.getBoundingClientRect();
    const bodyRect = body.getBoundingClientRect();
    const hasLayout = typeof window !== 'undefined' && window.innerHeight > 0 && dlgRect.width > 0;
    if (body.childElementCount === 0 || (hasLayout && bodyRect.height <= 0)) {
      renderErrorState(dlg);
    }
  }

  function syncRoleSuggestions() {
    if (!state) return;
    const picked = [
      ...state.selectedHelpers,
      ...(state.customHelperEnabled && state.customHelperCommand.trim()
        ? [state.customHelperCommand.trim().toLowerCase().replace(/[^a-z0-9-]+/g, '-')]
        : []),
    ];
    state.roleAssignments = suggestRoleAssignments(picked);
  }

  /**
   * @param {string | null | undefined} url
   * @param {string} text
   */
  function safeExternalLink(url, text) {
    if (!url || !/^https?:\/\//i.test(url)) return null;
    const link = /** @type {HTMLAnchorElement} */ (el('a', text, 'guided-setup-link'));
    link.href = url;
    link.target = '_blank';
    link.rel = 'noopener noreferrer';
    return link;
  }

  /**
   * Guided manual install card for helpers that cannot auto-install.
   * @param {{ id: string, label: string, description: string, docsUrl: string | null, planNote: string }} helper
   */
  function buildManualInstallCard(helper) {
    const card = el('div', '', 'guided-setup-manual-card');
    card.dataset.manualHelper = helper.id;
    card.append(el('p', `${helper.label}: ${helper.description}`, 'guided-setup-note'));
    if (helper.planNote) {
      card.append(el('p', `Account needed: ${helper.planNote}`, 'guided-setup-note'));
    }
    const row = el('div', '', 'guided-setup-manual-actions');
    const link = safeExternalLink(helper.docsUrl, `Install ${helper.label} (official page)`);
    if (link) row.append(link);
    const checkBtn = /** @type {HTMLButtonElement} */ (el('button', 'Check again', 'btn btn-compact'));
    checkBtn.type = 'button';
    checkBtn.addEventListener('click', async () => {
      checkBtn.disabled = true;
      try {
        const refreshed = await deps.loadHelpers().catch(() => []);
        if (state && Array.isArray(refreshed)) {
          state.helpers = refreshed.map(normalizeHelperOption);
          for (const h of state.helpers) {
            if (h.found && !h.unsupported && !state.selectedHelpers.includes(h.id)) {
              state.selectedHelpers.push(h.id);
            }
          }
          syncRoleSuggestions();
          render();
        }
      } finally {
        checkBtn.disabled = false;
      }
    });
    row.append(checkBtn);
    card.append(row);
    return card;
  }

  /** @param {HTMLElement} body */
  function renderStepBody(body) {
    if (!state) return;
    const stepDef = WIZARD_COPY.steps[state.step];
    body.append(el('p', stepDef.text, 'guided-setup-text'));

    if (stepDef.id === 'helpers') {
      const list = el('div', '', 'guided-setup-list');
      for (const helper of state.helpers) {
        const row = el('div', '', `guided-setup-option${helper.unsupported ? ' is-disabled' : ''}`);
        const label = el('label', '', 'check guided-setup-check');
        const box = /** @type {HTMLInputElement} */ (document.createElement('input'));
        box.type = 'checkbox';
        box.disabled = helper.unsupported;
        box.checked = !helper.unsupported && state.selectedHelpers.includes(helper.id);
        box.addEventListener('change', () => {
          if (!state) return;
          if (box.checked) {
            if (!state.selectedHelpers.includes(helper.id)) state.selectedHelpers.push(helper.id);
          } else {
            state.selectedHelpers = state.selectedHelpers.filter((id) => id !== helper.id);
          }
          syncRoleSuggestions();
        });
        const info = el('span', '', 'guided-setup-option-info');
        info.append(el('strong', helper.label), el('span', helper.description, 'guided-setup-desc'));
        if (helper.unsupported && helper.warning) {
          info.append(el('span', helper.warning, 'guided-setup-warning'));
        }
        const tag = el(
          'span',
          helper.unsupported ? 'Not supported' : (helper.found ? stepDef.foundTag : stepDef.notInstalledTag),
          `guided-setup-tag${helper.found ? ' is-found' : ''}`,
        );
        label.append(box, info);
        row.append(label, tag);
        list.append(row);
        if (!helper.unsupported && !helper.found && !helper.autoInstall) {
          list.append(buildManualInstallCard(helper));
        }
      }

      // Unlisted helper option
      const customRow = el('div', '', 'guided-setup-option guided-setup-custom');
      const customLabel = el('label', '', 'check guided-setup-check');
      const customBox = /** @type {HTMLInputElement} */ (document.createElement('input'));
      customBox.type = 'checkbox';
      customBox.checked = state.customHelperEnabled;
      customLabel.append(customBox, el('strong', stepDef.unlistedLabel));

      const customFieldWrap = el('div', '', 'guided-setup-custom-fields');
      customFieldWrap.hidden = !state.customHelperEnabled;
      const inputLabel = el('label', stepDef.unlistedInputLabel, 'guided-setup-input-label');
      const input = /** @type {HTMLInputElement} */ (document.createElement('input'));
      input.type = 'text';
      input.value = state.customHelperCommand;
      input.placeholder = 'my-agent';
      input.addEventListener('input', () => {
        if (!state) return;
        state.customHelperCommand = input.value;
        syncRoleSuggestions();
      });
      inputLabel.append(input);
      customFieldWrap.append(inputLabel, el('small', stepDef.unlistedNote, 'guided-setup-note'));

      customBox.addEventListener('change', () => {
        if (!state) return;
        state.customHelperEnabled = customBox.checked;
        customFieldWrap.hidden = !customBox.checked;
        if (customBox.checked) input.focus();
        syncRoleSuggestions();
      });

      customRow.append(customLabel, customFieldWrap);
      list.append(customRow);
      body.append(list);
      return;
    }

    if (stepDef.id === 'chats') {
      const choiceRow = el('div', '', 'guided-setup-choice-row');
      const yesBtn = /** @type {HTMLButtonElement} */ (el('button', stepDef.yesLabel, `btn${state.useChats === true ? ' primary' : ''}`));
      yesBtn.type = 'button';
      const noBtn = /** @type {HTMLButtonElement} */ (el('button', stepDef.noLabel, `btn${state.useChats === false ? ' primary' : ''}`));
      noBtn.type = 'button';
      yesBtn.addEventListener('click', () => { if (state) { state.useChats = true; render(); } });
      noBtn.addEventListener('click', () => { if (state) { state.useChats = false; render(); } });
      choiceRow.append(yesBtn, noBtn);
      body.append(choiceRow);

      if (state.useChats === true) {
        const list = el('div', '', 'guided-setup-list');
        for (const chat of CHAT_CHOICES) {
          const row = el('div', '', 'guided-setup-option');
          const label = el('label', '', 'check guided-setup-check');
          const box = /** @type {HTMLInputElement} */ (document.createElement('input'));
          box.type = 'checkbox';
          box.checked = state.selectedChats.includes(chat.id);
          box.addEventListener('change', () => {
            if (!state) return;
            if (box.checked) {
              if (!state.selectedChats.includes(chat.id)) state.selectedChats.push(chat.id);
              if (!state.chatTiers[chat.id]) state.chatTiers[chat.id] = 'free';
            } else {
              state.selectedChats = state.selectedChats.filter((id) => id !== chat.id);
            }
            render();
          });
          label.append(box, el('span', chat.label));
          row.append(label);
          if (box.checked) {
            if (chat.id === 'other') {
              const otherInput = /** @type {HTMLInputElement} */ (document.createElement('input'));
              otherInput.type = 'text';
              otherInput.placeholder = 'Name for this chat';
              otherInput.value = state.otherChatName;
              otherInput.setAttribute('aria-label', 'Name for other chat');
              otherInput.addEventListener('input', () => { if (state) state.otherChatName = otherInput.value; });
              row.append(otherInput);
            }
            const tierSelect = /** @type {HTMLSelectElement} */ (document.createElement('select'));
            tierSelect.className = 'guided-setup-tier';
            tierSelect.setAttribute('aria-label', `${stepDef.tierLabel || 'Free or paid?'} (${chat.label})`);
            const freeOpt = document.createElement('option');
            freeOpt.value = 'free';
            freeOpt.textContent = 'Free';
            const paidOpt = document.createElement('option');
            paidOpt.value = 'paid';
            paidOpt.textContent = 'Paid';
            tierSelect.append(freeOpt, paidOpt);
            tierSelect.value = state.chatTiers[chat.id] === 'paid' ? 'paid' : 'free';
            tierSelect.addEventListener('change', () => {
              if (!state) return;
              state.chatTiers[chat.id] = tierSelect.value === 'paid' ? 'paid' : 'free';
            });
            row.append(tierSelect);
          }
          list.append(row);
        }
        body.append(list);
        if (stepDef.otherNote) {
          body.append(el('p', stepDef.otherNote, 'guided-setup-note'));
        }
      }
      return;
    }

    if (stepDef.id === 'workflows') {
      const choiceRow = el('div', '', 'guided-setup-choice-row');
      const yesBtn = /** @type {HTMLButtonElement} */ (el('button', stepDef.yesLabel, `btn${state.useWorkflow === true ? ' primary' : ''}`));
      yesBtn.type = 'button';
      const noBtn = /** @type {HTMLButtonElement} */ (el('button', stepDef.noLabel, `btn${state.useWorkflow === false ? ' primary' : ''}`));
      noBtn.type = 'button';
      yesBtn.addEventListener('click', () => { if (state) { state.useWorkflow = true; render(); } });
      noBtn.addEventListener('click', () => { if (state) { state.useWorkflow = false; render(); } });
      choiceRow.append(yesBtn, noBtn);
      body.append(choiceRow, el('p', stepDef.note, 'guided-setup-note'));
      return;
    }

    if (stepDef.id === 'roles') {
      const choiceRow = el('div', '', 'guided-setup-choice-row');
      const yesBtn = /** @type {HTMLButtonElement} */ (el('button', stepDef.yesLabel, `btn${state.useRoles === true ? ' primary' : ''}`));
      yesBtn.type = 'button';
      const noBtn = /** @type {HTMLButtonElement} */ (el('button', stepDef.noLabel, `btn${state.useRoles === false ? ' primary' : ''}`));
      noBtn.type = 'button';
      yesBtn.addEventListener('click', () => { if (state) { state.useRoles = true; render(); } });
      noBtn.addEventListener('click', () => { if (state) { state.useRoles = false; render(); } });
      choiceRow.append(yesBtn, noBtn);
      body.append(choiceRow);

      if (state.useRoles === true) {
        const picked = [
          ...state.selectedHelpers.map((id) => ({ id, label: state?.helpers.find((h) => h.id === id)?.label || id })),
          ...(state.customHelperEnabled && state.customHelperCommand.trim()
            ? [{ id: state.customHelperCommand.trim().toLowerCase().replace(/[^a-z0-9-]+/g, '-'), label: state.customHelperCommand.trim() }]
            : []),
        ];
        body.append(el('h4', stepDef.suggestionHeading, 'guided-setup-subheading'));
        if (!picked.length) {
          body.append(el('p', 'Pick at least one AI helper on Step 1 to assign jobs.', 'guided-setup-note'));
        } else {
          const grid = el('div', '', 'guided-setup-list');
          for (const job of STARTER_JOBS) {
            const row = el('div', '', 'guided-setup-option');
            const info = el('div', '', 'guided-setup-option-info');
            info.append(el('strong', job.label), el('span', job.description, 'guided-setup-desc'));
            const select = /** @type {HTMLSelectElement} */ (document.createElement('select'));
            select.setAttribute('aria-label', `${job.label} helper`);
            for (const optItem of picked) {
              const opt = document.createElement('option');
              opt.value = optItem.id;
              opt.textContent = optItem.label;
              select.append(opt);
            }
            const currentVal = state.roleAssignments[/** @type {keyof typeof state.roleAssignments} */ (job.id)];
            if (currentVal && picked.some((p) => p.id === currentVal)) select.value = currentVal;
            select.addEventListener('change', () => {
              if (!state) return;
              state.roleAssignments[/** @type {keyof typeof state.roleAssignments} */ (job.id)] = select.value;
            });
            row.append(info, select);
            grid.append(row);
          }
          body.append(grid);
        }
      }
      return;
    }

    if (stepDef.id === 'routing') {
      const choiceRow = el('div', '', 'guided-setup-choice-row');
      const yesBtn = /** @type {HTMLButtonElement} */ (el('button', stepDef.yesLabel, `btn${state.useRouting === true ? ' primary' : ''}`));
      yesBtn.type = 'button';
      const noBtn = /** @type {HTMLButtonElement} */ (el('button', stepDef.noLabel, `btn${state.useRouting === false ? ' primary' : ''}`));
      noBtn.type = 'button';
      yesBtn.addEventListener('click', () => { if (state) { state.useRouting = true; render(); } });
      noBtn.addEventListener('click', () => { if (state) { state.useRouting = false; render(); } });
      choiceRow.append(yesBtn, noBtn);
      body.append(choiceRow);
      return;
    }

    if (stepDef.id === 'skills') {
      const choiceRow = el('div', '', 'guided-setup-choice-row');
      const yesBtn = /** @type {HTMLButtonElement} */ (el('button', stepDef.yesLabel, `btn${state.useSkills === true ? ' primary' : ''}`));
      yesBtn.type = 'button';
      const noBtn = /** @type {HTMLButtonElement} */ (el('button', stepDef.noLabel, `btn${state.useSkills === false ? ' primary' : ''}`));
      noBtn.type = 'button';
      yesBtn.addEventListener('click', () => { if (state) { state.useSkills = true; render(); } });
      noBtn.addEventListener('click', () => { if (state) { state.useSkills = false; render(); } });
      choiceRow.append(yesBtn, noBtn);
      body.append(choiceRow);

      if (state.useSkills === true) {
        const list = el('div', '', 'guided-setup-list');
        const slice = availableSkills.slice(0, 8);
        if (!slice.length) {
          list.append(el('p', 'No extra skills found yet. You can browse skills in Library any time.', 'guided-setup-note'));
        } else {
          for (const skill of slice) {
            const row = el('div', '', 'guided-setup-option');
            const label = el('label', '', 'check guided-setup-check');
            const box = /** @type {HTMLInputElement} */ (document.createElement('input'));
            box.type = 'checkbox';
            box.checked = state.selectedSkills.includes(skill.name);
            box.addEventListener('change', () => {
              if (!state) return;
              if (box.checked) {
                if (!state.selectedSkills.includes(skill.name)) state.selectedSkills.push(skill.name);
              } else {
                state.selectedSkills = state.selectedSkills.filter((n) => n !== skill.name);
              }
            });
            const info = el('span', '', 'guided-setup-option-info');
            info.append(el('strong', skill.name));
            if (skill.summary) info.append(el('span', skill.summary, 'guided-setup-desc'));
            label.append(box, info);
            row.append(label, el('span', skill.source || 'Library', 'guided-setup-tag'));
            list.append(row);
          }
        }
        body.append(list);
      }
      return;
    }

    if (stepDef.id === 'handoffs') {
      return;
    }

    if (stepDef.id === 'shortcuts') {
      const bindings = deps.getKeybindings();
      const table = el('div', '', 'guided-setup-shortcuts');
      for (const def of keybindingDefs) {
        const row = el('div', '', 'guided-setup-shortcut-row');
        const kbd = el('kbd', bindings[def.id] || def.defaultCombo);
        const desc = el('span', def.label.replace(/\bagents\b/gi, 'helpers'));
        row.append(kbd, desc);
        table.append(row);
      }
      body.append(table);
      return;
    }

    if (stepDef.id === 'theme') {
      const grid = el('div', '', 'guided-setup-themes');
      for (const [id, entry] of Object.entries(presets)) {
        const card = /** @type {HTMLButtonElement} */ (el('button', '', `guided-setup-theme-card${state.selectedThemeId === id ? ' is-selected' : ''}`));
        card.type = 'button';
        card.setAttribute('aria-pressed', String(state.selectedThemeId === id));
        const swatch = el('span', '', 'guided-setup-theme-swatch');
        swatch.style.background = entry.colors.background;
        swatch.style.borderColor = entry.colors.phosphor;
        const dot = el('span', '', 'guided-setup-theme-dot');
        dot.style.background = entry.colors.phosphor;
        swatch.append(dot);
        card.append(swatch, el('span', entry.name));
        card.addEventListener('click', () => {
          if (!state) return;
          state.selectedThemeId = id;
          deps.previewTheme(id);
          themePreviewActive = true;
          render();
        });
        grid.append(card);
      }
      body.append(grid);
      return;
    }

    if (stepDef.id === 'layout') {
      body.append(el('p', stepDef.controlsNote, 'guided-setup-note'));
      return;
    }

    if (stepDef.id === 'review') {
      const themeNames = Object.fromEntries(Object.entries(presets).map(([id, t]) => [id, t.name]));
      const items = buildReviewChecklist(state, { themeNames });
      const ul = el('ul', '', 'guided-setup-checklist');
      const manualCards = [];
      for (const id of state.selectedHelpers) {
        const helper = state.helpers.find((h) => h.id === id);
        if (!helper || helper.unsupported || helper.found || helper.ready) continue;
        if (helper.autoInstall && helper.installCommand) {
          const li = el('li', '', 'guided-setup-install-item');
          li.append(
            document.createTextNode(`Install ${helper.label}. This will run: `),
            el('code', helper.installCommand, 'guided-setup-cmd'),
          );
          ul.append(li);
        } else if (!helper.autoInstall) {
          manualCards.push(buildManualInstallCard(helper));
        }
      }
      for (const line of items) ul.append(el('li', line));
      body.append(ul);
      for (const card of manualCards) body.append(card);
    }
  }

  /**
   * @param {HTMLElement} container
   * @param {HTMLDialogElement} dlg
   */
  async function runApply(container, dlg) {
    if (!state || applying) return;
    applying = true;
    finished = false;
    applyAbort = new AbortController();
    const signal = applyAbort.signal;

    try {
      container.replaceChildren();

      const progressList = el('ul', '', 'guided-setup-progress');
      const signInBox = el('div', '', 'guided-setup-signin');
      signInBox.hidden = true;
      container.append(el('p', 'Setting things up for you…', 'guided-setup-text'), progressList, signInBox);

      /** @type {Map<string, HTMLLIElement>} */
      const rows = new Map();
      const updateRow = (/** @type {{ key: string, label: string, status: 'running' | 'done' | 'failed', message?: string, retry?: () => Promise<void> }} */ step) => {
        if (signal.aborted || !dlg.isConnected) return;
        let li = rows.get(step.key);
        if (!li) {
          li = /** @type {HTMLLIElement} */ (el('li', '', 'guided-setup-progress-row'));
          rows.set(step.key, li);
          progressList.append(li);
        }
        li.replaceChildren();
        li.className = `guided-setup-progress-row is-${step.status}`;
        const icon = step.status === 'done' ? '✓' : step.status === 'failed' ? '!' : '…';
        li.append(el('span', icon, 'guided-setup-progress-icon'), el('span', step.label, 'guided-setup-progress-label'));
        if (step.status === 'failed') {
          li.append(el('span', step.message || 'Something went wrong.', 'guided-setup-warning'));
          if (step.retry) {
            const retryBtn = /** @type {HTMLButtonElement} */ (el('button', WIZARD_COPY.tryAgainButton, 'btn btn-compact'));
            retryBtn.type = 'button';
            retryBtn.addEventListener('click', () => { void step.retry?.(); });
            li.append(retryBtn);
          }
        }
      };

      const summary = await applyWizardPlan(state, {
        onboardHelper: (helper, stepOpts) => new Promise((resolve, reject) => {
          let settled = false;
          /** @param {{ ok: boolean, message?: string }} res */
          const finishStep = (res) => {
            if (settled) return;
            settled = true;
            signInBox.hidden = true;
            resolve(res);
          };
          Promise.resolve(deps.onboardHelper(helper, ({ label, onConfirm, onSkip }) => {
            if (settled || signal.aborted) return;
            signInBox.replaceChildren();
            signInBox.hidden = false;
            signInBox.append(el('p', `Sign in to ${label} in the window that just opened.`));
            const actionsRow = el('div', '', 'guided-setup-signin-actions');
            const confirmBtn = /** @type {HTMLButtonElement} */ (el('button', WIZARD_COPY.signedInButton, 'btn primary'));
            confirmBtn.type = 'button';
            confirmBtn.addEventListener('click', async () => {
              confirmBtn.disabled = true;
              try {
                await onConfirm();
              } catch {}
              signInBox.hidden = true;
            });
            const skipBtn = /** @type {HTMLButtonElement} */ (el('button', WIZARD_COPY.skipStepButton, 'btn'));
            skipBtn.type = 'button';
            skipBtn.addEventListener('click', () => {
              try { onSkip?.(); } catch {}
              finishStep({ ok: false, message: `Skipped ${label}. You can add it later in Accounts.` });
            });
            actionsRow.append(confirmBtn, skipBtn);
            signInBox.append(actionsRow);
          }, stepOpts)).then(
            (res) => finishStep(res),
            (err) => {
              if (settled) return;
              settled = true;
              signInBox.hidden = true;
              reject(err);
            },
          );
        }),
        addChatProfile: deps.addChatProfile,
        saveRouting: deps.saveRouting,
        installSkill: deps.installSkill,
        saveTheme: async (themeId) => {
          await deps.saveTheme(themeId);
          themePreviewActive = false;
        },
        onStepUpdate: updateRow,
        stepTimeoutMs: deps.stepTimeoutMs,
        signal,
      });

      if (signal.aborted || !dlg.isConnected || !dlg.open) return;

      applying = false;
      finished = true;
      signInBox.hidden = true;
      const chatDockSkipped = summary.some((s) => s.key.startsWith('chat-') && s.ok && s.docked === false);
      renderDone(container, { chatDockSkipped });
      ensureBodyVisible(dlg, container);
    } catch {
      applying = false;
      if (dlg.isConnected && dlg.open) {
        renderErrorState(dlg);
      }
    } finally {
      applyAbort = null;
    }
  }

  /**
   * @param {HTMLElement} container
   * @param {{ chatDockSkipped?: boolean }} [opts]
   */
  function renderDone(container, opts = {}) {
    const doneWrap = el('div', '', 'guided-setup-done');
    doneWrap.append(el('h3', WIZARD_COPY.doneTitle));
    if (opts.chatDockSkipped) {
      doneWrap.append(el('p', WIZARD_COPY.noChatPaneNote, 'guided-setup-note guided-setup-no-chat-note'));
    }
    const actions = el('div', '', 'guided-setup-done-actions');
    const openProjBtn = /** @type {HTMLButtonElement} */ (el('button', WIZARD_COPY.openProjectButton, 'btn primary'));
    openProjBtn.type = 'button';
    openProjBtn.addEventListener('click', () => {
      closeWizard('completed');
      deps.onOpenProject();
    });
    const closeBtn = /** @type {HTMLButtonElement} */ (el('button', WIZARD_COPY.closeButton, 'btn'));
    closeBtn.type = 'button';
    closeBtn.addEventListener('click', () => closeWizard('completed'));
    actions.append(openProjBtn, closeBtn);
    doneWrap.append(actions);
    container.append(doneWrap);
    openProjBtn.focus();
  }

  function render() {
    if (!state) return;
    const dlg = ensureDialog();
    try {
      const stepDef = WIZARD_COPY.steps[state.step];
      if (!stepDef) throw new Error('Invalid setup step.');
      const shell = el('div', '', 'guided-setup-shell');

      const header = el('header', '', 'guided-setup-head');
      const progress = el('span', `Step ${state.step + 1} of ${TOTAL_STEPS}`, 'guided-setup-progress-text');
      progress.setAttribute('aria-live', 'polite');
      const headActions = el('div', '', 'guided-setup-head-actions');
      const skipLink = /** @type {HTMLButtonElement} */ (el('button', WIZARD_COPY.skipLink, 'guided-setup-skip'));
      skipLink.type = 'button';
      skipLink.addEventListener('click', () => closeWizard('skipped'));
      headActions.append(skipLink, makeHeaderCloseButton());
      header.append(progress, headActions);

      const title = el('h2', stepDef.title, 'guided-setup-title');
      title.id = 'guided-setup-title';

      const body = el('div', '', 'guided-setup-body');
      renderStepBody(body);

      const footer = el('footer', '', 'guided-setup-foot');
      const backBtn = /** @type {HTMLButtonElement} */ (el('button', WIZARD_COPY.backButton, 'btn'));
      backBtn.type = 'button';
      backBtn.disabled = state.step === 0;
      backBtn.addEventListener('click', () => {
        if (!state || state.step === 0) return;
        if (WIZARD_COPY.steps[state.step].id === 'theme') revertThemePreviewIfNeeded();
        state.step -= 1;
        render();
      });

      const isLast = state.step === TOTAL_STEPS - 1;
      const nextBtn = /** @type {HTMLButtonElement} */ (el('button', isLast ? WIZARD_COPY.applyButton : WIZARD_COPY.nextButton, 'btn primary'));
      nextBtn.type = 'button';
      nextBtn.addEventListener('click', () => {
        if (!state) return;
        if (!isLast) {
          state.step += 1;
          render();
        } else {
          footer.hidden = true;
          skipLink.hidden = true;
          void runApply(body, dlg);
        }
      });

      footer.append(backBtn, nextBtn);
      shell.append(header, title, body, footer);
      dlg.replaceChildren(shell);
      if (!dlg.open) dlg.showModal();
      nextBtn.focus();
      ensureBodyVisible(dlg, body);
    } catch {
      renderErrorState(dlg);
    }
  }

  return {
    async open() {
      applying = false;
      finished = false;
      themePreviewActive = false;
      previousFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
      const [helpers, skills] = await Promise.all([
        deps.loadHelpers().catch(() => []),
        deps.loadSkills().catch(() => []),
      ]);
      availableSkills = Array.isArray(skills) ? skills : [];
      state = createInitialWizardState({
        helpers,
        currentThemeId: deps.getCurrentThemeId(),
      });
      render();
    },
    close() {
      closeWizard(finished ? 'completed' : 'skipped');
    },
    isFinished() { return finished; },
  };
}
