import { showInstallGitDialog } from './agent-dialogs.mjs';

export function createAppSetup({
  post,
  tell,
  $,
  workbenchPanes,
  getSkillLibrary,
  refreshSkillLibrary,
  showView,
  keybindingsController,
  themeEditor,
  muxChatAction,
  getAboutInfo,
  loadAboutInfo,
  openDocDialog,
  copyPlainText,
  getDocVersion,
}) {
  function rememberWelcomeChoice(choice) {
    const docVersion = getDocVersion();
    try {
      localStorage.setItem('jackalope-setup-choice', choice);
      localStorage.setItem('jackalope-welcome-seen', docVersion);
    } catch {}
    post('preference.save', { preferences: { welcomeSeenVersion: docVersion } }).catch(() => {});
  }

  function dismissWelcome(choice = 'skipped') {
    const dialog = $('welcome-dialog');
    if (dialog?.open) dialog.close();
    rememberWelcomeChoice(choice);
  }

  async function runHelperOnboard(helper, opts, mode) {
    const signal = opts?.signal;
    const onPhase = opts?.onPhase;
    const payload = helper.customBinary
      ? { consent: true, mode, attachIfRunning: true, custom: { id: helper.id, providerId: helper.id, binary: helper.customBinary, label: helper.label } }
      : { consent: true, mode, attachIfRunning: true, catalogId: helper.catalogId || helper.id };
    let started;
    try {
      started = await post('agents.add.start', payload);
    } catch (error) {
      return { ok: false, message: error?.message || `Could not start ${mode === 'full' ? 'connecting' : 'installing'} ${helper.label}.`, details: error?.message || '', activeRun: error?.activeRun };
    }
    const runId = started?.runId;
    if (!runId) return { ok: false, message: `Could not start ${mode === 'full' ? 'connecting' : 'installing'} ${helper.label}.` };
    if (started?.attached) onPhase?.(mode === 'full' ? 'Connecting' : 'Installing');
    try {
      while (!signal?.aborted) {
        const status = await post('agents.add.status', { runId });
        if (signal?.aborted) break;
        if (status?.phaseLabel) onPhase?.(status.phaseLabel);
        if (status?.needsUser) opts?.onNeedsUser?.(status.needsUser);
        if (status?.status === 'completed' || status?.status === 'done') {
          window.dispatchEvent(new CustomEvent('jackalope:agents-changed'));
          return { ok: true, logFile: status.logFile ?? null, logTail: status.logTail ?? '' };
        }
        if (status?.status === 'failed' || status?.status === 'canceled' || status?.status === 'cancelled') {
          const msg = status.error || `Could not ${mode === 'full' ? 'connect' : 'install'} ${helper.label}.`;
          return {
            ok: false,
            message: String(msg).split(/\r?\n/)[0].slice(0, 140),
            details: status.details || msg,
            logFile: status.logFile ?? null,
            logTail: status.logTail ?? '',
          };
        }
        await new Promise((r) => setTimeout(r, 400));
      }
      await post('agents.add.cancel', { runId }).catch(() => {});
      return { ok: false, message: `${mode === 'full' ? 'Connecting' : 'Installing'} ${helper.label} was stopped before it finished.` };
    } catch (error) {
      await post('agents.add.cancel', { runId }).catch(() => {});
      return { ok: false, message: error?.message || `Could not ${mode === 'full' ? 'connect' : 'install'} ${helper.label}.`, details: error?.message || '' };
    }
  }

  const hideSkillOffer = () => {
    const banner = document.getElementById('skill-offer-banner');
    if (banner) banner.hidden = true;
  };

  const setupActions = {
    async loadHelpers() {
      const [catalogRes, listRes] = await Promise.all([
        post('agents.catalog').catch(() => ({ entries: [] })),
        post('agents.list').catch(() => ({ agents: [] })),
      ]);
      // The install catalog and the agent registry name some agents differently; the catalog wins.
      const byId = new Map();
      for (const entry of [...(listRes?.agents ?? []), ...(catalogRes?.entries ?? [])]) {
        if (!entry?.id) continue;
        const key = { 'claude-code': 'claude', antigravity: 'agy', 'gemini-cli': 'gemini' }[entry.id] ?? entry.id;
        byId.set(key, { ...(byId.get(key) ?? {}), ...entry });
      }
      return [...byId.values()];
    },
    async loadSkills() {
      const skillLibrary = getSkillLibrary();
      const res = await post('skills.library', {
        rangeId: workbenchPanes.activeRangeId?.(),
        running: skillLibrary.detected,
      }).catch(() => ({ detected: [], skills: [] }));
      const detected = Array.isArray(res?.detected) ? res.detected : [];
      const skills = Array.isArray(res?.skills) ? res.skills : [];
      return skills.map((s) => {
        const installed = Array.isArray(s.installed) ? s.installed : [];
        const eligible = detected.filter((id) => !installed.includes(id));
        return {
          name: s.name,
          source: s.source || 'Library',
          summary: s.summary || '',
          installed,
          eligible,
          detected,
        };
      });
    },
    loadGitStatus: () => post('git.status', {}),
    installGit: () => showInstallGitDialog({ post, tell }),
    async installGitAuto() {
      const res = await post('git.install', { consent: true }).catch((err) => ({ ok: false, error: err?.message }));
      if (res?.ok && res?.git?.available) {
        window.dispatchEvent(new CustomEvent('jackalope:git-changed', { detail: res.git }));
        return { ok: true };
      }
      const deadline = Date.now() + 15_000;
      while (Date.now() < deadline) {
        const latest = await post('git.recheck', {}).catch(() => null);
        if (latest?.available) {
          window.dispatchEvent(new CustomEvent('jackalope:git-changed', { detail: latest }));
          return { ok: true };
        }
        await new Promise((r) => setTimeout(r, 1500));
      }
      return { ok: false, message: res?.error || 'Could not install Git automatically.' };
    },
    recheckGit: () => post('git.recheck', {}),
    signInAgent: async (agent) => {
      const res = await post('agents.signIn', { id: agent.id });
      if (res?.mode === 'terminal' && typeof showView === 'function') showView('workbench');
      return res;
    },
    pollAgentSignInStatuses: async () => {
      const res = await post('agents.catalog').catch(() => ({ entries: [] }));
      return Array.isArray(res?.entries) ? res.entries : [];
    },
    getKeybindings: () => keybindingsController.getBindings(),
    getCurrentThemeId: () => themeEditor.getCurrentThemeId(),
    previewTheme: (themeId) => themeEditor.previewTheme(themeId),
    saveTheme: async (themeId) => { themeEditor.selectTheme(themeId); },
    async installHelper(helper, opts) {
      return runHelperOnboard(helper, opts, 'install-only');
    },
    async connectHelper(helper, opts) {
      return runHelperOnboard(helper, opts, 'full');
    },
    cancelOnboardingRun: (runId) => post('agents.add.cancel', { runId }),
    openLogFolder: (filePath) => post('tool.openLogFolder', filePath ? { filePath } : {}),
    getHandbookPath: async () => {
      const info = getAboutInfo() || await loadAboutInfo();
      return info?.agentHandbookPath || '';
    },
    openHandbookFolder: () => post('tool.openHandbookFolder', {}),
    openGuide: () => openDocDialog('guide'),
    copyDetails: (text) => copyPlainText(text),
    async addChatProfile({ provider, label, tier = 'free', role = 'reviewer' }) {
      const res = await muxChatAction('add', { provider, label, tier, role, autoCreatePane: true });
      return { docked: Boolean(res?.docked) };
    },
    async saveRouting(routes) {
      try {
        await post('preference.save', { preferences: { routes } });
        await post('allocation.routesSave', { routes });
        const primaryBuilder = routes?.implementation?.[0];
        if (primaryBuilder) {
          await post('agents.change', { id: primaryBuilder, preset: 'building', placement: 'primary' });
        }
        const primaryReviewer = routes?.review?.[0];
        if (primaryReviewer && primaryReviewer !== primaryBuilder) {
          await post('agents.change', { id: primaryReviewer, preset: 'reviewing', placement: 'primary' });
        }
      } catch (error) {
        return { ok: false, message: 'Could not save helper jobs and routing. Please try again.', details: error?.message || String(error) };
      }
    },
    async declineSkillPacks() {
      hideSkillOffer();
      await post('tool.skillsDismiss', {}).catch(() => {});
    },
    async installSkillPacks(packs) {
      const { results } = await post('tool.skillsInstall', { confirmed: true, packs });
      hideSkillOffer();
      await post('tool.skillsDismiss', {}).catch(() => {});
      const failed = results.filter((r) => r.status === 'failed');
      if (!failed.length) return { ok: true };
      return {
        ok: false,
        unrecoverable: true,
        message: `Some skill packs did not install for ${failed.map((r) => r.agent).join(', ')}. You can retry from the skills offer or with "jackalope skills install".`,
        details: failed.map((r) => `${r.agent}: ${r.detail}`).join('\n'),
      };
    },
    async installSkill(skillName, helpers) {
      const skillLibrary = getSkillLibrary();
      const rangeId = workbenchPanes.activeRangeId?.();
      const alias = (id) => {
        const clean = String(id || '').trim().toLowerCase();
        if (clean === 'claude-code' || clean === 'claude') return 'claude';
        if (clean === 'antigravity' || clean === 'agy') return 'agy';
        return clean;
      };
      const requested = [...new Set((Array.isArray(helpers) ? helpers : []).map(alias).filter(Boolean))];
      const running = [...new Set([...(skillLibrary.detected || []), ...requested])];
      const current = await post('skills.library', { rangeId, running }).catch(() => null);
      const detected = Array.isArray(current?.detected) ? current.detected : running;
      const existing = Array.isArray(current?.skills) ? current.skills.find((entry) => entry.name === skillName) : null;
      if (!existing) {
        return {
          ok: false,
          unrecoverable: true,
          chooseAgents: false,
          message: `${skillName} is not available in your skill library.`,
        };
      }
      const alreadyInstalled = Array.isArray(existing.installed) ? existing.installed : [];
      const candidates = requested.length ? requested : detected;
      const eligible = candidates.filter((id) => detected.includes(id) && !alreadyInstalled.includes(id));
      if (!eligible.length) {
        if (alreadyInstalled.length > 0 && detected.every((id) => alreadyInstalled.includes(id))) {
          return { ok: true, skipped: true, message: 'Already installed for all your agents.' };
        }
        return {
          ok: false,
          unrecoverable: true,
          chooseAgents: true,
          message: 'No eligible agents are available for this skill.',
        };
      }
      const errors = [];
      let installedCount = 0;
      for (const id of eligible) {
        try {
          await post('skills.libraryInstall', {
            rangeId,
            running: detected,
            name: skillName,
            agents: [id],
          });
          installedCount += 1;
        } catch (err) {
          errors.push(`${id}: ${err instanceof Error ? err.message : String(err)}`);
        }
      }
      await refreshSkillLibrary().catch(() => {});
      if (installedCount === 0 && errors.length) {
        return {
          ok: false,
          unrecoverable: true,
          chooseAgents: true,
          message: errors[0],
          details: errors.join('\n'),
        };
      }
      return { ok: true };
    },
    onOpenProject() {
      showView('workbench');
      const addBtn = $('range-add');
      if (addBtn && addBtn.getAttribute('aria-expanded') !== 'true') addBtn.click();
    },
    onComplete(status) {
      rememberWelcomeChoice(status);
    },
  };

  return { rememberWelcomeChoice, dismissWelcome, setupActions };
}
