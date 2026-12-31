// @ts-check

import {
  CHAT_CHOICES,
  GIT_NOT_FOUND_FALLBACK_PREFIX,
  INSTALL_RECHECK_INTERVAL_MS,
  INSTALL_RECHECK_WINDOW_MS,
  PROGRESS_MASCOT_SIZE_PX,
  SKILLS_NO_AGENT_NOTE,
  STARTER_JOBS,
  TOTAL_STEPS,
  WIZARD_COPY,
  applyWizardPlan,
  buildByHelperSummary,
  buildChoiceConfirmation,
  buildRemainingSetupItems,
  buildReviewChecklist,
  HC_DOWNLOAD_URL,
  SKILL_PACK_OPTIONS,
  canInstallSkillPacks,
  canShowSkillsChoice,
  computeMascotProgress,
  countPlannedWizardSteps,
  createInitialWizardState,
  formatFinishTitle,
  getJobSuggestionReason,
  isOptionalOnboardHelper,
  normalizeHelperOption,
  normalizeHelpers,
  partitionWizardSkills,
  pollUntilDetected,
  readySelectedHelpers,
  skipGitStep,
  skipHcStep,
  suggestRoleAssignments,
  suggestRoleLists,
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
 *   loadSkills: () => Promise<Array<{ name: string, source: string, summary?: string, installed?: string[], eligible?: string[], detected?: string[] }>>,
 *   loadGitStatus?: () => Promise<{ available: boolean, version?: string | null }>,
 *   installGit?: () => Promise<{ available: boolean, version?: string | null }>,
 *   installGitAuto?: (opts?: { signal?: AbortSignal, onPhase?: (phase: string) => void }) => Promise<{ ok: boolean, message?: string, details?: string }>,
 *   recheckGit?: () => Promise<{ available: boolean, version?: string | null }>,
 *   loadHcStatus?: () => Promise<{ available: boolean, version?: string | null }>,
 *   recheckHc?: () => Promise<{ available: boolean, version?: string | null }>,
 *   openHcUpdates?: () => void,
 *   signInAgent?: (agent: { id: string, label: string }) => Promise<{ ok?: boolean, mode?: 'browser' | 'terminal', commandText?: string } | void>,
 *   pollAgentSignInStatuses?: () => Promise<Array<{ id: string, label?: string, installed?: boolean, found?: boolean, ready?: boolean, unsupported?: boolean, signInState?: string, signIn?: any }>>,
 *   signInPollMs?: number,
 *   installRecheckWindowMs?: number,
 *   installRecheckIntervalMs?: number,
 *   autoAdvanceDelayMs?: number,
 *   getKeybindings: () => Record<string, string>,
 *   getCurrentThemeId: () => string,
 *   previewTheme: (themeId: string) => void,
 *   saveTheme: (themeId: string) => Promise<void>,
 *   onboardHelper?: (
 *     helper: { id: string, label: string, catalogId: string | null, customBinary?: string },
 *     onSignInPrompt: (info: { label: string, signInMode?: 'browser' | 'terminal', onConfirm: () => Promise<void>, onSkip?: () => void, onReopen?: () => Promise<void> | void, onLater?: () => void }) => void,
 *     opts?: { signal?: AbortSignal, onPhase?: (phase: string) => void },
 *   ) => Promise<{ ok: boolean, message?: string, details?: string, pending?: boolean, skipped?: boolean, activeRun?: any }>,
 *   installHelper?: (
 *     helper: { id: string, label: string, catalogId: string | null, customBinary?: string },
 *     opts?: { signal?: AbortSignal, onPhase?: (phase: string) => void },
 *   ) => Promise<{ ok: boolean, message?: string, details?: string, activeRun?: any }>,
 *   connectHelper?: (
 *     helper: { id: string, label: string, catalogId: string | null, customBinary?: string },
 *     onSignInPrompt: (info: { label: string, signInMode?: 'browser' | 'terminal', onConfirm: () => Promise<void>, onSkip?: () => void, onReopen?: () => Promise<void> | void, onLater?: () => void }) => void,
 *     opts?: { signal?: AbortSignal, onPhase?: (phase: string) => void },
 *   ) => Promise<{ ok: boolean, message?: string, details?: string, pending?: boolean, skipped?: boolean, activeRun?: any }>,
 *   cancelOnboardingRun?: (runId: string) => Promise<any>,
 *   openLogFolder?: (filePath?: string | null) => Promise<any>,
 *   getHandbookPath?: () => Promise<string> | string,
 *   openHandbookFolder?: () => Promise<any>,
 *   openGuide?: () => void,
 *   copyDetails?: (text: string) => Promise<boolean> | boolean,
 *   addChatProfile: (chat: { provider: string, label: string, tier: 'free' | 'paid', role: string }) => Promise<{ docked?: boolean } | void>,
 *   openAgents?: (agents: Array<{ id: string, approvalMode?: string }>) => Promise<any>,
 *   saveRouting: (routes: Record<string, string[]>) => Promise<void>,
 *   installSkillPacks?: (packs: string[]) => Promise<{ ok?: boolean, unrecoverable?: boolean, message?: string, details?: string } | void>,
 *   installSkill: (skillName: string, helpers: string[]) => Promise<{ ok?: boolean, skipped?: boolean, unrecoverable?: boolean, chooseAgents?: boolean, message?: string, details?: string } | void>,
 *   canPickFolder?: boolean,
 *   openFolder?: () => Promise<boolean>,
 *   newProject?: () => Promise<boolean>,
 *   startHistory?: () => Promise<any>,
 *   onOpenProject: () => void,
 *   onComplete?: (status: 'completed' | 'skipped') => void,
 *   stepTimeoutMs?: number,
 *   installTimeoutMs?: number,
 * }} deps
 */
export function createGuidedSetup(deps) {
  /** @type {HTMLDialogElement | null} */
  let dialog = null;
  /** @type {ReturnType<typeof createInitialWizardState> | null} */
  let state = null;
  /** @type {Array<{ name: string, source: string, summary?: string, installed?: string[], eligible?: string[], detected?: string[] }>} */
  let availableSkills = [];
  let applying = false;
  let finished = false;
  let themePreviewActive = false;
  /** @type {HTMLElement | null} */
  let previousFocus = null;
  /** @type {AbortController | null} */
  let applyAbort = null;
  /** @type {ReturnType<typeof setInterval> | null} */
  let elapsedTimer = null;
  /** @type {ReturnType<typeof setInterval> | null} */
  let signInPollTimer = null;
  /** @type {ReturnType<typeof setTimeout> | null} */
  let autoAdvanceTimer = null;
  /** @type {AbortController | null} */
  let recheckAbort = null;
  /** @type {((event: Event) => void) | null} */
  let agentsChangedListener = null;
  /** @type {AbortController | null} */
  let helperActionAbort = null;
  let helperActionNote = '';

  function stopSignInPollTimer() {
    if (signInPollTimer) {
      clearInterval(signInPollTimer);
      signInPollTimer = null;
    }
  }

  function stopAutoAdvanceTimer() {
    if (autoAdvanceTimer) {
      clearTimeout(autoAdvanceTimer);
      autoAdvanceTimer = null;
    }
  }

  function abortRecheck() {
    if (recheckAbort) {
      recheckAbort.abort();
      recheckAbort = null;
    }
  }

  function detachAgentsChangedListener() {
    if (agentsChangedListener && typeof window !== 'undefined') {
      window.removeEventListener('jackalope:agents-changed', agentsChangedListener);
      agentsChangedListener = null;
    }
  }

  function attachAgentsChangedListener() {
    detachAgentsChangedListener();
    if (typeof window === 'undefined') return;
    agentsChangedListener = () => {
      if (!state || !dialog?.isConnected || !dialog.open) return;
      void Promise.all([
        deps.loadHelpers().catch(() => null),
        deps.loadSkills().catch(() => null),
      ]).then(([refreshedHelpers, refreshedSkills]) => {
        if (!state || !dialog?.isConnected || !dialog.open) return;
        if (Array.isArray(refreshedHelpers)) {
          state.helpers = normalizeHelpers(refreshedHelpers);
          for (const h of state.helpers) {
            if (h.found && !h.unsupported && !isOptionalOnboardHelper(h.id) && !state.selectedHelpers.includes(h.id)) {
              state.selectedHelpers.push(h.id);
            }
          }
          syncRoleSuggestions();
        }
        if (Array.isArray(refreshedSkills)) {
          availableSkills = refreshedSkills;
          state.skillsCatalog = availableSkills;
          state.detectedSkillAgents = [...new Set(availableSkills.flatMap((s) => (Array.isArray(s.detected) ? s.detected : [])))];
        }
        if (!applying && !finished) render();
      });
    };
    window.addEventListener('jackalope:agents-changed', agentsChangedListener);
  }

  function stopElapsedTimer() {
    if (elapsedTimer) {
      clearInterval(elapsedTimer);
      elapsedTimer = null;
    }
  }

  /** @param {number} ms */
  function formatElapsed(ms) {
    const secs = Math.max(0, Math.floor(ms / 1000));
    const mins = Math.floor(secs / 60);
    const rem = secs % 60;
    return `${mins}:${String(rem).padStart(2, '0')}`;
  }

  /** @param {string} text */
  async function copyTextSafe(text) {
    if (typeof deps.copyDetails === 'function') {
      try { return Boolean(await deps.copyDetails(text)); } catch {}
    }
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(text);
        return true;
      }
    } catch {}
    return false;
  }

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
    stopElapsedTimer();
    stopSignInPollTimer();
    stopAutoAdvanceTimer();
    abortRecheck();
    detachAgentsChangedListener();
    if (applyAbort) {
      applyAbort.abort();
      applyAbort = null;
    }
    if (helperActionAbort) {
      helperActionAbort.abort();
      helperActionAbort = null;
    }
    helperActionNote = '';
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
    const picked = readySelectedHelpers(state);
    state.roleAssignments = suggestRoleAssignments(picked);
    state.roleLists = suggestRoleLists(picked);
  }

  /**
   * Connect or install a helper on the first wizard step so later steps can recommend from what is actually ready.
   * @param {ReturnType<typeof normalizeHelperOption>} helper
   * @param {'connect' | 'install'} mode
   */
  async function runHelperAction(helper, mode) {
    if (!state || helperActionAbort) return;
    const action = mode === 'connect' ? deps.connectHelper : deps.installHelper;
    if (typeof action !== 'function') return;
    const controller = new AbortController();
    helperActionAbort = controller;
    helperActionNote = mode === 'connect'
      ? (helper.id === 'muse-cli'
        ? 'Connecting muse.ai (unofficial). Sign in at muse.ai in the browser window that opens; Jackalope copies that login and never types your password.'
        : helper.id === 'muse'
          ? `Connecting ${helper.label}… Sign in on Meta’s page. Jackalope never types your password.`
          : `Connecting ${helper.label}…`)
      : `Installing ${helper.label}…`;
    render();
    try {
      const result = await action(helper, {
        signal: controller.signal,
        onNeedsUser: (message) => {
          if (controller.signal.aborted) return;
          helperActionNote = message;
          render();
        },
      });
      if (helperActionAbort !== controller) return;
      helperActionAbort = null;
      if (controller.signal.aborted) return;
      if (result?.ok === false) {
        helperActionNote = result.message || `Could not ${mode} ${helper.label}.`;
        render();
        return;
      }
      const refreshed = await deps.loadHelpers().catch(() => null);
      if (Array.isArray(refreshed) && state) {
        state.helpers = normalizeHelpers(refreshed);
        const match = state.helpers.find((h) => h.id === helper.id);
        if (match) {
          match.found = true;
          match.ready = true;
        }
        if (!state.selectedHelpers.includes(helper.id)) state.selectedHelpers.push(helper.id);
        syncRoleSuggestions();
      }
      helperActionNote = '';
      render();
    } catch (error) {
      if (helperActionAbort !== controller) return;
      helperActionAbort = null;
      helperActionNote = error instanceof Error ? error.message : String(error);
      render();
    }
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
    const fallbackEl = el('p', '', 'guided-setup-note');
    fallbackEl.hidden = true;
    const startAutoRecheck = async () => {
      abortRecheck();
      recheckAbort = new AbortController();
      const ctrl = recheckAbort;
      fallbackEl.hidden = false;
      fallbackEl.textContent = `Checking for ${helper.label} automatically...`;
      const found = await pollUntilDetected(async () => {
        const refreshed = await deps.loadHelpers().catch(() => []);
        if (!Array.isArray(refreshed)) return false;
        const normalized = normalizeHelpers(refreshed);
        const match = normalized.find((h) => h.id === helper.id && h.found && !h.unsupported);
        return match ? { found: true, helpers: normalized } : false;
      }, {
        windowMs: deps.installRecheckWindowMs ?? INSTALL_RECHECK_WINDOW_MS,
        intervalMs: deps.installRecheckIntervalMs ?? INSTALL_RECHECK_INTERVAL_MS,
        signal: ctrl.signal,
      });
      if (ctrl.signal.aborted || !state || !dialog?.isConnected) return;
      if (found.detected && Array.isArray(found.result?.helpers)) {
        state.helpers = found.result.helpers;
        for (const h of state.helpers) {
          if (h.found && !h.unsupported && !isOptionalOnboardHelper(h.id) && !state.selectedHelpers.includes(h.id)) {
            state.selectedHelpers.push(h.id);
          }
        }
        syncRoleSuggestions();
        render();
      } else {
        fallbackEl.replaceChildren(
          document.createTextNode(`We couldn't find ${helper.label} yet. If you installed it another way, `),
        );
        const retryLink = /** @type {HTMLButtonElement} */ (el('button', 'click here.', 'guided-setup-fallback-link'));
        retryLink.type = 'button';
        retryLink.addEventListener('click', () => { void startAutoRecheck(); });
        fallbackEl.append(retryLink);
      }
    };
    const link = safeExternalLink(helper.docsUrl, `Install ${helper.label} (official page)`);
    if (link) {
      link.addEventListener('click', () => { void startAutoRecheck(); });
      row.append(link);
    }
    card.append(row, fallbackEl);
    return card;
  }

  /** @returns {Array<any>} */
  function activeSteps() {
    const steps = [...WIZARD_COPY.steps];
    const extras = [];
    if (state?.showGitStep) extras.push(WIZARD_COPY.gitStep);
    if (state?.showHcStep) extras.push(WIZARD_COPY.hcStep);
    const project = steps[0];
    return project?.id === 'project' ? [project, ...extras, ...steps.slice(1)] : [...extras, ...steps];
  }

  /** @param {HTMLElement} body */
  function renderSkillPacks(body) {
    body.append(el('p', 'Workflow skill packs are optional and highly recommended. Untick any you do not want. Each one is downloaded from GitHub with your agent\u2019s own installer, only where it is missing.', 'guided-setup-text'));
    const list = el('div', '', 'guided-setup-list');
    for (const pack of SKILL_PACK_OPTIONS) {
      const row = el('div', '', 'guided-setup-option');
      const label = el('label', '', 'check guided-setup-check');
      const box = /** @type {HTMLInputElement} */ (document.createElement('input'));
      box.type = 'checkbox';
      box.checked = state.skillPacks.includes(pack.id);
      box.addEventListener('change', () => {
        if (!state) return;
        state.skillPacks = SKILL_PACK_OPTIONS.map((p) => p.id).filter((id) => (id === pack.id ? box.checked : state.skillPacks.includes(id)));
      });
      const info = el('span', '', 'guided-setup-option-info');
      info.append(el('strong', pack.label), el('span', pack.summary, 'guided-setup-desc'));
      label.append(box, info);
      row.append(label, el('span', pack.source, 'guided-setup-tag'));
      list.append(row);
    }
    body.append(list);
  }

  /** @param {HTMLElement} body */
  function renderStepBody(body) {
    if (!state) return;
    const stepDef = activeSteps()[state.step];
    const offerPacks = stepDef.id === 'skills' && Boolean(deps.installSkillPacks) && canInstallSkillPacks(state);
    if (offerPacks) renderSkillPacks(body);
    if (stepDef.id === 'skills' && !canShowSkillsChoice(state.helpers, availableSkills)) {
      if (offerPacks) return;
      body.append(el('p', SKILLS_NO_AGENT_NOTE, 'guided-setup-text guided-setup-skills-note'));
      return;
    }
    body.append(el('p', stepDef.text, 'guided-setup-text'));

    if (stepDef.id === 'project') {
      const row = el('div', '', 'guided-setup-choice-row');
      const pickLabel = deps.canPickFolder ? (stepDef.openFolder || 'Open a folder') : (stepDef.useFolder || 'Use this folder');
      const openBtn = /** @type {HTMLButtonElement} */ (el('button', pickLabel, 'btn primary'));
      openBtn.type = 'button';
      openBtn.id = 'guided-setup-open-folder';
      openBtn.addEventListener('click', async () => {
        if (!state) return;
        const ok = deps.canPickFolder
          ? await deps.openFolder?.().catch(() => false)
          : true;
        if (!ok) return;
        if (state.keepHistory) await deps.startHistory?.().catch(() => {});
        state.step += 1;
        render();
      });
      const newBtn = /** @type {HTMLButtonElement} */ (el('button', stepDef.newProject || 'New project', 'btn'));
      newBtn.type = 'button';
      newBtn.id = 'guided-setup-new-project';
      newBtn.addEventListener('click', async () => {
        if (!state) return;
        const ok = await deps.newProject?.().catch(() => false);
        if (!ok) return;
        if (state.keepHistory) await deps.startHistory?.().catch(() => {});
        state.step += 1;
        render();
      });
      row.append(openBtn, newBtn);
      const history = el('label', '', 'check guided-setup-check');
      const historyBox = /** @type {HTMLInputElement} */ (document.createElement('input'));
      historyBox.type = 'checkbox';
      historyBox.id = 'guided-setup-history';
      historyBox.checked = state.keepHistory !== false;
      historyBox.addEventListener('change', () => { if (state) state.keepHistory = historyBox.checked; });
      history.append(historyBox, el('span', stepDef.historyTick || ''));
      body.append(row, history);
      return;
    }

    if (stepDef.id === 'hc') {
      if (state.hcAvailable) {
        body.append(el('p', stepDef.installedText, 'guided-setup-confirm'));
        return;
      }
      const actionsRow = el('div', '', 'guided-setup-manual-actions');
      const downloadBtn = /** @type {HTMLButtonElement} */ (el('button', stepDef.downloadButton, 'btn btn-compact primary'));
      downloadBtn.type = 'button';
      downloadBtn.addEventListener('click', () => {
        if (typeof deps.openHcUpdates === 'function') deps.openHcUpdates();
        else window.open(HC_DOWNLOAD_URL, '_blank', 'noopener,noreferrer');
      });
      const checkBtn = /** @type {HTMLButtonElement} */ (el('button', stepDef.checkAgainButton, 'btn btn-compact'));
      checkBtn.type = 'button';
      const statusNote = el('p', '', 'guided-setup-note');
      statusNote.setAttribute('aria-live', 'polite');
      checkBtn.addEventListener('click', async () => {
        checkBtn.disabled = true;
        statusNote.textContent = 'Checking for herdr-core…';
        try {
          const next = await (deps.recheckHc || deps.loadHcStatus)?.();
          if (state && next?.available) {
            state.hcAvailable = true;
            render();
            return;
          }
          statusNote.textContent = 'herdr-core is still not installed.';
        } finally {
          checkBtn.disabled = false;
        }
      });
      actionsRow.append(downloadBtn, checkBtn);
      body.append(actionsRow, statusNote, el('p', stepDef.skipNote, 'guided-setup-note'));
      return;
    }

    if (stepDef.id === 'git') {
      if (state.gitAvailable) {
        body.append(el('p', stepDef.installedText, 'guided-setup-confirm'));
      } else {
        const actionsRow = el('div', '', 'guided-setup-manual-actions');
        const statusNote = el('p', '', 'guided-setup-note');
        statusNote.hidden = true;
        statusNote.setAttribute('aria-live', 'polite');

        const advanceAfterGitDetected = () => {
          if (!state || !dialog?.isConnected) return;
          state.gitAvailable = true;
          statusNote.hidden = false;
          statusNote.className = 'guided-setup-confirm';
          statusNote.textContent = stepDef.installedText;
          stopAutoAdvanceTimer();
          const delay = typeof deps.autoAdvanceDelayMs === 'number' ? deps.autoAdvanceDelayMs : 900;
          if (delay <= 0) {
            state.step += 1;
            render();
          } else {
            autoAdvanceTimer = setTimeout(() => {
              autoAdvanceTimer = null;
              if (!state || !dialog?.isConnected || !dialog.open) return;
              if (activeSteps()[state.step]?.id === 'git') {
                state.step += 1;
                render();
              }
            }, delay);
          }
        };

        const runGitAutoRecheck = async () => {
          abortRecheck();
          recheckAbort = new AbortController();
          const ctrl = recheckAbort;
          statusNote.hidden = false;
          statusNote.className = 'guided-setup-note';
          statusNote.textContent = 'Checking for Git...';
          const polled = await pollUntilDetected(
            () => (deps.recheckGit ? deps.recheckGit() : Promise.resolve({ available: false })),
            {
              windowMs: deps.installRecheckWindowMs ?? INSTALL_RECHECK_WINDOW_MS,
              intervalMs: deps.installRecheckIntervalMs ?? INSTALL_RECHECK_INTERVAL_MS,
              signal: ctrl.signal,
            },
          );
          if (ctrl.signal.aborted || !state || !dialog?.isConnected) return;
          if (polled.detected) {
            advanceAfterGitDetected();
            return;
          }
          statusNote.hidden = false;
          statusNote.className = 'guided-setup-note';
          statusNote.replaceChildren(document.createTextNode(GIT_NOT_FOUND_FALLBACK_PREFIX));
          const retryLink = /** @type {HTMLButtonElement} */ (el('button', 'click here.', 'guided-setup-fallback-link'));
          retryLink.type = 'button';
          retryLink.addEventListener('click', () => { void runGitAutoRecheck(); });
          statusNote.append(retryLink);
        };

        const installBtn = /** @type {HTMLButtonElement} */ (el('button', stepDef.installButton, 'btn btn-compact primary'));
        installBtn.type = 'button';
        installBtn.addEventListener('click', async () => {
          installBtn.disabled = true;
          statusNote.hidden = false;
          statusNote.className = 'guided-setup-note';
          statusNote.textContent = 'Installing Git...';
          try {
            const next = await deps.installGit?.();
            if (state && next?.available) {
              advanceAfterGitDetected();
            } else {
              await runGitAutoRecheck();
            }
          } finally {
            installBtn.disabled = false;
          }
        });
        actionsRow.append(installBtn);
        body.append(actionsRow, statusNote, el('p', stepDef.skipNote, 'guided-setup-note'));
      }
      return;
    }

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
        if (helper.id === 'muse-cli') {
          info.append(el('span', helper.planNote || stepDef.unofficialNote, 'guided-setup-note'));
        }
        const tag = el(
          'span',
          helper.unsupported ? 'Not supported' : (helper.found ? stepDef.foundTag : stepDef.notInstalledTag),
          `guided-setup-tag${helper.found ? ' is-found' : ''}`,
        );
        label.append(box, info);
        row.append(label, tag);
        const museConnect = helper.id === 'muse' || helper.id === 'muse-cli';
        const canConnect = museConnect && (helper.found || helper.autoInstall) && typeof deps.connectHelper === 'function';
        const canInstall = !museConnect && !helper.found && helper.autoInstall && typeof deps.installHelper === 'function';
        if (!helper.unsupported && (canConnect || canInstall)) {
          const actionLabel = museConnect ? 'Connect' : 'Install';
          const actionBtn = /** @type {HTMLButtonElement} */ (el('button', actionLabel, 'btn btn-compact'));
          actionBtn.type = 'button';
          actionBtn.disabled = Boolean(helperActionAbort);
          actionBtn.addEventListener('click', () => { void runHelperAction(helper, museConnect ? 'connect' : 'install'); });
          row.append(actionBtn);
        }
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

      const dotRow = el('div', '', 'guided-setup-option');
      const dotLabel = el('label', '', 'check guided-setup-check');
      const dotBox = /** @type {HTMLInputElement} */ (document.createElement('input'));
      dotBox.type = 'checkbox';
      dotBox.id = 'guided-setup-dot';
      dotBox.checked = Boolean(state.selectedDot);
      dotBox.addEventListener('change', () => { if (state) state.selectedDot = dotBox.checked; });
      const dotInfo = el('span', '', 'guided-setup-option-info');
      dotInfo.append(el('strong', stepDef.dotLabel || 'OpenAI Dot'), el('span', stepDef.dotDescription || 'Needs Codex installed and signed in. Opens a Codex pane with the Dot option.', 'guided-setup-desc'));
      dotLabel.append(dotBox, dotInfo);
      dotRow.append(dotLabel);
      list.append(dotRow);

      if (helperActionNote) {
        const note = el('p', helperActionNote, 'guided-setup-note');
        note.setAttribute('role', 'status');
        body.append(list, note);
      } else {
        body.append(list);
      }
      if (helperActionAbort) {
        const cancelBtn = /** @type {HTMLButtonElement} */ (el('button', 'Cancel connection', 'btn btn-compact'));
        cancelBtn.type = 'button';
        cancelBtn.addEventListener('click', () => {
          helperActionAbort?.abort();
          helperActionAbort = null;
          helperActionNote = 'Connection canceled.';
          render();
        });
        body.append(cancelBtn);
      }
      return;
    }

    /**
     * Build a Yes/No choice button pair with aria-pressed, visible selected state,
     * and one-sentence confirmation directly underneath.
     * @param {{
     *   yesLabel?: string,
     *   noLabel?: string,
     *   value: boolean | null,
     *   onPick: (val: boolean) => void,
     *   stepId: string,
     * }} opts
     */
    const appendChoiceButtons = ({ yesLabel = 'Yes', noLabel = 'No', value, onPick, stepId }) => {
      const choiceRow = el('div', '', 'guided-setup-choice-row');
      choiceRow.setAttribute('role', 'group');
      const yesBtn = /** @type {HTMLButtonElement} */ (el('button', yesLabel, `btn guided-setup-choice${value === true ? ' is-selected' : ''}`));
      yesBtn.type = 'button';
      yesBtn.setAttribute('aria-pressed', String(value === true));
      const noBtn = /** @type {HTMLButtonElement} */ (el('button', noLabel, `btn guided-setup-choice${value === false ? ' is-selected' : ''}`));
      noBtn.type = 'button';
      noBtn.setAttribute('aria-pressed', String(value === false));
      yesBtn.addEventListener('click', () => { onPick(true); render({ focusNext: true, pulseNext: true }); });
      noBtn.addEventListener('click', () => { onPick(false); render({ focusNext: true, pulseNext: true }); });
      choiceRow.append(yesBtn, noBtn);
      body.append(choiceRow);

      const confirmation = state ? buildChoiceConfirmation(stepId, state) : '';
      if (confirmation) {
        const confirmEl = el('p', confirmation, 'guided-setup-confirm');
        confirmEl.setAttribute('aria-live', 'polite');
        body.append(confirmEl);
      }
    };

    if (stepDef.id === 'chats') {
      appendChoiceButtons({
        yesLabel: stepDef.yesLabel,
        noLabel: stepDef.noLabel,
        value: state.useChats,
        onPick: (val) => { if (state) state.useChats = val; },
        stepId: 'chats',
      });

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
      appendChoiceButtons({
        yesLabel: stepDef.yesLabel,
        noLabel: stepDef.noLabel,
        value: state.useWorkflow,
        onPick: (val) => { if (state) state.useWorkflow = val; },
        stepId: 'workflows',
      });
      body.append(el('p', stepDef.note, 'guided-setup-note'));
      return;
    }

    if (stepDef.id === 'roles' && !state.rolesSubScreen) {
      appendChoiceButtons({
        yesLabel: stepDef.yesLabel,
        noLabel: stepDef.noLabel,
        value: state.useRoles,
        onPick: (val) => {
          if (!state) return;
          state.useRoles = val;
          if (!val) state.rolesSubScreen = false;
        },
        stepId: 'roles',
      });
      return;
    }

    if (stepDef.id === 'roles' && state.rolesSubScreen) {
      const picked = [
        ...state.selectedHelpers.map((id) => ({ id, label: state?.helpers.find((h) => h.id === id)?.label || id })),
        ...(state.customHelperEnabled && state.customHelperCommand.trim()
          ? [{ id: state.customHelperCommand.trim().toLowerCase().replace(/[^a-z0-9-]+/g, '-'), label: state.customHelperCommand.trim() }]
          : []),
      ];
      if (!picked.length) {
        body.append(el('p', 'Pick at least one AI helper on Step 1 to assign jobs.', 'guided-setup-note'));
        return;
      }
      const pickedIds = picked.map((p) => p.id);
      const suggested = suggestRoleAssignments(pickedIds);
      const grid = el('div', '', 'guided-setup-list');

      for (const job of STARTER_JOBS) {
        const jobKey = /** @type {'planner' | 'explorer' | 'builder' | 'reviewer'} */ (job.id);
        let list = (state.roleLists[jobKey] ?? []).filter((id) => pickedIds.includes(id));
        if (!list.length && suggested[jobKey]) list = [suggested[jobKey]];
        state.roleLists[jobKey] = list;
        state.roleAssignments[jobKey] = list[0] || '';

        const row = el('div', '', 'guided-setup-option guided-setup-role-row');
        const info = el('div', '', 'guided-setup-option-info');
        info.append(el('strong', job.label), el('span', job.description, 'guided-setup-desc'));
        const reason = getJobSuggestionReason(jobKey, list[0] || '', picked, suggested);
        if (reason) info.append(el('span', reason, 'guided-setup-reason'));

        const controls = el('div', '', 'guided-setup-role-controls');
        list.forEach((selectedId, idx) => {
          const slotWrap = el('div', '', 'guided-setup-role-slot');
          const select = /** @type {HTMLSelectElement} */ (document.createElement('select'));
          select.setAttribute('aria-label', idx === 0 ? `${job.label} helper` : `${job.label} backup ${idx}`);
          const usedEarlier = new Set(list.slice(0, idx));
          for (const optItem of picked) {
            if (usedEarlier.has(optItem.id)) continue;
            const opt = document.createElement('option');
            opt.value = optItem.id;
            opt.textContent = optItem.label;
            select.append(opt);
          }
          select.value = selectedId;
          select.addEventListener('change', () => {
            if (!state) return;
            const nextList = [...state.roleLists[jobKey]];
            nextList[idx] = select.value;
            // Deduplicate any later backup slots that matched the new pick
            state.roleLists[jobKey] = [...new Set(nextList)];
            state.roleAssignments[jobKey] = state.roleLists[jobKey][0] || '';
            render();
          });
          slotWrap.append(select);
          if (idx > 0) {
            const removeBtn = /** @type {HTMLButtonElement} */ (el('button', '×', 'btn btn-icon btn-compact'));
            removeBtn.type = 'button';
            removeBtn.setAttribute('aria-label', `Remove ${job.label} backup ${idx}`);
            removeBtn.addEventListener('click', () => {
              if (!state) return;
              state.roleLists[jobKey] = state.roleLists[jobKey].filter((_, i) => i !== idx);
              state.roleAssignments[jobKey] = state.roleLists[jobKey][0] || '';
              render();
            });
            slotWrap.append(removeBtn);
          }
          controls.append(slotWrap);
        });

        const remaining = picked.filter((p) => !list.includes(p.id));
        if (list.length < 3 && remaining.length > 0) {
          const addBackupBtn = /** @type {HTMLButtonElement} */ (el('button', '+ Add a backup', 'guided-setup-add-backup'));
          addBackupBtn.type = 'button';
          addBackupBtn.addEventListener('click', () => {
            if (!state) return;
            const nextPick = picked.find((p) => !state?.roleLists[jobKey].includes(p.id));
            if (!nextPick) return;
            state.roleLists[jobKey] = [...state.roleLists[jobKey], nextPick.id].slice(0, 3);
            render();
          });
          controls.append(addBackupBtn);
        }

        row.append(info, controls);
        grid.append(row);
      }
      body.append(grid);

      if (picked.length >= 2 && state.roleLists.reviewer[0] && state.roleLists.reviewer[0] === state.roleLists.builder[0]) {
        body.append(el('p', 'A different helper checking the work catches more mistakes', 'guided-setup-tip'));
      }

      const byHelperBox = el('div', '', 'guided-setup-by-helper');
      byHelperBox.append(el('strong', 'By helper', 'guided-setup-by-helper-title'));
      for (const item of buildByHelperSummary(picked, state.roleLists)) {
        byHelperBox.append(el('p', item.text, 'guided-setup-note'));
      }
      body.append(byHelperBox);
      return;
    }

    if (stepDef.id === 'routing') {
      appendChoiceButtons({
        yesLabel: stepDef.yesLabel,
        noLabel: stepDef.noLabel,
        value: state.useRouting,
        onPick: (val) => { if (state) state.useRouting = val; },
        stepId: 'routing',
      });
      return;
    }

    if (stepDef.id === 'skills') {
      const { installable, unavailable } = partitionWizardSkills(
        availableSkills,
        state.helpers,
        state.detectedSkillAgents,
      );
      const installableNames = new Set(installable.map((s) => s.name));
      state.selectedSkills = state.selectedSkills.filter((n) => installableNames.has(n));

      if (!installable.length) {
        body.append(el('p', 'None of the available skills need installing for your detected agents.', 'guided-setup-note'));
        if (unavailable.length) {
          const list = el('div', '', 'guided-setup-list');
          for (const skill of unavailable.slice(0, 8)) {
            const row = el('div', '', 'guided-setup-option is-unavailable');
            const info = el('span', '', 'guided-setup-option-info');
            info.append(el('strong', skill.name));
            if (skill.summary) info.append(el('span', skill.summary, 'guided-setup-desc'));
            row.append(info, el('span', skill.unavailableReason || 'Not available for your agents', 'guided-setup-tag'));
            list.append(row);
          }
          body.append(list);
        }
        return;
      }

      appendChoiceButtons({
        yesLabel: stepDef.yesLabel,
        noLabel: stepDef.noLabel,
        value: state.useSkills,
        onPick: (val) => { if (state) state.useSkills = val; },
        stepId: 'skills',
      });

      if (state.useSkills === true) {
        const list = el('div', '', 'guided-setup-list');
        const slice = installable.slice(0, 8);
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
          const agentTag = skill.eligibleAgents?.length
            ? `For ${skill.eligibleAgents.join(', ')}`
            : (skill.source || 'Library');
          row.append(label, el('span', agentTag, 'guided-setup-tag'));
          list.append(row);
        }
        for (const skill of unavailable.slice(0, 8)) {
          const row = el('div', '', 'guided-setup-option is-unavailable');
          const info = el('span', '', 'guided-setup-option-info');
          info.append(el('strong', skill.name));
          if (skill.summary) info.append(el('span', skill.summary, 'guided-setup-desc'));
          row.append(info, el('span', skill.unavailableReason || 'Not available for your agents', 'guided-setup-tag'));
          list.append(row);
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
      const remaining = buildRemainingSetupItems(state);
      if (remaining.length) {
        body.append(el('p', 'Still left for you:', 'guided-setup-subheading'));
        const left = el('ul', '', 'guided-setup-checklist');
        for (const line of remaining) left.append(el('li', line));
        body.append(left);
      }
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
      stopElapsedTimer();
      stopSignInPollTimer();

      // Single heading line above the progress bar (no duplicate "Here's what I'll set up" + "Setting things up...")
      const titleEl = dlg.querySelector('#guided-setup-title');
      if (titleEl) titleEl.textContent = WIZARD_COPY.applyHeading;

      const useInstallOnly = typeof deps.installHelper === 'function' && typeof deps.connectHelper !== 'function';
      const useSplit = typeof deps.installHelper === 'function' && typeof deps.connectHelper === 'function';
      const includeGitInstall = Boolean(state.showGitStep && !state.gitAvailable && !state.gitSkipped && typeof deps.installGitAuto === 'function');
      const plannedTotal = countPlannedWizardSteps(state, {
        splitAgentSteps: useSplit,
        includeGitInstall,
      });
      const overallWrap = el('div', '', 'guided-setup-overall');
      const overallText = el('span', plannedTotal > 0 ? `0 of ${plannedTotal} done` : 'Finishing setup…', 'guided-setup-overall-text');
      overallText.setAttribute('aria-live', 'polite');
      const progressTrack = el('div', '', 'guided-setup-progress-track');
      progressTrack.setAttribute('role', 'progressbar');
      progressTrack.setAttribute('aria-valuemin', '0');
      progressTrack.setAttribute('aria-valuemax', String(Math.max(1, plannedTotal)));
      progressTrack.setAttribute('aria-valuenow', '0');
      const progressFill = el('div', '', 'guided-setup-progress-fill');
      const progressMascot = el('span', '', 'guided-setup-mascot');
      progressMascot.setAttribute('aria-hidden', 'true');
      progressTrack.append(progressFill, progressMascot);
      overallWrap.append(overallText, progressTrack);

      const progressList = el('ul', '', 'guided-setup-progress');
      const signInBox = el('div', '', 'guided-setup-signin');
      signInBox.hidden = true;
      container.append(overallWrap, progressList, signInBox);

      /** @type {Map<string, { li: HTMLLIElement, status: string, startedAt: number, endedAt: number | null, elapsedEl: HTMLElement | null }>} */
      const rows = new Map();
      /** @type {Array<{ key: string, label: string, ok: boolean, status: string, message?: string, details?: string, logFile?: string | null, logTail?: string, activeRun?: any, retry?: () => Promise<any> }> | null} */
      let currentSummary = null;
      let currentChatDockSkipped = false;

      const updateOverall = (indeterminate = false) => {
        const total = finished && rows.size > 0 ? rows.size : Math.max(plannedTotal, rows.size);
        let completedCount = 0;
        for (const r of rows.values()) {
          if (r.status === 'done' || r.status === 'skipped') completedCount += 1;
        }
        const waitingSignIn = indeterminate || !signInBox.hidden;
        const barWidth = progressTrack.clientWidth || 240;
        const pos = computeMascotProgress({
          completed: completedCount,
          total,
          indeterminate: waitingSignIn,
          barWidthPx: barWidth,
          spriteWidthPx: PROGRESS_MASCOT_SIZE_PX,
        });
        progressTrack.dataset.mode = pos.mode;
        progressTrack.setAttribute('aria-valuemax', String(Math.max(1, total)));
        progressTrack.setAttribute('aria-valuenow', String(completedCount));
        progressFill.style.width = `${pos.fillPercent}%`;
        progressMascot.style.left = `${pos.leftPx}px`;
        const isRunning = applying && (pos.mode === 'indeterminate' || completedCount < total);
        progressMascot.dataset.running = isRunning ? 'true' : 'false';
        progressMascot.classList.toggle('is-running', isRunning);
        if (total > 0) {
          overallText.textContent = `${completedCount} of ${total} done`;
        }
      };
      updateOverall(false);

      /**
       * Unified retry handler for both progress-row and finish-summary Try again buttons.
       * Always changes visible state immediately and keeps progress + finish summary in sync.
       * @param {string} stepKey
       * @param {string} stepLabel
       * @param {(() => Promise<any>) | undefined} retryFn
       * @param {any} [summaryItem]
       */
      const triggerRetry = async (stepKey, stepLabel, retryFn, summaryItem = null) => {
        if (typeof retryFn !== 'function') return null;
        applying = true;
        updateRow({ key: stepKey, label: stepLabel, status: 'running', phase: 'Retrying…' });
        updateOverall(false);
        let res = null;
        try {
          res = await retryFn();
          if (res && summaryItem) {
            summaryItem.ok = Boolean(res.ok);
            summaryItem.status = res.status || (res.ok ? 'done' : 'failed');
            summaryItem.message = res.message;
            summaryItem.details = res.details;
            summaryItem.logFile = res.logFile ?? summaryItem.logFile;
            summaryItem.logTail = res.logTail ?? summaryItem.logTail;
          }
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          updateRow({ key: stepKey, label: stepLabel, status: 'failed', phase: 'Needs attention', message: msg, retry: retryFn });
        } finally {
          applying = false;
          signInBox.hidden = true;
          updateOverall(false);
          if (finished && currentSummary && dlg.isConnected && dlg.open) {
            renderDone(container, { chatDockSkipped: currentChatDockSkipped, summary: currentSummary, onRetryItem: triggerRetry });
          }
        }
        return res;
      };

      elapsedTimer = setInterval(() => {
        if (signal.aborted || !dlg.isConnected) {
          stopElapsedTimer();
          return;
        }
        const now = Date.now();
        for (const row of rows.values()) {
          if (row.status === 'running' && row.elapsedEl) {
            row.elapsedEl.textContent = formatElapsed(now - row.startedAt);
          }
        }
      }, 1000);

      /**
       * @param {{ key: string, label: string, status: 'running' | 'done' | 'skipped' | 'pending' | 'failed', phase?: string, message?: string, details?: string, logFile?: string | null, logTail?: string, activeRun?: any, unrecoverable?: boolean, chooseAgents?: boolean, retry?: () => Promise<any> }} step
       */
      const updateRow = (step) => {
        if (signal.aborted || !dlg.isConnected) return;
        let rec = rows.get(step.key);
        if (!rec) {
          const li = /** @type {HTMLLIElement} */ (el('li', '', 'guided-setup-progress-row'));
          rec = { li, status: step.status, startedAt: Date.now(), endedAt: null, elapsedEl: null };
          rows.set(step.key, rec);
          progressList.append(li);
        }
        if (step.status === 'running' && rec.status !== 'running') {
          rec.startedAt = Date.now();
          rec.endedAt = null;
        } else if (step.status !== 'running' && rec.endedAt === null) {
          rec.endedAt = Date.now();
        }
        rec.status = step.status;

        const li = rec.li;
        li.replaceChildren();
        li.className = `guided-setup-progress-row is-${step.status}`;
        const icon = step.status === 'done' ? '✓' : (step.status === 'failed' || step.status === 'pending') ? '!' : step.status === 'skipped' ? '–' : '…';
        const phaseText = step.phase || (step.status === 'done' ? 'Done' : step.status === 'failed' ? 'Needs attention' : step.status === 'pending' ? 'Sign in later' : 'Working');
        const elapsedMs = (rec.endedAt ?? Date.now()) - rec.startedAt;
        const elapsedEl = el('span', formatElapsed(elapsedMs), 'guided-setup-progress-elapsed');
        rec.elapsedEl = elapsedEl;

        const top = el('div', '', 'guided-setup-progress-top');
        top.append(
          el('span', icon, 'guided-setup-progress-icon'),
          el('span', step.label, 'guided-setup-progress-label'),
          el('span', phaseText, 'guided-setup-progress-phase'),
          elapsedEl,
        );
        li.append(top);

        if (step.status === 'failed' || step.status === 'pending') {
          const detailRow = el('div', '', 'guided-setup-progress-detail');
          detailRow.append(el('span', step.message || 'Something went wrong.', 'guided-setup-warning'));
          const btnRow = el('div', '', 'guided-setup-progress-actions');
          if (step.activeRun?.runId && typeof deps.cancelOnboardingRun === 'function') {
            const cancelOther = /** @type {HTMLButtonElement} */ (el('button', `Cancel ${step.activeRun.label || 'other setup'}`, 'btn btn-compact'));
            cancelOther.type = 'button';
            cancelOther.addEventListener('click', async () => {
              cancelOther.disabled = true;
              updateRow({ key: step.key, label: step.label, status: 'running', phase: 'Canceling previous setup…' });
              await deps.cancelOnboardingRun?.(step.activeRun.runId).catch(() => {});
              void step.retry?.();
            });
            btnRow.append(cancelOther);
          }
          if (step.retry && !step.unrecoverable) {
            const retryBtn = /** @type {HTMLButtonElement} */ (el('button', WIZARD_COPY.tryAgainButton, 'btn btn-compact'));
            retryBtn.type = 'button';
            retryBtn.addEventListener('click', () => {
              retryBtn.disabled = true;
              const match = currentSummary?.find((s) => s.key === step.key) || null;
              void triggerRetry(step.key, step.label, step.retry, match);
            });
            btnRow.append(retryBtn);
          }
          if (step.unrecoverable || step.key.startsWith('skill-')) {
            const skipBtn = /** @type {HTMLButtonElement} */ (el('button', 'Skip', 'btn btn-compact'));
            skipBtn.type = 'button';
            skipBtn.addEventListener('click', () => {
              const match = currentSummary?.find((s) => s.key === step.key) || null;
              if (match) {
                match.ok = true;
                match.status = 'skipped';
                match.message = 'Skipped.';
              }
              updateRow({ key: step.key, label: step.label, status: 'skipped', phase: 'Skipped', message: 'Skipped.' });
              if (finished && currentSummary && dlg.isConnected && dlg.open) {
                renderDone(container, { chatDockSkipped: currentChatDockSkipped, summary: currentSummary, onRetryItem: triggerRetry });
              }
            });
            btnRow.append(skipBtn);
          }
          if (step.chooseAgents) {
            const chooseBtn = /** @type {HTMLButtonElement} */ (el('button', 'Choose agents', 'btn btn-compact'));
            chooseBtn.type = 'button';
            chooseBtn.addEventListener('click', () => {
              const skillsIdx = WIZARD_COPY.steps.findIndex((s) => s.id === 'skills');
              if (skillsIdx >= 0 && state) {
                finished = false;
                applying = false;
                state.step = skillsIdx;
                render();
              }
            });
            btnRow.append(chooseBtn);
          }
          const copyPayload = step.logTail || step.details || step.message || '';
          if (copyPayload) {
            const copyBtn = /** @type {HTMLButtonElement} */ (el('button', WIZARD_COPY.copyDetailsButton, 'btn btn-compact'));
            copyBtn.type = 'button';
            copyBtn.addEventListener('click', async () => {
              const ok = await copyTextSafe(`${step.label}: ${step.message || ''}\n${copyPayload}`.trim());
              copyBtn.textContent = ok ? 'Copied' : 'Copy failed';
              setTimeout(() => { if (copyBtn.isConnected) copyBtn.textContent = WIZARD_COPY.copyDetailsButton; }, 2000);
            });
            btnRow.append(copyBtn);
          }
          if (typeof deps.openLogFolder === 'function') {
            const logBtn = /** @type {HTMLButtonElement} */ (el('button', WIZARD_COPY.openLogFolderButton, 'btn btn-compact'));
            logBtn.type = 'button';
            logBtn.addEventListener('click', () => { void deps.openLogFolder?.(step.logFile).catch(() => {}); });
            btnRow.append(logBtn);
          }
          detailRow.append(btnRow);
          li.append(detailRow);
        }
        updateOverall();
      };

      /**
       * Wrap a sign-in capable helper runner with the inline sign-in prompt UI.
       * @param {NonNullable<typeof deps.onboardHelper>} runnerFn
       */
      const wrapWithSignIn = (runnerFn) => (
        /** @type {{ id: string, label: string, catalogId: string | null, customBinary?: string }} */ helper,
        /** @type {{ signal?: AbortSignal, onPhase?: (phase: string) => void } | undefined} */ stepOpts,
      ) => new Promise((resolve, reject) => {
        let settled = false;
        /** @param {{ ok: boolean, message?: string, details?: string, pending?: boolean, skipped?: boolean, activeRun?: any }} res */
        const finishStep = (res) => {
          if (settled) return;
          settled = true;
          signInBox.hidden = true;
          resolve(res);
        };
        Promise.resolve(runnerFn(helper, ({ label, signInMode, onConfirm, onSkip, onReopen, onLater }) => {
          if (settled || signal.aborted) return;
          const isTerminalSignIn = signInMode === 'terminal' || helper.id === 'agy';
          stepOpts?.onPhase?.(isTerminalSignIn ? 'Sign in in a terminal pane' : 'Waiting for you to sign in in your browser');
          signInBox.replaceChildren();
          signInBox.hidden = false;
          updateOverall(true);
          if (isTerminalSignIn) {
            signInBox.append(el('p', `${label} signs in the first time you open it in a terminal pane.`));
            const actionsRow = el('div', '', 'guided-setup-signin-actions');
            if (typeof onReopen === 'function') {
              const openBtn = /** @type {HTMLButtonElement} */ (el('button', WIZARD_COPY.openItNowButton, 'btn btn-compact primary'));
              openBtn.type = 'button';
              openBtn.addEventListener('click', () => { void onReopen(); });
              actionsRow.append(openBtn);
            }
            const confirmBtn = /** @type {HTMLButtonElement} */ (el('button', WIZARD_COPY.signedInButton, 'btn btn-compact'));
            confirmBtn.type = 'button';
            confirmBtn.addEventListener('click', async () => {
              confirmBtn.disabled = true;
              try { await onConfirm(); } catch {}
              signInBox.hidden = true;
            });
            actionsRow.append(confirmBtn);
            const laterBtn = /** @type {HTMLButtonElement} */ (el('button', WIZARD_COPY.doItLaterButton, 'btn btn-compact'));
            laterBtn.type = 'button';
            laterBtn.addEventListener('click', () => {
              try { (onLater || onSkip)?.(); } catch {}
              finishStep({
                ok: false,
                pending: true,
                message: `${label} signs in the first time you open it in a terminal pane.`,
              });
            });
            actionsRow.append(laterBtn);
            signInBox.append(actionsRow);
          } else {
            signInBox.append(el('p', `Waiting for you to sign in to ${label} (a page opened in your browser).`));
            const actionsRow = el('div', '', 'guided-setup-signin-actions');
            const confirmBtn = /** @type {HTMLButtonElement} */ (el('button', WIZARD_COPY.signedInButton, 'btn btn-compact primary'));
            confirmBtn.type = 'button';
            confirmBtn.addEventListener('click', async () => {
              confirmBtn.disabled = true;
              try { await onConfirm(); } catch {}
              signInBox.hidden = true;
            });
            actionsRow.append(confirmBtn);
            if (typeof onReopen === 'function') {
              const reopenBtn = /** @type {HTMLButtonElement} */ (el('button', WIZARD_COPY.openAgainButton, 'btn btn-compact'));
              reopenBtn.type = 'button';
              reopenBtn.addEventListener('click', () => { void onReopen(); });
              actionsRow.append(reopenBtn);
            }
            const laterLabel = typeof onLater === 'function' ? WIZARD_COPY.signInLaterButton : WIZARD_COPY.skipStepButton;
            const skipBtn = /** @type {HTMLButtonElement} */ (el('button', laterLabel, 'btn btn-compact'));
            skipBtn.type = 'button';
            skipBtn.addEventListener('click', () => {
              try { (onLater || onSkip)?.(); } catch {}
              finishStep({
                ok: false,
                pending: typeof onLater === 'function',
                skipped: typeof onLater !== 'function',
                message: typeof onLater === 'function'
                  ? `Sign in to ${label} later in Accounts.`
                  : `Skipped ${label}. You can add it later in Accounts.`,
              });
            });
            actionsRow.append(skipBtn);
            signInBox.append(actionsRow);
          }
          const firstAction = /** @type {HTMLButtonElement | null} */ (signInBox.querySelector('button'));
          firstAction?.focus();
        }, stepOpts)).then(
          (res) => finishStep(res),
          (err) => {
            if (settled) return;
            settled = true;
            signInBox.hidden = true;
            reject(err);
          },
        );
      });

      const summary = await applyWizardPlan(state, {
        ...(includeGitInstall ? { installGit: deps.installGitAuto } : {}),
        ...(useInstallOnly
          ? { installHelper: deps.installHelper }
          : useSplit
            ? {
                installHelper: deps.installHelper,
                connectHelper: wrapWithSignIn(/** @type {NonNullable<typeof deps.connectHelper>} */ (deps.connectHelper)),
              }
            : {
                onboardHelper: wrapWithSignIn(/** @type {NonNullable<typeof deps.onboardHelper>} */ (deps.onboardHelper)),
              }),
        addChatProfile: deps.addChatProfile,
        openAgents: deps.openAgents,
        saveRouting: deps.saveRouting,
        installSkill: deps.installSkill,
        installSkillPacks: deps.installSkillPacks,
        saveTheme: async (themeId) => {
          await deps.saveTheme(themeId);
          themePreviewActive = false;
        },
        onStepUpdate: updateRow,
        stepTimeoutMs: deps.stepTimeoutMs,
        installTimeoutMs: deps.installTimeoutMs,
        signal,
      });

      stopElapsedTimer();
      if (signal.aborted || !dlg.isConnected || !dlg.open) return;

      applying = false;
      finished = true;
      signInBox.hidden = true;
      updateOverall(false);
      currentSummary = summary;
      currentChatDockSkipped = summary.some((s) => s.key.startsWith('chat-') && s.ok && s.docked === false);
      const showClosingSignIn = useInstallOnly || typeof deps.signInAgent === 'function' || typeof deps.pollAgentSignInStatuses === 'function';
      renderDone(container, {
        chatDockSkipped: currentChatDockSkipped,
        summary,
        onRetryItem: triggerRetry,
        showSignInPanel: showClosingSignIn,
      });
      ensureBodyVisible(dlg, container);
    } catch {
      stopElapsedTimer();
      applying = false;
      if (dlg.isConnected && dlg.open) {
        renderErrorState(dlg);
      }
    } finally {
      stopElapsedTimer();
      applyAbort = null;
    }
  }

  /**
   * @param {HTMLElement} container
   * @param {{
   *   chatDockSkipped?: boolean,
   *   summary?: Array<{ key: string, label: string, ok: boolean, status: string, message?: string, details?: string, logFile?: string | null, logTail?: string, activeRun?: any, unrecoverable?: boolean, chooseAgents?: boolean, retry?: () => Promise<any> }>,
   *   onRetryItem?: (key: string, label: string, retryFn: (() => Promise<any>) | undefined, item: any) => Promise<any>,
   *   showSignInPanel?: boolean,
   * }} [opts]
   */
  function renderDone(container, opts = {}) {
    stopSignInPollTimer();
    const existingDone = container.querySelector('.guided-setup-done');
    if (existingDone) existingDone.remove();
    const summary = Array.isArray(opts.summary) ? opts.summary : [];
    const attention = summary.filter((item) => !item.ok && item.status !== 'skipped');
    const doneWrap = el('div', '', 'guided-setup-done');
    doneWrap.append(el('h3', formatFinishTitle(attention.length)));

    if (attention.length > 0) {
      const list = el('ul', '', 'guided-setup-attention-list');
      for (const item of attention) {
        const li = el('li', '', 'guided-setup-attention-item');
        li.append(
          el('strong', item.label),
          el('span', item.message || 'Needs attention.', 'guided-setup-warning'),
        );
        const rowBtns = el('div', '', 'guided-setup-progress-actions');
        if (typeof item.retry === 'function' && !item.unrecoverable) {
          const retryBtn = /** @type {HTMLButtonElement} */ (el('button', WIZARD_COPY.tryAgainButton, 'btn btn-compact'));
          retryBtn.type = 'button';
          retryBtn.addEventListener('click', async () => {
            retryBtn.disabled = true;
            retryBtn.textContent = 'Retrying…';
            if (typeof opts.onRetryItem === 'function') {
              await opts.onRetryItem(item.key, item.label, item.retry, item);
              return;
            }
            try {
              const res = await item.retry?.();
              if (res) {
                item.ok = Boolean(res.ok);
                item.status = res.status || (res.ok ? 'done' : 'failed');
                item.message = res.message;
                item.details = res.details;
              }
            } finally {
              renderDone(container, opts);
            }
          });
          rowBtns.append(retryBtn);
        }
        if (item.unrecoverable || item.key.startsWith('skill-')) {
          const skipBtn = /** @type {HTMLButtonElement} */ (el('button', 'Skip', 'btn btn-compact'));
          skipBtn.type = 'button';
          skipBtn.addEventListener('click', () => {
            item.ok = true;
            item.status = 'skipped';
            item.message = 'Skipped.';
            renderDone(container, opts);
          });
          rowBtns.append(skipBtn);
        }
        if (item.chooseAgents) {
          const chooseBtn = /** @type {HTMLButtonElement} */ (el('button', 'Choose agents', 'btn btn-compact'));
          chooseBtn.type = 'button';
          chooseBtn.addEventListener('click', () => {
            const skillsIdx = WIZARD_COPY.steps.findIndex((s) => s.id === 'skills');
            if (skillsIdx >= 0 && state) {
              finished = false;
              applying = false;
              state.step = skillsIdx;
              render();
            }
          });
          rowBtns.append(chooseBtn);
        }
        const copyPayload = item.logTail || item.details || item.message || '';
        if (copyPayload) {
          const copyBtn = /** @type {HTMLButtonElement} */ (el('button', WIZARD_COPY.copyDetailsButton, 'btn btn-compact'));
          copyBtn.type = 'button';
          copyBtn.addEventListener('click', async () => {
            const ok = await copyTextSafe(`${item.label}: ${item.message || ''}\n${copyPayload}`.trim());
            copyBtn.textContent = ok ? 'Copied' : 'Copy failed';
            setTimeout(() => { if (copyBtn.isConnected) copyBtn.textContent = WIZARD_COPY.copyDetailsButton; }, 2000);
          });
          rowBtns.append(copyBtn);
        }
        if (typeof deps.openLogFolder === 'function') {
          const logBtn = /** @type {HTMLButtonElement} */ (el('button', WIZARD_COPY.openLogFolderButton, 'btn btn-compact'));
          logBtn.type = 'button';
          logBtn.addEventListener('click', () => { void deps.openLogFolder?.(item.logFile).catch(() => {}); });
          rowBtns.append(logBtn);
        }
        li.append(rowBtns);
        list.append(li);
      }
      doneWrap.append(list);
    }

    if (state) {
      const remaining = buildRemainingSetupItems(state);
      if (remaining.length) {
        doneWrap.append(el('p', 'Still left for you:', 'guided-setup-subheading'));
        const left = el('ul', '', 'guided-setup-checklist');
        for (const line of remaining) left.append(el('li', line));
        doneWrap.append(left);
      }
    }

    if (opts.showSignInPanel) {
      const signInSection = el('section', '', 'guided-setup-signin-panel');
      signInSection.setAttribute('aria-label', WIZARD_COPY.signInPanelTitle);
      signInSection.hidden = true;
      signInSection.append(el('h3', WIZARD_COPY.signInPanelTitle));
      const signInList = el('ul', '', 'guided-setup-signin-list');
      signInSection.append(signInList);
      const signInFoot = el('div', '', 'guided-setup-signin-foot');
      const laterAllBtn = /** @type {HTMLButtonElement} */ (el('button', WIZARD_COPY.signInLaterAllButton, 'btn btn-compact'));
      laterAllBtn.type = 'button';
      laterAllBtn.addEventListener('click', () => {
        stopSignInPollTimer();
        signInSection.hidden = true;
      });
      signInFoot.append(laterAllBtn);
      signInSection.append(signInFoot);
      doneWrap.append(signInSection);

      /** @type {Map<string, string>} */
      const rowHints = new Map();
      let signInDismissed = false;
      laterAllBtn.addEventListener('click', () => { signInDismissed = true; });

      /**
       * @param {any} entry
       * @returns {{ label: string, cls: string, signedIn: boolean }}
       */
      const statusPillFor = (entry) => {
        const st = String(entry?.signInState || '').toLowerCase();
        if (st === 'signed_in' || entry?.ready === true || entry?.state === 'ready') {
          return { label: 'Signed in', cls: 'guided-setup-signin-pill is-signed-in', signedIn: true };
        }
        if (st === 'sign_in_needed' || entry?.state === 'needs_signin') {
          return { label: 'Needs sign-in', cls: 'guided-setup-signin-pill is-needs-signin', signedIn: false };
        }
        const hasStatusCmd = Array.isArray(entry?.signIn?.status) && entry.signIn.status.length > 0;
        if (!hasStatusCmd && st === 'unknown') {
          return { label: 'Installed', cls: 'guided-setup-signin-pill is-installed', signedIn: false };
        }
        return { label: hasStatusCmd ? 'Unknown' : 'Installed', cls: 'guided-setup-signin-pill is-unknown', signedIn: false };
      };

      const renderSignInRows = (/** @type {any[]} */ entries) => {
        if (signInDismissed || !signInSection.isConnected) return;
        const selectedSet = new Set(state?.selectedHelpers ?? []);
        const installedAgents = entries.filter((e) => {
          if (!e || e.unsupported) return false;
          const isInstalled = e.installed === true || e.found === true || e.ready === true
            || ['ready', 'installed', 'installed_unverified', 'needs_signin', 'signed_in'].includes(String(e.state || '').toLowerCase());
          if (!isInstalled) return false;
          return selectedSet.size === 0 || selectedSet.has(e.id);
        });
        if (!installedAgents.length) {
          signInSection.hidden = true;
          stopSignInPollTimer();
          return;
        }
        signInSection.hidden = false;
        signInList.replaceChildren();
        let allSignedIn = true;
        for (const agent of installedAgents) {
          const pillInfo = statusPillFor(agent);
          if (!pillInfo.signedIn) allSignedIn = false;
          const li = el('li', '', 'guided-setup-signin-row');
          li.dataset.agentId = agent.id;
          const top = el('div', '', 'guided-setup-signin-row-top');
          top.append(
            el('strong', agent.label || agent.id, 'guided-setup-signin-name'),
            el('span', pillInfo.label, pillInfo.cls),
          );
          if (!pillInfo.signedIn) {
            const signInBtn = /** @type {HTMLButtonElement} */ (el('button', WIZARD_COPY.signInButton, 'btn btn-compact'));
            signInBtn.type = 'button';
            signInBtn.setAttribute('aria-label', `Sign in to ${agent.label || agent.id}`);
            signInBtn.addEventListener('click', async () => {
              signInBtn.disabled = true;
              signInBtn.textContent = 'Opening…';
              const isTerminal = agent.id === 'agy' || !(Array.isArray(agent.signIn?.login) && agent.signIn.login.length > 0);
              rowHints.set(
                agent.id,
                isTerminal
                  ? `${agent.label || agent.id} signs in inside the terminal pane that just opened.`
                  : `Opened sign-in for ${agent.label || agent.id} in your browser.`,
              );
              renderSignInRows(entries);
              try {
                const res = await deps.signInAgent?.({ id: agent.id, label: agent.label || agent.id });
                if (res?.mode === 'terminal') {
                  rowHints.set(agent.id, `${agent.label || agent.id} signs in inside the terminal pane that just opened.`);
                } else if (res?.mode === 'browser') {
                  rowHints.set(agent.id, `Opened sign-in for ${agent.label || agent.id} in your browser.`);
                }
              } catch (err) {
                rowHints.set(agent.id, err instanceof Error ? err.message : String(err));
              } finally {
                if (signInBtn.isConnected) {
                  signInBtn.disabled = false;
                  signInBtn.textContent = WIZARD_COPY.signInButton;
                }
                if (signInSection.isConnected) renderSignInRows(entries);
              }
            });
            top.append(signInBtn);
          }
          li.append(top);
          const hint = rowHints.get(agent.id);
          if (hint && !pillInfo.signedIn) {
            li.append(el('span', hint, 'guided-setup-note'));
          }
          signInList.append(li);
        }
        if (allSignedIn) {
          stopSignInPollTimer();
          if (typeof window !== 'undefined') {
            window.dispatchEvent(new CustomEvent('jackalope:agents-changed'));
          }
        }
      };

      // Status checks run each agent's CLI; never let a slow one stack up behind the 3-second timer.
      let pollInFlight = false;
      const pollNow = async () => {
        if (signInDismissed || !dialog?.isConnected || !dialog.open) {
          stopSignInPollTimer();
          return;
        }
        if (pollInFlight) return;
        pollInFlight = true;
        try {
          const loader = deps.pollAgentSignInStatuses || deps.loadHelpers;
          const list = await loader().catch(() => []);
          if (Array.isArray(list)) renderSignInRows(list);
        } finally {
          pollInFlight = false;
        }
      };

      void pollNow();
      const pollMs = typeof deps.signInPollMs === 'number' && deps.signInPollMs > 0 ? deps.signInPollMs : 3000;
      signInPollTimer = setInterval(() => { void pollNow(); }, pollMs);
    }

    if (opts.chatDockSkipped) {
      doneWrap.append(el('p', WIZARD_COPY.noChatPaneNote, 'guided-setup-note guided-setup-no-chat-note'));
    }

    if (typeof deps.getHandbookPath === 'function') {
      const handbookSection = el('section', '', 'guided-setup-signin-panel guided-setup-handbook-panel');
      handbookSection.setAttribute('aria-label', 'Agent handbook');
      handbookSection.hidden = true;
      doneWrap.append(handbookSection);
      void Promise.resolve(deps.getHandbookPath()).catch(() => '').then((rawPath) => {
        const handbookPath = typeof rawPath === 'string' ? rawPath.trim() : '';
        if (!handbookPath || !handbookSection.isConnected) return;
        handbookSection.hidden = false;
        handbookSection.replaceChildren(
          el('p', 'Want quick answers? Hand this file to any agent and ask it anything about Jackalope.', 'guided-setup-text'),
          el('code', handbookPath, 'guided-setup-cmd'),
          el('p', `Example: "Read ${handbookPath} and help me set up Jackalope."`, 'guided-setup-note'),
        );
        const row = el('div', '', 'guided-setup-progress-actions');
        const copyPathBtn = /** @type {HTMLButtonElement} */ (el('button', 'Copy path', 'btn btn-compact'));
        copyPathBtn.type = 'button';
        copyPathBtn.addEventListener('click', async () => {
          const ok = await copyTextSafe(handbookPath);
          copyPathBtn.textContent = ok ? 'Copied' : 'Copy failed';
          setTimeout(() => { if (copyPathBtn.isConnected) copyPathBtn.textContent = 'Copy path'; }, 2000);
        });
        row.append(copyPathBtn);
        if (typeof deps.openHandbookFolder === 'function') {
          const openFolderBtn = /** @type {HTMLButtonElement} */ (el('button', 'Open folder', 'btn btn-compact'));
          openFolderBtn.type = 'button';
          openFolderBtn.addEventListener('click', () => { void deps.openHandbookFolder?.().catch(() => {}); });
          row.append(openFolderBtn);
        }
        if (typeof deps.openGuide === 'function') {
          const openGuideBtn = /** @type {HTMLButtonElement} */ (el('button', 'Open guide', 'btn btn-compact'));
          openGuideBtn.type = 'button';
          openGuideBtn.addEventListener('click', () => { deps.openGuide?.(); });
          row.append(openGuideBtn);
        }
        const skipNextBtn = /** @type {HTMLButtonElement} */ (el('button', WIZARD_COPY.nextButton, 'btn btn-compact'));
        skipNextBtn.type = 'button';
        skipNextBtn.addEventListener('click', () => { handbookSection.hidden = true; });
        row.append(skipNextBtn);
        handbookSection.append(row);
      });
    }

    const actions = el('div', '', 'guided-setup-done-actions');
    const openProjBtn = /** @type {HTMLButtonElement} */ (el('button', WIZARD_COPY.openProjectButton, 'btn primary'));
    openProjBtn.type = 'button';
    openProjBtn.addEventListener('click', () => {
      closeWizard('completed');
      deps.onOpenProject();
    });
    const closeBtn = /** @type {HTMLButtonElement} */ (el('button', attention.length > 0 ? WIZARD_COPY.continueWithoutButton : WIZARD_COPY.closeButton, 'btn'));
    closeBtn.type = 'button';
    closeBtn.addEventListener('click', () => closeWizard('completed'));
    actions.append(openProjBtn, closeBtn);
    doneWrap.append(actions);
    container.append(doneWrap);
    (attention.length > 0 ? closeBtn : openProjBtn).focus();
  }

  /**
   * Check whether a question step requires a Yes/No choice before Next is enabled.
   * @param {string} stepId
   */
  function stepChoiceState(stepId) {
    if (!state) return { requiresChoice: false, answered: true };
    if (stepId === 'chats') return { requiresChoice: true, answered: state.useChats !== null };
    if (stepId === 'workflows') return { requiresChoice: true, answered: state.useWorkflow !== null };
    if (stepId === 'roles') return { requiresChoice: !state.rolesSubScreen, answered: state.useRoles !== null };
    if (stepId === 'routing') return { requiresChoice: true, answered: state.useRouting !== null };
    if (stepId === 'skills') {
      if (!canShowSkillsChoice(state.helpers, availableSkills)) {
        return { requiresChoice: false, answered: true };
      }
      const { installable } = partitionWizardSkills(availableSkills, state.helpers, state.detectedSkillAgents);
      if (!installable.length) {
        return { requiresChoice: false, answered: true };
      }
      return { requiresChoice: true, answered: state.useSkills !== null };
    }
    return { requiresChoice: false, answered: true };
  }

  /** @param {{ focusNext?: boolean, pulseNext?: boolean }} [opts] */
  function render(opts = {}) {
    if (!state) return;
    const dlg = ensureDialog();
    try {
      const steps = activeSteps();
      const totalSteps = steps.length || TOTAL_STEPS;
      const stepDef = steps[state.step];
      if (!stepDef) throw new Error('Invalid setup step.');
      const shell = el('div', '', 'guided-setup-shell');

      const header = el('header', '', 'guided-setup-head');
      const progress = el('span', `Step ${state.step + 1} of ${totalSteps}`, 'guided-setup-progress-text');
      progress.setAttribute('aria-live', 'polite');
      const headActions = el('div', '', 'guided-setup-head-actions');
      const skipLink = /** @type {HTMLButtonElement} */ (el('button', WIZARD_COPY.skipLink, 'guided-setup-skip'));
      skipLink.type = 'button';
      skipLink.addEventListener('click', () => closeWizard('skipped'));
      headActions.append(skipLink, makeHeaderCloseButton());
      header.append(progress, headActions);

      const title = el('h2', (stepDef.id === 'roles' && state.rolesSubScreen) ? (stepDef.suggestionHeading || "Here's my suggestion") : stepDef.title, 'guided-setup-title');
      title.id = 'guided-setup-title';

      const body = el('div', '', 'guided-setup-body');
      renderStepBody(body);

      const footer = el('footer', '', 'guided-setup-foot');
      const backBtn = /** @type {HTMLButtonElement} */ (el('button', WIZARD_COPY.backButton, 'btn'));
      backBtn.type = 'button';
      backBtn.disabled = state.step === 0;
      backBtn.addEventListener('click', () => {
        if (!state || state.step === 0) return;
        if (stepDef.id === 'roles' && state.rolesSubScreen) {
          state.rolesSubScreen = false;
          render();
          return;
        }
        if (steps[state.step].id === 'theme') revertThemePreviewIfNeeded();
        state.step -= 1;
        if (steps[state.step].id === 'roles' && state.useRoles === true) {
          state.rolesSubScreen = true;
        }
        render();
      });

      const isLast = state.step === totalSteps - 1;
      const choiceCheck = stepChoiceState(stepDef.id);
      const nextDisabled = choiceCheck.requiresChoice && !choiceCheck.answered;
      const nextClasses = ['btn', 'primary'];
      if (!nextDisabled) nextClasses.push('guided-setup-next-ready');
      if (opts.pulseNext && !nextDisabled) nextClasses.push('is-pulsing');
      const nextBtn = /** @type {HTMLButtonElement} */ (el('button', isLast ? WIZARD_COPY.applyButton : WIZARD_COPY.nextButton, nextClasses.join(' ')));
      nextBtn.type = 'button';
      nextBtn.disabled = nextDisabled;
      nextBtn.addEventListener('click', () => {
        if (!state || nextBtn.disabled) return;
        if (stepDef.id === 'roles' && state.useRoles === true && !state.rolesSubScreen) {
          state.rolesSubScreen = true;
          render();
          return;
        }
        if (!isLast) {
          if (stepDef.id === 'git' && !state.gitAvailable) skipGitStep(state);
          if (stepDef.id === 'hc' && !state.hcAvailable) skipHcStep(state);
          const advance = () => {
            if (!state) return;
            state.rolesSubScreen = false;
            state.step += 1;
            render();
          };
          if (stepDef.id === 'project' && state.keepHistory && typeof deps.startHistory === 'function') {
            void deps.startHistory().catch(() => {}).then(advance);
            return;
          }
          advance();
        } else {
          footer.hidden = true;
          skipLink.hidden = true;
          void runApply(body, dlg);
        }
      });

      const footRight = el('div', '', 'guided-setup-foot-right');
      if (nextDisabled) {
        footRight.append(el('span', WIZARD_COPY.pickToContinueHint, 'guided-setup-next-hint'));
      }
      footRight.append(nextBtn);
      footer.append(backBtn, footRight);
      shell.append(header, title, body, footer);
      dlg.replaceChildren(shell);
      if (!dlg.open) dlg.showModal();
      if (opts.focusNext || !nextDisabled) {
        nextBtn.focus();
      } else {
        const firstChoice = /** @type {HTMLButtonElement | null} */ (body.querySelector('.guided-setup-choice'));
        (firstChoice || backBtn).focus();
      }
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
      const [helpers, skills, gitStatus, hcStatus] = await Promise.all([
        deps.loadHelpers().catch(() => []),
        deps.loadSkills().catch(() => []),
        deps.loadGitStatus ? deps.loadGitStatus().catch(() => ({ available: true })) : Promise.resolve({ available: true }),
        deps.loadHcStatus ? deps.loadHcStatus().catch(() => ({ available: true })) : Promise.resolve({ available: true }),
      ]);
      availableSkills = Array.isArray(skills) ? skills : [];
      state = createInitialWizardState({
        helpers,
        currentThemeId: deps.getCurrentThemeId(),
        gitAvailable: gitStatus?.available !== false,
        hcAvailable: hcStatus?.available !== false,
      });
      if (deps.installSkillPacks) state.skillPacks = SKILL_PACK_OPTIONS.map((pack) => pack.id);
      state.skillsCatalog = availableSkills;
      state.detectedSkillAgents = [...new Set(availableSkills.flatMap((s) => (Array.isArray(s.detected) ? s.detected : [])))];
      attachAgentsChangedListener();
      render();
    },
    close() {
      closeWizard(finished ? 'completed' : 'skipped');
    },
    isFinished() { return finished; },
  };
}
