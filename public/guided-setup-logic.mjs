// @ts-check

/**
 * Pure state, copy, role/routing suggestions, checklist, and Apply orchestrator
 * for the 11-step Guided First-Run Setup wizard.
 *
 * Language rule: 6th-grade reading level, no jargon ("AI helper", mention "agent" once in S1;
 * never use banned words: CLI, mux, manifest, probe, allocation, registry).
 */

export const TOTAL_STEPS = 12;

export const HC_DOWNLOAD_URL = 'https://github.com/herdrdev/herdr-core/releases/latest';

/** Muse Code and muse.ai stay optional on first run and are never pre-ticked. */
export const OPTIONAL_ONBOARD_HELPERS = Object.freeze(['muse', 'muse-cli']);

/** @param {string} id */
export function isOptionalOnboardHelper(id) {
  return OPTIONAL_ONBOARD_HELPERS.includes(String(id || '').trim().toLowerCase());
}

export const BANNED_WIZARD_JARGON = Object.freeze([
  'cli',
  'mux',
  'manifest',
  'probe',
  'allocation',
  'registry',
]);

export const WIZARD_COPY = Object.freeze({
  welcomeSkipButton: 'I know my way around - skip setup',
  welcomeStartButton: "I'm new - help me set up",
  rerunButton: 'Run setup again',
  skipLink: 'Skip setup',
  backButton: 'Back',
  nextButton: 'Next',
  applyButton: 'Set it up',
  applyHeading: 'Setting everything up for you...',
  signInPanelTitle: 'Sign in to your agents',
  signInButton: 'Sign in',
  signInLaterAllButton: "I'll do this later",
  doneTitle: "You're all set!",
  continueWithoutButton: 'Continue without these',
  openAgainButton: 'Open again',
  openItNowButton: 'Open it now',
  signInLaterButton: "Continue, I'll sign in later",
  doItLaterButton: "Continue, I'll do it later",
  copyDetailsButton: 'Copy details',
  openLogFolderButton: 'Open log folder',
  openProjectButton: 'Open a project',
  closeButton: 'Close',
  tryAgainButton: 'Try again',
  signedInButton: "I've signed in",
  skipStepButton: 'Skip this one',
  errorTitle: 'Setup paused',
  errorMessage: 'Something went wrong. You can close this and try again from Settings.',
  pickToContinueHint: 'Pick one to continue',
  noChatPaneNote: 'Your current layout does not have a chat panel, so your chats were not placed yet. Click + on any panel header and choose Chat to add one.',
  gitStep: Object.freeze({
    id: 'git',
    title: 'Install Git (optional, recommended)',
    text: 'Git tracks file changes and lets your helpers work on safe copies of your project. You can install it now or skip this step and install it later in Settings.',
    installedText: 'Git installed',
    installButton: 'Install Git',
    checkAgainButton: 'Check again',
    skipNote: 'Click Next to skip for now. Jackalope still works without Git.',
  }),
  hcStep: Object.freeze({
    id: 'hc',
    title: 'Install herdr-core (optional, recommended)',
    text: 'herdr-core (hc) lets your helpers send messages to each other. Without it, they cannot talk to each other and shells are limited. You can download it now or skip this step.',
    installedText: 'herdr-core is installed',
    downloadButton: 'Open download page',
    checkAgainButton: 'Check again',
    skipNote: 'Click Next to skip for now.',
  }),
  steps: Object.freeze([
    {
      id: 'project',
      title: 'What are you working on?',
      text: 'Pick the folder for this project. You can open one you already have or start a new one.',
      openFolder: 'Open a folder',
      useFolder: 'Use this folder',
      newProject: 'New project',
      historyTick: 'Keep a history of changes, so helper work can be undone',
    },
    {
      id: 'helpers',
      title: 'Which AI helpers will you use?',
      text: 'These are AI helpers (called agents) that work for you inside a terminal. Tick the ones you have. You can add more any time.',
      foundTag: 'Found on this computer',
      notInstalledTag: 'Not installed yet',
      unlistedLabel: "A helper that isn't listed",
      unlistedInputLabel: 'What do you type to start it? (for example: my-agent)',
      unlistedNote: 'Jackalope will test it safely before using it.',
      unofficialNote: 'Unofficial: you sign in at muse.ai in your own browser. Jackalope never types your password.',
      dotLabel: 'OpenAI Dot',
      dotDescription: 'Needs Codex installed and signed in. Opens a Codex pane with the Dot option.',
    },
    {
      id: 'chats',
      title: 'Do you also use AI chat websites?',
      text: 'Like Claude, ChatGPT, Gemini or Grok in your browser. The Windows app can keep them right next to your helpers so you can pass work back and forth. On Linux and macOS they open in your browser.',
      yesLabel: 'Yes',
      noLabel: 'No',
      tierLabel: 'Free or paid?',
      otherNote: 'Note: "Other" uses the ChatGPT browser profile for now.',
    },
    {
      id: 'workflows',
      title: 'Want to use a workflow?',
      text: "A workflow is a recipe. It lists the steps and says which helper does each one, like 'make a plan, build it, check it.' It keeps your helpers from getting in each other's way and saves you time and usage.",
      yesLabel: 'Yes, use the recommended one',
      noLabel: 'No thanks',
      note: 'You can change it or make your own later.',
    },
    {
      id: 'roles',
      title: 'Want to give your helpers jobs?',
      text: 'A job (called a role) says what a helper is responsible for. For example, the Planner makes the plan, the Builder writes the code, and the Checker looks for mistakes. When every helper has a clear job, work goes faster and you use less of your limited usage.',
      yesLabel: 'Yes',
      noLabel: 'No',
      suggestionHeading: "Here's my suggestion",
    },
    {
      id: 'routing',
      title: 'Want Jackalope to choose who gets which job?',
      text: 'Jackalope follows your chosen helper order for each job and skips to your next backup if a helper is not ready or runs low on usage. These are starter suggestions based on general strengths that you can change any time, and later Jackalope can measure what works best on your own projects.',
      yesLabel: 'Yes, suggest it',
      noLabel: "No, I'll do it myself",
    },
    {
      id: 'skills',
      title: 'Want to add some skills?',
      text: 'A skill is a small set of instructions that teaches a helper to do something well. Do you also want to pick single skills from your Library?',
      yesLabel: 'Yes, show me a few',
      noLabel: 'No',
    },
    {
      id: 'handoffs',
      title: 'Passing work between helpers',
      text: "When you want a second opinion from a browser chat, Jackalope can prepare a short handoff note in your terminal for you to copy and paste into the chat tab. You copy the chat's reply back into your project so your next helper can pick up from there.",
    },
    {
      id: 'shortcuts',
      title: 'Keyboard shortcuts',
      text: 'You can change any of these in Settings > Keybindings. The guide also lists them.',
    },
    {
      id: 'theme',
      title: 'Pick a look',
      text: 'You can make your own theme in Settings. Every color can be changed.',
    },
    {
      id: 'layout',
      title: 'Move things around',
      text: 'Jackalope comes with ready-made starter layouts under Load Layout, and you can drag any tab or panel to save your own.',
      controlsNote: 'Right-click any tab header for Save Layout, Load Layout, Reset to flow-state, or Clear all panes, or click + in a panel header to add a new tab.',
    },
    {
      id: 'review',
      title: "Here's what I'll set up",
      text: 'Review your choices below. Nothing has been changed yet.',
    },
  ]),
});

export const STARTER_JOBS = Object.freeze([
  { id: 'planner', label: 'Planner', description: 'Makes the plan and checks the final result' },
  { id: 'explorer', label: 'Explorer', description: 'Answers code questions, researches, and writes docs' },
  { id: 'builder', label: 'Builder', description: 'Writes new features, fixes bugs, and adds tests' },
  { id: 'reviewer', label: 'Reviewer', description: 'Checks finished work for mistakes' },
]);

export const CHAT_CHOICES = Object.freeze([
  { id: 'claude', label: 'Claude' },
  { id: 'chatgpt', label: 'ChatGPT' },
  { id: 'gemini', label: 'Gemini' },
  { id: 'grok', label: 'Grok' },
  { id: 'muse-cli', label: 'Meta Muse' },
  { id: 'dot', label: 'OpenAI Dot' },
  { id: 'other', label: 'Other' },
]);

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

/** Found helpers first, unusable ones last. @param {any[]} entries */
export function normalizeHelpers(entries) {
  const rank = (/** @type {{ found: boolean, unsupported: boolean }} */ h) => (h.unsupported ? 2 : h.found ? 0 : 1);
  return entries.map(normalizeHelperOption).sort((a, b) => rank(a) - rank(b));
}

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
 * Create fresh in-memory wizard state (nothing written to disk).
 * @param {{
 *   helpers?: any[],
 *   currentThemeId?: string,
 *   gitAvailable?: boolean,
 *   hcAvailable?: boolean,
 * }} [opts]
 */
export function createInitialWizardState({ helpers = [], currentThemeId = 'default-dark', gitAvailable = true, hcAvailable = true } = {}) {
  const normalizedHelpers = normalizeHelpers(helpers);
  const preTicked = normalizedHelpers.filter((h) => h.found && !h.unsupported && !isOptionalOnboardHelper(h.id)).map((h) => h.id);
  return {
    step: 0,
    gitAvailable: Boolean(gitAvailable),
    showGitStep: gitAvailable === false,
    gitSkipped: false,
    hcAvailable: Boolean(hcAvailable),
    showHcStep: hcAvailable === false,
    hcSkipped: false,
    keepHistory: true,
    helpers: normalizedHelpers,
    selectedHelpers: preTicked,
    customHelperEnabled: false,
    customHelperCommand: '',
    useChats: /** @type {boolean | null} */ (null),
    selectedChats: /** @type {string[]} */ ([]),
    chatTiers: /** @type {Record<string, 'free' | 'paid'>} */ ({}),
    otherChatName: '',
    useWorkflow: /** @type {boolean | null} */ (null),
    useRoles: /** @type {boolean | null} */ (null),
    rolesSubScreen: false,
    roleAssignments: suggestRoleAssignments(preTicked.filter((id) => normalizedHelpers.find((h) => h.id === id)?.ready)),
    roleLists: suggestRoleLists(preTicked.filter((id) => normalizedHelpers.find((h) => h.id === id)?.ready)),
    useRouting: /** @type {boolean | null} */ (null),
    // Ticked by the app when it can install packs (see guided-setup.mjs).
    skillPacks: /** @type {string[]} */ ([]),
    useSkills: /** @type {boolean | null} */ (null),
    selectedSkills: /** @type {string[]} */ ([]),
    skillsCatalog: /** @type {Array<{ name: string, source?: string, summary?: string, installed?: string[], eligible?: string[], detected?: string[] }>} */ ([]),
    detectedSkillAgents: /** @type {string[]} */ ([]),
    initialThemeId: currentThemeId,
    selectedThemeId: currentThemeId,
    selectedDot: false,
  };
}

/** Record that the user left the Git step with Next while Git is still missing. @param {any} state */
export function skipGitStep(state) {
  if (!state?.showGitStep || state.gitAvailable) return;
  state.gitSkipped = true;
}

/** Record that the user left the herdr-core step with Next while it is still missing. @param {any} state */
export function skipHcStep(state) {
  if (!state?.showHcStep || state.hcAvailable) return;
  state.hcSkipped = true;
}

/**
 * Helpers the user ticked that are actually ready (signed in / connected).
 * @param {ReturnType<typeof createInitialWizardState>} state
 * @returns {string[]}
 */
export function readySelectedHelpers(state) {
  const ids = [];
  for (const id of state?.selectedHelpers ?? []) {
    const helper = (state.helpers ?? []).find((h) => h.id === id);
    if (helper && !helper.unsupported && helper.ready) ids.push(id);
  }
  if (state?.customHelperEnabled && state.customHelperCommand.trim()) {
    ids.push(state.customHelperCommand.trim().toLowerCase().replace(/[^a-z0-9-]+/g, '-'));
  }
  return ids;
}

/**
 * Suggest starter jobs (Planner, Explorer, Builder, Reviewer) from the helpers ticked in S1.
 * - Works for 1, 2, 3, or more helpers.
 * - Reviewer MUST differ from Builder whenever >= 2 helpers are ticked.
 * @param {string[]} selectedHelpers
 * @returns {{ planner: string, explorer: string, builder: string, reviewer: string }}
 */
export function suggestRoleAssignments(selectedHelpers) {
  const list = [...new Set((selectedHelpers ?? []).map((id) => String(id).trim().toLowerCase()).filter(Boolean))];
  if (list.length === 0) {
    return { planner: '', explorer: '', builder: '', reviewer: '' };
  }
  if (list.length === 1) {
    const only = list[0];
    return { planner: only, explorer: only, builder: only, reviewer: only };
  }

  /** @param {string[]} preferred @param {string} fallback */
  const pick = (preferred, fallback) => preferred.find((id) => list.includes(id)) ?? fallback;
  const planner = pick(['claude', 'claude-code', 'agy', 'codex'], list[0]);
  const builder = pick(['codex', 'agy', 'claude', 'claude-code'], list.find((id) => id !== planner) ?? list[0]);
  const explorer = pick(['agy', 'claude', 'claude-code', 'codex'], list.find((id) => id !== builder && id !== planner) ?? builder);

  // Reviewer must differ from Builder when >= 2 helpers are selected.
  const reviewCandidates = ['agy', 'claude', 'claude-code', 'codex', ...list].filter((id) => list.includes(id) && id !== builder);
  const reviewer = reviewCandidates[0] ?? list.find((id) => id !== builder) ?? builder;

  return { planner, explorer, builder, reviewer };
}

/**
 * Build initial ordered helper lists (up to 3 choices per job, starting with the suggested first choice).
 * @param {string[]} selectedHelpers
 * @returns {{ planner: string[], explorer: string[], builder: string[], reviewer: string[] }}
 */
export function suggestRoleLists(selectedHelpers) {
  const first = suggestRoleAssignments(selectedHelpers);
  return {
    planner: first.planner ? [first.planner] : [],
    explorer: first.explorer ? [first.explorer] : [],
    builder: first.builder ? [first.builder] : [],
    reviewer: first.reviewer ? [first.reviewer] : [],
  };
}

/**
 * Build one short muted reason line for a job's first choice from the real suggestion logic.
 * Never invents text; returns a plain sentence grounded in the actual selected helpers.
 * @param {'planner' | 'explorer' | 'builder' | 'reviewer'} jobId
 * @param {string} agentId
 * @param {Array<{ id: string, label: string }>} picked
 * @param {{ planner: string, explorer: string, builder: string, reviewer: string }} suggested
 * @returns {string}
 */
export function getJobSuggestionReason(jobId, agentId, picked, suggested) {
  if (!agentId) return '';
  const name = picked.find((p) => p.id === agentId)?.label || agentId;
  if (picked.length === 1) {
    return `${name} is the only helper picked, so it handles this job.`;
  }
  if (suggested[jobId] !== agentId) {
    return `You picked ${name} first for this job.`;
  }
  if (jobId === 'planner') {
    return `${name} is suggested first for planning and checking the final result.`;
  }
  if (jobId === 'builder') {
    return `${name} is suggested first for writing code and running tests.`;
  }
  if (jobId === 'explorer') {
    return `${name} is suggested first for exploring code and writing docs.`;
  }
  if (jobId === 'reviewer') {
    const builderName = picked.find((p) => p.id === suggested.builder)?.label || suggested.builder;
    if (builderName && suggested.builder && suggested.builder !== agentId) {
      return `${name} is suggested first so a different helper checks ${builderName}'s work.`;
    }
    return `${name} is suggested first for checking finished work.`;
  }
  return '';
}

export const ROLE_SKIP_VALUE = '__skip__';

/**
 * Return a plain reason if a helper cannot be assigned to a role, or '' if assignable.
 * @param {{ id?: string, label?: string, installed?: boolean, signedIn?: boolean } | undefined} helper
 * @returns {string}
 */
export function getHelperUnassignableReason(helper) {
  if (!helper) return 'Helper is unavailable';
  if (helper.installed === false) return 'Not installed';
  if (helper.signedIn === false) return 'Not signed in';
  return '';
}

/**
 * Validate role assignments against team rules:
 * - Every role must have an assignable helper or be explicitly skipped.
 * - Not-installed or not-signed-in helpers cannot be assigned.
 * - Reviewer must differ from Builder when 2+ ready helpers exist; allowed with a warning when only 1 ready helper exists.
 * @param {Record<string, string[]>} roleLists
 * @param {Array<{ id: string, label?: string, installed?: boolean, signedIn?: boolean }>} helpers
 */
export function validateRoleAssignments(roleLists = {}, helpers = []) {
  const byId = new Map((helpers ?? []).map((h) => [h.id, h]));
  const ready = (helpers ?? []).filter((h) => !getHelperUnassignableReason(h));
  const errors = [];
  const warnings = [];
  for (const job of STARTER_JOBS) {
    const list = Array.isArray(roleLists[job.id]) ? roleLists[job.id] : [];
    if (list.length === 0) {
      errors.push(`${job.label} must have a helper assigned or be explicitly skipped.`);
      continue;
    }
    if (list[0] === ROLE_SKIP_VALUE) continue;
    for (const id of list) {
      if (id === ROLE_SKIP_VALUE) continue;
      const helper = byId.get(id);
      const reason = getHelperUnassignableReason(helper);
      if (reason) {
        errors.push(`${helper?.label || id} cannot be assigned to ${job.label}: ${reason}.`);
      }
    }
  }
  const builder = Array.isArray(roleLists.builder) ? roleLists.builder[0] : '';
  const reviewer = Array.isArray(roleLists.reviewer) ? roleLists.reviewer[0] : '';
  if (builder && reviewer && builder !== ROLE_SKIP_VALUE && reviewer !== ROLE_SKIP_VALUE && builder === reviewer) {
    if (ready.length >= 2) {
      errors.push('Reviewer must be different from Builder when two or more helpers are ready.');
    } else if (ready.length === 1) {
      warnings.push('Only one helper is ready, so it will both build and review.');
    }
  }
  return { ok: errors.length === 0, errors, warnings };
}

/**
 * Build compact "By helper" summary lines from ordered roleLists.
 * @param {Array<{ id: string, label: string }>} picked
 * @param {{ planner: string[], explorer: string[], builder: string[], reviewer: string[] }} roleLists
 * @returns {Array<{ id: string, label: string, text: string }>}
 */
export function buildByHelperSummary(picked, roleLists) {
  return picked.map((helper) => {
    /** @type {string[]} */
    const primaryJobs = [];
    /** @type {string[]} */
    const backupJobs = [];
    for (const job of STARTER_JOBS) {
      const list = roleLists[/** @type {keyof typeof roleLists} */ (job.id)] ?? [];
      if (list[0] === helper.id) primaryJobs.push(job.label);
      else if (list.includes(helper.id)) backupJobs.push(job.label);
    }
    let summary = 'No job yet';
    if (primaryJobs.length && backupJobs.length) {
      summary = `${primaryJobs.join(', ')} (backup: ${backupJobs.join(', ')})`;
    } else if (primaryJobs.length) {
      summary = primaryJobs.join(', ');
    } else if (backupJobs.length) {
      summary = `Backup for ${backupJobs.join(', ')}`;
    }
    return { id: helper.id, label: helper.label, text: `${helper.label}: ${summary}` };
  });
}

/**
 * Build task routing order from role assignments (single strings OR ordered backup lists) + selected helpers.
 * @param {{ planner: string | string[], explorer: string | string[], builder: string | string[], reviewer: string | string[] }} roles
 * @param {string[]} selectedHelpers
 * @returns {Record<string, string[]>}
 */
export function suggestRoutingFromRoles(roles, selectedHelpers) {
  /** @param {string | string[] | undefined} val */
  const asList = (val) => (Array.isArray(val) ? val : (val ? [val] : []));
  /** @param {string[]} arr */
  const unique = (arr) => [...new Set(arr.filter(Boolean))];
  const all = unique(selectedHelpers ?? []);
  /** @param {string} id */
  const toSurface = (id) => (id === 'agy' ? 'gemini' : id);
  /** @param {...(string | string[] | undefined)} parts */
  const order = (...parts) => unique([...parts.flatMap(asList), ...all]).map(toSurface);

  return {
    architecture: order(roles.planner, roles.explorer, roles.builder),
    analysis: order(roles.explorer, roles.planner, roles.builder),
    research: order(roles.explorer, roles.planner, roles.builder),
    implementation: order(roles.builder, roles.explorer, roles.planner),
    testing: order(roles.builder, roles.explorer, roles.planner),
    review: order(roles.reviewer, roles.planner, roles.explorer, roles.builder),
  };
}

/**
 * Build one plain confirmation sentence for a question step based on real wizard state.
 * Returns empty string when no choice has been made yet.
 * @param {string} stepId
 * @param {ReturnType<typeof createInitialWizardState>} state
 * @returns {string}
 */
export function buildChoiceConfirmation(stepId, state) {
  /** @param {string} id */
  const labelFor = (id) => {
    if (!id) return '';
    const found = state.helpers.find((h) => h.id === id);
    if (found?.label) return found.label;
    if (state.customHelperEnabled && state.customHelperCommand.trim()) {
      const safe = state.customHelperCommand.trim().toLowerCase().replace(/[^a-z0-9-]+/g, '-');
      if (safe === id) return state.customHelperCommand.trim();
    }
    return id;
  };

  if (stepId === 'chats') {
    if (state.useChats === true) return 'Good. Tick the browser chats you use below and choose Free or Paid for each.';
    if (state.useChats === false) return 'Okay. No browser chats for now. You can add them later in Accounts.';
  }
  if (stepId === 'workflows') {
    if (state.useWorkflow === true) return "Good. I'll add the recommended workflow: Plan, Explore, Build, Verify, Review, Accept.";
    if (state.useWorkflow === false) return 'Okay. No workflow for now. You can add one later.';
  }
  if (stepId === 'roles') {
    if (state.useRoles === true) return "Next you'll see my suggestion for who does what.";
    if (state.useRoles === false) return 'Okay. You can give helpers jobs later.';
  }
  if (stepId === 'routing') {
    if (state.useRouting === true) {
      const r = state.roleAssignments;
      const planner = labelFor(r.planner);
      const builder = labelFor(r.builder);
      const reviewer = labelFor(r.reviewer);
      if (planner && builder && reviewer) {
        return `Planning goes to ${planner}, building to ${builder}, checking to ${reviewer}. This is only a starting point and you can change it any time.`;
      }
      return 'Good. Once you add helpers, Jackalope will suggest who gets each job. This is only a starting point.';
    }
    if (state.useRouting === false) return "Okay. You'll choose who gets which job yourself.";
  }
  if (stepId === 'skills') {
    if (state.useSkills === true) return 'Pick the ones you want below. Nothing is installed unless you tick it.';
    if (state.useSkills === false) return 'Okay. No extra skills for now. You can add them later in Library.';
  }
  return '';
}

/**
 * Build plain-language checklist items for S11 ("Here's what I'll set up").
 * Includes skipped choices explicitly as "Skipped: ...".
 * @param {ReturnType<typeof createInitialWizardState>} state
 * @param {{ themeNames?: Record<string, string> }} [opts]
 * @returns {string[]}
 */
export function buildReviewChecklist(state, { themeNames = {} } = {}) {
  /** @type {string[]} */
  const items = [];
  /** @param {string} id */
  const labelFor = (id) => state.helpers.find((h) => h.id === id)?.label || id;

  if (state.showGitStep && !state.gitAvailable && !state.gitSkipped) {
    items.push('Install Git.');
  }

  const helpers = state.selectedHelpers.map(labelFor);
  if (state.customHelperEnabled && state.customHelperCommand.trim()) {
    helpers.push(state.customHelperCommand.trim());
  }
  if (helpers.length) {
    items.push(`Connect your AI helpers: ${helpers.join(', ')}.`);
  } else {
    items.push('No AI helpers selected yet (you can add them later in Accounts).');
  }
  if (state.selectedDot) {
    items.push('Open a Codex pane with the Dot option.');
  }
  if (state.showHcStep && !state.hcAvailable && !state.hcSkipped) {
    items.push('Download herdr-core (hc) so helpers can message each other.');
  }

  if (state.useChats === true && state.selectedChats.length) {
    const names = state.selectedChats.map((id) => {
      const base = id === 'other' && state.otherChatName.trim()
        ? state.otherChatName.trim()
        : (CHAT_CHOICES.find((c) => c.id === id)?.label || id);
      const tier = state.chatTiers?.[id] === 'paid' ? 'Paid' : 'Free';
      return `${base} (${tier})`;
    });
    items.push(`Add browser chat tabs for: ${names.join(', ')} — set as second opinion for reviews.`);
  } else if (state.useChats === false) {
    items.push('Skipped: browser chat tabs.');
  }

  if (state.useWorkflow === true) {
    items.push('Keep the recommended workflow ready in your Library.');
  } else if (state.useWorkflow === false) {
    items.push('Skipped: recommended workflow.');
  }

  if (state.useRoles === true && readySelectedHelpers(state).length) {
    const lists = state.roleLists ?? suggestRoleLists(readySelectedHelpers(state));
    /** @param {'planner' | 'explorer' | 'builder' | 'reviewer'} key */
    const formatJob = (key) => {
      const ids = lists[key]?.length ? lists[key] : (state.roleAssignments?.[key] ? [state.roleAssignments[key]] : []);
      return ids.map(labelFor).join(' → ');
    };
    items.push(
      `Set up helper jobs: Planner (${formatJob('planner')}), Explorer (${formatJob('explorer')}), Builder (${formatJob('builder')}), Reviewer (${formatJob('reviewer')}).`,
    );
  } else if (state.useRoles === false) {
    items.push('Skipped: helper jobs.');
  }

  if (state.useRouting === true && readySelectedHelpers(state).length) {
    items.push('Save suggested routing so each kind of task goes to the right helper.');
  } else if (state.useRouting === false) {
    items.push('Skipped: automatic job routing.');
  }

  if (canInstallSkillPacks(state) && state.skillPacks.length) {
    items.push(`Install workflow skill packs: ${SKILL_PACK_OPTIONS.filter((p) => state.skillPacks.includes(p.id)).map((p) => p.label).join(', ')}.`);
  }

  if (state.useSkills === true && state.selectedSkills.length) {
    items.push(`Install ${state.selectedSkills.length} selected ${state.selectedSkills.length === 1 ? 'skill' : 'skills'}: ${state.selectedSkills.join(', ')}.`);
  } else if (state.useSkills === false) {
    items.push('Skipped: extra skills.');
  }

  if (state.selectedThemeId && state.selectedThemeId !== state.initialThemeId) {
    const themeLabel = themeNames[state.selectedThemeId] || state.selectedThemeId;
    items.push(`Switch the look to ${themeLabel}.`);
  }

  return items;
}

/**
 * Things the user still has to do after review or finish — apply will not finish these.
 * @param {ReturnType<typeof createInitialWizardState>} state
 * @returns {string[]}
 */
export function buildRemainingSetupItems(state) {
  /** @type {string[]} */
  const items = [];
  /** @param {string} id */
  const labelFor = (id) => state.helpers.find((h) => h.id === id)?.label || id;
  if (state.showGitStep && !state.gitAvailable && state.gitSkipped) {
    items.push('Install Git later in Settings if you want file history.');
  }
  if (state.showHcStep && !state.hcAvailable) {
    items.push('Install herdr-core (hc) so helpers can message each other and shells are not limited.');
  }
  const notReady = (state.selectedHelpers ?? [])
    .filter((id) => {
      const helper = state.helpers.find((h) => h.id === id);
      // Local models have no account.
      return helper && !helper.unsupported && !helper.ready && id !== 'ollama' && id !== 'lmstudio';
    })
    .map(labelFor);
  if (notReady.length) {
    items.push(`Sign in to: ${notReady.join(', ')}.`);
  }
  if (state.selectedDot) {
    const codex = state.helpers.find((h) => h.id === 'codex');
    if (!codex?.ready) items.push('Install and sign in to Codex before Dot can open.');
  }
  if (!readySelectedHelpers(state).length) {
    items.push('Connect at least one helper when you are ready (Accounts).');
  }
  return items;
}

/**
 * Static check helper: returns any banned jargon word found in a text string.
 * @param {string} text
 * @returns {string[]}
 */
export function findBannedJargon(text) {
  if (typeof text !== 'string') return [];
  const found = [];
  for (const word of BANNED_WIZARD_JARGON) {
    const rx = new RegExp(`\\b${word}\\b`, 'i');
    if (rx.test(text)) found.push(word);
  }
  return found;
}

export const DEFAULT_STEP_TIMEOUT_MS = 45_000;
export const DEFAULT_INSTALL_TIMEOUT_MS = 5 * 60 * 1000;
export const NO_AGENT_DETECTED_NOTE = 'Install at least one agent to use this. You can do that in Settings > Agents.';
/** Optional workflow packs offered during setup and to existing users. */
export const SKILL_PACK_OPTIONS = [
  { id: 'jackalope', label: 'Jackalope skills', summary: 'Find the next step, shape, plan, investigate, design, review and clean up.', source: 'github.com/Thoughtformer/jackalope-skills' },
  { id: 'mattpocock', label: 'Matt Pocock skills', summary: 'Plan, write specs and tickets, build test-first and review.', source: 'github.com/mattpocock/skills' },
  { id: 'pstack', label: 'pstack (poteto)', summary: 'Rigorous investigate, design, verify and review playbooks.', source: 'github.com/cursor/plugins' },
];

const PACK_AGENTS = new Set(['claude', 'codex', 'agy', 'antigravity', 'claude-code', 'grok', 'gemini', 'ollama', 'lmstudio']);

/**
 * True when at least one chosen or detected helper has a skill system the packs support.
 * @param {{ selectedHelpers?: string[], helpers?: Array<{ id: string, unsupported?: boolean, found?: boolean, ready?: boolean }> }} state
 */
export function canInstallSkillPacks(state) {
  const ids = [...(state.selectedHelpers ?? []), ...(state.helpers ?? []).filter((h) => h && !h.unsupported && (h.found || h.ready)).map((h) => h.id)];
  return ids.some((id) => PACK_AGENTS.has(String(id).toLowerCase()));
}

export const SKILLS_NO_AGENT_NOTE = 'Skills teach a helper to do something well. Once at least one agent is installed and connected, open Library > Skills to see and add them.';
export const PROGRESS_MASCOT_SIZE_PX = 20;
export const PROGRESS_BAR_HEIGHT_PX = 28;
export const INSTALL_RECHECK_WINDOW_MS = 15_000;
export const INSTALL_RECHECK_INTERVAL_MS = 1_500;
export const GIT_NOT_FOUND_FALLBACK_PREFIX = "We couldn't find Git yet. If you installed it another way, ";

/**
 * Poll a detection callback until the tool is found or `windowMs` (~15s) elapses.
 * Injectable `now` and `wait` keep unit tests deterministic with fake timers.
 * @param {() => Promise<any>} checkFn
 * @param {{
 *   windowMs?: number,
 *   intervalMs?: number,
 *   signal?: AbortSignal,
 *   now?: () => number,
 *   wait?: (ms: number) => Promise<void>,
 * }} [opts]
 * @returns {Promise<{ detected: boolean, result: any }>}
 */
export async function pollUntilDetected(checkFn, {
  windowMs = INSTALL_RECHECK_WINDOW_MS,
  intervalMs = INSTALL_RECHECK_INTERVAL_MS,
  signal,
  now = Date.now,
  wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
} = {}) {
  const deadline = now() + Math.max(0, Number(windowMs) || 0);
  while (!signal?.aborted) {
    const res = await Promise.resolve(checkFn()).catch(() => null);
    if (res && (res === true || res.available === true || res.found === true || res.installed === true)) {
      return { detected: true, result: res };
    }
    const remaining = deadline - now();
    if (remaining <= 0) break;
    await wait(Math.min(Math.max(10, Number(intervalMs) || 100), remaining));
  }
  return { detected: false, result: null };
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

/**
 * Map wizard/catalog helper IDs to canonical skill-library agent IDs.
 * @param {string} id
 * @returns {string}
 */
export function normalizeSkillAgentId(id) {
  const clean = String(id || '').trim().toLowerCase();
  if (clean === 'claude-code' || clean === 'claude') return 'claude';
  if (clean === 'antigravity' || clean === 'agy') return 'agy';
  return clean;
}

/**
 * Resolve which detected agents are eligible to receive a skill.
 * Defaults to all detected agents that do not already have the skill installed.
 *
 * @param {{ name: string, installed?: string[], eligible?: string[], detected?: string[] } | null | undefined} skill
 * @param {Array<{ id: string, found?: boolean, ready?: boolean, unsupported?: boolean }>} [helpers]
 * @param {string[]} [detectedSkillAgents]
 * @returns {{ eligibleAgents: string[], alreadyInstalledAgents: string[], available: boolean, reason: string }}
 */
export function resolveSkillTargets(skill, helpers = [], detectedSkillAgents = []) {
  const fromLibrary = Array.isArray(skill?.detected) && skill.detected.length
    ? skill.detected
    : (Array.isArray(detectedSkillAgents) ? detectedSkillAgents : []);
  const fromHelpers = (Array.isArray(helpers) ? helpers : [])
    .filter((h) => h && !h.unsupported && (h.found || h.ready))
    .map((h) => normalizeSkillAgentId(h.id));
  const detected = [...new Set([...fromLibrary, ...fromHelpers].map(normalizeSkillAgentId).filter(Boolean))];
  const installed = [...new Set((Array.isArray(skill?.installed) ? skill.installed : []).map(normalizeSkillAgentId).filter(Boolean))];
  const explicitEligible = Array.isArray(skill?.eligible)
    ? [...new Set(skill.eligible.map(normalizeSkillAgentId).filter(Boolean))]
    : null;
  const baseEligible = explicitEligible !== null
    ? explicitEligible.filter((id) => !installed.includes(id))
    : detected.filter((id) => !installed.includes(id));
  const eligibleAgents = baseEligible.filter((id) => detected.length === 0 || detected.includes(id));

  if (eligibleAgents.length > 0) {
    return { eligibleAgents, alreadyInstalledAgents: installed, available: true, reason: '' };
  }
  if (installed.length > 0 && detected.length > 0 && detected.every((id) => installed.includes(id))) {
    return {
      eligibleAgents: [],
      alreadyInstalledAgents: installed,
      available: false,
      reason: 'Already installed for all your agents',
    };
  }
  return {
    eligibleAgents: [],
    alreadyInstalledAgents: installed,
    available: false,
    reason: 'Not available for your agents',
  };
}

/**
 * Partition available skills into installable skills (at least one eligible detected agent)
 * and unavailable skills (shown as "Not available for your agents" before install, never queued as failures).
 *
 * @param {Array<{ name: string, source?: string, summary?: string, installed?: string[], eligible?: string[], detected?: string[] }>} skills
 * @param {Array<{ id: string, found?: boolean, ready?: boolean, unsupported?: boolean }>} [helpers]
 * @param {string[]} [detectedSkillAgents]
 */
export function partitionWizardSkills(skills, helpers = [], detectedSkillAgents = []) {
  const installable = [];
  const unavailable = [];
  for (const skill of (Array.isArray(skills) ? skills : [])) {
    if (!skill || !skill.name) continue;
    const resolution = resolveSkillTargets(skill, helpers, detectedSkillAgents);
    const enriched = {
      ...skill,
      eligibleAgents: resolution.eligibleAgents,
      alreadyInstalledAgents: resolution.alreadyInstalledAgents,
      unavailableReason: resolution.reason,
    };
    if (resolution.available) installable.push(enriched);
    else unavailable.push(enriched);
  }
  return { installable, unavailable };
}

/**
 * Pure check: Skills step only shows the Yes/No choice and list when at least one
 * agent is detected AND skills can be listed.
 * @param {Array<any> | null | undefined} helpers
 * @param {Array<any> | null | undefined} skills
 * @returns {boolean}
 */
export function canShowSkillsChoice(helpers, skills) {
  if (!hasDetectedAgent(helpers)) return false;
  return Array.isArray(skills) && skills.length > 0;
}

/**
 * Pure positioning function for the progress bar mascot sprite.
 * Keeps the sprite fully inside [0, barWidthPx - spriteWidthPx] at 0% and 100%,
 * and returns mode: 'indeterminate' when progress cannot be measured.
 * @param {{ completed?: number, total?: number, indeterminate?: boolean, barWidthPx?: number, spriteWidthPx?: number }} [opts]
 */
export function computeMascotProgress({
  completed = 0,
  total = 0,
  indeterminate = false,
  barWidthPx = 200,
  spriteWidthPx = PROGRESS_MASCOT_SIZE_PX,
} = {}) {
  const safeSprite = Math.max(1, Number(spriteWidthPx) || 20);
  const safeBar = Math.max(safeSprite, Number(barWidthPx) || 200);
  const maxLeft = Math.max(0, safeBar - safeSprite);
  if (indeterminate || !total || total <= 0) {
    return {
      percent: 0,
      fillPercent: 0,
      leftPx: Math.round(maxLeft / 2),
      leftPercent: 50,
      mode: /** @type {'indeterminate'} */ ('indeterminate'),
    };
  }
  const ratio = Math.max(0, Math.min(1, completed / total));
  const fillPercent = Math.round(ratio * 100);
  const rawLeft = ratio * safeBar - safeSprite;
  const leftPx = Math.max(0, Math.min(maxLeft, Math.round(rawLeft)));
  const leftPercent = safeBar > 0 ? Math.max(0, Math.min(100, (leftPx / safeBar) * 100)) : 0;
  return {
    percent: fillPercent,
    fillPercent,
    leftPx,
    leftPercent,
    mode: /** @type {'determinate'} */ ('determinate'),
  };
}

/**
 * Honest finish heading: only says "You're all set!" when zero items failed or are pending.
 * @param {number} attentionCount
 * @returns {string}
 */
export function formatFinishTitle(attentionCount) {
  if (!attentionCount || attentionCount <= 0) return WIZARD_COPY.doneTitle;
  return attentionCount === 1
    ? 'Almost there: 1 thing needs attention'
    : `Almost there: ${attentionCount} things need attention`;
}

/**
 * Count total tasks that applyWizardPlan will execute so the overall progress bar
 * can display "X of Y done".
 * @param {ReturnType<typeof createInitialWizardState>} state
 * @param {{ splitAgentSteps?: boolean, includeGitInstall?: boolean }} [opts]
 * @returns {number}
 */
export function countPlannedWizardSteps(state, { splitAgentSteps = false, includeGitInstall = false } = {}) {
  let count = 0;
  if (includeGitInstall && state.showGitStep && !state.gitAvailable && !state.gitSkipped) count += 1;
  for (const id of state.selectedHelpers) {
    const helper = state.helpers.find((h) => h.id === id);
    if (!helper || helper.unsupported || helper.ready) continue;
    if (!helper.found && !helper.autoInstall) continue;
    if (splitAgentSteps && !helper.found && helper.autoInstall) count += 2;
    else if (!helper.found && helper.autoInstall) count += 1;
    else if (splitAgentSteps) count += 1;
  }
  if (state.customHelperEnabled && state.customHelperCommand.trim()) count += 1;
  if (state.selectedDot) count += 1;
  if (state.useChats && state.selectedChats.length) count += state.selectedChats.length;
  if ((state.useRouting || state.useRoles) && readySelectedHelpers(state).length) count += 1;
  if (canInstallSkillPacks(state) && state.skillPacks.length) count += 1;
  if (state.useSkills && state.selectedSkills.length) {
    if (Array.isArray(state.skillsCatalog) && state.skillsCatalog.length) {
      for (const skillName of state.selectedSkills) {
        const entry = state.skillsCatalog.find((s) => s.name === skillName);
        if (!entry) {
          count += 1;
          continue;
        }
        const resolved = resolveSkillTargets(entry, state.helpers, state.detectedSkillAgents);
        if (resolved.available) count += 1;
      }
    } else {
      count += state.selectedSkills.length;
    }
  }
  if (state.selectedThemeId && state.selectedThemeId !== state.initialThemeId) count += 1;
  return count;
}

/**
 * Execute the S11 Apply plan using ONLY existing engine actions.
 * Never throws unhandled stack traces; reports plain one-sentence errors per step,
 * enforces generous install timeouts (and no short timeout on sign-in connect),
 * and continues independently with the remaining steps.
 *
 * @param {ReturnType<typeof createInitialWizardState>} state
 * @param {{
 *   installGit?: (opts?: { signal?: AbortSignal, onPhase?: (phase: string) => void }) => Promise<{ ok: boolean, message?: string, details?: string, logFile?: string | null, logTail?: string }>,
 *   onboardHelper?: (helper: { id: string, label: string, catalogId: string | null, customBinary?: string }, opts?: { signal?: AbortSignal, onPhase?: (phase: string) => void }) => Promise<{ ok: boolean, message?: string, details?: string, logFile?: string | null, logTail?: string, pending?: boolean, skipped?: boolean, activeRun?: any }>,
 *   installHelper?: (helper: { id: string, label: string, catalogId: string | null, customBinary?: string }, opts?: { signal?: AbortSignal, onPhase?: (phase: string) => void }) => Promise<{ ok: boolean, message?: string, details?: string, logFile?: string | null, logTail?: string, activeRun?: any }>,
 *   connectHelper?: (helper: { id: string, label: string, catalogId: string | null, customBinary?: string }, opts?: { signal?: AbortSignal, onPhase?: (phase: string) => void }) => Promise<{ ok: boolean, message?: string, details?: string, logFile?: string | null, logTail?: string, pending?: boolean, skipped?: boolean, activeRun?: any }>,
 *   addChatProfile: (chat: { provider: string, label: string, tier: 'free' | 'paid', role: string }) => Promise<{ docked?: boolean } | void>,
 *   openAgents?: (agents: Array<{ id: string, approvalMode?: string }>) => Promise<any>,
 *   saveRouting: (routes: Record<string, string[]>) => Promise<void>,
 *   installSkill: (skillName: string, helpers: string[]) => Promise<{ ok?: boolean, skipped?: boolean, unrecoverable?: boolean, chooseAgents?: boolean, message?: string, details?: string } | void>,
 *   declineSkillPacks?: () => Promise<any>,
 *   installSkillPacks?: (packs: string[]) => Promise<{ ok?: boolean, unrecoverable?: boolean, message?: string, details?: string } | void>,
 *   saveTheme: (themeId: string) => Promise<void>,
 *   onStepUpdate?: (step: {
 *     key: string,
 *     label: string,
 *     status: 'running' | 'done' | 'skipped' | 'pending' | 'failed',
 *     phase?: string,
 *     message?: string,
 *     details?: string,
 *     logFile?: string | null,
 *     logTail?: string,
 *     activeRun?: any,
 *     unrecoverable?: boolean,
 *     chooseAgents?: boolean,
 *     retry?: () => Promise<any>,
 *   }) => void,
 *   stepTimeoutMs?: number,
 *   installTimeoutMs?: number,
 *   signal?: AbortSignal,
 * }} handlers
 */
export async function applyWizardPlan(state, handlers) {
  /** @type {Array<{ key: string, label: string, ok: boolean, status: 'done' | 'skipped' | 'pending' | 'failed', message?: string, details?: string, logFile?: string | null, logTail?: string, activeRun?: any, docked?: boolean, unrecoverable?: boolean, chooseAgents?: boolean, retry?: () => Promise<any> }>} */
  const summary = [];
  const timeoutMs = typeof handlers.stepTimeoutMs === 'number' && handlers.stepTimeoutMs > 0
    ? handlers.stepTimeoutMs
    : DEFAULT_STEP_TIMEOUT_MS;
  const installTimeoutMs = typeof handlers.installTimeoutMs === 'number' && handlers.installTimeoutMs > 0
    ? handlers.installTimeoutMs
    : (typeof handlers.stepTimeoutMs === 'number' && handlers.stepTimeoutMs > 0 ? handlers.stepTimeoutMs : DEFAULT_INSTALL_TIMEOUT_MS);
  const signal = handlers.signal;

  /**
   * @template T
   * @param {Promise<T>} promise
   * @param {string} label
   * @param {AbortController} stepAbort
   * @param {number | null} limitMs
   * @returns {Promise<T>}
   */
  const withTimeout = (promise, label, stepAbort, limitMs) => new Promise((resolve, reject) => {
    /** @type {ReturnType<typeof setTimeout> | null} */
    let timer = null;
    const onAbort = () => {
      if (timer) clearTimeout(timer);
      stepAbort.abort();
      reject(new Error('Setup was closed.'));
    };
    if (signal?.aborted) {
      onAbort();
      return;
    }
    signal?.addEventListener('abort', onAbort, { once: true });
    if (typeof limitMs === 'number' && limitMs > 0) {
      timer = setTimeout(() => {
        signal?.removeEventListener('abort', onAbort);
        stepAbort.abort();
        reject(new Error(`${label} took too long. You can try again or continue without it.`));
      }, limitMs);
    }
    Promise.resolve(promise).then(
      (value) => {
        if (timer) clearTimeout(timer);
        signal?.removeEventListener('abort', onAbort);
        resolve(value);
      },
      (err) => {
        if (timer) clearTimeout(timer);
        signal?.removeEventListener('abort', onAbort);
        reject(err);
      },
    );
  });

  /**
   * @param {string} key
   * @param {string} label
   * @param {(stepSignal: AbortSignal, helpers: { onPhase: (phase: string) => void }) => Promise<any>} fn
   * @param {{ timeoutMs?: number | null, initialPhase?: string, donePhase?: string }} [taskOpts]
   */
  const runTask = async (key, label, fn, taskOpts = {}) => {
    if (signal?.aborted) return null;
    const limitMs = taskOpts.timeoutMs === null ? null : (taskOpts.timeoutMs ?? timeoutMs);
    let currentPhase = taskOpts.initialPhase || 'Working';
    const upsertSummary = (/** @type {any} */ entry) => {
      const idx = summary.findIndex((s) => s.key === key);
      if (idx >= 0) summary[idx] = entry;
      else summary.push(entry);
    };
    const retry = () => runTask(key, label, fn, taskOpts);
    handlers.onStepUpdate?.({ key, label, status: 'running', phase: currentPhase });
    const stepAbort = new AbortController();
    const onPhase = (/** @type {string} */ phase) => {
      if (signal?.aborted || stepAbort.signal.aborted) return;
      currentPhase = phase;
      handlers.onStepUpdate?.({ key, label, status: 'running', phase });
    };
    try {
      const res = await withTimeout(fn(stepAbort.signal, { onPhase }), label, stepAbort, limitMs);
      if (signal?.aborted) return null;
      if (res && res.ok === false) {
        const status = res.skipped ? 'skipped' : (res.pending ? 'pending' : 'failed');
        const msg = res.message || `Could not finish ${label.toLowerCase()}.`;
        const details = typeof res.details === 'string' ? res.details : '';
        const logFile = typeof res.logFile === 'string' ? res.logFile : null;
        const logTail = typeof res.logTail === 'string' ? res.logTail : '';
        const unrecoverable = Boolean(res.unrecoverable);
        const chooseAgents = Boolean(res.chooseAgents);
        const retryFn = (status === 'skipped' || unrecoverable) ? undefined : retry;
        handlers.onStepUpdate?.({
          key,
          label,
          status,
          phase: status === 'skipped' ? 'Skipped' : (status === 'pending' ? 'Sign in later' : 'Needs attention'),
          message: msg,
          details,
          logFile,
          logTail,
          activeRun: res.activeRun,
          unrecoverable,
          chooseAgents,
          retry: retryFn,
        });
        const entry = {
          key,
          label,
          ok: status === 'skipped',
          status,
          message: msg,
          details,
          logFile,
          logTail,
          activeRun: res.activeRun,
          unrecoverable,
          chooseAgents,
          retry: retryFn,
        };
        upsertSummary(entry);
        return entry;
      }
      if (res && res.skipped) {
        const msg = res.message || 'Skipped.';
        handlers.onStepUpdate?.({ key, label, status: 'skipped', phase: 'Skipped', message: msg });
        const entry = { key, label, ok: true, status: /** @type {const} */ ('skipped'), message: msg };
        upsertSummary(entry);
        return entry;
      }
      handlers.onStepUpdate?.({ key, label, status: 'done', phase: taskOpts.donePhase || 'Done' });
      const entry = {
        key,
        label,
        ok: true,
        status: /** @type {const} */ ('done'),
        ...(res && typeof res === 'object' && 'docked' in res ? { docked: Boolean(res.docked) } : {}),
      };
      upsertSummary(entry);
      return entry;
    } catch (error) {
      if (signal?.aborted) return null;
      const raw = error instanceof Error ? error.message : String(error);
      const plain = raw.split(/\r?\n/)[0].slice(0, 140) || `Could not finish ${label.toLowerCase()}.`;
      const details = typeof (/** @type {any} */ (error))?.details === 'string' ? (/** @type {any} */ (error)).details : raw;
      const activeRun = (/** @type {any} */ (error))?.activeRun;
      handlers.onStepUpdate?.({
        key,
        label,
        status: 'failed',
        phase: 'Needs attention',
        message: plain,
        details,
        activeRun,
        retry,
      });
      const entry = { key, label, ok: false, status: /** @type {const} */ ('failed'), message: plain, details, activeRun, retry };
      upsertSummary(entry);
      return entry;
    }
  };

  const installFn = handlers.installHelper;
  const connectFn = handlers.connectHelper;
  const onboardFn = handlers.onboardHelper;
  const useSplitAgentSteps = typeof installFn === 'function' && typeof connectFn === 'function';
  const useInstallOnlyAgentSteps = typeof installFn === 'function' && !useSplitAgentSteps;

  // 0. Git install (automatic row when Git is missing and installGit handler is supplied)
  if (!signal?.aborted && state.showGitStep && !state.gitAvailable && !state.gitSkipped && typeof handlers.installGit === 'function') {
    await runTask(
      'git',
      'Git',
      (stepSignal, ctx) => /** @type {NonNullable<typeof handlers.installGit>} */ (handlers.installGit)({ signal: stepSignal, onPhase: ctx.onPhase }),
      { timeoutMs: installTimeoutMs, initialPhase: 'Installing', donePhase: 'Installed' },
    );
  }

  // 1. Agents:
  //   - Install-only mode (step 12 redesign): ONE row per agent (Installing -> Installed), no Connect rows.
  //   - Split mode (legacy callers/tests): installs in parallel then connects.
  //   - Single onboardFn mode (legacy callers/tests).
  if (useInstallOnlyAgentSteps) {
    /** @type {Array<{ helper: any, spec: { id: string, label: string, catalogId: string | null } }>} */
    const toInstall = [];
    for (const id of state.selectedHelpers) {
      const helper = state.helpers.find((h) => h.id === id);
      if (!helper || helper.unsupported || helper.ready || helper.found) continue;
      if (!helper.autoInstall) continue;
      toInstall.push({ helper, spec: { id: helper.id, label: helper.label, catalogId: helper.catalogId } });
    }
    if (!signal?.aborted && toInstall.length) {
      await Promise.all(toInstall.map(async ({ helper, spec }) => runTask(
        `helper-install-${helper.id}`,
        helper.label,
        (stepSignal, ctx) => installFn(spec, { signal: stepSignal, onPhase: ctx.onPhase }),
        { timeoutMs: installTimeoutMs, initialPhase: 'Installing', donePhase: 'Installed' },
      )));
    }
  } else if (useSplitAgentSteps) {
    /** @type {Array<{ helper: any, spec: { id: string, label: string, catalogId: string | null } }>} */
    const toInstall = [];
    /** @type {Array<{ helper: any, spec: { id: string, label: string, catalogId: string | null } }>} */
    const readyToConnect = [];
    for (const id of state.selectedHelpers) {
      const helper = state.helpers.find((h) => h.id === id);
      if (!helper || helper.unsupported || helper.ready) continue;
      if (!helper.found && !helper.autoInstall) continue;
      const spec = { id: helper.id, label: helper.label, catalogId: helper.catalogId };
      if (!helper.found && helper.autoInstall) toInstall.push({ helper, spec });
      else readyToConnect.push({ helper, spec });
    }
    if (!signal?.aborted && toInstall.length) {
      const installResults = await Promise.all(toInstall.map(async ({ helper, spec }) => {
        const entry = await runTask(
          `helper-install-${helper.id}`,
          `Install ${helper.label}`,
          (stepSignal, ctx) => installFn(spec, { signal: stepSignal, onPhase: ctx.onPhase }),
          { timeoutMs: installTimeoutMs, initialPhase: 'Downloading' },
        );
        return { helper, spec, ok: Boolean(entry?.ok) };
      }));
      for (const item of installResults) {
        if (item.ok) readyToConnect.push({ helper: item.helper, spec: item.spec });
      }
    }
    for (const { helper, spec } of readyToConnect) {
      if (signal?.aborted) break;
      await runTask(
        `helper-connect-${helper.id}`,
        `Connect ${helper.label}`,
        (stepSignal, ctx) => connectFn(spec, { signal: stepSignal, onPhase: ctx.onPhase }),
        { timeoutMs: null, initialPhase: 'Checking' },
      );
    }
  } else if (typeof onboardFn === 'function') {
    for (const id of state.selectedHelpers) {
      if (signal?.aborted) break;
      const helper = state.helpers.find((h) => h.id === id);
      if (!helper || helper.unsupported || helper.ready) continue;
      if (!helper.found && !helper.autoInstall) continue;
      const spec = { id: helper.id, label: helper.label, catalogId: helper.catalogId };
      await runTask(
        `helper-${id}`,
        helper.found ? `Connect ${helper.label}` : `Install and connect ${helper.label}`,
        (stepSignal, ctx) => onboardFn(spec, { signal: stepSignal, onPhase: ctx.onPhase }),
        { initialPhase: helper.found ? 'Checking' : 'Installing' },
      );
    }
  }
  if (!signal?.aborted && state.customHelperEnabled && state.customHelperCommand.trim()) {
    const cmd = state.customHelperCommand.trim();
    const safeId = cmd.toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/^-+|-+$/g, '') || 'custom-helper';
    const spec = { id: safeId, label: cmd, catalogId: null, customBinary: cmd };
    const customFn = handlers.connectHelper || handlers.onboardHelper;
    if (typeof customFn === 'function') {
      await runTask(
        `helper-custom-${safeId}`,
        `Test and connect ${cmd}`,
        (stepSignal, ctx) => customFn(spec, { signal: stepSignal, onPhase: ctx.onPhase }),
        { timeoutMs: useSplitAgentSteps ? null : timeoutMs, initialPhase: 'Checking' },
      );
    }
  }

  const openAgents = handlers.openAgents;
  if (!signal?.aborted && state.selectedDot && typeof openAgents === 'function') {
    await runTask('dot-pane', 'Open a Codex pane with Dot', () => openAgents([{ id: 'codex-dot', approvalMode: 'ask' }]), { initialPhase: 'Opening' });
  }

  // 2. Browser chat profiles (default job: second opinion / reviewer for review & spec critique)
  if (!signal?.aborted && state.useChats && state.selectedChats.length) {
    for (const chatId of state.selectedChats) {
      if (signal?.aborted) break;
      const label = chatId === 'other' && state.otherChatName.trim()
        ? state.otherChatName.trim()
        : (CHAT_CHOICES.find((c) => c.id === chatId)?.label || chatId);
      const provider = chatId === 'other' ? 'chatgpt' : chatId;
      const tier = state.chatTiers?.[chatId] === 'paid' ? 'paid' : 'free';
      await runTask(`chat-${chatId}`, `Add ${label} browser chat`, () =>
        handlers.addChatProfile({ provider, label, tier, role: 'reviewer' }),
      { initialPhase: 'Saving' });
    }
  }

  // 3. Routing & jobs
  const readyIds = readySelectedHelpers(state);
  if (!signal?.aborted && (state.useRouting || state.useRoles) && readyIds.length) {
    const sourceRoles = state.roleLists ?? state.roleAssignments;
    const routes = suggestRoutingFromRoles(sourceRoles, readyIds);
    await runTask('routing', 'Save helper jobs and routing', () => handlers.saveRouting(routes), { initialPhase: 'Saving' });
  }

  // 4. Skills
  if (!signal?.aborted && handlers.installSkillPacks && canInstallSkillPacks(state) && state.skillPacks.length) {
    const installPacks = handlers.installSkillPacks;
    await runTask('skill-packs', 'Install workflow skill packs', () => installPacks([...state.skillPacks]),
    { initialPhase: 'Installing', timeoutMs: null });
  } else if (!signal?.aborted && canInstallSkillPacks(state)) {
    // Leaving every pack unticked is an answer: do not ask again in the workbench.
    await handlers.declineSkillPacks?.();
  }
  if (!signal?.aborted && state.useSkills && state.selectedSkills.length) {
    const hasCatalog = Array.isArray(state.skillsCatalog) && state.skillsCatalog.length > 0;
    const defaultAgents = [
      ...new Set([
        ...(Array.isArray(state.detectedSkillAgents) ? state.detectedSkillAgents : []),
        ...state.helpers.filter((h) => h && !h.unsupported && (h.found || h.ready)).map((h) => h.id),
        ...state.selectedHelpers,
      ].map(normalizeSkillAgentId).filter(Boolean)),
    ];
    for (const skillName of state.selectedSkills) {
      if (signal?.aborted) break;
      const catalogEntry = hasCatalog ? state.skillsCatalog.find((s) => s.name === skillName) : null;
      if (catalogEntry) {
        const resolved = resolveSkillTargets(catalogEntry, state.helpers, state.detectedSkillAgents);
        if (!resolved.available) {
          // Unavailable-by-design skills are skipped cleanly and never count as failures
          continue;
        }
        await runTask(`skill-${skillName}`, `Install skill: ${skillName}`, () =>
          handlers.installSkill(skillName, resolved.eligibleAgents),
        { initialPhase: 'Installing' });
      } else {
        const targets = defaultAgents.length
          ? defaultAgents
          : state.selectedHelpers.map(normalizeSkillAgentId).filter(Boolean);
        await runTask(`skill-${skillName}`, `Install skill: ${skillName}`, () =>
          handlers.installSkill(skillName, targets),
        { initialPhase: 'Installing' });
      }
    }
  }

  // 5. Theme
  if (!signal?.aborted && state.selectedThemeId && state.selectedThemeId !== state.initialThemeId) {
    await runTask('theme', 'Save your chosen look', () => handlers.saveTheme(state.selectedThemeId), { initialPhase: 'Saving' });
  }

  return summary;
}
