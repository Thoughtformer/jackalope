import { showInstallGitDialog } from './agent-dialogs.mjs';
import { teamAgents, teamPanes, teamRoutes } from './team-logic.mjs';
import { savePicks, teamProject } from './team-watch.mjs';

// Skill installs come from the network; past this they finish in the background.
const SKILL_WAIT_MS = 60_000;

export function createAppSetup({
  post,
  tell,
  $,
  workbenchPanes,
  getDocVersion,
  onSettled,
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
        post('agents.catalog'),
        post('agents.list'),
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
    installGit: () => showInstallGitDialog({ post, tell }),
    signInAgent: async (agent) => {
      return post('agents.signIn', { id: agent.id });
    },
    async installHelper(helper, opts) {
      return runHelperOnboard(helper, opts, 'install-only');
    },
    async connectHelper(helper, opts) {
      return runHelperOnboard(helper, opts, 'full');
    },
    async saveRouting(routes, checkProject) {
      try {
        await post('preference.save', { preferences: { routes } });
        checkProject();
        await post('allocation.routesSave', { routes });
        checkProject();
        const primaryBuilder = routes?.implementation?.[0];
        if (primaryBuilder) {
          await post('agents.change', { id: primaryBuilder, preset: 'building', placement: 'primary' });
          checkProject();
        }
        const primaryReviewer = routes?.review?.[0];
        if (primaryReviewer && primaryReviewer !== primaryBuilder) {
          await post('agents.change', { id: primaryReviewer, preset: 'reviewing', placement: 'primary' });
          checkProject();
        }
      } catch (error) {
        return { ok: false, message: 'Could not save helper jobs and routing. Please try again.', details: error?.message || String(error) };
      }
    },
    async installSkillPacks(packs, checkProject) {
      const { results } = await post('tool.skillsInstall', { confirmed: true, packs });
      checkProject();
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
    async recommend(agents) {
      const found = await post('tool.teamRecommend', { agents });
      // An agent that signed in a moment ago has not listed its models yet.
      if (!['codex', 'agy'].some((id) => found.models[id] && !found.models[id].lead)) return found;
      await post('provider.refresh').catch(() => null);
      return post('tool.teamRecommend', { agents });
    },
    async loadProject() {
      const rangeId = workbenchPanes.activeRangeId();
      const [folder, current] = await Promise.all([post('tool.setupFolder', { rangeId }), post('tool.teamGet', { rangeId })]);
      return teamProject({ ...folder, rangeId }, current);
    },
    async loadTools() {
      const [git, hc] = await Promise.all([post('git.status', {}).catch(() => null), post('tool.herdrVersion', {}).catch(() => null)]);
      return { git: Boolean(git?.available), hc: Boolean(hc?.version) };
    },
    /** Save the team in the project, give its agents their skills, and open their panes. */
    async startTeam({ team, project, picks, dot, tools, ready }, onStep) {
      let rangeId = project.rangeId;
      const checkProject = () => {
        if (!rangeId || rangeId !== workbenchPanes.activeRangeId()) throw new Error('The project changed. Open setup again for this project.');
      };
      checkProject();
      if (project.suggested) {
        rangeId = await workbenchPanes.startProject(project.suggested);
        if (!rangeId) throw new Error('Could not open the project folder. Choose another one.');
        checkProject();
        project.rangeId = rangeId;
        project.suggested = null;
      }
      const agents = teamAgents(team);
      const status = await post('tool.projectSetupStatus', { rangeId });
      checkProject();
      await post('tool.projectSetupRun', { rangeId, consent: true, createInitialCommit: Boolean(status.needsInitialCommit), createStarterProfile: true, readyAgents: agents });
      checkProject();
      // A project that already had a team keeps its other settings; only the jobs shown can change.
      const { roles } = team;
      const edits = project.team ? { orchestrator: team.lead, builder: team.builder, reviewer: team.reviewer, explorer: team.explorer } : {
        ...roles, enabled: true, workflow: 'engineering-loop',
        backup: Object.fromEntries(Object.entries(team.backup).map(([role, id]) => [role, id === roles[role] ? null : id])),
      };
      if (project.team) {
        const conflicts = Object.keys(edits).filter((role) => edits[role] && project.roles[role]?.backup === edits[role]);
        if (conflicts.length) edits.backup = Object.fromEntries(conflicts.map((role) => [role, null]));
      }
      await post('tool.teamSave', { rangeId, edits: { team: edits } });
      checkProject();
      savePicks(rangeId, picks);
      const routing = await setupActions.saveRouting(teamRoutes(team), checkProject);
      checkProject();
      if (routing?.ok === false) tell(routing.message, true);

      onStep('Adding skills. This can take a minute');
      const skills = setupActions.installSkillPacks(['jackalope'], checkProject).catch((error) => ({ ok: false, message: error?.message }));
      let timer;
      const outcome = await Promise.race([skills, new Promise((done) => { timer = setTimeout(done, SKILL_WAIT_MS, 'slow'); })]);
      clearTimeout(timer);
      checkProject();
      if (outcome === 'slow') void skills.then((late) => tell(late?.ok === false ? late.message : 'Skills installed. Restart open agents to load them.', late?.ok === false));
      else if (outcome?.ok === false) tell(outcome.message, true);

      onStep('Opening your agents');
      const open = workbenchPanes.getOpenAgentTerminals();
      // A pane someone opened without a job already does all of its agent's jobs.
      const isOpen = (pane) => open.some((entry) => entry.key === pane.id && (!pane.job?.role || !entry.job || entry.job === pane.job.role));
      const panes = [...teamPanes(team, { canMessage: tools.hc }), ...(dot ? [{ id: 'codex-dot', approvalMode: 'ask' }] : [])].filter((pane) => !isOpen(pane));
      if (panes.length) {
        const opened = await workbenchPanes.openAgentTabs(panes, { waitReady: false });
        checkProject();
        if (opened?.ok === false && opened.reason) tell(opened.reason, true);
      }
      onSettled?.(ready);
    },
    onComplete(status) {
      rememberWelcomeChoice(status);
    },
  };

  return { rememberWelcomeChoice, dismissWelcome, setupActions };
}
