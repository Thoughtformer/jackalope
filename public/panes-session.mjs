import { paintContextMeter, showContextDialog } from './context-meter.mjs';
import { recentKey, shownAgentName } from './agent-name.mjs';
import './alerts.mjs';
import { activePane, addAgentTabsToLayout, assignAgentTerminalsToPlaceholders, groupFor as groupForIn, paneGroup, replace, visitPanes } from './pane-tree.mjs';
import { confirmProjectSetupDialog, openAgentTerminalsDialog, workflowRequirementsDialog } from './agent-dialogs.mjs';
import { SKILL_PACK_OPTIONS } from './guided-setup-logic.mjs';
import { showPermissionBypassBadge } from './paste-guard.mjs';
import { showAgentHoursCounter, showDogieRunTime, writeAgentHours } from './run-time.mjs';
import { mountTerminalPane } from './pane-terminal.mjs';
import { paneNeedsAttentionGlow } from './pane-terminal-detect.mjs';

export function defineSessionPanes(scope) {
  scope.age = function age(timestamp) {
    if (!timestamp) return '';
    const minutes = Math.max(0, Math.floor((Date.now() - timestamp) / 60000));
    return minutes >= 1440 ? Math.floor(minutes / 1440) + 'd'
      : minutes >= 60 ? Math.floor(minutes / 60) + 'h'
        : minutes ? minutes + 'm' : 'now';
  };

  scope.terminalTarget = function terminalTarget(pane, range, name) {
    return { target: { kind: 'terminal', paneId: pane.id }, rangeId: range.id, name, project: range.name, sessionId: scope.paneSession(pane) };
  };

  scope.paneRoleAssignments = function paneRoleAssignments(rangeId) {
    const out = {};
    if (rangeId !== scope.data.activeRange) return out;
    for (const { pane, agent, account } of scope.dogieEntries()) {
      if (account || !agent) continue;
      const teamRole = scope.TEAM_ROLE_BY_LIBRARY_ID[scope.assignedRole(scope.terminalTarget(pane, scope.activeRange(), ''))?.id];
      if (teamRole && !out[teamRole]) out[teamRole] = agent;
    }
    return out;
  };

  scope.roleButton = function roleButton(target) {
    const control = scope.button('R', () => scope.openRoleTarget(target));
    control.className = 'role-button';
    control.title = 'Assign role';
    control.setAttribute('aria-label', 'Assign role');
    return control;
  };

  scope.dogieEntries = function dogieEntries({ includeShells = false } = {}) {
    const entries = [];
    visitPanes(scope.layout, (pane) => {
      const leaf = scope.leaves.get(pane.id);
      const state = scope.terminalAgents.get(scope.paneSession(pane));
      const plannedAgent = !state && pane.kind === 'terminal' ? pane.startedAgent : null;
      if (leaf && state && (state.agent || includeShells)) {
        if (state.agent && !state.startedAt) state.startedAt = state.activity || Date.now();
        entries.push({ pane, agent: state.agent, name: shownAgentName(state, scope.agentLabels, state.agent, pane) ?? 'Shell',
          model: state.dotName ? '' : state.model, attention: paneNeedsAttentionGlow(state), seen: state.seen, working: state.working, risky: Boolean(state.risky), approvalMode: state.approvalMode ?? 'ask', startedAt: state.startedAt || 0, activity: state.activity });
      }
      else if (leaf && plannedAgent) entries.push({ pane, agent: plannedAgent, name: shownAgentName(undefined, scope.agentLabels, plannedAgent, pane) ?? pane.label ?? plannedAgent,
        model: '', attention: false, working: false, risky: false, approvalMode: 'ask', startedAt: 0, activity: 0 });
      for (const account of leaf?.accounts?.() ?? []) {
        entries.push({ pane, account: account.id, accountProvider: account.provider, agent: ['chatgpt', 'dot'].includes(account.provider) ? 'codex' : account.provider, name: account.label, model: account.model, activity: scope.chatActivity.get(account.id) });
      }
    });
    return entries;
  };

  scope.availableTargets = function availableTargets({ exclude = [], rangeId = scope.data.activeRange } = {}) {
    if (!scope.ready || rangeId !== scope.data.activeRange) return [];
    const chatProviders = {
      chatgpt: ['chatgpt-web', 'chatgpt-images'],
      gemini: ['gemini-web', 'gemini-deep-research', 'nano-banana'],
      claude: ['claude'],
      grok: ['grok'],
    };
    return scope.dogieEntries({ includeShells: true }).flatMap((entry) => {
      const { pane, account, accountProvider, agent, name } = entry;
      const id = account || scope.paneSession(pane);
      const kind = account ? 'account' : 'terminal';
      const providerIds = account ? chatProviders[accountProvider] ?? [accountProvider]
        : [agent === 'agy' ? 'gemini' : agent === 'gemini' ? 'gemini-cli' : agent].filter(Boolean);
      if (!id || exclude.some((value) => value === id || providerIds.includes(value))) return [];
      return [{ id, kind, label: name, providerIds, entry }];
    });
  };

  scope.focusDogie = function focusDogie({ pane, account }) {
    scope.showWorkbench();
    const leaf = scope.leaves.get(pane.id);
    leaf.acknowledge?.();
    if (account) leaf.selectAccount(account);
    if (scope.groupFor(pane)) {
      if (scope.zoomed && scope.groupFor(pane) !== scope.groupFor(scope.leaves.get(scope.zoomed)?.pane)) scope.zoomed = null;
      scope.focusTab(pane, true);
      return;
    }
    if (scope.zoomed && scope.zoomed !== pane.id) { scope.zoomed = null; scope.update(); }
    if (leaf.focus) leaf.focus();
    else leaf.section.focus();
  };

  scope.resumableLeaves = function resumableLeaves() {
    const found = [];
    if (!scope.ready) return found;
    visitPanes(scope.layout, (pane) => {
      if (pane.kind !== 'terminal') return;
      const leaf = scope.leaves.get(pane.id);
      if (leaf?.canResume?.()) found.push(leaf);
    });
    return found;
  };

  /** Agents this Range had open that are not running now. */
  scope.missingRecent = async function missingRecent(range) {
    const running = new Set();
    let dot = 'Codex dot';
    visitPanes(range.id === scope.data.activeRange ? scope.layout : range.layout, (pane) => {
      const agent = scope.terminalAgents.get(scope.paneSession(pane))?.agent;
      if (agent) running.add(recentKey(agent, pane));
      if (pane.dot) dot = pane.dot;
    });
    return [...await scope.recentFor(range)].filter((id) => !running.has(id))
      .map((id) => ({ id, label: id === 'codex-dot' ? dot : scope.agentLabels[id] ?? id, approvalMode: 'ask' }));
  };

  scope.syncResumeAllButton = async function syncResumeAllButton() {
    if (scope.resumableLeaves().length) { scope.resumeAllBtn.hidden = false; return; }
    const range = scope.ready ? scope.activeRange() : null;
    const missing = range ? await scope.missingRecent(range) : [];
    if (!range || range.id === scope.data.activeRange) scope.resumeAllBtn.hidden = !missing.length && !scope.resumableLeaves().length;
  };

  scope.resumeAll = async function resumeAll() {
    const range = scope.activeRange();
    for (const leaf of scope.resumableLeaves()) {
      // One agent that will not start must not leave the rest stopped.
      try { if (leaf.canResume?.()) await leaf.resume(); } catch (error) { scope.tell(error.message, true); }
    }
    if (range.id !== scope.data.activeRange) return;
    const missing = await scope.missingRecent(range);
    if (missing.length) await scope.openAgentTabs(missing, { waitReady: false });
  };

  scope.syncWorkflowUpgrade = async function syncWorkflowUpgrade(rangeId) {
    const seq = ++scope.upgradeSeq;
    if (!scope.ready || !rangeId || scope.dismissedUpgradeRanges.has(rangeId)) { scope.upgradeBanner.hidden = true; return; }
    let status = null;
    try { status = await scope.post('tool.workflowUpgradeStatus', { rangeId }); } catch {}
    if (seq !== scope.upgradeSeq || rangeId !== scope.data.activeRange) return;
    if (!status?.eligible) { scope.upgradeBanner.hidden = true; return; }
    scope.upgradeBanner.replaceChildren();
    const text = scope.element('div', '', 'workflow-upgrade-text');
    const title = scope.element('strong', 'Upgrade this project to the Engineering loop?');
    const list = scope.element('span', ` ${status.changes.join(' · ')}`, 'workflow-upgrade-changes');
    text.append(title, list);
    const actions = scope.element('div', '', 'workflow-upgrade-actions');
    const choose = async (choice) => {
      for (const b of actions.querySelectorAll('button')) b.disabled = true;
      try {
        const res = await scope.post('tool.workflowUpgradeApply', { rangeId, choice });
        scope.upgradeBanner.hidden = true;
        if (choice === 'accept') {
          const editedNote = res.editedManagedFiles?.length ? ` Kept edited: ${res.editedManagedFiles.join(', ')}.` : '';
          scope.tell(`Engineering loop enabled for this project.${editedNote}`);
        } else {
          scope.tell('Kept lean workflow for this project.');
        }
        await scope.syncOrchestration();
      } catch (error) {
        for (const b of actions.querySelectorAll('button')) b.disabled = false;
        scope.tell(error instanceof Error ? error.message : String(error), true);
      }
    };
    const acceptBtn = scope.button('Use engineering loop', () => choose('accept'), 'btn btn-compact primary');
    const declineBtn = scope.button('Keep lean workflow', () => choose('decline'), 'btn btn-compact');
    const dismissBtn = scope.button('Not now', () => { scope.dismissedUpgradeRanges.add(rangeId); scope.upgradeBanner.hidden = true; }, 'btn btn-compact quiet');
    actions.append(acceptBtn, declineBtn, dismissBtn);
    scope.upgradeBanner.append(text, actions);
    scope.upgradeBanner.hidden = false;
  };

  scope.showNextStepRecommendation = async function showNextStepRecommendation(range) {
    if (!range) return;
    let rec;
    try {
      rec = await scope.post('tool.projectRecommend', { rangeId: range.id });
    } catch {
      return;
    }
    if (!rec?.skill || range.id !== scope.data.activeRange) return;
    scope.recommendRangeId = range.id;
    scope.recommendBanner.replaceChildren();
    const text = scope.element('div', '', 'workflow-upgrade-text next-step-body');
    const head = scope.element('div', '', 'next-step-head');
    head.append(
      scope.element('strong', rec.title),
      scope.element('span', ` · Recommended: ${rec.skill}`, 'next-step-skill'),
    );
    const why = scope.element('div', rec.why, 'workflow-upgrade-changes');
    const invoke = scope.element('div', '', 'next-step-invoke');
    invoke.append(
      document.createTextNode('Run in your agent: '),
      scope.element('code', `/jackalope:${rec.skill}`),
      document.createTextNode(' (Claude), '),
      scope.element('code', `$${rec.skill}`),
      document.createTextNode(' (Codex), '),
      scope.element('code', `/${rec.skill}`),
      document.createTextNode(' (others)'),
    );
    text.append(head, why, invoke);
    const actions = scope.element('div', '', 'workflow-upgrade-actions');
    const dismissBtn = scope.button('Dismiss', () => {
      scope.recommendBanner.hidden = true;
      scope.recommendRangeId = null;
    });
    dismissBtn.className = 'btn btn-compact quiet';
    actions.append(dismissBtn);
    scope.recommendBanner.append(text, actions);
    scope.recommendBanner.hidden = false;
  };

  scope.syncSkillOffer = async function syncSkillOffer({ asked = false } = {}) {
    if (!scope.ready || (scope.skillsChecked && !asked)) return;
    scope.skillsChecked = true;
    let status = null;
    try { status = await scope.post('tool.skillsStatus', {}); } catch {}
    if (!status || (!status.offer && !asked)) return;
    const missing = status.agents.filter((a) => a.installed && (a.missing?.length || !a.version)).map((a) => a.agent);
    if (!missing.length) { if (asked) scope.tell('Every skill pack is already installed.'); return; }
    const heading = status.whatsNew ? "What's new: optional workflow skill packs" : 'Add the recommended workflow skill packs?';
    const text = scope.element('div', '', 'workflow-upgrade-text');
    text.append(scope.element('strong', heading),
      scope.element('span', ` Optional and highly recommended. Adds the packs you tick to ${missing.join(', ')} with each agent's own plugin installer, only where missing.${missing.includes('grok') ? ' Grok installs plugins as trusted.' : ''}`, 'workflow-upgrade-changes'));
    const lacked = SKILL_PACK_OPTIONS.filter((pack) => status.agents.some((a) => a.installed && a.missing?.includes(pack.id)));
    const boxes = lacked.map((pack) => {
      const label = scope.element('label', '', 'check');
      const box = /** @type {HTMLInputElement} */ (document.createElement('input'));
      box.type = 'checkbox';
      box.checked = true;
      box.value = pack.id;
      label.append(box, scope.element('span', `${pack.label}: ${pack.summary} (${pack.source})`));
      text.append(label);
      return box;
    });
    const actions = scope.element('div', '', 'workflow-upgrade-actions');
    const installBtn = scope.button('Install skills', async () => {
      const packs = boxes.filter((b) => b.checked).map((b) => b.value);
      if (!packs.length) { scope.tell('Tick at least one pack, or choose No thanks.'); return; }
      for (const b of actions.querySelectorAll('button')) b.disabled = true;
      scope.tell('Installing skills. This can take a few minutes.');
      try {
        const { results } = await scope.post('tool.skillsInstall', { confirmed: true, packs });
        await scope.post('tool.skillsDismiss', {}).catch(() => {});
        const failed = results.filter((r) => r.status === 'failed');
        if (failed.length) scope.tell(`Skill install failed for ${failed.map((r) => `${r.agent}: ${r.detail}`).join('; ')}`, true);
        else scope.tell('Skills installed. Restart open agents to load them.');
        scope.skillBanner.hidden = true;
      } catch (error) {
        for (const b of actions.querySelectorAll('button')) b.disabled = false;
        scope.tell(error instanceof Error ? error.message : String(error), true);
      }
    }, 'btn btn-compact primary');
    const skipBtn = scope.button('No thanks', async () => {
      scope.skillBanner.hidden = true;
      try { await scope.post('tool.skillsDismiss', {}); } catch {}
    }, 'btn btn-compact quiet');
    actions.append(installBtn, skipBtn);
    scope.skillBanner.replaceChildren(text, actions);
    scope.skillBanner.hidden = false;
  };

  scope.syncOrchestration = async function syncOrchestration() {
    const rangeId = scope.data.activeRange;
    const seq = ++scope.orchestrationSyncSeq;
    scope.orchestrationRange = rangeId;
    let team = null;
    try { team = await scope.post('tool.teamGet', { rangeId }); } catch {}
    if (seq !== scope.orchestrationSyncSeq || rangeId !== scope.data.activeRange || scope.orchestrationPending) return;
    const showRow = Boolean(team?.found && Object.values(team.roles ?? {}).some((role) => role.teamValue));
    scope.orchestrationBar.hidden = !showRow;
    scope.orchestrationRow.hidden = !showRow;
    scope.tasksBtn.hidden = !(showRow && team?.workflow === 'engineering-loop');
    scope.orchestrationBox.checked = team?.enabled !== false;
    void scope.syncWorkflowUpgrade(rangeId);
    void scope.syncSkillOffer();
  };

  const recentAgents = new Map();
  scope.recentFor = function recentFor(range) {
    if (!recentAgents.has(range.id)) {
      recentAgents.set(range.id, Promise.resolve(scope.post('tool.projectSettingsGet', { rangeId: range.id }))
        .then((saved) => new Set(saved?.recentAgents ?? [])).catch(() => new Set()));
    }
    return recentAgents.get(range.id);
  };

  scope.changeRecent = async function changeRecent(range, add = [], drop = []) {
    if (!add.length && !drop.length) return;
    const set = await scope.recentFor(range);
    const before = [...set].join();
    for (const id of add) set.add(id);
    for (const id of drop) set.delete(id);
    if ([...set].join() !== before) await Promise.resolve(scope.post('tool.projectSettingsSave', { rangeId: range.id, recentAgents: [...set] })).catch(() => {});
  };

  scope.renderDogies = function renderDogies() {
    if (scope.ready && scope.orchestrationRange !== scope.data.activeRange) void scope.syncOrchestration();
    scope.syncResumeAllButton();
    const entries = scope.dogieEntries().map((entry) => ({
      ...entry,
      isConnected: Boolean(scope.leaves.get(entry.pane.id)?.section.isConnected),
    }));
    const group = scope.activeRange();
    if (scope.ready) {
      const running = entries.filter((entry) => !entry.account && entry.agent && scope.terminalAgents.get(scope.paneSession(entry.pane))?.agent).map((entry) => recentKey(entry.agent, entry.pane));
      // A dot pane looks like plain Codex until /dot, so that early entry is taken back.
      const onlyDot = running.includes('codex-dot') && !entries.some((entry) => entry.agent === 'codex' && !entry.pane.dot);
      void scope.changeRecent(group, running, onlyDot ? ['codex'] : []);
    }
    const visible = scope.workbenchVisible();
    const folder = group.root.split(/[\\/]/).filter(Boolean).at(-1) ?? group.name;
    const { display, signature } = scope.buildDogiesRenderState({
      groupId: group.id,
      folder,
      entries,
      showYolo: showPermissionBypassBadge(),
      showRuntime: showDogieRunTime(),
      showAgentHours: showAgentHoursCounter(),
      focusedPane: scope.focused,
      visible,
      formatAge: scope.age,
    });
    if (signature === scope.dogieSignature) return;
    scope.dogieSignature = signature;
    scope.dogies.replaceChildren();
    for (const [needs, title] of [[true, 'Needs you'], [false, 'Idle']]) {
      const matching = display.filter((entry) => entry.needs === needs);
      if (!matching.length) continue;
      const heading = scope.element('h3', '', 'dogie-group');
      if (needs) heading.dataset.attention = '';
      heading.append(title, scope.element('span', String(matching.length)));
      scope.dogies.append(heading);
      for (const entry of matching) {
        const { pane, account } = entry;
        const row = scope.button('', () => scope.focusDogie(entry));
        row.className = 'sidebar-row dogie-row';
        if (entry.needs) row.dataset.attention = '';
        if (entry.needs && entry.seen) row.dataset.seen = '';
        if (account) row.dataset.accountId = account;
        else row.dataset.agentId = entry.agent;
        if (entry.current) row.setAttribute('aria-current', 'true');
        const label = scope.element('span', '', 'dogie-label');
        label.append(scope.element('span', entry.name, 'dogie-name'));
        if (entry.risky) {
          const badge = scope.element('span', 'YOLO', 'yolo-badge');
          badge.dataset.tip = 'Launched with permission checks disabled';
          badge.title = 'Launched with permission checks disabled';
          label.append(badge);
        }
        if (entry.autoApprove) {
          const autoBadge = scope.element('span', 'AUTO', 'yolo-badge auto-approve-badge');
          autoBadge.dataset.tip = 'Auto-approve enabled in this project';
          autoBadge.title = 'Auto-approve enabled in this project';
          label.append(autoBadge);
        }
        if (entry.model) label.append(scope.element('span', entry.model, 'dogie-folder'));
        if (entry.startedAt) {
          const rt = scope.element('span', entry.runtimeLabel, 'dogie-runtime');
          rt.dataset.startedAt = String(entry.startedAt);
          label.append(rt);
        }
        const state = scope.element('span', '', 'dogie-state');
        if (entry.needs) state.dataset.attention = '';
        row.dataset.tip = entry.name + ' · ' + group.root;
        row.append(scope.paneMark(entry.agent, entry.running), label, scope.element('span', entry.age, 'dogie-age'), state);
        if (account) scope.dogies.append(row);
        else {
          const actions = scope.element('div', '', 'dogie-actions');
          actions.append(row, scope.roleButton(scope.terminalTarget(pane, group, entry.name)));
          scope.dogies.append(actions);
        }
      }
    }
  };

  scope.createRunTrack = function createRunTrack(running = false) {
    const track = scope.element('span', '', 'terminal-run-track');
    track.setAttribute('aria-hidden', 'true');
    const jackalope = scope.element('span', '', 'terminal-jackalope');
    jackalope.dataset.running = String(running);
    track.append(jackalope);
    scope.runTrackObserver.observe(track);
    return track;
  };

  scope.renderAgent = function renderAgent(leaf, groups) {
    const icon = leaf.section.querySelector('.pane-mark, .agent-mark');
    const state = scope.terminalAgents.get(leaf.pane.session);
    const agent = state?.agent ?? leaf.pane.startedAgent;
    const running = Boolean(scope.agentBusy(state) && scope.workbenchVisible() && leaf.section.isConnected);
    if (icon.dataset.agent !== (agent ?? '')) {
      icon.replaceWith(scope.paneMark(agent, running));
    }
    leaf.section.querySelector('.pane-name').textContent = shownAgentName(state, scope.agentLabels, agent, leaf.pane) ?? (leaf.pane.label || 'Terminal');
    const needsAttention = paneNeedsAttentionGlow(state);
    leaf.section.querySelector('.pane-attention').hidden = !needsAttention;
    leaf.section.toggleAttribute('data-attention', needsAttention);
    leaf.section.toggleAttribute('data-seen', needsAttention && Boolean(state.seen));
    leaf.section.querySelector('.terminal-jackalope')?.setAttribute('data-running', String(running));
    const group = scope.groupFor(leaf.pane);
    const groupHeader = leaf.section.closest('.pane-group')?.querySelector(':scope > .pane-header');
    const openContext = () => scope.openContextDialog(leaf);
    paintContextMeter(leaf.section.querySelector(':scope > .pane-header'), leaf.context, openContext);
    if (groupHeader && group && activePane(group) === leaf.pane) paintContextMeter(groupHeader, leaf.context, openContext);
    if (groupHeader && group && activePane(group) === leaf.pane) {
      groupHeader.querySelector('.terminal-jackalope')?.setAttribute('data-running', String(running));
    }
    if (group && groups) groups.add(group);
    else if (group) scope.updateTabLabels(group);
  };

  scope.openContextDialog = function openContextDialog(leaf) {
    const id = leaf.pane.session;
    if (!id || !leaf.context) return;
    showContextDialog({
      context: leaf.context,
      label: scope.agentLabels[scope.terminalAgents.get(id)?.agent ?? leaf.pane.startedAgent] ?? 'Agent',
      post: scope.post,
      tell: scope.tell,
      send: async (command) => {
        // The pause keeps the agent from reading Enter as part of a paste.
        await scope.post('tool.terminalInput', { id, text: command });
        await new Promise((resolve) => setTimeout(resolve, 300));
        await scope.post('tool.terminalKeys', { id, keys: ['enter'] });
      },
    });
  };

  scope.renderAgentActivity = function renderAgentActivity() {
    const groups = new Set();
    for (const leaf of scope.leaves.values()) if (leaf.kind === 'terminal') scope.renderAgent(leaf, groups);
    for (const group of groups) scope.updateTabLabels(group);
    scope.renderDogies();
    scope.syncAgentHoursDisplay();
  };

  scope.detectAgents = function detectAgents() {
    if (!scope.ready) return;
    visitPanes(scope.layout, (pane) => scope.leaves.get(pane.id)?.detectAgent?.());
    scope.renderAgentActivity();
  };

  scope.syncAgentHoursDisplay = function syncAgentHoursDisplay(now = Date.now()) {
    const display = scope.buildAgentHoursDisplay({ enabled: showAgentHoursCounter(), daysMap: scope.agentHoursDays, now });
    if (!display) {
      scope.agentHoursEl?.remove();
      scope.agentHoursEl = null;
      return;
    }
    if (!scope.agentHoursEl) {
      scope.agentHoursEl = scope.element('span', '', 'agent-hours-counter');
      scope.agentHoursEl.id = 'agent-hours-counter';
      document.querySelector('.dogies .sidebar-heading')?.append(scope.agentHoursEl);
    }
    if (scope.agentHoursEl.textContent !== display.text) scope.agentHoursEl.textContent = display.text;
    scope.agentHoursEl.dataset.tip = display.tooltip;
    scope.agentHoursEl.title = display.tooltip;
  };

  scope.loadAgentHours = function loadAgentHours(saved) {
    for (const [day, ms] of Object.entries(saved ?? {})) scope.agentHoursDays[day] = Math.max(scope.agentHoursDays[day] ?? 0, Number(ms) || 0);
    writeAgentHours(scope.agentHoursDays);
    scope.syncAgentHoursDisplay();
  };

  scope.paneMark = function paneMark(agent) {
    const hasLogo = ['codex', 'claude', 'gemini', 'agy', 'grok', 'muse', 'muse-cli'].includes(agent);
    const mark = scope.element(hasLogo ? 'img' : 'span', hasLogo ? '' : (agent ? agent[0].toUpperCase() : ''), 'agent-mark');
    if (hasLogo) {
      mark.src = '/assets/agents/' + agent + '.svg';
      mark.alt = '';
      mark.addEventListener('error', () => {
        const badge = scope.element('span', agent[0].toUpperCase(), 'agent-mark');
        badge.dataset.agent = agent;
        badge.setAttribute('aria-hidden', 'true');
        mark.replaceWith(badge);
      }, { once: true });
    }
    mark.dataset.agent = agent ?? '';
    mark.hidden = !agent;
    mark.setAttribute('aria-hidden', 'true');
    return mark;
  };

  scope.startShell = function startShell(rangeId, resume, size, options = {}) {
    if (options.adoptRef) return scope.post('tool.terminalAdopt', { rangeId, terminalRef: options.adoptRef, dot: options.adoptDot, job: options.job, ...size });
    return scope.post('tool.terminalStart', { path: '', rangeId, predictions: scope.predictionsEnabled(), resume, ...size, ...options });
  };

  scope.shellPlaceholder = function shellPlaceholder(start) {
    const placeholder = scope.element('div', '', 'pane-empty');
    const art = scope.element('img');
    art.dataset.logoPose = 'leap';
    art.src = scope.logoSources.leap;
    const color = scope.logoChroma;
    scope.logoCache.get(color)?.then((tinted) => { if (color === scope.logoChroma) art.src = tinted.leap; });
    art.alt = '';
    const control = scope.button('Start shell', async () => {
      control.disabled = true;
      try { await start(); } finally { control.disabled = false; }
    });
    placeholder.append(art, control);
    return placeholder;
  };

  scope.notifyDesktop = function notifyDesktop(title, body, level = 'info') {
    if (localStorage.getItem('jackalope-desktop-notifications') === 'false') return;
    if (document.hasFocus()) return;
    if (scope.native) {
      scope.native.postMessage({ action: 'notify.toast', title, body, level });
    } else if (typeof Notification !== 'undefined' && Notification.permission === 'granted') {
      try { new Notification(title, { body }); } catch {}
    }
  };

  scope.terminalPane = function terminalPane(section, pane, leaf, rangeId) {
    return mountTerminalPane({
      section,
      pane,
      leaf,
      rangeId,
      element: scope.element,
      button: scope.button,
      safe: scope.safe,
      post: scope.post,
      tell: scope.tell,
      bindDrop: scope.bindDrop,
      assignedRole: scope.assignedRole,
      copyRole: scope.copyRole,
      onAgentChange: scope.onAgentChange,
      getLayout: () => scope.layout,
      isResizingDivider: () => scope.resizingDivider,
      leaves: scope.leaves,
      terminalAgents: scope.terminalAgents,
      agentLabels: scope.agentLabels,
      agentBanners: scope.agentBanners,
      agentNeedsYouPatterns: scope.agentNeedsYouPatterns,
      attentionPattern: scope.attentionPattern,
      processingPattern: scope.processingPattern,
      focusTab: scope.focusTab,
      startShell: scope.startShell,
      shellPlaceholder: scope.shellPlaceholder,
      renderAgent: scope.renderAgent,
      renderDogies: scope.renderDogies,
      notifyDesktop: scope.notifyDesktop,
      onTerminalAlert: (type, sessionId, paneId) => {
        if (type === 'finished' || type === 'attention') scope.awayDigest.record(type, sessionId, paneId);
        const leaf = scope.leaves.get(paneId);
        const agent = scope.terminalAgents.get(sessionId)?.agent ?? leaf?.pane?.startedAgent;
        scope.onAlert?.(type, leaf?.section ?? null, scope.alertAgentId(agent));
      },
      onNeedsPane: (agentId) => {
        void scope.promptMissingAgentPane(agentId);
      },
      onNeedsYouEvent: (kind, agentId, paneName) => {
        const eventType = kind === 'answered' ? 'needs_you.answered' : 'needs_you.shown';
        scope.post('tool.activityRecord', { rangeId, agentId: agentId ?? '', paneName, eventType }).catch(() => {});
      },
      availableTargets: scope.availableTargets,
      canAgentResume: (agentId) => Boolean(scope.agentManifestMap.get(agentId)?.session?.resumeArgs?.length),
      store: scope.store,
    });
  };

  scope.loadAgentManifests = async function loadAgentManifests() {
    try {
      const res = await scope.post('tool.agentManifests');
      for (const manifest of res?.agents ?? []) {
        scope.agentManifestMap.set(manifest.id, manifest);
        if (manifest.label) scope.agentLabels[manifest.id] = manifest.label;
        if (Array.isArray(manifest.needsYouPatterns) && manifest.needsYouPatterns.length) {
          scope.agentNeedsYouPatterns[manifest.id] = manifest.needsYouPatterns.flatMap((pat) => {
            try { return [new RegExp(pat, 'i')]; } catch { return []; }
          });
        }
      }
    } catch {}
  };

  scope.getOpenAgentTerminals = function getOpenAgentTerminals() {
    const open = [];
    visitPanes(scope.layout, (pane) => {
      if (pane.kind !== 'terminal') return;
      const session = scope.paneSession(pane);
      const state = session ? scope.terminalAgents.get(session) : null;
      if (state?.agent) {
        open.push({ id: session, agent: state.agent, key: recentKey(state.agent, pane), job: pane.job?.role ?? null, paneId: pane.id, approvalMode: state.approvalMode ?? 'ask' });
      }
    });
    return open;
  };

  scope.waitForTerminalReady = async function waitForTerminalReady(sessionId, timeoutMs = 15000) {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      const res = await scope.post('tool.terminalRead', { id: sessionId, tail: true }).catch(() => null);
      if (!res) break;
      if (!res.active) return { ok: false, reason: 'Terminal exited before becoming ready.' };
      if (res.output && res.output.trim().length > 0 && res.lastOutputAt) {
        return { ok: true };
      }
      await new Promise((r) => setTimeout(r, 250));
    }
    return { ok: false, reason: 'Timed out waiting for agent terminal prompt.' };
  };

  scope.openAgentTabs = async function openAgentTabs(agentsToOpen, { preferredAgentId = null, waitReady = true } = {}) {
    if (!scope.ready || !Array.isArray(agentsToOpen) || !agentsToOpen.length) return { ok: true, opened: [] };
    const range = scope.activeRange();
    scope.showWorkbench();

    const adoptingPaneIds = new Set();
    const adopting = [];
    visitPanes(scope.layout, (pane) => {
      if (pane.kind !== 'terminal') return;
      const pending = scope.leaves.get(pane.id)?.adopting;
      if (typeof pending?.then === 'function') {
        adoptingPaneIds.add(pane.id);
        adopting.push(pending.catch(() => {}));
      }
    });
    const [, snap] = await Promise.all([
      adopting.length ? Promise.all(adopting) : Promise.resolve(),
      scope.post('preference.get').catch(() => null),
    ]);
    if (range.id !== scope.data.activeRange) return { ok: false, reason: 'Active project changed.', opened: [] };

    const open = scope.getOpenAgentTerminals();
    const reconnected = adoptingPaneIds.size
      ? new Set(open.filter((t) => adoptingPaneIds.has(t.paneId)).map((t) => t.key))
      : null;
    const requested = reconnected?.size
      ? agentsToOpen.filter((item) => !reconnected.has(item.id))
      : agentsToOpen;
    if (!requested.length) return { ok: true, opened: [] };

    const preferredPaneId = preferredAgentId
      ? (open.find((t) => t.key === preferredAgentId)?.paneId ?? null)
      : null;
    const existingAgentPaneIds = open.map((t) => t.paneId);
    const activePaneIds = [];
    visitPanes(scope.layout, (pane) => {
      if (pane.kind === 'terminal' && scope.paneSession(pane)) activePaneIds.push(pane.id);
    });

    const roleByAgent = {};
    const routes = snap?.preferences?.routes;
    if (routes && typeof routes === 'object') {
      const addRole = (agentId, roleName) => {
        if (!agentId) return;
        const norm = agentId === 'gemini' ? 'agy' : agentId;
        roleByAgent[norm] ??= [];
        if (!roleByAgent[norm].includes(roleName)) roleByAgent[norm].push(roleName);
      };
      addRole(routes.architecture?.[0], 'Planner');
      addRole(routes.implementation?.[0], 'Builder');
      addRole(routes.review?.[0], 'Reviewer');
      addRole(routes.analysis?.[0] ?? routes.research?.[0], 'Explorer');
    }

    const plan = assignAgentTerminalsToPlaceholders(
      scope.layout,
      requested.map((item) => ({ ...item, label: scope.agentLabels[item.id] ?? item.label ?? item.id })),
      { activePaneIds, roleByAgent },
    );

    for (const { pane, replaces } of plan.assignments) {
      if (!replaces) continue;
      scope.unlinkPane(replaces);
      scope.layout = replace(scope.layout, scope.groupFor(replaces) ?? replaces, paneGroup(pane));
      range.layout = scope.layout;
      if (scope.zoomed === replaces.id) scope.zoomed = null;
      if (scope.zoomedPaneId === replaces.id) scope.zoomedPaneId = null;
      if (scope.focused === replaces) scope.focused = pane;
      void scope.safe(scope.disposePane)(replaces);
    }
    if (plan.created.length) {
      // With nothing running yet, extras join the panes just filled instead of splitting again.
      const filled = plan.assignments.filter((entry) => entry.reused).map((entry) => entry.pane.id);
      const placed = addAgentTabsToLayout(scope.layout, plan.created, { preferredPaneId, existingAgentPaneIds: [...existingAgentPaneIds, ...filled] });
      scope.layout = placed.layout;
      range.layout = scope.layout;
    }
    if (plan.assignments.length) {
      const firstPane = plan.assignments[0].pane;
      const grp = groupForIn(firstPane, scope.layout);
      if (grp && Array.isArray(grp.tabs)) grp.active = firstPane.id;
    }
    scope.update();

    const opened = [];
    for (let i = 0; i < plan.assignments.length; i += 1) {
      const { agent: item, pane } = plan.assignments[i];
      if (!scope.leaves.has(pane.id)) scope.renderPane(pane, range);
      const leaf = scope.leaves.get(pane.id);
      if (!leaf?.start) continue;
      if (item.approvalMode === 'auto') {
        await scope.post('tool.projectApprovalSet', { rangeId: range.id, agentId: item.id, mode: 'auto', confirmed: true }).catch(() => {});
      }
      // An agent going back into its own pane picks up the saved conversation.
      const dot = item.id === 'codex-dot';
      const saved = !dot && pane.conversation?.agentId === item.id && leaf.canResume?.() ? pane.conversation : null;
      const session = await leaf.start(undefined, {
        agent: dot ? 'codex' : item.id,
        ...(dot ? { dot: true } : {}),
        ...(item.job ? { job: item.job } : {}),
        approvalMode: item.approvalMode ?? 'ask',
        ...(saved ? { conversationId: saved.id, resumeConversation: true } : {}),
      });
      if (session?.id && waitReady) {
        const readyCheck = await scope.waitForTerminalReady(session.id);
        if (!readyCheck.ok) {
          scope.tell(`${scope.agentLabels[item.id] ?? item.id}: ${readyCheck.reason}`, true);
          return { ok: false, failedAgent: item.id, reason: readyCheck.reason, opened };
        }
      }
      if (session?.id) opened.push({ id: session.id, agent: item.id, paneId: pane.id });
    }
    scope.renderDogies();
    return { ok: true, opened };
  };

  scope.promptOpenAgentTerminals = async function promptOpenAgentTerminals(range = scope.activeRange(), { ignoreDontAsk = false } = {}) {
    if (!range) return;
    const settings = await scope.post('tool.projectSettingsGet', { rangeId: range.id }).catch(() => ({ approvalModes: {}, dontAskOpenTerminals: false }));
    if (!ignoreDontAsk && settings.dontAskOpenTerminals) return;
    const readyList = (typeof scope.getReadyAgents === 'function' ? scope.getReadyAgents() : [])
      .map((a) => {
        const m = scope.agentManifestMap.get(a.id);
        return {
          id: a.id,
          label: m?.label || a.label || scope.agentLabels[a.id] || a.id,
          autoApproveAvailable: Boolean(m?.autoApproveAvailable),
          autoApproveReason: m?.autoApprove?.reason ?? null,
        };
      });
    const openSet = new Set(scope.getOpenAgentTerminals().map((t) => t.key));
    const missingReady = readyList.filter((a) => !openSet.has(a.id));
    if (!missingReady.length) {
      if (ignoreDontAsk) scope.tell('All ready agents already have terminals open in this folder.');
      return;
    }
    const result = await openAgentTerminalsDialog({
      folderName: range.name,
      agents: missingReady,
      approvalModes: settings.approvalModes ?? {},
    });
    if (result.dontAskAgain) {
      await scope.post('tool.projectSettingsSave', { rangeId: range.id, dontAskOpenTerminals: true }).catch(() => {});
    }
    if (!result.confirmed || !result.selected.length) return;
    await scope.openAgentTabs(result.selected, { waitReady: false });
  };

  scope.onboardRangeProject = async function onboardRangeProject(range) {
    if (!range) return;
    // First-run setup adds the project partway through; its own questions come first.
    const wizard = /** @type {HTMLDialogElement | null} */ (document.getElementById('guided-setup-dialog'));
    if (wizard?.open) {
      // Finished setup has already done all of this.
      wizard.addEventListener('close', () => { if (wizard.returnValue !== 'completed') void scope.onboardRangeProject(range); }, { once: true });
      return;
    }
    try {
      const status = await scope.post('tool.projectSetupStatus', { rangeId: range.id });
      if (!status?.setUp || status?.needsInitialCommit || status?.needsStarterProfile) {
        const choice = await confirmProjectSetupDialog(range.name, {
          needsInitialCommit: Boolean(status?.needsInitialCommit),
          gitIdentityConfigured: status?.gitIdentityConfigured,
          needsStarterProfile: Boolean(status?.needsStarterProfile),
          detectedVerifyCommand: status?.detectedVerifyCommand ?? null,
        });
        if (choice.confirmed) {
          const readyAgents = (typeof scope.getReadyAgents === 'function' ? scope.getReadyAgents() : []).map((a) => a.id);
          const res = await scope.post('tool.projectSetupRun', {
            rangeId: range.id,
            consent: true,
            createInitialCommit: choice.createInitialCommit,
            createStarterProfile: choice.createStarterProfile,
            readyAgents,
          });
          if (res?.initialCommit?.action === 'skipped-no-git-identity') {
            scope.tell(res.initialCommit.reason);
          } else {
            scope.tell(`Team rules set up for ${range.name}.`);
          }
        }
      }
    } catch (error) {
      scope.tell(error instanceof Error ? error.message : String(error), true);
    }
    await scope.promptOpenAgentTerminals(range, { ignoreDontAsk: false });
    await scope.showNextStepRecommendation(range);
  };

  scope.promptMissingAgentPane = async function promptMissingAgentPane(agentId) {
    const range = scope.activeRange();
    if (!range || !agentId) return;
    const open = scope.getOpenAgentTerminals();
    if (open.some((t) => t.agent === agentId)) return;
    const settings = await scope.post('tool.projectSettingsGet', { rangeId: range.id }).catch(() => ({ approvalModes: {} }));
    const manifest = scope.agentManifestMap.get(agentId);
    const readyIds = new Set((typeof scope.getReadyAgents === 'function' ? scope.getReadyAgents() : []).map((a) => a.id));
    const isReady = Boolean(manifest && readyIds.has(agentId));
    const requirements = {
      folderName: range.name,
      canStart: isReady,
      agents: [{
        id: agentId,
        label: manifest?.label || scope.agentLabels[agentId] || agentId,
        status: /** @type {'not-open' | 'unready'} */ (isReady ? 'not-open' : 'unready'),
        message: isReady ? undefined : `needs an agent you haven't set up: ${manifest?.label || agentId}`,
        autoApproveAvailable: Boolean(manifest?.autoApproveAvailable),
        autoApproveReason: manifest?.autoApprove?.reason ?? null,
      }],
      missing: isReady ? [{ id: agentId, label: manifest?.label || agentId }] : [],
      unready: isReady ? [] : [{ id: agentId, label: manifest?.label || agentId, message: `needs an agent you haven't set up: ${manifest?.label || agentId}` }],
    };
    const prompt = {
      title: 'Before this workflow can run',
      summary: `This workflow needs ${manifest?.label || agentId} in ${range.name}.`,
      question: isReady
        ? `Open the 1 missing terminal as a tab in ${open.length ? 'your existing agent terminal' : 'a new terminal pane'}?`
        : '',
      primaryLabel: isReady ? 'Open 1 tab and start' : '',
      cancelLabel: 'Cancel',
    };
    const choice = await workflowRequirementsDialog({
      requirements,
      prompt,
      approvalModes: settings.approvalModes ?? {},
      onOpenAccounts: scope.onOpenAccounts,
    });
    if (!choice.confirmed || !isReady) return;
    await scope.openAgentTabs([{ id: agentId, approvalMode: choice.approvalModes[agentId] ?? 'ask' }], { waitReady: true });
  };
}
