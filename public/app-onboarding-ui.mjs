import { item, button, externalLink } from './app-dom.mjs';

/**
 * @typedef {{
 *   id: string,
 *   agentId?: string,
 *   label: string,
 *   vendor?: string,
 *   binary: string,
 *   providerId: string,
 *   planNote?: string,
 *   docsUrl?: string | null,
 *   installCommand?: string | null,
 *   autoInstall?: boolean,
 *   caveats?: string[],
 *   status?: string,
 *   builtIn?: boolean,
 *   installed?: boolean,
 *   version?: string | null,
 *   state?: 'not_installed' | 'installed_unverified' | 'ready' | 'disabled',
 *   alreadyAdded?: boolean,
 *   verified?: boolean,
 *   changedSinceOnboarding?: boolean,
 *   readOnlyEnforcement?: string | null,
 *   custom?: boolean,
 * }} OnboardingCatalogEntry
 * @typedef {{
 *   id: string,
 *   label: string,
 *   providerId?: string,
 *   binary?: string,
 *   mode?: string,
 *   protocol?: string,
 *   source?: string,
 *   installed?: boolean,
 *   version?: string | null,
 *   canWrite?: boolean,
 *   workspaceWrite?: boolean,
 *   verified?: boolean,
 *   changedSinceOnboarding?: boolean,
 *   rulesDelivery?: string | null,
 *   readOnlyEnforcement?: string | null,
 *   headless?: { enabled?: boolean, verified?: boolean } | null,
 * }} AddedAgentEntry
 */

/**
 * Create the Accounts Agents section, consent dialog, live progress panel, and Library first-run banner.
 * @param {{
 *   post: (action: string, fields?: Record<string, unknown>) => Promise<any>,
 *   tell: (message: string, error?: boolean) => void,
 *   showView: (name: string) => void,
 *   onAgentsChanged?: () => void,
 *   storage?: Storage | null,
 *   pollIntervalMs?: number,
 * }} options
 */
function createAgentOnboardingUi({ post, tell, showView, onAgentsChanged, onOpenAgent, storage = typeof localStorage !== 'undefined' ? localStorage : null, pollIntervalMs = 1500 }) {
  const BANNER_STORAGE_KEY = 'jackalope-dismiss-first-agent-banner';
  const UNTESTED_READONLY_NOTE = 'Jackalope could not test whether this agent respects read-only mode; use it only for review jobs you watch.';
  const PHASE_ORDER = /** @type {const} */ ([
    ['detect', 'Find it'],
    ['install', 'Install'],
    ['sign-in', 'Sign in'],
    ['verify', 'Check it works'],
    ['save', 'Save'],
  ]);

  /** @type {AddedAgentEntry[]} */
  let addedAgents = [];
  /** @type {OnboardingCatalogEntry[]} */
  let catalogEntries = [];
  /** @type {OnboardingCatalogEntry | null} */
  let pendingEntry = null;
  /** @type {HTMLElement | null} */
  let consentReturnFocus = null;
  /** @type {string | null} */
  let activeRunId = null;
  /** @type {OnboardingCatalogEntry | null} */
  let activeRunEntry = null;
  /** @type {Record<string, any> | null} */
  let lastRunStatus = null;
  /** @type {ReturnType<typeof setTimeout> | null} */
  let pollTimer = null;
  /** @type {string | null} */
  let pendingDisableId = null;
  /** @type {string | null} */
  let openMenuKey = null;
  /** @type {Set<string>} */
  const expandedDetails = new Set();
  /** @type {Map<string, HTMLElement>} */
  const menuWraps = new Map();
  /** @type {Map<string, HTMLElement>} */
  const menuTriggers = new Map();
  let customCommandDraft = '';

  function isBannerDismissed() {
    try {
      return storage?.getItem(BANNER_STORAGE_KEY) === '1';
    } catch {
      return false;
    }
  }

  function dismissBanner() {
    try {
      storage?.setItem(BANNER_STORAGE_KEY, '1');
    } catch {}
    firstRunBanner.hidden = true;
  }

  function extractDomain(value) {
    if (typeof value !== 'string' || !value) return null;
    const match = /https?:\/\/[^\s'"]+/.exec(value);
    if (!match) return null;
    try {
      return new URL(match[0]).hostname;
    } catch {
      return null;
    }
  }

  function rulesSentence(delivery) {
    if (delivery === 'file') return 'Reads your project rules from its own managed rules file.';
    if (delivery === 'prompt') return 'Jackalope reminds this agent to follow your project rules on every task.';
    return 'Reads your project rules automatically.';
  }

  function phaseStatusLabel(status) {
    switch (status) {
      case 'running': return 'In progress';
      case 'waiting': return 'Action needed';
      case 'passed': return 'Done';
      case 'skipped': return 'Skipped';
      case 'failed': return 'Failed';
      case 'canceled': return 'Canceled';
      default: return 'Waiting';
    }
  }

  // First-run banner at top of Library panel
  const firstRunBanner = item('aside', undefined, 'first-agent-banner');
  firstRunBanner.id = 'library-first-agent-banner';
  firstRunBanner.setAttribute('aria-label', 'Add your first agent');
  firstRunBanner.hidden = true;
  const bannerCopy = item('div', undefined, 'first-agent-banner-copy');
  bannerCopy.append(
    item('strong', 'Add your first agent'),
    item('span', 'Connect an agent CLI like Claude Code so Jackalope can run tasks for you.'),
  );
  const bannerActions = item('div', undefined, 'first-agent-banner-actions');
  const bannerGoBtn = button('Go to Agents', () => {
    showView('providers');
    agentsSection.scrollIntoView?.({ block: 'nearest' });
    agentsHeading.focus?.();
  }, { variant: 'primary' });
  bannerGoBtn.setAttribute('aria-label', 'Go to Agents section');
  const bannerDismissBtn = button('Dismiss', () => dismissBanner());
  bannerDismissBtn.setAttribute('aria-label', 'Dismiss add your first agent banner');
  bannerActions.append(bannerGoBtn, bannerDismissBtn);
  firstRunBanner.append(bannerCopy, bannerActions);

  // Accounts > Agents section
  const agentsSection = item('section', undefined, 'panel accounts-agents-panel');
  agentsSection.id = 'accounts-agents';
  agentsSection.setAttribute('aria-labelledby', 'accounts-agents-heading');

  const agentsHead = item('header', undefined, 'panel-head');
  const agentsHeadText = item('div');
  const agentsHeading = item('h2', 'Agents');
  agentsHeading.id = 'accounts-agents-heading';
  agentsHeading.tabIndex = -1;
  agentsHeadText.append(agentsHeading, item('p', 'Add and manage coding agents'));
  agentsHead.append(agentsHeadText);

  const progressPanel = item('div', undefined, 'agent-onboarding-progress');
  progressPanel.id = 'agent-onboarding-progress';
  progressPanel.tabIndex = -1;
  progressPanel.setAttribute('role', 'region');
  progressPanel.setAttribute('aria-label', 'Agent setup progress');
  progressPanel.hidden = true;

  const addedSubhead = item('h3', 'Your agents', 'agent-subhead');
  const addedList = item('div', undefined, 'agent-list');
  addedList.id = 'agents-added-list';

  const catalogSubhead = item('h3', 'Add an agent', 'agent-subhead');
  const catalogList = item('div', undefined, 'agent-list');
  catalogList.id = 'agents-catalog-list';

  const moreDisclosure = /** @type {HTMLDetailsElement} */ (item('details', undefined, 'agent-more-disclosure'));
  moreDisclosure.id = 'agents-more-disclosure';
  moreDisclosure.open = false;
  const moreSummary = item('summary', 'More agents', 'agent-more-summary');
  const moreList = item('div', undefined, 'agent-list agent-more-list');
  moreList.id = 'agents-more-list';
  moreDisclosure.append(moreSummary, moreList);

  agentsSection.append(agentsHead, progressPanel, addedSubhead, addedList, catalogSubhead, catalogList, moreDisclosure);

  // Consent dialog (one consent box per run; never sends anything before Allow)
  const consentDialog = /** @type {HTMLDialogElement} */ (item('dialog', undefined, 'doc-dialog agent-consent-dialog'));
  consentDialog.id = 'agent-consent-dialog';
  consentDialog.setAttribute('aria-labelledby', 'agent-consent-title');
  consentDialog.hidden = true;

  const consentShell = item('div', undefined, 'doc-dialog-shell');
  const consentHead = item('header', undefined, 'doc-dialog-head');
  const consentTitle = item('h2', 'Allow agent setup?');
  consentTitle.id = 'agent-consent-title';
  consentHead.append(consentTitle);

  const consentBody = item('div', undefined, 'doc-dialog-body agent-consent-body');
  const consentFoot = item('footer', undefined, 'doc-dialog-foot');
  const consentButtons = item('div', undefined, 'row');
  const consentCancelBtn = button('Cancel', () => closeConsent());
  consentCancelBtn.setAttribute('aria-label', 'Cancel agent setup');
  const consentAllowBtn = button('Allow', () => { void confirmConsentAndStart(); }, { variant: 'primary' });
  consentAllowBtn.setAttribute('aria-label', 'Allow and start agent setup');
  consentButtons.append(consentCancelBtn, consentAllowBtn);
  consentFoot.append(consentButtons);
  consentShell.append(consentHead, consentBody, consentFoot);
  consentDialog.append(consentShell);

  consentDialog.addEventListener('cancel', (event) => {
    event.preventDefault?.();
    closeConsent();
  });
  consentDialog.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') {
      event.preventDefault?.();
      closeConsent();
    }
  });

  function stopPolling() {
    if (pollTimer !== null) {
      clearTimeout(pollTimer);
      pollTimer = null;
    }
  }

  function closeConsent() {
    pendingEntry = null;
    if (typeof consentDialog.close === 'function' && consentDialog.open) {
      consentDialog.close();
    } else {
      consentDialog.open = false;
    }
    consentDialog.hidden = true;
    consentReturnFocus?.focus?.();
    consentReturnFocus = null;
  }

  /**
   * Open consent dialog for a catalog or custom entry without sending any request.
   * @param {OnboardingCatalogEntry} entry
   * @param {HTMLElement | null} [triggerEl]
   */
  function openConsent(entry, triggerEl = null) {
    pendingEntry = entry;
    consentReturnFocus = triggerEl;
    consentTitle.textContent = `Allow Jackalope to set up ${entry.label}?`;

    const intro = item('p', 'Review what Jackalope will do for this setup run:');
    const detailsList = item('ul', undefined, 'agent-consent-list');

    if (!entry.installed && entry.autoInstall) {
      const domain = extractDomain(entry.installCommand || entry.docsUrl || '');
      const installLi = item('li');
      if (entry.installCommand) {
        installLi.append(
          document.createTextNode(`Install ${entry.label}. This will run: `),
          item('code', entry.installCommand, 'agent-consent-cmd'),
        );
      } else if (entry.docsUrl) {
        installLi.append(
          document.createTextNode(domain ? `Run the official installer from ${domain} (` : 'Run the official installer ('),
          item('code', entry.docsUrl),
          document.createTextNode(').'),
        );
      } else {
        installLi.textContent = `Install ${entry.label} using its official installer.`;
      }
      detailsList.append(installLi);
    }

    if (entry.id === 'muse-cli') {
      detailsList.append(
        item('li', 'Unofficial CLI. It copies the muse.ai login from Firefox. Jackalope never types or stores your password.'),
        item('li', 'Firefox will open https://muse.ai/ so you can sign in there. If Firefox is missing, you will be asked to install it.'),
      );
    } else if (entry.id === 'muse') {
      detailsList.append(
        item('li', 'muse login will open. Sign in on Meta’s page. Jackalope never types or stores your password.'),
      );
    } else {
      detailsList.append(
        item('li', 'A sign-in window will open in your browser so you can sign in with your own account.'),
        item('li', 'Jackalope will run about 4 small checks that use a little of your plan allowance.'),
        item('li', 'Settings will be saved in your user .mux folder (with a backup of your routing file).'),
      );
    }

    consentBody.replaceChildren(intro, detailsList);
    consentDialog.hidden = false;
    if (typeof consentDialog.showModal === 'function') {
      if (!consentDialog.open) consentDialog.showModal();
    } else {
      consentDialog.open = true;
    }
    consentAllowBtn.focus?.();
  }

  async function confirmConsentAndStart() {
    const entry = pendingEntry;
    if (!entry) return;
    closeConsent();

    const payload = entry.custom
      ? {
          custom: { binary: entry.binary, providerId: entry.providerId, label: entry.label },
          consent: true,
        }
      : {
          catalogId: entry.id,
          consent: true,
        };

    activeRunEntry = entry;
    lastRunStatus = {
      status: 'running',
      label: entry.label,
      phase: 'detect',
      phases: {
        detect: { status: 'running', message: `Finding ${entry.label}...` },
        install: { status: 'pending', message: '' },
        'sign-in': { status: 'pending', message: '' },
        verify: { status: 'pending', message: '' },
        save: { status: 'pending', message: '' },
      },
      message: `Starting setup for ${entry.label}...`,
      needsUser: null,
      error: null,
      note: null,
      readOnlyEnforcement: null,
    };
    renderProgressPanel(true);

    try {
      const started = await post('agents.add.start', payload);
      activeRunId = started.runId;
      await pollStatusOnce();
    } catch (error) {
      activeRunId = null;
      lastRunStatus = {
        ...lastRunStatus,
        status: 'failed',
        error: error instanceof Error ? error.message : String(error),
      };
      renderProgressPanel(false);
    }
  }

  async function pollStatusOnce() {
    const runId = activeRunId;
    if (!runId) return;
    stopPolling();
    try {
      const statusData = await post('agents.add.status', { runId });
      if (activeRunId !== runId) return;
      lastRunStatus = statusData;
      renderProgressPanel(false);
      if (statusData.status === 'running') {
        pollTimer = setTimeout(() => { void pollStatusOnce(); }, pollIntervalMs);
      } else {
        activeRunId = null;
        if (statusData.status === 'completed') {
          await refreshAgents();
          onAgentsChanged?.();
          const openedId = activeRunEntry?.id || activeRunEntry?.agentId;
          if (openedId && (openedId === 'muse' || openedId === 'muse-cli')) {
            await onOpenAgent?.({ id: openedId, approvalMode: 'ask' });
          }
        }
      }
    } catch (error) {
      if (activeRunId !== runId) return;
      activeRunId = null;
      lastRunStatus = {
        ...(lastRunStatus || {}),
        status: 'failed',
        error: error instanceof Error ? error.message : String(error),
      };
      renderProgressPanel(false);
    }
  }

  async function confirmSignedIn() {
    if (!activeRunId) return;
    try {
      await post('agents.add.confirmSignedIn', { runId: activeRunId });
      await pollStatusOnce();
    } catch (error) {
      tell(error instanceof Error ? error.message : String(error), true);
    }
  }

  async function cancelActiveRun() {
    const runId = activeRunId;
    stopPolling();
    if (!runId) {
      lastRunStatus = null;
      progressPanel.hidden = true;
      return;
    }
    try {
      const result = await post('agents.add.cancel', { runId });
      activeRunId = null;
      lastRunStatus = {
        ...(lastRunStatus || {}),
        status: result?.status || 'canceled',
        needsUser: null,
        error: 'Setup was canceled.',
      };
      renderProgressPanel(false);
    } catch (error) {
      tell(error instanceof Error ? error.message : String(error), true);
    }
  }

  async function startReverify(agent) {
    if (activeRunId) {
      tell('Finish or cancel the current agent setup first.', true);
      return;
    }
    activeRunEntry = {
      id: agent.id,
      label: agent.label,
      binary: agent.binary || agent.id,
      providerId: agent.providerId || agent.id,
      installed: true,
    };
    try {
      const started = await post('agents.reverify', { id: agent.id });
      activeRunId = started.runId;
      lastRunStatus = {
        status: 'running',
        label: agent.label,
        phase: 'detect',
        phases: {
          detect: { status: 'running', message: '' },
          install: { status: 'skipped', message: '' },
          'sign-in': { status: 'pending', message: '' },
          verify: { status: 'pending', message: '' },
          save: { status: 'pending', message: '' },
        },
        message: `Re-verifying ${agent.label}...`,
        needsUser: null,
        error: null,
        note: null,
        readOnlyEnforcement: null,
      };
      renderProgressPanel(true);
      await pollStatusOnce();
    } catch (error) {
      tell(error instanceof Error ? error.message : String(error), true);
    }
  }

  function renderProgressPanel(focusPanel = false) {
    if (!lastRunStatus) {
      progressPanel.hidden = true;
      progressPanel.replaceChildren();
      return;
    }
    progressPanel.hidden = false;
    const status = lastRunStatus.status;
    const label = lastRunStatus.label || activeRunEntry?.label || 'Agent';
    const nodes = [];

    const head = item('div', undefined, 'agent-progress-head');
    if (status === 'completed') {
      head.append(item('strong', `${label} is ready`));
    } else if (status === 'failed') {
      head.append(item('strong', `Could not add ${label}`));
    } else if (status === 'canceled') {
      head.append(item('strong', `Setup canceled for ${label}`));
    } else {
      head.append(item('strong', `Setting up ${label}...`));
    }
    nodes.push(head);

    const rows = item('ol', undefined, 'agent-progress-steps');
    for (const [phaseKey, phaseLabel] of PHASE_ORDER) {
      const phaseData = lastRunStatus.phases?.[phaseKey] || { status: 'pending', message: '' };
      const li = item('li', undefined, `agent-progress-step is-${phaseData.status || 'pending'}`);
      li.dataset.phase = phaseKey;
      li.dataset.status = phaseData.status || 'pending';
      li.append(
        item('span', phaseLabel, 'agent-step-name'),
        item('span', phaseStatusLabel(phaseData.status), 'agent-step-state'),
      );
      if (phaseData.message) {
        li.append(item('span', phaseData.message, 'agent-step-msg'));
      }
      rows.append(li);
    }
    nodes.push(rows);

    if (status === 'running' && lastRunStatus.needsUser) {
      const callout = item('div', undefined, 'agent-needs-user');
      callout.append(item('p', lastRunStatus.needsUser));
      if (lastRunStatus.needsUser.startsWith('Firefox required:')) {
        callout.append(button('Get Firefox', () => { void post('tool.openExternal', { url: 'https://www.mozilla.org/firefox/new/' }); }));
      }
      if (!['muse', 'muse-cli'].includes(lastRunStatus.agentId ?? activeRunEntry?.id)) {
        const signedInBtn = button("I'm signed in", () => { void confirmSignedIn(); }, { variant: 'primary' });
        signedInBtn.setAttribute('aria-label', "Confirm I'm signed in");
        callout.append(signedInBtn);
      }
      nodes.push(callout);
    }

    if (status === 'completed') {
      const summary = lastRunStatus.readOnlyEnforcement === 'untested'
        ? 'It can handle read-only review and analysis tasks as a secondary option without replacing your first choice.'
        : 'It can handle building, review, and analysis tasks as a secondary option without replacing your first choice.';
      nodes.push(item('p', summary, 'agent-progress-summary'));
      if (lastRunStatus.readOnlyEnforcement === 'untested') {
        nodes.push(item('p', lastRunStatus.note || UNTESTED_READONLY_NOTE, 'agent-progress-note'));
      }
    }

    if (status === 'failed' || status === 'canceled') {
      nodes.push(item('p', lastRunStatus.error || 'Setup did not complete.', 'agent-progress-error'));
    }

    const actions = item('div', undefined, 'agent-progress-actions');
    if (status === 'running') {
      const cancelBtn = button('Cancel', () => { void cancelActiveRun(); });
      cancelBtn.setAttribute('aria-label', 'Cancel agent setup');
      actions.append(cancelBtn);
    } else if (status === 'completed') {
      const doneBtn = button('Done', () => {
        lastRunStatus = null;
        activeRunEntry = null;
        renderProgressPanel(false);
      }, { variant: 'primary' });
      doneBtn.setAttribute('aria-label', 'Close setup summary');
      actions.append(doneBtn);
    } else {
      // Failure or canceled: ONLY a Try again button (no override, ever)
      const tryAgainBtn = button('Try again', (event) => {
        const entryToRetry = activeRunEntry;
        lastRunStatus = null;
        renderProgressPanel(false);
        if (entryToRetry) openConsent(entryToRetry, event?.currentTarget || null);
      }, { variant: 'primary' });
      tryAgainBtn.setAttribute('aria-label', `Try adding ${label} again`);
      actions.append(tryAgainBtn);
    }
    nodes.push(actions);

    progressPanel.replaceChildren(...nodes);
    if (focusPanel) progressPanel.focus?.();
    renderAllLists();
  }

  function renderBanner() {
    const hasCustomAgent = addedAgents.some((agent) => agent.source !== 'builtin' && isRunnableAgentManifest(agent));
    firstRunBanner.hidden = hasCustomAgent || isBannerDismissed();
  }

  /**
   * Decide from manifest capabilities whether an agents.list entry is a real
   * runnable CLI agent rather than a web-chat or unverified built-in placeholder
   * (e.g. grok, or built-in claude/gemini/aider stubs with headless disabled).
   * @param {AddedAgentEntry} agent
   */
  function isRunnableAgentManifest(agent) {
    if (!agent || agent.mode === 'manual' || agent.protocol === 'manual') return false;
    if (agent.source === 'builtin') {
      // Native built-ins (codex, agy) have no headless block; built-in placeholders
      // like grok/claude/gemini/aider ship with headless.enabled === false.
      return !agent.headless || (agent.headless.enabled === true && agent.headless.verified !== false);
    }
    return true;
  }

  function matchesActiveRun(id, agentId, binary) {
    if (!activeRunEntry || !lastRunStatus) return false;
    if (activeRunEntry.id && (activeRunEntry.id === id || activeRunEntry.id === agentId)) return true;
    if (activeRunEntry.binary && binary && activeRunEntry.binary === binary) return true;
    return false;
  }

  function liveRunState(id, agentId, binary) {
    if (!matchesActiveRun(id, agentId, binary)) return null;
    if (lastRunStatus.status === 'running' && lastRunStatus.needsUser) return 'needs_signin';
    if (lastRunStatus.status === 'running' && (lastRunStatus.phase === 'install' || lastRunStatus.phases?.install === 'running')) return 'installing';
    if (lastRunStatus.status === 'failed') return 'failed';
    return null;
  }

  function closeOpenMenu(returnFocus = false) {
    if (!openMenuKey) return;
    const prevKey = openMenuKey;
    openMenuKey = null;
    renderAllLists();
    if (returnFocus) {
      menuTriggers.get(prevKey)?.focus?.();
    }
  }

  const onDocKeydown = (event) => {
    if (event.key === 'Escape' && openMenuKey) {
      event.preventDefault?.();
      closeOpenMenu(true);
    }
  };
  const onDocClick = (event) => {
    if (!openMenuKey) return;
    const wrap = menuWraps.get(openMenuKey);
    if (wrap && typeof wrap.contains === 'function' && wrap.contains(event.target)) return;
    closeOpenMenu(false);
  };
  document?.addEventListener?.('keydown', onDocKeydown);
  document?.addEventListener?.('click', onDocClick);

  function buildAgentRows() {
    /** @type {any[]} */
    const yourRows = [];
    /** @type {any[]} */
    const addRows = [];
    /** @type {any[]} */
    const moreRows = [];
    const consumedAdded = new Set();

    const rankAdded = (a) => (isRunnableAgentManifest(a) ? 2 : 0) + (a.source !== 'builtin' ? 1 : 0);

    for (const entry of catalogEntries) {
      const matches = [];
      addedAgents.forEach((agent, index) => {
        const same = (entry.agentId && agent.id === entry.agentId)
          || agent.id === entry.id
          || (entry.providerId && agent.providerId && agent.providerId === entry.providerId)
          || (entry.binary && agent.binary && agent.binary === entry.binary);
        if (same) {
          consumedAdded.add(index);
          matches.push(agent);
        }
      });
      matches.sort((a, b) => rankAdded(b) - rankAdded(a));
      const matched = matches[0] || null;

      const rawState = entry.state
        ?? (entry.alreadyAdded ? 'ready' : entry.installed ? 'installed_unverified' : 'not_installed');
      const liveOverride = liveRunState(entry.id, entry.agentId || matched?.id || entry.id, entry.binary);
      const drifted = Boolean(entry.changedSinceOnboarding || matched?.changedSinceOnboarding || (matched && matched.verified === false));
      const trulyReady = rawState === 'ready' && entry.installed !== false && entry.verified !== false && !drifted;

      let uiState;
      if (liveOverride) {
        uiState = liveOverride;
      } else if (rawState === 'ready' && drifted) {
        uiState = 'failed';
      } else if (trulyReady) {
        uiState = 'ready';
      } else if (rawState === 'needs_signin') {
        uiState = 'needs_signin';
      } else if (rawState === 'installed') {
        uiState = 'installed';
      } else if (rawState === 'disabled') {
        uiState = 'disabled';
      } else if (rawState === 'installed_unverified' || entry.installed === true) {
        uiState = 'installed_unverified';
      } else {
        uiState = 'not_installed';
      }

      const row = {
        key: entry.id,
        catalogId: entry.id,
        agentId: entry.agentId || matched?.id || entry.id,
        label: entry.label,
        binary: entry.binary || matched?.binary || entry.id,
        providerId: entry.providerId || matched?.providerId || entry.id,
        version: entry.version ?? matched?.version ?? null,
        signInState: entry.signInState ?? (trulyReady ? 'signed_in' : entry.installed ? 'unknown' : 'not_installed'),
        signInCommand: entry.signInCommand ?? null,
        source: entry.builtIn ? 'builtin' : (matched?.source || 'user'),
        builtIn: Boolean(entry.builtIn),
        canWrite: Boolean(matched ? (matched.canWrite ?? matched.workspaceWrite) : entry.builtIn),
        readOnlyEnforcement: entry.readOnlyEnforcement ?? matched?.readOnlyEnforcement ?? null,
        rulesDelivery: matched?.rulesDelivery ?? null,
        changedSinceOnboarding: drifted,
        planNote: entry.planNote || '',
        caveats: Array.isArray(entry.caveats) ? entry.caveats : [],
        docsUrl: entry.docsUrl || null,
        autoInstall: Boolean(entry.autoInstall),
        advanced: entry.status === 'advanced',
        uiState,
        catalogEntry: entry,
        addedAgent: matched,
      };

      if (uiState === 'ready' || uiState === 'installed' || uiState === 'needs_signin' || uiState === 'failed' || uiState === 'disabled') {
        yourRows.push(row);
      } else if (row.advanced) {
        moreRows.push(row);
      } else {
        addRows.push(row);
      }
    }

    addedAgents.forEach((agent, index) => {
      if (consumedAdded.has(index)) return;
      if (!isRunnableAgentManifest(agent)) return;

      const liveOverride = liveRunState(agent.id, agent.id, agent.binary);
      const drifted = Boolean(agent.changedSinceOnboarding || agent.verified === false);
      let uiState;
      if (liveOverride) {
        uiState = liveOverride;
      } else if (agent.installed === false) {
        uiState = 'not_installed';
      } else if (drifted) {
        uiState = 'failed';
      } else if (agent.verified === true) {
        uiState = 'ready';
      } else {
        uiState = 'installed_unverified';
      }

      const row = {
        key: agent.id,
        catalogId: null,
        agentId: agent.id,
        label: agent.label,
        binary: agent.binary || agent.id,
        providerId: agent.providerId || agent.id,
        version: agent.version ?? null,
        source: agent.source || 'user',
        builtIn: agent.source === 'builtin',
        canWrite: Boolean(agent.canWrite ?? agent.workspaceWrite),
        readOnlyEnforcement: agent.readOnlyEnforcement ?? null,
        rulesDelivery: agent.rulesDelivery ?? null,
        changedSinceOnboarding: drifted,
        planNote: '',
        caveats: [],
        docsUrl: null,
        autoInstall: false,
        advanced: false,
        uiState,
        catalogEntry: null,
        addedAgent: agent,
      };

      if (uiState === 'ready' || uiState === 'needs_signin' || uiState === 'failed' || uiState === 'disabled') {
        yourRows.push(row);
      } else {
        addRows.push(row);
      }
    });

    return { yourRows, addRows, moreRows };
  }

  function pillMeta(uiState) {
    switch (uiState) {
      case 'ready': return { label: 'Signed in', cls: 'agent-pill is-ready' };
      case 'installing': return { label: 'Installing', cls: 'agent-pill is-attention' };
      case 'needs_signin': return { label: 'Installed, sign-in needed', cls: 'agent-pill is-attention' };
      case 'installed': return { label: 'Installed', cls: 'agent-pill is-attention' };
      case 'unknown': return { label: 'Unknown', cls: 'agent-pill is-muted' };
      case 'failed': return { label: 'Check failed', cls: 'agent-pill is-failed' };
      case 'disabled': return { label: 'Disabled', cls: 'agent-pill is-muted' };
      case 'installed_unverified': return { label: 'Not set up', cls: 'agent-pill is-attention' };
      default: return { label: 'Not installed', cls: 'agent-pill is-muted' };
    }
  }

  function agentInitial(label) {
    const trimmed = String(label || '').trim();
    return trimmed ? trimmed[0].toUpperCase() : '?';
  }

  function renderAgentMenu(row) {
    const wrap = item('div', undefined, 'agent-menu-wrap');
    const isOpen = openMenuKey === row.key;
    const trigger = button('...', (event) => {
      event?.stopPropagation?.();
      openMenuKey = isOpen ? null : row.key;
      renderAllLists();
    });
    trigger.className = 'agent-menu-btn';
    trigger.setAttribute('aria-label', `Actions for ${row.label}`);
    trigger.setAttribute('aria-haspopup', 'menu');
    trigger.setAttribute('aria-expanded', isOpen ? 'true' : 'false');
    trigger.addEventListener('keydown', (event) => {
      if (event.key === 'Escape' && openMenuKey === row.key) {
        event.preventDefault?.();
        closeOpenMenu(true);
      }
    });

    const popover = item('div', undefined, 'agent-menu-popover');
    popover.setAttribute('role', 'menu');
    popover.hidden = !isOpen;
    popover.addEventListener('keydown', (event) => {
      if (event.key === 'Escape') {
        event.preventDefault?.();
        closeOpenMenu(true);
      }
    });

    const targetAgent = {
      id: row.agentId,
      label: row.label,
      binary: row.binary,
      providerId: row.providerId,
      source: row.source,
    };

    const addMenuItem = (label, onClick) => {
      const btn = button(label, (event) => {
        event?.stopPropagation?.();
        onClick(event);
      });
      btn.setAttribute('role', 'menuitem');
      popover.append(btn);
      return btn;
    };

    if (row.uiState === 'disabled' && row.catalogEntry) {
      addMenuItem('Set up', () => {
        openMenuKey = null;
        renderAllLists();
        openConsent(row.catalogEntry, trigger);
      });
    } else {
      const changeAction = async (fields, successMsg) => {
        try {
          await post('agents.change', { id: targetAgent.id, ...fields });
          openMenuKey = null;
          tell(successMsg);
          await refreshAgents();
          onAgentsChanged?.();
        } catch (error) {
          tell(error instanceof Error ? error.message : String(error), true);
        }
      };

      const startSignIn = async () => {
        try {
          const res = await post('agents.signIn', { id: targetAgent.id });
          openMenuKey = null;
          tell(`Opened terminal for ${targetAgent.label} (${res.commandText || targetAgent.binary}). Finish signing in, then click Check status.`);
          if (typeof showView === 'function') showView('workbench');
        } catch (error) {
          tell(error instanceof Error ? error.message : String(error), true);
        }
      };

      if (row.uiState === 'needs_signin' || row.uiState === 'installed' || row.signInState !== 'signed_in') {
        addMenuItem('Sign in', () => { void startSignIn(); });
      }
      addMenuItem('Check status', () => {
        openMenuKey = null;
        void refreshAgents();
      });

      addMenuItem('Use for Building', () => { void changeAction({ preset: 'building' }, `${targetAgent.label} set for Building.`); });
      addMenuItem('Use for Reviewing', () => { void changeAction({ preset: 'reviewing' }, `${targetAgent.label} set for Reviewing.`); });
      addMenuItem('Use for Everything', () => { void changeAction({ preset: 'everything' }, `${targetAgent.label} set for Everything.`); });
      addMenuItem('Make first choice', () => { void changeAction({ placement: 'primary' }, `${targetAgent.label} is now first choice.`); });

      if (targetAgent.source !== 'builtin') {
        addMenuItem('Re-verify', () => {
          openMenuKey = null;
          renderAllLists();
          void startReverify(targetAgent);
        });
        addMenuItem('Disable', () => {
          openMenuKey = null;
          pendingDisableId = targetAgent.id;
          renderAllLists();
        });
      }
    }

    wrap.append(trigger, popover);
    menuWraps.set(row.key, wrap);
    menuTriggers.set(row.key, trigger);
    return wrap;
  }

  function renderAgentRow(row, section) {
    const group = item('div', undefined, 'agent-row-group');
    group.dataset.agentId = row.agentId;
    if (row.catalogId) group.dataset.catalogId = row.catalogId;
    group.dataset.agentState = row.uiState;

    const rowEl = item('div', undefined, 'agent-row');

    const icon = item('span', agentInitial(row.label), 'agent-icon');
    icon.setAttribute('aria-hidden', 'true');

    const info = item('div', undefined, 'agent-info');
    const titleLine = item('div', undefined, 'agent-title-line');
    titleLine.append(item('strong', row.label));
    if (row.version && row.uiState !== 'not_installed') {
      titleLine.append(item('span', row.version, 'agent-version'));
    }
    info.append(titleLine);

    const subLine = item('div', undefined, 'agent-sub');
    const detailLines = [];
    if (section === 'your') {
      let subText;
      if (row.uiState === 'disabled') {
        subText = 'Disabled in task routes';
      } else if (row.uiState === 'needs_signin') {
        subText = 'Sign in to use this agent';
      } else if (row.uiState === 'installed') {
        subText = 'Installed — sign in to use';
      } else if (row.uiState === 'failed') {
        subText = row.changedSinceOnboarding ? 'CLI changed since setup — re-verify' : 'Verification check failed';
      } else {
        subText = row.canWrite ? 'Can edit files' : 'Read-only';
      }
      subLine.append(item('span', subText, 'agent-sub-text'));
      if (row.readOnlyEnforcement === 'untested') {
        const untestedNote = item('span', 'read-only check untested', 'agent-untested-note');
        untestedNote.title = UNTESTED_READONLY_NOTE;
        subLine.append(item('span', '·', 'agent-sub-sep'), untestedNote);
      }
    } else {
      const reason = row.uiState === 'installed_unverified' ? 'Installed - not set up' : 'Not installed';
      subLine.append(item('span', reason, 'agent-sub-text'));
      if (row.planNote) detailLines.push(row.planNote);
      for (const caveat of row.caveats) {
        if (caveat && !detailLines.includes(caveat)) detailLines.push(caveat);
      }
    }

    const hasDetails = section !== 'your' && (detailLines.length > 0 || Boolean(row.docsUrl));
    const detailsOpen = expandedDetails.has(row.key);
    if (hasDetails) {
      const detailsBtn = button(detailsOpen ? 'Hide details' : 'Details', () => {
        if (expandedDetails.has(row.key)) expandedDetails.delete(row.key);
        else expandedDetails.add(row.key);
        renderAllLists();
      });
      detailsBtn.className = 'agent-details-toggle';
      detailsBtn.setAttribute('aria-expanded', detailsOpen ? 'true' : 'false');
      detailsBtn.setAttribute('aria-label', `${detailsOpen ? 'Hide' : 'Show'} details for ${row.label}`);
      subLine.append(detailsBtn);
    }
    info.append(subLine);

    const pillInfo = pillMeta(row.uiState);
    const pill = item('span', pillInfo.label, pillInfo.cls);

    const actions = item('div', undefined, 'agent-actions');
    if (section === 'your') {
      if (row.uiState === 'needs_signin' || row.uiState === 'installed') {
        const signInBtn = button('Sign in', async () => {
          try {
            const res = await post('agents.signIn', { id: row.agentId });
            if (res?.mode === 'browser') {
              tell(`Opened sign-in for ${row.label} in your browser.`);
            } else {
              tell(`Opened terminal for ${row.label} (${res.commandText || row.binary}). Sign in inside the terminal.`);
              if (typeof showView === 'function') showView('workbench');
            }
          } catch (error) {
            tell(error instanceof Error ? error.message : String(error), true);
          }
        });
        signInBtn.className = 'btn btn-compact';
        signInBtn.setAttribute('aria-label', `Sign in to ${row.label}`);
        actions.append(signInBtn);
      }
      actions.append(renderAgentMenu(row));
    } else if (!row.advanced && row.catalogEntry) {
      if (row.uiState === 'installed_unverified') {
        const setupBtn = button('Set up', (event) => {
          openConsent(row.catalogEntry, event?.currentTarget || null);
        }, { variant: 'primary' });
        setupBtn.setAttribute('aria-label', `Set up ${row.label}`);
        actions.append(setupBtn);
      } else if (row.uiState === 'not_installed' && row.autoInstall) {
        const museConnect = row.id === 'muse' || row.id === 'muse-cli' || row.catalogEntry?.id === 'muse' || row.catalogEntry?.id === 'muse-cli';
        const installBtn = button(museConnect ? 'Connect' : 'Install', (event) => {
          openConsent(row.catalogEntry, event?.currentTarget || null);
        }, { variant: 'primary' });
        installBtn.setAttribute('aria-label', `${museConnect ? 'Connect' : 'Install'} ${row.label}`);
        actions.append(installBtn);
      } else if (row.uiState === 'not_installed' && !row.autoInstall) {
        if (row.catalogEntry?.docsUrl) {
          const installLink = externalLink('Install', row.catalogEntry.docsUrl);
          if (installLink) {
            installLink.className = 'btn btn-compact';
            installLink.addEventListener('click', () => {
              const deadline = Date.now() + 15_000;
              const poll = () => {
                void refreshAgents();
                if (Date.now() < deadline) setTimeout(poll, 1500);
              };
              setTimeout(poll, 1500);
            });
            actions.append(installLink);
          }
        }
      }
    }

    rowEl.append(icon, info, pill, actions);
    group.append(rowEl);

    if (hasDetails) {
      const detailsPanel = item('div', undefined, 'agent-details-panel');
      detailsPanel.hidden = !detailsOpen;
      for (const line of detailLines) {
        detailsPanel.append(item('p', line));
      }
      if (row.docsUrl) {
        const link = externalLink('Install & docs', row.docsUrl);
        if (link) detailsPanel.append(link);
      }
      group.append(detailsPanel);
    }

    if (section === 'your' && pendingDisableId === row.agentId) {
      const confirmRow = item('div', undefined, 'agent-disable-confirm');
      confirmRow.append(item('span', `Disable ${row.label} and remove it from task routes?`));
      const confirmBtn = button('Confirm disable', async () => {
        try {
          await post('agents.disable', { id: row.agentId });
          pendingDisableId = null;
          tell(`${row.label} disabled.`);
          await refreshAgents();
          onAgentsChanged?.();
        } catch (error) {
          tell(error instanceof Error ? error.message : String(error), true);
        }
      }, { variant: 'primary' });
      const cancelBtn = button('Cancel', () => {
        pendingDisableId = null;
        renderAllLists();
      });
      confirmRow.append(confirmBtn, cancelBtn);
      group.append(confirmRow);
    }

    return group;
  }

  function renderCustomCliRow() {
    const group = item('div', undefined, 'agent-row-group agent-custom-group');
    group.dataset.catalogId = 'other-cli';

    const rowEl = item('div', undefined, 'agent-row agent-custom-header');
    const icon = item('span', '+', 'agent-icon');
    icon.setAttribute('aria-hidden', 'true');
    const info = item('div', undefined, 'agent-info');
    const titleLine = item('div', undefined, 'agent-title-line');
    titleLine.append(item('strong', 'Other CLI'));
    const subLine = item('div', undefined, 'agent-sub');
    subLine.append(item('span', 'Add another command-line agent you already installed.', 'agent-sub-text'));
    info.append(titleLine, subLine);
    const pill = item('span', 'Advanced', 'agent-pill is-attention');
    const actions = item('div', undefined, 'agent-actions');
    rowEl.append(icon, info, pill, actions);

    const customRow = item('div', undefined, 'agent-custom-row');
    const customInput = /** @type {HTMLInputElement} */ (item('input'));
    customInput.type = 'text';
    customInput.placeholder = 'Command name (e.g. my-agent)';
    customInput.setAttribute('aria-label', 'Command name');
    customInput.value = customCommandDraft;
    customInput.addEventListener('input', () => { customCommandDraft = customInput.value; });
    const customAddBtn = button('Add CLI', (event) => {
      const cmd = customInput.value.trim();
      if (!/^[a-zA-Z0-9._-]{1,64}$/.test(cmd)) {
        tell('Enter a valid command name (letters, numbers, dots, hyphens).', true);
        return;
      }
      const id = cmd.toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 48) || 'custom-cli';
      openConsent({
        id,
        providerId: id,
        binary: cmd,
        label: cmd,
        installed: true,
        autoInstall: false,
        custom: true,
      }, event?.currentTarget || null);
    });
    customAddBtn.setAttribute('aria-label', 'Add custom CLI');
    customRow.append(customInput, customAddBtn);

    group.append(rowEl, customRow);
    return group;
  }

  function renderAllLists() {
    menuWraps.clear();
    menuTriggers.clear();
    const { yourRows, addRows, moreRows } = buildAgentRows();

    if (yourRows.length) {
      addedList.replaceChildren(...yourRows.map((row) => renderAgentRow(row, 'your')));
      const anyDetected = [...catalogEntries, ...addedAgents].some((entry) => entry && (
        entry.installed === true
        || entry.available === true
        || ['ready', 'signed_in', 'installed', 'needs_signin', 'installed_unverified'].includes(String(entry.state ?? '').toLowerCase())
      ));
      try {
        if (typeof window !== 'undefined' && typeof CustomEvent === 'function') {
          window.dispatchEvent(new CustomEvent('jackalope:agents-changed', { detail: { hasAgent: anyDetected } }));
        }
      } catch {}
    } else {
      addedList.replaceChildren(item('p', 'No agents ready yet.', 'empty agent-empty'));
    }

    if (addRows.length) {
      catalogList.replaceChildren(...addRows.map((row) => renderAgentRow(row, 'add')));
    } else {
      catalogList.replaceChildren(item('p', 'All supported agents are set up.', 'empty agent-empty'));
    }

    const moreNodes = moreRows.map((row) => renderAgentRow(row, 'more'));
    moreNodes.push(renderCustomCliRow());
    moreList.replaceChildren(...moreNodes);
  }

  async function refreshAgents() {
    try {
      const [listResult, catalogResult] = await Promise.all([
        post('agents.list', {}),
        post('agents.catalog', {}),
      ]);
      addedAgents = Array.isArray(listResult?.agents) ? listResult.agents : [];
      catalogEntries = Array.isArray(catalogResult?.entries) ? catalogResult.entries : [];
      renderBanner();
      renderAllLists();
    } catch {
      // Keep existing UI state if server is temporarily unavailable.
    }
  }

  function destroy() {
    stopPolling();
    document?.removeEventListener?.('keydown', onDocKeydown);
    document?.removeEventListener?.('click', onDocClick);
  }

  return {
    agentsSection,
    consentDialog,
    firstRunBanner,
    progressPanel,
    addedList,
    catalogList,
    moreDisclosure,
    moreList,
    refresh: refreshAgents,
    openConsent,
    closeConsent,
    destroy,
  };
}

export { createAgentOnboardingUi };
