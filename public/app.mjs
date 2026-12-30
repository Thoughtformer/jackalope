import { setupLaunchSplash, createUsageHelpers, createWorkflowUi, createUsageUi, createUsageAlertQueue } from './app-helpers.mjs';
import { $, list, item, button, setContent, alertAttention, silencedNotices, currentFeedbackMessage, tell, when } from './app-dom.mjs';
import { createAgentOnboardingUi } from './app-onboarding-ui.mjs';
import { createAppSetup } from './app-setup.mjs';
import { createAppAbout } from './app-about.mjs';
import { createWorkbenchUi } from './pane-files.mjs';
import { startMuseThemeSync } from './muse-theme.mjs';
import { createWorkbenchPanes, defaultLogoChroma, logoChromaValue, setLogoChroma, startVersionHistory, syncTerminalTheme, versionHistoryMessage } from './ui-tools.mjs';
import { createKeybindingsController } from './keybindings.mjs';
import { createThemeEditor } from './theme-editor.mjs';
import { createAlertController, providerAlertAgentId } from './alerts.mjs';
import { createInfoPopover, workflowRequirementsDialog } from './agent-dialogs.mjs';
import { createFirstRun, showSkippedNextStep } from './first-run.mjs';
import { createGuidedSetup } from './guided-setup.mjs';
import { NO_AGENT_DETECTED_NOTE, hasDetectedAgent } from './guided-setup-logic.mjs';
import { measureChromeRects } from './window-chrome.mjs';

const state = { providers: [], workflows: [], jobs: [], skills: [], usage: [], preferences: {}, tasks: {}, chatBrowsers: [], showcase: false };
let selectedView = 'workbench';
let refreshSequence = 0;
let audio;
let previousAlert;
let snapshotKey;
let requestCount = 0;
let legacy = false;
let selectedSkillKey = null;
let selectedSkillDetails;
let exportingSkill = false;
let workflowFolderDirty = false;
let roleLibrary = { roles: [], assignments: {} };
let roleTarget;
let pendingRole;
let libraryRolesRequest = 0;
let skillLibrary = { detected: [], skills: [] };
let skillAscending = true;
let skillRange;
let skillRequest = 0;
const skillDetails = new Map();
let skillTipShow, skillTipHide;
let skillHoverKey = null;
let skillTipKey = null;
let skillListSnapshot;
let skillRenderPending = false;
const skillRows = new Map();
const skillList = $('skills');
const skillTooltip = item('div');
skillTooltip.id = 'skill-tooltip';
skillTooltip.hidden = true;
document.body.append(skillTooltip);
const skillCatalogs = new Map();
const skillCatalogByAgent = { claude: 'anthropic', codex: 'openai', gemini: 'gemini', agy: 'gemini' };
let catalogDescriptionQueue = Promise.resolve();

function selectedSkillCatalogs(agent = $('skill-agent-filter').value) {
  const source = $('skill-source').value;
  const ids = source === 'all' ? ['anthropic', 'openai', 'gemini'] : source === 'google' ? ['gemini'] : source === 'local' ? [] : [source];
  return agent ? ids.filter((id) => id === skillCatalogByAgent[agent]) : ids;
}

async function loadSkillCatalogs() {
  const ids = selectedSkillCatalogs();
  await Promise.all(ids.map(async (id) => {
    if (skillCatalogs.has(id)) return;
    skillCatalogs.set(id, null);
    try { skillCatalogs.set(id, await post('skills.catalog', { id })); } catch { skillCatalogs.set(id, false); }
    renderRefreshedSkills();
  }));
}

async function refreshSkillLibrary() {
  const rangeId = workbenchPanes.activeRangeId();
  if (!rangeId) return;
  const request = ++skillRequest;
  try {
    const { detected } = await post('tool.terminalAgents', { rangeId });
    const result = await post('skills.library', { rangeId, running: detected });
    if (request !== skillRequest || rangeId !== workbenchPanes.activeRangeId()) return;
    skillRange = rangeId;
    skillLibrary = result;
    renderRefreshedSkills();
    loadSkillCatalogs();
  } catch (error) { if (request === skillRequest) tell(error.message, true); }
}

async function getJson(url, options = {}) {
  const response = await fetch(url, options);
  const value = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw Object.assign(new Error(value.error || `Request failed (${response.status})`), {
      status: response.status,
      ...(value.code ? { code: value.code } : {}),
      ...(value.activeRun ? { activeRun: value.activeRun } : {}),
    });
  }
  return value;
}

function send(url, payload) {
  return getJson(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) });
}

async function post(action, fields = {}) {
  if (!legacy) return (await send('/api/control', { action, ...fields })).result;
  throw new Error('Restart the workspace server to use this feature.');
}

function getProviders() {
  return list(state.providers);
}

function updateSelect(select, rows, { placeholder, current = select.value } = {}) {
  const desired = placeholder === undefined ? [] : [new Option(placeholder, '')];
  for (const row of rows) {
    const option = new Option(row.label, row.id);
    option.disabled = row.disabled === true;
    desired.push(option);
  }
  const previousOptions = [...select.options].map((option) => [option.value, option.label, option.disabled]);
  if (JSON.stringify(previousOptions) !== JSON.stringify(desired.map((option) => [option.value, option.label, option.disabled]))) {
    select.replaceChildren(...desired);
  }
  if ([...select.options].some((option) => option.value === current && !option.disabled)) select.value = current;
}

function providerOptions(onlyInteractive = false) {
  return getProviders()
    .filter((provider) => !onlyInteractive || provider.mode === 'cli')
    .map((provider) => ({ ...provider, disabled: provider.mode === 'cli' && provider.available === false }));
}

function renderSelections() {
  const tasks = Object.entries(state.tasks).map(([id, label]) => ({ id, label }));
  updateSelect($('skill-task'), tasks, { placeholder: 'Select a task' });
  updateSelect(routingTask, tasks, { placeholder: 'Select a task' });
  updateSelect($('route-first'), getProviders(), { placeholder: 'First choice' });
  updateSelect($('route-fallback'), getProviders(), { placeholder: 'Fallback' });
  renderRoutingChips();
}

async function muxChatAction(action, fields) {
  const { autoCreatePane, ...payload } = fields ?? {};
  const result = await send('/api/mux-chat', { action, ...payload });
  if (['add', 'rename', 'set', 'cap', 'remove'].includes(action)) await refreshMuxChat();
  if (action === 'add' && result?.id) {
    const docked = workbenchPanes.attachChatAccountToExistingPane?.(result.id, { autoCreate: autoCreatePane === true }) ?? false;
    return { ...result, docked };
  }
  return result;
}

let chatRefresh = Promise.resolve();
let chatAccountSignature;
function refreshMuxChat() {
  const refresh = chatRefresh.then(async () => {
    const { accounts } = await getJson('/api/mux-chat');
    const signature = JSON.stringify(accounts);
    if (signature === chatAccountSignature) return;
    chatAccountSignature = signature;
    workbenchPanes.setChatAccounts(accounts);
    setContent($('mux-accounts'), accounts.map((account) => {
      const row = item('div', null, 'chat-account-row');
      const color = item('span', '', 'chat-account-color');
      color.dataset.color = account.color || 'default';
      color.title = account.color || 'No color';
      const plan = item('span', account.tier === 'paid' ? 'Paid' : 'Free', 'badge');
      const openMenu = (event) => workbenchPanes.accountMenu(event, account, () => workbenchPanes.openChatAccount(account.id));
      const more = button('...', openMenu, { variant: 'quiet' });
      more.setAttribute('aria-label', `Actions for ${account.label}`);
      row.append(workbenchPanes.paneMark(account.provider), item('span', account.label, 'chat-account-name'), color, plan,
        workbenchPanes.roleButton(workbenchPanes.accountTarget(account)), more);
      row.addEventListener('contextmenu', openMenu);
      return row;
    }), 'Select a provider and add an account.');
  });
  chatRefresh = refresh.catch(() => {});
  return refresh;
}

let testToolsEnabled = localStorage.getItem('jackalope-test-tools') === 'true';
function usageSettings(id) { return state.preferences.usageSettings?.[id] ?? {}; }
function saveUsageSettings(id, settings) { return perform('preference.save', { preferences: { usageSettings: { [id]: settings } } }); }
const { measurable, usageNotReported, hasLocalUsageData, claudeStatusLineLabel, formatTokenCount, windowFor, percentFor, usageBar, updateDogieUsage } = createUsageHelpers({ list, item, state, usageSettings, when, $ });
const { renderProviders, renderUsage } = createUsageUi({ document, $, item, button, setContent, state, getProviders, getWorkbenchPanes: () => workbenchPanes, perform, tell, list, usageSettings, saveUsageSettings, measurable, usageNotReported, hasLocalUsageData, claudeStatusLineLabel, formatTokenCount, windowFor, percentFor, usageBar, updateDogieUsage, checkUsageAlerts });
let checkingUsageAlerts = false;
let handoffQueue = Promise.resolve();
const routingPrompt = item('dialog', null, 'routing-prompt');
routingPrompt.id = 'routing-prompt';
routingPrompt.setAttribute('aria-labelledby', 'routing-prompt-message');
document.body.append(routingPrompt);

function askRouting(message, targets, yes = 'Yes', no = 'No') {
  const title = item('p', message);
  title.id = 'routing-prompt-message';
  const controls = item('div', null, 'routing-row');
  let select;
  if (targets) {
    select = item('select');
    select.setAttribute('aria-label', 'Select an available agent');
    const options = targets.map(({ label }, i) => ({ id: String(i), label }));
    updateSelect(select, options, { placeholder: targets.length ? 'Select an agent' : 'No other agents available' });
    const switchFocus = button('Switch focus', () => routingPrompt.close(select.value));
    switchFocus.disabled = true;
    select.addEventListener('change', () => { switchFocus.disabled = select.value === ''; });
    controls.append(select, switchFocus, button('Cancel', () => routingPrompt.close('')));
  } else {
    controls.append(button(yes, () => routingPrompt.close('yes')), button(no, () => routingPrompt.close('')));
  }
  return new Promise((resolve) => {
    routingPrompt.replaceChildren(title, controls);
    routingPrompt.returnValue = '';
    routingPrompt.addEventListener('close', () => {
      workbenchPanes.syncNativeLayout();
      resolve(routingPrompt.returnValue);
    }, { once: true });
    routingPrompt.showModal();
    workbenchPanes.syncNativeLayout();
  });
}

function hasUsageFor(id) {
  return !state.usage.find((entry) => entry.providerId === id)?.blocked;
}

async function focusAfterHandoff(handoff, source, rangeId) {
  const fallback = handoff.route?.order[1];
  if (!fallback || workbenchPanes.activeRangeId() !== rangeId) return;
  const available = (exclude) => workbenchPanes.availableProviders({ exclude, rangeId });
  const provider = getProviders().find(({ id }) => id === fallback);
  const findFallback = () => {
    if (!hasUsageFor(fallback)) return undefined;
    const matching = available([source]).filter(({ providerIds }) => providerIds.includes(fallback));
    return matching.find(({ kind }) => kind === (provider?.mode === 'cli' ? 'terminal' : 'account')) ?? matching[0];
  };
  const label = provider?.label ?? fallback;
  const target = findFallback();
  if (target) {
    if (handoff.route.promptForApproval && !await askRouting(`Switch focus to ${label}?`)) return;
    const confirmed = findFallback();
    if (confirmed) {
      workbenchPanes.focusFallback(confirmed, rangeId);
      return;
    }
  }
  if (!await askRouting('The configured fallback for this task cannot be used right now (insufficient usage or unavailable). Would you like to hand off to another agent instead?')) {
    tell(`Handoff file "${handoff.file}" saved in "${handoff.directory}" for reference. No automatic handoff was issued per user request.`);
    return;
  }
  const alternatives = () => available([source, fallback]).filter(({ providerIds }) => providerIds.some(hasUsageFor));
  const targets = alternatives();
  const choice = await askRouting('Choose an agent to receive the handoff.', targets);
  const selected = targets[choice];
  if (selected && alternatives().some(({ id, kind }) => id === selected.id && kind === selected.kind)) {
    workbenchPanes.focusFallback(selected, rangeId);
  } else if (selected) {
    tell(`${selected.label} is no longer available in this Range. Handoff saved in "${handoff.directory}".`, true);
  }
}

function createUsageHandoff(alert, optional = false) {
  const rangeId = workbenchPanes.activeRangeId();
  const terminal = workbenchPanes.handoffTerminal(alert.id);
  alert.handoffStarted = true;
  handoffQueue = handoffQueue.then(async () => {
    try {
      const fields = { providerId: alert.id, ...terminal, optional };
      let handoffs = await post('usage.handoff', fields);
      if (handoffs.needsVersionHistory) {
        if (await askRouting(versionHistoryMessage, null, 'Start version history', 'Continue without version history')) {
          try {
            const result = await startVersionHistory(post, terminal.rangeId);
            if (result?.excluded?.length) tell(`Excluded from version history: ${result.excluded.slice(0, 5).join(', ')}${result.excluded.length > 5 ? ` and ${result.excluded.length - 5} more` : ''}`);
          } catch (error) {
            tell(error.message, true);
          }
        }
        handoffs = await post('usage.handoff', { ...fields, skipVersionHistory: true });
      }
      if (!handoffs.length) return;
      alert.handoffSaved = true;
      tell(`Handoff created for ${alert.label}.`);
      alertAttention($('feedback'));
      await refresh();
      if (usageSettings(alert.id).autoFocusFallback) {
        for (const handoff of handoffs) await focusAfterHandoff(handoff, alert.id, rangeId);
      }
    } catch (error) {
      tell(error.message, true);
    } finally {
      if (!alert.handoffSaved) {
        alert.handoffStarted = false;
        if (usageAlerts.current === alert) queueUsageAlerts([]);
      }
    }
  });
}

const usageAlerts = createUsageAlertQueue({ $, item, button, createUsageHandoff, alertAttention, getAlertController: () => alertController, providerAlertAgentId });
const { queueUsageAlerts } = usageAlerts;
async function checkUsageAlerts() {
  if (checkingUsageAlerts || legacy) return;
  checkingUsageAlerts = true;
  try {
    const alerts = await post('usage.crossings');
    queueUsageAlerts(alerts);
  } catch (error) { tell(error.message, true); }
  finally { checkingUsageAlerts = false; }
}

function workflowDisplayLabel(entry) {
  if (entry.id === 'plan-build-verify-review.md') {
    const title = entry.name || entry.label || 'Plan > Explore > Build > Verify > Review > Accept';
    return title.startsWith('Recommended') ? title : `Recommended: ${title}`;
  }
  return entry.name || entry.label || entry.id;
}

function renderWorkflows() {
  const displayWorkflows = list(state.workflows).map((wf) => ({
    ...wf,
    label: workflowDisplayLabel(wf),
  }));
  updateSelect(workflowSelect, displayWorkflows, { placeholder: 'Select a workflow' });
  syncWorkflowStart();
  const isStarter = workflowSelect.value === 'plan-build-verify-review.md';
  $('workflow-location').textContent = isStarter
    ? 'Editable example — your first edit saves a copy into your workflows folder.'
    : (state.preferences.workflowsFolder ? `Save to ${state.preferences.workflowsFolder}` : '');
  setContent($('workflow-library-list'), list(state.workflows).map((wf) =>
    libraryRow(
      workflowDisplayLabel(wf),
      wf.id === 'plan-build-verify-review.md'
        ? `${wf.description || ''} (Editable example — first edit saves a personal copy.)`.trim()
        : wf.description,
      [button('Start', () => startWorkflow(wf.id), { key: `workflow-${wf.id}`, variant: 'btn btn-compact' })],
    )), 'No workflows.');
}

/**
 * @typedef {{
 *   id: string, type: string, task: string, status: string, access: string,
 *   createdAt: string, providerId?: string, isolate?: boolean,
 *   approvedAt?: string, stepId?: string, stepDescription?: string,
 *   cwd?: string, worktree?: { path: string }
 * }} LibraryJob
 */

function libraryRow(name, description, controls) {
  const row = item('div', '', 'skill-row');
  const label = item('span', name, 'skill-name');
  row.title = description || '';
  const actions = item('div', '', 'skill-install library-row-actions');
  actions.append(...controls);
  row.append(label, actions);
  return row;
}

function assignedRole({ target, rangeId }) {
  const key = target.kind === 'terminal' ? ['terminal', rangeId, target.paneId] : ['account', target.accountId];
  return roleLibrary.roles.find(({ id }) => id === roleLibrary.assignments[JSON.stringify(key)]);
}

async function copyRole(contents) {
  try { await navigator.clipboard.writeText(contents); tell('Role copied.'); }
  catch (error) { tell(error.message, true); }
}

function openRoleTarget(target) {
  roleTarget = target;
  pendingRole = undefined;
  showView('library');
  $('library-roles').scrollIntoView({ block: 'nearest' });
}

async function refreshRoles() {
  const request = ++libraryRolesRequest;
  try {
    const data = await post('roles.list');
    if (request !== libraryRolesRequest) return;
    roleLibrary = data;
    $('role-location').textContent = `Save to ${data.folder}`;
    $('skill-create-location').textContent = `Save to ${data.skillsFolder}`;
    workbenchPanes.refreshRoles();
    if (selectedView === 'library') renderRoles();
  } catch (error) { tell(error.message, true); }
}

function renderRoles() {
  const banner = $('role-target');
  banner.replaceChildren();
  banner.hidden = !roleTarget && !pendingRole;
  const cancel = () => { roleTarget = pendingRole = undefined; renderRoles(); };
  async function assign(target, roleId) {
    try {
      await post('roles.assign', { target: target.target, rangeId: target.rangeId, roleId });
      // A running agent is told to read its charter now, so the role takes effect without a restart.
      if (roleId && target.sessionId) {
        const sent = await post('tool.roleSend', { rangeId: target.rangeId, sessionId: target.sessionId, role: roleId }).catch(() => null);
        if (sent?.sent) tell('Role assigned. The agent was told to read its charter in .agent/roles.');
      }
      pendingRole = undefined;
      await refreshRoles();
    } catch (error) { tell(error.message, true); }
  }
  if (roleTarget) {
    const { name, project } = roleTarget;
    banner.append(item('span', `Assigning role for: ${name}${project ? ` (${project})` : ''}`));
    if (assignedRole(roleTarget)) banner.append(button('Clear role', () => assign(roleTarget, null), { variant: 'btn' }));
  } else if (pendingRole) {
    const picker = item('select');
    const targets = workbenchPanes.roleTargets();
    picker.setAttribute('aria-label', 'Role target');
    updateSelect(picker, targets.map(({ name, project }, index) => ({
      id: String(index), label: project ? `${name} (${project})` : name,
    })), { placeholder: targets.length ? 'Select an agent or account' : 'No agents or accounts' });
    picker.addEventListener('change', () => {
      if (picker.value !== '') assign(targets[Number(picker.value)], pendingRole);
    });
    banner.append(picker);
  }
  if (!banner.hidden) banner.append(button('Cancel', cancel, { variant: 'btn' }));
  const current = roleTarget && assignedRole(roleTarget);
  setContent($('role-library-list'), roleLibrary.roles.map(({ id, name, description }) =>
    libraryRow(name, description, [button(current?.id === id ? 'Assigned' : 'Assign', () => {
      if (roleTarget) assign(roleTarget, id);
      else { pendingRole = id; renderRoles(); $('role-target').querySelector('select')?.focus(); }
    }, { disabled: current?.id === id, key: `role-${id}`, variant: 'btn btn-compact' })])), 'No roles.');
}

function renderRefreshedSkills() {
  if (skillTipShow !== undefined || skillTipKey !== null) skillRenderPending = true;
  else renderSkills();
}

function renderSkills() {
  skillRenderPending = false;
  const query = $('skill-search').value.trim().toLowerCase();
  const filter = $('skill-filter').value;
  updateSelect($('skill-agent-filter'), skillLibrary.detected.map((id) => ({ id, label: id })), { placeholder: 'All agents' });
  const agent = $('skill-agent-filter').value;
  const selectedAgents = [...$('skill-agents').selectedOptions].map((option) => option.value);
  updateSelect($('skill-agents'), providerOptions(true));
  for (const option of $('skill-agents').options) option.selected = selectedAgents.includes(option.value);
  const source = $('skill-source').value;
  const ids = selectedSkillCatalogs(agent);
  const installed = (skill) => skill.installed.some((id) => {
    if (agent) return agent === id;
    return source === 'all' || source === 'local' || ids.includes(skillCatalogByAgent[id]);
  });
  const localByName = new Map(skillLibrary.skills.map((skill) => [skill.name.toLowerCase(), skill]));
  const all = new Map();
  if (source === 'all' || source === 'local') {
    for (const [key, skill] of localByName) {
      if (!agent || skill.installed.includes(agent)) all.set(key, { ...skill, catalog: null });
    }
  }
  for (const id of ids) for (const skill of skillCatalogs.get(id) || []) {
    const key = skill.name.toLowerCase();
    const local = localByName.get(key);
    if (all.has(key)) continue;
    if (source === 'all' && local) all.set(key, { ...local, catalog: null });
    else all.set(key, { ...skill, catalog: id, installed: local?.installed || [] });
  }
  const matched = [...all.values()].filter((skill) => skill.name.toLowerCase().includes(query) && (filter === 'all' || (filter === 'installed' ? installed(skill) : !installed(skill))))
    .sort((a, b) => (skillAscending ? 1 : -1) * a.name.localeCompare(b.name));
  const message = ids.some((id) => skillCatalogs.get(id) === false) ? 'Catalog unavailable (offline or rate limited)'
    : matched.length ? '' : ids.some((id) => skillCatalogs.get(id) == null) ? 'Loading...' : 'No skills found.';
  const rows = matched.map((skill) => ({
    key: JSON.stringify([skill.name.toLowerCase(), skill.catalog, skill.source]),
    skill,
    installed: installed(skill),
    chip: source === 'all' ? ({ anthropic: 'Anthropic', openai: 'OpenAI', gemini: 'Google Gemini' })[skill.catalog] || 'On this PC' : '',
    eligible: skillLibrary.detected.filter((id) => !skill.installed.includes(id)),
  }));
  const snapshot = JSON.stringify([rows, message]);
  if (snapshot === skillListSnapshot) return;
  skillListSnapshot = snapshot;

  const keys = new Set(rows.map(({ key }) => key));
  for (const [key, record] of skillRows) {
    if (keys.has(key)) continue;
    record.row.remove();
    skillRows.delete(key);
  }
  let next = skillList.firstElementChild;
  for (const { key, skill, installed, chip, eligible } of rows) {
    let record = skillRows.get(key);
    if (!record) {
      const row = item('div', '', 'skill-row');
      row.dataset.skillKey = key;
      const name = button(skill.name, () => selectSkill(key), { variant: 'skill-name' });
      row.addEventListener('click', (event) => {
        if (!event.target.closest('button')) selectSkill(key);
      });
      const marker = item('span', 'Installed', 'skill-installed');
      const sourceChip = item('span', chip, 'skill-source-chip');
      const column = item('span', '', 'skill-install');
      const install = button('Install', () => {
        if (!record.skill.catalog && record.eligible.length) {
          selectSkill(key);
          showSkillInstall(record.skill, record.eligible);
        }
      }, { variant: 'btn btn-compact' });
      column.append(marker, install);
      row.append(name, sourceChip, column);
      record = { row, name, marker, sourceChip, install };
      skillRows.set(key, record);
    }
    record.skill = skill;
    record.eligible = eligible;
    if (record.name.textContent !== skill.name) record.name.textContent = skill.name;
    if (record.sourceChip.textContent !== chip) record.sourceChip.textContent = chip;
    if (record.marker.hidden !== !installed) record.marker.hidden = !installed;
    if (record.sourceChip.hidden !== !chip) record.sourceChip.hidden = !chip;
    if (record.install.hidden !== installed) record.install.hidden = installed;
    if (record.row !== next) skillList.insertBefore(record.row, next);
    next = record.row.nextElementSibling;
  }
  if (message && !next) skillList.append(item('div', message, 'empty'));
  else if (message && next.textContent !== message) next.textContent = message;
  else if (!message) next?.remove();
  if (selectedSkillKey !== null && !skillRows.has(selectedSkillKey)) selectSkill(null);
  else renderSelectedSkill();
  if (skillHoverKey !== null && !skillRows.has(skillHoverKey)) setSkillHover(null);
}

function selectSkill(key) {
  if (key === selectedSkillKey) return;
  skillRows.get(selectedSkillKey)?.row.removeAttribute('aria-current');
  selectedSkillKey = key;
  skillRows.get(key)?.row.setAttribute('aria-current', 'true');
  $('skill-actions').replaceChildren();
  $('skill-detail').scrollTop = 0;
  setSkillHover(null, true);
  renderSelectedSkill();
}

function fetchSkillDetails(skill) {
  const key = skill.catalog ? `${skill.catalog}:${skill.name}` : `${skillRange}:${skill.source}`;
  if (!skillDetails.has(key)) {
    const details = skill.catalog
      ? catalogDescriptionQueue.then(() => post('skills.catalogDescribe', { id: skill.catalog, name: skill.name }))
      : post('skills.describe', { path: skill.source, rangeId: skillRange, running: skillLibrary.detected });
    const request = details.catch(() => {
      skillDetails.delete(key);
      return { description: 'Skill details are unavailable.' };
    });
    if (skill.catalog) catalogDescriptionQueue = request;
    skillDetails.set(key, request);
  }
  return skillDetails.get(key);
}

function renderSelectedSkill() {
  const skill = skillRows.get(selectedSkillKey)?.skill;
  $('skill-export').disabled = exportingSkill || !skill?.installed.length;
  const info = $('skill-info');
  if (!skill) {
    selectedSkillDetails = undefined;
    info.replaceChildren(item('p', 'Select a skill to view its details.', 'empty'));
    return;
  }
  const request = fetchSkillDetails(skill);
  if (request === selectedSkillDetails) return;
  selectedSkillDetails = request;
  const title = item('h3', skill.name);
  const description = item('p', 'Loading…');
  info.replaceChildren(title, description);
  request.then(({ description: contents, links }) => {
    if (selectedSkillDetails !== request) return;
    description.textContent = contents || 'No description available.';
    if (!links?.length) return;
    const resources = item('ul');
    for (const { url, label } of links) {
      if (!/^https?:\/\//i.test(url)) continue;
      const link = item('a', label);
      link.href = url;
      link.target = '_blank';
      link.rel = 'noopener noreferrer';
      const entry = item('li');
      entry.append(link);
      resources.append(entry);
    }
    if (resources.children.length) info.append(item('h4', 'Resources'), resources);
  });
}

function hideSkillTip() {
  skillTooltip.hidden = true;
  skillTipKey = null;
  if (skillRenderPending) renderSkills();
}

function positionSkillTip() {
  const row = skillRows.get(skillTipKey)?.row;
  if (!row || skillTooltip.hidden) return;
  const rect = row.getBoundingClientRect();
  const gap = 4;
  skillTooltip.style.maxHeight = '';
  const box = skillTooltip.getBoundingClientRect();
  const right = rect.right + gap;
  const left = rect.left - box.width - gap;
  if (right + box.width <= innerWidth || left >= 0) {
    skillTooltip.style.left = (right + box.width <= innerWidth ? right : left) + 'px';
    skillTooltip.style.top = Math.max(0, Math.min(rect.top, innerHeight - box.height)) + 'px';
    return;
  }
  const below = innerHeight - rect.bottom - gap;
  const above = rect.top - gap;
  const openBelow = box.height <= below || below >= above;
  skillTooltip.style.maxHeight = Math.max(0, openBelow ? below : above) + 'px';
  skillTooltip.style.left = Math.max(0, Math.min(rect.left, innerWidth - box.width)) + 'px';
  skillTooltip.style.top = (openBelow ? rect.bottom + gap : above - skillTooltip.offsetHeight) + 'px';
}

function setSkillHover(key, hideImmediately = false) {
  if (!hideImmediately && key === skillHoverKey) return;
  clearTimeout(skillTipShow);
  clearTimeout(skillTipHide);
  skillTipShow = undefined;
  skillHoverKey = key;
  if (hideImmediately) {
    hideSkillTip();
    return;
  }
  if (key === null) {
    skillTipHide = setTimeout(hideSkillTip, 500);
    return;
  }
  if (skillTipKey === key) return;

  const { skill } = skillRows.get(key);
  let text = 'Loading...';
  fetchSkillDetails(skill).then(({ description }) => {
    text = description || 'No description.';
    if (skillTipKey === key) {
      skillTooltip.textContent = text;
      positionSkillTip();
    }
  });
  skillTipShow = setTimeout(() => {
    skillTipShow = undefined;
    skillTipKey = key;
    skillTooltip.textContent = text;
    skillTooltip.scrollTop = 0;
    skillTooltip.hidden = false;
    positionSkillTip();
  }, 500);
}

function updateSkillHover(target) {
  if (skillTooltip.contains(target)) {
    setSkillHover(skillTipKey);
    return;
  }
  const row = target instanceof Element && skillList.contains(target) ? target.closest('.skill-row') : null;
  const overInstall = !!row && !!target.closest('.skill-install')?.querySelector('button:not([hidden])');
  const key = row?.dataset.skillKey ?? null;
  setSkillHover(overInstall || key === selectedSkillKey ? null : key, overInstall);
}

function showSkillInstall(skill, eligible, afterInstall) {
      const detail = $('skill-actions');
      detail.replaceChildren(item('h3', 'Install ' + skill.name));
      const form = item('form');
      const allLabel = item('label');
      const all = item('input');
      all.type = 'checkbox';
      allLabel.append(all, document.createTextNode(' All agents'));
      form.append(allLabel);
      const selectedAgent = $('skill-agent-filter').value;
      const defaultAgent = selectedAgent || ['codex', 'agy', 'gemini', 'grok', 'claude'].find((id) => skillLibrary.detected.includes(id));
      const checkboxes = [];
      for (const id of skillLibrary.detected) {
        const label = item('label');
        const checkbox = item('input');
        checkbox.type = 'checkbox'; checkbox.value = id;
        checkbox.disabled = skill.installed.includes(id);
        checkbox.checked = !checkbox.disabled && id === defaultAgent;
        label.append(checkbox, document.createTextNode(' ' + id + (checkbox.disabled ? ' (installed)' : '')));
        checkboxes.push(checkbox);
        form.append(label);
      }
      const submit = item('button', 'Install');
      submit.type = 'submit';
      const sync = () => {
        const available = checkboxes.filter((checkbox) => !checkbox.disabled);
        const count = available.filter((checkbox) => checkbox.checked).length;
        all.checked = available.length > 0 && count === available.length;
        all.indeterminate = count > 0 && count < available.length;
        all.disabled = !available.length;
        submit.disabled = !count;
      };
      all.addEventListener('change', () => { for (const checkbox of checkboxes) if (!checkbox.disabled) checkbox.checked = all.checked; sync(); });
      for (const checkbox of checkboxes) checkbox.addEventListener('change', sync);
      form.append(item('p', 'Skills that use tools only one agent has may not work on the others. Restart an agent to load a new skill.', 'meta'), submit);
      const results = item('div');
      form.append(results);
      sync();
      form.addEventListener('submit', async (event) => {
        event.preventDefault();
        const agents = checkboxes.filter((checkbox) => checkbox.checked && !checkbox.disabled).map((checkbox) => checkbox.value);
        if (!agents.length) return;
        submit.disabled = true; all.disabled = true;
        for (const checkbox of checkboxes) checkbox.disabled = true;
        results.replaceChildren();
        for (const id of skill.installed) results.append(item('div', id + ': Already installed'));
        let succeeded = true;
        for (const id of agents) {
          try {
            const current = await post('skills.library', { rangeId: skillRange, running: skillLibrary.detected });
            const existing = current.skills.find((entry) => entry.name === skill.name);
            if (existing?.installed.includes(id)) results.append(item('div', id + ': Already installed'));
            else {
              await post('skills.libraryInstall', { rangeId: skillRange, running: skillLibrary.detected, name: skill.name, agents: [id] });
              results.append(item('div', id + ': Installed'));
            }
            if (!skill.installed.includes(id)) skill.installed.push(id);
          } catch (error) { succeeded = false; results.append(item('div', id + ': ' + error.message)); }
        }
        await refreshSkillLibrary();
        if (succeeded) setTimeout(() => { if (detail.contains(form)) { detail.replaceChildren(); if (afterInstall) afterInstall(); } }, 2000);
        else {
          for (const checkbox of checkboxes) { checkbox.disabled = skill.installed.includes(checkbox.value); checkbox.checked = !checkbox.disabled && agents.includes(checkbox.value); }
          sync();
        }
      });
      detail.append(form);
}

function editSkill(skill = null) {
  const form = $('skill-form');
  form.reset();
  form.elements.namedItem('id').value = skill?.id || '';
  form.elements.namedItem('name').value = skill?.name || '';
  form.elements.namedItem('summary').value = skill?.summary || '';
  form.elements.namedItem('summary').required = !skill;
  form.elements.namedItem('text').value = skill?.text || '';
  if (skill) form.elements.namedItem('task').value = skill.task;
  else form.elements.namedItem('task').value = 'implementation';
  for (const option of $('skill-agents').options) option.selected = list(skill?.agents).includes(option.value);
  $('skill-create-slot').append(form);
  $('skill-create-location').hidden = false;
  form.hidden = false;
  validateCreate(form);
  form.elements.namedItem('name').focus();
}

let preferencesDirty = false;
function renderPreferences() {
  const form = $('preferences-form');
  if (!form) return;
  const prefs = state.preferences || {};
  const folder = $('workflow-folder-form').elements.namedItem('folder');
  if (!workflowFolderDirty) folder.value = prefs.workflowsFolder || '';
  const chatBrowser = prefs.chatBrowser ?? 'default';
  const choices = [{ id: 'default', label: 'System default' }, ...state.chatBrowsers];
  if (!choices.some(({ id }) => id === chatBrowser)) choices.push({ id: chatBrowser, label: `${chatBrowser} (unavailable)` });
  if (!preferencesDirty) {
  updateSelect(form.elements.namedItem('chatBrowser'), choices, { current: chatBrowser });
  form.elements.namedItem('audible').checked = Boolean(prefs.audible);
  form.elements.namedItem('desktopNotifications').checked = prefs.desktopNotifications ?? (localStorage.getItem('jackalope-desktop-notifications') !== 'false');
  form.elements.namedItem('autoSwitch').checked = prefs.autoSwitch !== false;
  form.elements.namedItem('splash').checked = prefs.splash ?? (localStorage.getItem('jackalope-splash') === 'true');
  form.elements.namedItem('terminalPredictions').checked = prefs.terminalPredictions ?? (localStorage.getItem('jackalope-terminal-predictions') === 'true');
  form.elements.namedItem('warnSecretPaste').checked = prefs.warnSecretPaste ?? (localStorage.getItem('jackalope-warn-secret-paste') !== 'false');
  form.elements.namedItem('warnRiskyPaste').checked = prefs.warnRiskyPaste ?? (localStorage.getItem('jackalope-warn-risky-paste') !== 'false');
  form.elements.namedItem('riskyPasteLineThreshold').value = String(prefs.riskyPasteLineThreshold ?? (Number(localStorage.getItem('jackalope-risky-paste-lines')) || 6));
  form.elements.namedItem('showPermissionBypassBadge').checked = prefs.showPermissionBypassBadge ?? (localStorage.getItem('jackalope-show-permission-bypass-badge') !== 'false');
  form.elements.namedItem('showAwayDigest').checked = prefs.showAwayDigest ?? (localStorage.getItem('jackalope-away-digest') !== 'false');
  form.elements.namedItem('showDogieRunTime').checked = prefs.showDogieRunTime ?? (localStorage.getItem('jackalope-show-dogie-runtime') === 'true');
  form.elements.namedItem('showAgentHoursCounter').checked = prefs.showAgentHoursCounter ?? (localStorage.getItem('jackalope-show-agent-hours') === 'true');
  }
  const updateToggle = $('check-for-updates-toggle');
  if (updateToggle) updateToggle.checked = prefs.checkForUpdates !== false;
  setContent(testToolsProviders, getProviders().filter((provider) => provider.mode === 'cli').map((provider) => {
    const row = item('div', null, 'test-tools-provider');
    const simulate = button('Simulate threshold crossing', () => {
      const thresholds = usageSettings(provider.id).thresholds ?? [];
      const percent = thresholds.length ? Math.min(...thresholds) : 25;
      queueUsageAlerts([{ id: provider.id, label: `${provider.label} (test)`, percent }]);
      showView('providers');
    }, { key: `simulate-threshold-${provider.id}`, variant: 'test-threshold-button' });
    simulate.setAttribute('aria-label', `Simulate threshold crossing for ${provider.label}`);
    row.append(item('span', provider.label), simulate);
    return row;
  }), 'No CLI providers detected.');
}

function armAudio() {
  try {
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (AudioCtx && !audio) audio = new AudioCtx();
    if (audio?.state === 'suspended') audio.resume().catch(() => {});
  } catch { /* ignore */ }
}

function chime() {
  if (!state.preferences?.audible || !audio) return;
  try {
    const osc = audio.createOscillator();
    const gain = audio.createGain();
    osc.type = 'square';
    osc.frequency.value = 660;
    gain.gain.value = 0.04;
    osc.connect(gain).connect(audio.destination);
    osc.start();
    osc.stop(audio.currentTime + 0.09);
  } catch { /* ignore */ }
}

function renderStatus() {
  const lowQuota = state.usage.filter((entry) => entry.limited || (typeof entry.remaining === 'number' && entry.remaining <= 15)).length;
  if (lowQuota && previousAlert !== undefined && lowQuota !== previousAlert) chime();
  previousAlert = lowQuota;
}

function render() {
  renderSelections();
  renderProviders();
  renderUsage();
  renderWorkflows();
  renderJobs();
  renderRefreshedSkills();
  renderPreferences();
  renderStatus();
}

async function refresh() {
  const id = ++refreshSequence;
  try {
    let data;
    try {
      data = await getJson('/api/control');
      legacy = false;
    } catch (error) {
      if (error.status !== 404) throw error;
      data = await getJson('/api/workspace');
      legacy = true;
    }
    if (id !== refreshSequence) return;
    const key = JSON.stringify(data);
    if (key !== snapshotKey) {
      snapshotKey = key;
      for (const name of Object.keys(state)) {
        state[name] = name === 'showcase' ? Boolean(data[name])
          : ['preferences', 'tasks'].includes(name) ? data[name] || {} : list(data[name]);
      }
      if (!appearanceLoaded) loadAppearance(state.preferences);
      render();
    }
  } catch (error) {
    if (id === refreshSequence) {
      if (!appearanceLoaded) $('splash').hidden = true;
      tell(error.message, true);
    }
  }
}

async function perform(action, fields, { success, form } = {}) {
  const submitButtons = form ? [...form.querySelectorAll('[type="submit"]')] : [];
  for (const submit of submitButtons) submit.disabled = true;
  requestCount += 1;
  try {
    const result = await post(action, fields);
    if (success) tell(success);
    else tell('');
    await refresh();
    return result ?? true;
  } catch (error) {
    tell(error.message, true);
    return undefined;
  } finally {
    requestCount -= 1;
    for (const submit of submitButtons) submit.disabled = false;
  }
}

function showView(name) {
  if (!$('view-' + name)) return;
  if (selectedView === 'library' && name !== 'library') setSkillHover(null, true);
  selectedView = name;
  for (const view of document.querySelectorAll('.view')) view.hidden = view.id !== `view-${name}`;
  for (const control of document.querySelectorAll('[data-view]')) {
    if (control.dataset.view === name) control.setAttribute('aria-current', 'page');
    else control.removeAttribute('aria-current');
  }
  if (name === 'library') { renderRoles(); refreshRoles(); refreshSkillLibrary(); agentOnboarding.refresh(); }
  if (name === 'providers') { agentOnboarding.refresh(); }
  if (name === 'workbench') {
    workbenchPanes.open();
  }
}

const alertController = createAlertController({ post, tell });
const workbenchTools = createWorkbenchUi({ $, button, item, post, tell, showEditor: () => workbenchPanes.showEditor() });
const workbenchPanes = createWorkbenchPanes({
  root: $('workbench-panes'), bindDrop: workbenchTools.bindDrop, chatAction: muxChatAction, post, tell,
  openRoleTarget, assignedRole, copyRole,
  onFiles: workbenchTools.open, openFile: workbenchTools.openFile, onRange: workbenchTools.setRange, showWorkbench: () => showView('workbench'),
  pickFolder: () => pick('pickFolder', { description: 'Choose a Range folder' }),
  onAgentChange: (session, agent) => { post('provider.detected', { session, agent }).then(refresh).catch((error) => tell(error.message, true)); },
  onAlert: (type, paneEl, agentId) => alertController.fireAlert(type, paneEl, agentId),
  getReadyAgents: () => getProviders().filter((p) => p.available && (p.mode === 'cli' || p.usagePoll || p.terminalCli)).map((p) => ({
    id: p.id === 'gemini' ? 'agy' : p.id === 'gemini-cli' ? 'gemini' : p.id,
    label: p.label,
  })),
  onOpenAccounts: () => showView('providers'),
});
new MutationObserver((records) => {
  if (records.some((record) => !record.target.closest?.('.dogie-usage'))) updateDogieUsage();
}).observe($('dogie-list'), { childList: true, subtree: true });
const native = window.chrome?.webview;
function pick(kind, options = {}) {
  if (!native) { tell('Available in the desktop app'); return Promise.resolve([]); }
  const id = crypto.randomUUID();
  return new Promise((resolve) => {
    const receive = (event) => {
      if (event.data?.id !== id) return;
      native.removeEventListener('message', receive);
      resolve(event.data.paths);
    };
    native.addEventListener('message', receive);
    native.postMessage({ type: `dialog.${kind}`, id, ...options });
  });
}
const { workflowSelect, workflowStart, syncWorkflowStart, renderJobs, startWorkflow } = createWorkflowUi({ $, button, item, setContent, list, state, getProviders, workbenchPanes, post, workflowRequirementsDialog, showView, tell, perform });
$('workflow-folder-choose').addEventListener('click', async () => {
  const paths = await pick('pickFolder', { description: 'Choose the workflows folder' });
  if (paths.length) { $('workflow-folder-form').elements.namedItem('folder').value = paths[0]; workflowFolderDirty = true; }
});
$('workflow-folder-form').elements.namedItem('folder').addEventListener('input', () => { workflowFolderDirty = true; });
$('workflow-folder-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  const saved = await perform('preference.save', { preferences: { workflowsFolder: event.currentTarget.elements.namedItem('folder').value } }, { form: event.currentTarget, success: 'Workflows folder saved.' });
  if (saved) { workflowFolderDirty = false; workflowSelect.value = ''; syncWorkflowStart(); $('workflow-preview').hidden = true; }
});
workflowSelect.addEventListener('change', async () => {
  syncWorkflowStart();
  const name = workflowSelect.value;
  const preview = $('workflow-preview');
  preview.hidden = true;
  if (!name) return;
  try {
    const content = await post('workflow.read', { name });
    if (workflowSelect.value === name) { preview.textContent = content; preview.hidden = false; }
  } catch (error) { tell(error.message, true); }
});
const {
  copyPlainText,
  loadAboutInfo,
  getAboutInfo,
  getDocVersion,
  openDocDialog,
  checkFirstRunWelcome,
} = createAppAbout({
  $,
  item,
  post,
  tell,
  state,
  workbenchPanes,
  native,
  firstRun: { open: () => firstRun.open() },
  offerNextStep: () => offerNextStep(),
});

let lastHasDetectedAgent = true;

function syncAgentDependentControls(hasAgent) {
  lastHasDetectedAgent = Boolean(hasAgent);
  const targets = [
    { container: $('workflow-library-list')?.parentElement, noteId: 'no-agent-note-workflows', controls: () => [...document.querySelectorAll('#workflow-library-list button'), $('workflow-new')].filter(Boolean) },
    { container: $('library-roles'), noteId: 'no-agent-note-roles', controls: () => [...document.querySelectorAll('#role-library-list button')].filter(Boolean) },
    { container: document.querySelector('.library-skills'), noteId: 'no-agent-note-skills', controls: () => [...document.querySelectorAll('#skills button'), $('skill-new'), $('skill-import'), $('skill-export')].filter(Boolean) },
    { container: $('routing-form')?.parentElement, noteId: 'no-agent-note-routing', controls: () => [...document.querySelectorAll('#routing-form button, #routing-form select')] },
    { container: $('dogie-list')?.parentElement, noteId: 'no-agent-note-dogies', controls: () => [...document.querySelectorAll('#dogie-list button')] },
  ];
  for (const { container, noteId, controls } of targets) {
    if (!container) continue;
    let note = $(noteId);
    if (!lastHasDetectedAgent) {
      if (!note) {
        note = item('p', NO_AGENT_DETECTED_NOTE, 'no-agent-note');
        note.id = noteId;
        container.append(note);
      }
      note.hidden = false;
      for (const ctrl of controls()) {
        ctrl.disabled = true;
        ctrl.classList.add('is-agent-disabled');
      }
    } else {
      if (note) note.hidden = true;
      for (const ctrl of controls()) {
        ctrl.classList.remove('is-agent-disabled');
        if (ctrl.id !== 'workflow-new' || !ctrl.dataset.forceDisabled) ctrl.disabled = false;
      }
    }
  }
}

window.addEventListener('jackalope:agents-changed', (event) => {
  const detail = event?.detail;
  if (detail && typeof detail.hasAgent === 'boolean') {
    syncAgentDependentControls(detail.hasAgent);
  }
});

$('open-changes').addEventListener('click', () => workbenchPanes.add('changes'));

document.querySelectorAll('[data-view]').forEach((control) => control.addEventListener('click', () => showView(selectedView === control.dataset.view ? 'workbench' : control.dataset.view)));
$('dismiss-feedback').addEventListener('click', () => {
  if ($('feedback-dont-show')?.checked && currentFeedbackMessage) {
    silencedNotices.add(currentFeedbackMessage);
    try { localStorage.setItem('jackalope-silenced-notices', JSON.stringify([...silencedNotices].slice(-100))); } catch {}
  }
  tell('');
});
$('refresh-providers').addEventListener('click', () => perform('provider.refresh', {}, { success: 'Provider discovery completed.' }));
$('toggle-providers').addEventListener('click', (event) => {
  const providers = $('providers');
  providers.hidden = !providers.hidden;
  const control = event.currentTarget;
  const label = providers.hidden ? 'Show providers' : 'Hide providers';
  control.dataset.tip = label;
  control.setAttribute('aria-label', label);
  control.setAttribute('aria-expanded', String(!providers.hidden));
  control.querySelector('use').setAttribute('href', providers.hidden ? '#icon-eye' : '#icon-eye-off');
});
const routingForm = $('routing-form');
const routingTask = $('routing-task');
const routeFirst = $('route-first');
const routeFallback = $('route-fallback');
routingTask.required = true;
routeFirst.required = true;
const routeChips = item('div', null, 'usage-chips routing-chips');
routeChips.setAttribute('role', 'group');
routeChips.setAttribute('aria-label', 'Saved task routes');
const askToggle = item('input');
askToggle.type = 'checkbox';
const askLabel = item('label', null, 'check');
askLabel.append(askToggle, 'Ask me before switching agents');
askToggle.addEventListener('change', () => perform('preference.save', { preferences: { askBeforeSwitching: askToggle.checked } }));
const modeSelect = item('select');
modeSelect.setAttribute('aria-label', 'Usage mode');
for (const [value, label, tip] of [
  ['saver', 'Saver', 'Spare usage early: lighter models and low effort for everyday work.'],
  ['balanced', 'Balanced', 'Default: switch to lighter tiers when an agent is under 30% left.'],
  ['max', 'Max', 'Use the strongest models until an agent is almost empty (under 15%).'],
]) { const option = item('option', label); option.value = value; option.title = tip; modeSelect.append(option); }
modeSelect.title = 'How aggressively Jackalope spares your usage when choosing agents and models';
modeSelect.addEventListener('change', () => perform('preference.save', { preferences: { routingMode: modeSelect.value } }));
const modeLabel = item('label', null, 'check');
modeLabel.append('Usage mode ', modeSelect);
// Kill switch: one click pauses everything and stops running jobs; one click resumes.
const runsState = item('span', '', 'usage-chip');
const stopRuns = button('Stop all runs', async () => {
  if (state.preferences.guard?.paused) await perform('runs.resume', {}, { success: 'Runs resumed.' });
  else if (window.confirm('Stop every running job and pause new work until you resume?')) await perform('runs.stopAll', {}, { success: 'All runs stopped and paused.' });
}, { variant: 'danger' });
stopRuns.title = 'Stops running jobs and pauses new ones. Work is preserved.';
const runsRow = item('div', null, 'check');
runsRow.append(stopRuns, runsState);
// Which model is orchestrating, and whether Jackalope thinks it is time to change.
const orchestratorSelect = item('select');
orchestratorSelect.setAttribute('aria-label', 'Orchestrating model');
for (const [value, label] of [['', 'Not set'], ['Haiku', 'Haiku'], ['Sonnet', 'Sonnet'], ['Opus', 'Opus']]) {
  const option = item('option', label); option.value = value; orchestratorSelect.append(option);
}
orchestratorSelect.addEventListener('change', () => perform('preference.save', { preferences: { orchestratorModel: orchestratorSelect.value } }));
const orchestratorLabel = item('label', null, 'check');
orchestratorLabel.append('Orchestrating model ', orchestratorSelect);
const adviceChip = item('p', '', 'usage-chip');
adviceChip.setAttribute('role', 'status');
routingForm.after(routeChips, modeLabel, orchestratorLabel, adviceChip, askLabel, runsRow);

const routingEditor = item('dialog', null, 'routing-editor');
document.body.append(routingEditor);
const showRoutes = button('Show all', () => {
  const entries = item('div', null, 'routing-editor-entries');
  const select = (rows, value, placeholder, label) => {
    const control = item('select');
    control.setAttribute('aria-label', label);
    updateSelect(control, rows, { placeholder, current: value });
    return control;
  };
  const providers = getProviders();
  const tasks = Object.entries(state.tasks).map(([id, label]) => ({ id, label }));
  const addRow = (key, first, fallback) => {
    const row = item('div', null, 'routing-editor-row');
    const keySelect = select(tasks, key, undefined, 'Task');
    const fallbackSelect = select(providers, fallback, 'No fallback', 'Fallback');
    row.append(item('span', 'Task'), keySelect, select(providers, first, 'Select first choice', 'First choice'), fallbackSelect);
    row.append(button('Delete', () => row.remove()));
    entries.append(row);
  };
  for (const [task, order] of Object.entries(state.preferences.routes ?? {})) addRow(task, order[0], order[1] ?? '');
  const save = button('Save', async () => {
    const preferences = { replaceRouting: true, routes: {} };
    for (const row of entries.children) {
      const [key, first, fallback] = [...row.querySelectorAll('select')].map((control) => control.value);
      if (!key || !first || (fallback && first === fallback) || Object.hasOwn(preferences.routes, key)) {
        tell('Choose valid, unique routes and different fallback providers.', true); return;
      }
      preferences.routes[key] = [first, fallback].filter(Boolean);
    }
    try { await post('preference.save', { preferences }); routingEditor.close(); await refresh(); }
    catch (error) { tell(error.message, true); }
  });
  const restore = button('Restore defaults', async () => {
    if (!await askRouting('This option will reset all advanced task routing to defaults and your current settings will be lost. Are you sure you want to proceed?', null, 'Yes', 'Cancel')) return;
    try { await post('preference.save', { preferences: { replaceRouting: true } }); routingEditor.close(); await refresh(); }
    catch (error) { tell(error.message, true); }
  });
  const controls = item('div', null, 'routing-row');
  controls.append(restore, save, button('Cancel', () => routingEditor.close()));
  routingEditor.replaceChildren(item('h2', 'Saved task routing'), entries, controls);
  routingEditor.showModal();
});
routingForm.append(showRoutes);

const restoreBackupsBtn = button('Restore previous', async () => {
  try {
    const res = await post('allocation.backups', {});
    const backups = Array.isArray(res?.backups) ? res.backups : [];
    const listBox = item('div', null, 'routing-entries');
    if (!backups.length) {
      listBox.append(item('p', 'No previous routing backups found yet.', 'empty'));
    } else {
      for (const b of backups) {
        const row = item('div', null, 'routing-row');
        row.append(item('span', b.label || b.name));
        const pickBtn = button('Restore', async () => {
          const ok = await askRouting(`Restore routing from backup ${b.label || b.name}? Your current allocation.toml will be backed up first.`, null, 'Restore', 'Cancel');
          if (!ok) return;
          try {
            await post('allocation.restore', { name: b.name });
            routingEditor.close();
            await refresh();
            tell(`Restored routing from ${b.label || b.name}.`);
          } catch (err) {
            tell(err instanceof Error ? err.message : String(err), true);
          }
        });
        pickBtn.className = 'btn btn-compact';
        row.append(pickBtn);
        listBox.append(row);
      }
    }
    const footer = item('div', null, 'routing-row');
    const closeBtn = button('Close', () => routingEditor.close());
    closeBtn.className = 'btn btn-compact';
    footer.append(closeBtn);
    routingEditor.replaceChildren(item('h2', 'Restore previous routing'), listBox, footer);
    routingEditor.showModal();
  } catch (err) {
    tell(err instanceof Error ? err.message : String(err), true);
  }
});
restoreBackupsBtn.className = 'btn btn-compact';
restoreBackupsBtn.id = 'routing-restore-previous';
routingForm.append(restoreBackupsBtn);

const routingInfo = createInfoPopover({
  label: 'How Jackalope chooses a helper',
  id: 'routing-explain-popover',
  container: routingForm,
  paragraphs: ['Loading routing explanation…'],
});
routingInfo.button.addEventListener('click', () => {
  if (routingInfo.popover.hidden) return;
  post('routing.explain', {}).then((info) => {
    const paras = Array.isArray(info?.paragraphs) && info.paragraphs.length ? info.paragraphs : [];
    if (!paras.length) return;
    routingInfo.popover.replaceChildren(...paras.map((text) => item('p', text)));
  }).catch(() => {});
});
routingForm.append(routingInfo.button, routingInfo.popover);

function renderRoutingChips() {
  const { routes = {} } = state.preferences;
  askToggle.checked = Boolean(state.preferences.askBeforeSwitching);
  modeSelect.value = state.preferences.routingMode || 'balanced';
  orchestratorSelect.value = state.preferences.orchestratorModel || '';
  const advice = state.modelAdvice;
  const tierName = { fast: 'a lighter model (Haiku)', balanced: 'a balanced model (Sonnet)', deep: 'a deeper model (Opus)' };
  adviceChip.hidden = !advice?.switch;
  adviceChip.textContent = advice?.switch ? `Switch recommended: ${tierName[advice.recommended]}. ${advice.reasons[0]}.` : '';
  adviceChip.title = advice ? [...advice.reasons, advice.note].filter(Boolean).join('\n') : '';
  const paused = Boolean(state.preferences.guard?.paused);
  stopRuns.textContent = paused ? 'Resume runs' : 'Stop all runs';
  stopRuns.classList.toggle('danger', !paused);
  runsState.textContent = paused ? 'Paused: nothing new will start' : '';
  runsState.hidden = !paused;
  const names = new Map(getProviders().map(({ id, label }) => [id, label]));
  const label = (id) => names.get(id) ?? id;
  const chip = (text, title) => {
    const node = item('span', text, 'usage-chip');
    node.title = title;
    return node;
  };
  const task = routingTask.value;
  const order = task ? routes[task] : null;
  const taskLabel = task ? state.tasks[task] ?? task : '';
  routeChips.replaceChildren(...(order?.length ? [chip(`${taskLabel} · ${order.map(label).join(' → ')}`, `${taskLabel} · ${order.map(label).join(' → ')}`)] : []));
}

routingTask.addEventListener('change', () => {
  const route = state.preferences.routes?.[routingTask.value] ?? [];
  routeFirst.value = route[0] ?? '';
  routeFallback.value = route[1] ?? '';
  renderRoutingChips();
});
routeFirst.addEventListener('change', renderRoutingChips);
routingForm.addEventListener('submit', (event) => {
  event.preventDefault();
  const form = event.currentTarget;
  const { task, first, fallback } = Object.fromEntries(new FormData(form));
  perform('preference.save', { preferences: { routes: { [task]: [first, fallback].filter(Boolean) } } }, { form, success: 'Routing preference saved.' });
});
skillList.addEventListener('pointerover', (event) => updateSkillHover(event.target));
skillList.addEventListener('pointerout', (event) => updateSkillHover(event.relatedTarget));
skillTooltip.addEventListener('pointerenter', () => setSkillHover(skillTipKey));
skillTooltip.addEventListener('pointerleave', (event) => updateSkillHover(event.relatedTarget));
addEventListener('resize', positionSkillTip);
$('skill-search').addEventListener('input', renderSkills);
$('skill-filter').addEventListener('change', renderSkills);
$('skill-source').addEventListener('change', () => { renderSkills(); loadSkillCatalogs(); });
$('skill-agent-filter').addEventListener('change', () => { renderSkills(); loadSkillCatalogs(); });
$('skill-sort').addEventListener('click', () => { skillAscending = !skillAscending; $('skill-sort').dataset.tip = skillAscending ? 'Sort Z-A' : 'Sort A-Z'; $('skill-sort').setAttribute('aria-label', $('skill-sort').dataset.tip); renderSkills(); });
$('skill-new').addEventListener('click', () => editSkill());

function validateCreate(form) {
  const filled = [...form.querySelectorAll('[required]')].every((field) => field.value.trim());
  const steps = form.id !== 'workflow-create' || $('workflow-steps').children.length > 0;
  form.querySelector('[type="submit"]').disabled = !filled || !steps || !form.checkValidity();
}

let workflowTaskOptions = {};
function addWorkflowStep() {
  const steps = $('workflow-steps');
  const row = item('li');
  const fields = item('div', '', 'workflow-step');
  for (const [name, max] of [['Task name', 80], ['Task description', 240]]) {
    const label = item('label', name);
    const input = item('input');
    input.required = true;
    input.maxLength = max;
    label.append(input);
    fields.append(label);
  }
  const addField = (name, element) => {
    const label = item('label', name);
    label.append(element); fields.append(label);
    return element;
  };
  const id = addField('Step ID', item('input'));
  id.dataset.field = 'id'; id.required = true; id.maxLength = 32;
  id.pattern = '[a-z0-9-]{1,32}'; id.value = `step-${crypto.randomUUID().slice(0, 8)}`;
  const task = addField('Task', item('select')); task.dataset.field = 'task';
  for (const [key, info] of Object.entries(workflowTaskOptions)) {
    const option = item('option', info.label); option.value = key; task.append(option);
  }
  const access = addField('Access', item('select')); access.dataset.field = 'access';
  const readOnly = item('option', 'Read only'); readOnly.value = 'read-only'; access.append(readOnly);
  const updateAccess = () => {
    access.querySelector('[value="workspace"]')?.remove();
    if (workflowTaskOptions[task.value]?.writes) {
      const option = item('option', 'Workspace'); option.value = 'workspace'; access.append(option);
    } else access.value = 'read-only';
  };
  task.addEventListener('change', updateAccess); updateAccess();
  const requires = addField('Requires (earlier step IDs, comma separated)', item('input')); requires.dataset.field = 'requires';
  const agent = addField('Agent (optional provider ID)', item('input')); agent.dataset.field = 'agent';
  const error = item('div'); error.dataset.stepError = ''; error.setAttribute('role', 'alert'); fields.append(error);
  const controls = item('div', '', 'row');
  const move = (direction) => {
    const sibling = direction < 0 ? row.previousElementSibling : row.nextElementSibling;
    if (!sibling) return;
    if (direction < 0) sibling.before(row);
    else sibling.after(row);
  };
  controls.append(button('Move up', () => move(-1)), button('Move down', () => move(1)), button('Remove', () => {
    row.remove();
    $('workflow-add-step').disabled = false;
    validateCreate($('workflow-create'));
  }));
  fields.append(controls);
  row.append(fields);
  steps.append(row);
  $('workflow-add-step').disabled = steps.children.length >= 50;
  validateCreate($('workflow-create'));
}

for (const type of ['role', 'workflow']) {
  const form = $(`${type}-create`);
  $(`${type}-new`).addEventListener('click', async () => {
    if (type === 'workflow') {
      try { workflowTaskOptions = await post('workflow.save', { metadata: true }); }
      catch (error) { tell(error.message, true); return; }
    }
    if (type === 'workflow' && !$('workflow-steps').children.length) addWorkflowStep();
    form.hidden = false;
    form.elements.namedItem('name').focus();
  });
  function close() {
    form.reset();
    if (type === 'workflow') { $('workflow-steps').replaceChildren(); $('workflow-add-step').disabled = false; }
    form.hidden = true;
    validateCreate(form);
  }
  form.querySelector('[data-cancel-create]').addEventListener('click', close);
  form.addEventListener('input', () => validateCreate(form));
  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    validateCreate(form);
    if (form.querySelector('[type="submit"]').disabled) return;
    const fields = Object.fromEntries(new FormData(form));
    if (type === 'workflow') fields.steps = [...$('workflow-steps').children].map((row) => {
      const [name, description] = [...row.querySelectorAll('input')].map(({ value }) => value);
      const value = (key) => row.querySelector(`[data-field="${key}"]`).value;
      return { name, description, id: value('id'), task: value('task'), access: value('access'),
        requires: value('requires').split(',').map((id) => id.trim()).filter(Boolean), agent: value('agent') || undefined };
    });
    let saved;
    if (type === 'workflow') {
      for (const row of $('workflow-steps').children) row.querySelector('[data-step-error]').textContent = '';
      try { saved = await post('workflow.save', fields); await refresh(); }
      catch (error) {
        const named = /^Step ([^:]+):/.exec(error.message)?.[1];
        const rows = [...$('workflow-steps').children];
        const row = rows.find((item) => item.querySelector('[data-field="id"]').value === named) ?? rows[Number(named) - 1];
        if (row) row.querySelector('[data-step-error]').textContent = error.message;
        else tell(error.message, true);
      }
    } else saved = await perform('roles.save', fields, { form });
    if (saved) {
      close();
      if (type === 'role') await refreshRoles();
    } else validateCreate(form);
  });
}

$('workflow-add-step').addEventListener('click', addWorkflowStep);
$('role-upload').addEventListener('click', () => $('role-file').click());
$('role-file').addEventListener('change', async (event) => {
  const input = event.currentTarget;
  const file = input.files[0];
  input.value = '';
  if (!file) return;
  try {
    if (!/\.(md|txt)$/i.test(file.name) || file.size > 48000) throw new Error('Choose a Markdown or text file up to 12,000 characters.');
    const contents = await file.text();
    if (contents.length > 12000) throw new Error('Instructions must contain at most 12,000 characters.');
    const form = $('role-create');
    if (form.hidden) return;
    form.elements.namedItem('instructions').value = contents;
    validateCreate(form);
  } catch (error) { tell(error.message, true); }
});
$('skill-form').addEventListener('input', () => validateCreate($('skill-form')));
$('skill-import').addEventListener('click', async () => {
  const paths = await pick('pickFiles');
  if (!paths?.length) { tell('Import cancelled.'); return; }
  const result = await perform('skills.libraryImport', { rangeId: skillRange, running: skillLibrary.detected, paths }, { success: 'Skills imported.' });
  if (!result) return;
  await refreshSkillLibrary();
  function showImported() {
    const detail = $('skill-actions');
    detail.replaceChildren(item('h3', 'Install imported skills'));
    for (const name of result.names) {
      const skill = skillLibrary.skills.find((entry) => entry.name === name);
      if (!skill) continue;
      const eligible = skillLibrary.detected.filter((id) => !skill.installed.includes(id));
      if (eligible.length) detail.append(button('Install ' + name, () => showSkillInstall(skill, eligible, showImported)));
      else detail.append(item('p', name + ': no eligible agents detected.'));
    }
  }
  showImported();
});
$('skill-export').disabled = true;
$('skill-export').addEventListener('click', async () => {
  const skill = skillRows.get(selectedSkillKey)?.skill;
  if (!skill?.installed.length || exportingSkill) return;
  const rangeId = skillRange;
  const running = skillLibrary.detected;
  const name = skillLibrary.skills.find((entry) => entry.name.toLowerCase() === skill.name.toLowerCase())?.name;
  if (!name) return;
  exportingSkill = true;
  renderSelectedSkill();
  try {
    const paths = await pick('pickFolder', { description: 'Please select a location to save your exported skills' });
    if (!paths?.length) { tell('Export cancelled.'); return; }
    await perform('skills.libraryExport', { rangeId, running, names: [name], destination: paths[0] }, { success: 'Skill exported.' });
  } finally {
    exportingSkill = false;
    renderSelectedSkill();
  }
});
$('skill-cancel').addEventListener('click', () => {
  $('skill-form').reset();
  $('skill-form').hidden = $('skill-create-location').hidden = true;
});

$('skill-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  const form = event.currentTarget;
  const fields = Object.fromEntries(new FormData(form));
  fields.agents = [...$('skill-agents').selectedOptions].map((option) => option.value);
  if (!fields.id) { delete fields.id; fields.local = true; }
  const saved = await perform('skills.save', fields, { form, success: 'Draft skill saved.' });
  if (saved && saved.id) {
    form.hidden = $('skill-create-location').hidden = true;
    form.reset();
    await refreshSkillLibrary();
  } else validateCreate(form);
});

const preferencesForm = $('preferences-form');
for (const [heading, names] of [
  ['Display Settings', ['splash', 'terminalPredictions', 'warnSecretPaste', 'warnRiskyPaste', 'showPermissionBypassBadge', 'showDogieRunTime', 'showAgentHoursCounter', 'riskyPasteLineThreshold']],
  ['Notification Settings', ['audible', 'desktopNotifications', 'autoSwitch', 'showAwayDigest']],
  ['Chat Settings', ['chatBrowser']],
]) {
  const section = item('section', null, heading === 'Chat Settings' ? 'preferences-section chat-settings' : 'preferences-section');
  section.append(item('h3', heading));
  for (const name of names) section.append(preferencesForm.elements.namedItem(name).closest('label'));
  preferencesForm.append(section);
}
let appearanceLoaded = false;
startMuseThemeSync(post);
const themeEditor = createThemeEditor({ item, button, pick, post, tell, defaultLogoChroma, setLogoChroma, syncTerminalTheme });
let earlySplashSkip = false;
const onEarlySplashInput = () => { earlySplashSkip = true; };
for (const ev of ['pointerdown', 'mousedown', 'touchstart', 'click', 'keydown']) {
  document.addEventListener(ev, onEarlySplashInput, true);
}

function loadAppearance(prefs) {
  for (const ev of ['pointerdown', 'mousedown', 'touchstart', 'click', 'keydown']) {
    document.removeEventListener(ev, onEarlySplashInput, true);
  }
  appearanceLoaded = true;
  localStorage.setItem('jackalope-terminal-predictions', String(prefs.terminalPredictions ?? (localStorage.getItem('jackalope-terminal-predictions') === 'true')));
  localStorage.setItem('jackalope-warn-secret-paste', String(prefs.warnSecretPaste ?? (localStorage.getItem('jackalope-warn-secret-paste') !== 'false')));
  localStorage.setItem('jackalope-warn-risky-paste', String(prefs.warnRiskyPaste ?? (localStorage.getItem('jackalope-warn-risky-paste') !== 'false')));
  localStorage.setItem('jackalope-risky-paste-lines', String(prefs.riskyPasteLineThreshold ?? (Number(localStorage.getItem('jackalope-risky-paste-lines')) || 6)));
  localStorage.setItem('jackalope-show-permission-bypass-badge', String(prefs.showPermissionBypassBadge ?? (localStorage.getItem('jackalope-show-permission-bypass-badge') !== 'false')));
  localStorage.setItem('jackalope-away-digest', String(prefs.showAwayDigest ?? (localStorage.getItem('jackalope-away-digest') !== 'false')));
  localStorage.setItem('jackalope-show-dogie-runtime', String(prefs.showDogieRunTime ?? (localStorage.getItem('jackalope-show-dogie-runtime') === 'true')));
  localStorage.setItem('jackalope-show-agent-hours', String(prefs.showAgentHoursCounter ?? (localStorage.getItem('jackalope-show-agent-hours') === 'true')));
  workbenchPanes.refreshTimers();
  workbenchPanes.loadAgentHours(prefs.agentHours);
  localStorage.setItem('jackalope-desktop-notifications', String(prefs.desktopNotifications ?? (localStorage.getItem('jackalope-desktop-notifications') !== 'false')));
  const splash = prefs.splash ?? (localStorage.getItem('jackalope-splash') === 'true');
  localStorage.setItem('jackalope-splash', String(splash));
  keybindingsController.load(prefs.keybindings);
  const logoReady = themeEditor.load(prefs.themeSettings);
  const splashState = setupLaunchSplash({
    overlay: $('splash'),
    enabled: Boolean(splash),
    reducedMotion: Boolean(matchMedia('(prefers-reduced-motion: reduce)').matches),
    seenFromPrefs: Boolean(prefs.splashSeen || prefs.welcomeSeenVersion),
    earlySkipped: earlySplashSkip,
    onSeen: () => {
      if (!prefs.splashSeen) {
        void post('preference.save', { preferences: { splashSeen: true } }).catch(() => {});
      }
    },
  });
  if (splashState.playing) {
    const overlay = $('splash');
    const wordmark = overlay.querySelector('.splash-wordmark');
    const typing = item('div', null, 'splash-typing');
    const cursor = item('span', null, 'splash-cursor'); cursor.setAttribute('aria-hidden', 'true');
    const typedWordmark = wordmark.cloneNode(true);
    const typedPath = typedWordmark.querySelector('path');
    typedPath.removeAttribute('id');
    typedPath.setAttribute('d', typedPath.getAttribute('d').replace(/M(\d+)(?=\s)/g, (_, value) => {
      const x = Number(value), cell = Math.floor(x / 8) * 2 + (x % 8 >= 6 ? 1 : 0);
      return `M${cell * 6 + (cell % 2 ? 2 : x % 8)}`;
    }));
    typedWordmark.setAttribute('viewBox', '0 0 120 7');
    wordmark.classList.add('splash-wordmark-source');
    wordmark.after(typing); typing.append(typedWordmark, cursor);
    const cursorFrames = Array.from({ length: 19 }, (_, index) => ({ left: `${(index === 18 ? 19 : index) * 5}%`, offset: index / 18, easing: 'steps(1, end)' }));
    logoReady.catch(() => {}).then(() => overlay.querySelector('.splash-art')?.decode?.().catch(() => {})).finally(() => {
      if (overlay.hidden) return;
      cursor.animate(cursorFrames, { duration: 1500, delay: 1100, fill: 'forwards' });
      overlay.classList.add('playing');
    });
  }
  if (state.showcase) {
    document.title = 'J.A.C.K.A.L.O.P.E. (showcase)';
    return;
  }
  checkFirstRunWelcome(prefs);
}
$('preferences-form').append(alertController.createSettingsSection());
$('preferences-form').append(themeEditor.element);

const testToolsToggle = item('input'); testToolsToggle.type = 'checkbox'; testToolsToggle.checked = testToolsEnabled;
const testToolsLabel = item('label', null, 'check'); testToolsLabel.append(testToolsToggle, ' Enable test tools');
const testToolsSection = item('section', null, 'test-tools-section');
const testToolsProviders = item('div', null, 'test-tools-providers');
testToolsSection.append(item('h3', 'Developer/testing'), item('p', 'Simulate a provider usage threshold crossing and view the alert in Accounts.'), testToolsLabel, testToolsProviders);
testToolsProviders.hidden = !testToolsEnabled;
testToolsToggle.addEventListener('change', () => {
  testToolsEnabled = testToolsToggle.checked;
  localStorage.setItem('jackalope-test-tools', String(testToolsEnabled));
  testToolsProviders.hidden = !testToolsEnabled;
});
$('preferences-form').append(testToolsSection);
$('preferences-form').addEventListener('input', (event) => {
  if (['audible', 'desktopNotifications', 'autoSwitch', 'splash', 'terminalPredictions', 'warnSecretPaste', 'warnRiskyPaste', 'riskyPasteLineThreshold', 'showPermissionBypassBadge', 'showAwayDigest', 'showDogieRunTime', 'showAgentHoursCounter', 'chatBrowser'].includes(event.target.name)) preferencesDirty = true;
  if (event.target.name === 'showDogieRunTime') {
    localStorage.setItem('jackalope-show-dogie-runtime', String(event.target.checked));
    workbenchPanes.refreshTimers();
    post('preference.save', { preferences: { showDogieRunTime: event.target.checked } }).catch((error) => tell(error.message, true));
  } else if (event.target.name === 'showAgentHoursCounter') {
    localStorage.setItem('jackalope-show-agent-hours', String(event.target.checked));
    workbenchPanes.refreshTimers();
    post('preference.save', { preferences: { showAgentHoursCounter: event.target.checked } }).catch((error) => tell(error.message, true));
  }
});
$('preferences-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  const form = event.currentTarget;
  const checked = (name) => form.elements.namedItem(name).checked;
  if (checked('audible')) armAudio();
  if (checked('desktopNotifications') && !window.chrome?.webview && typeof Notification !== 'undefined' && Notification.permission === 'default') {
    Notification.requestPermission().catch(() => {});
  }
  const rawLineThreshold = Number(form.elements.namedItem('riskyPasteLineThreshold').value);
  const riskyPasteLineThreshold = Number.isInteger(rawLineThreshold) && rawLineThreshold >= 2 && rawLineThreshold <= 100 ? rawLineThreshold : 6;
  const preferences = {
    audible: checked('audible'), desktopNotifications: checked('desktopNotifications'), autoSwitch: checked('autoSwitch'), splash: checked('splash'), terminalPredictions: checked('terminalPredictions'),
    warnSecretPaste: checked('warnSecretPaste'), warnRiskyPaste: checked('warnRiskyPaste'), riskyPasteLineThreshold, showPermissionBypassBadge: checked('showPermissionBypassBadge'), showAwayDigest: checked('showAwayDigest'), showDogieRunTime: checked('showDogieRunTime'), showAgentHoursCounter: checked('showAgentHoursCounter'),
    chatBrowser: form.elements.namedItem('chatBrowser').value,
  };
  const changedBrowser = preferences.chatBrowser !== (state.preferences.chatBrowser ?? 'default');
  const saved = await perform('preference.save', { preferences }, { form, success: 'Preferences saved.' });
  if (saved) {
    preferencesDirty = false;
    localStorage.setItem('jackalope-splash', String(preferences.splash));
    localStorage.setItem('jackalope-terminal-predictions', String(preferences.terminalPredictions));
    localStorage.setItem('jackalope-warn-secret-paste', String(preferences.warnSecretPaste));
    localStorage.setItem('jackalope-warn-risky-paste', String(preferences.warnRiskyPaste));
    localStorage.setItem('jackalope-risky-paste-lines', String(preferences.riskyPasteLineThreshold));
    localStorage.setItem('jackalope-show-permission-bypass-badge', String(preferences.showPermissionBypassBadge));
    localStorage.setItem('jackalope-away-digest', String(preferences.showAwayDigest));
    localStorage.setItem('jackalope-show-dogie-runtime', String(preferences.showDogieRunTime));
    localStorage.setItem('jackalope-show-agent-hours', String(preferences.showAgentHoursCounter));
    workbenchPanes.refreshTimers();
    localStorage.setItem('jackalope-desktop-notifications', String(preferences.desktopNotifications));
    if (changedBrowser) workbenchPanes.changeChatBrowser();
  }
});

const keybindingsController = createKeybindingsController({
  $, item, button, post, tell,
  onAction(id, target) {
    if (id === 'newTerminal') { showView('workbench'); workbenchPanes.newTerminal(); }
    else if (id === 'newPane') { showView('workbench'); workbenchPanes.newPane(); }
    else if (id === 'undo') { showView('workbench'); workbenchPanes.undo(); }
    else if (id === 'redo') { showView('workbench'); workbenchPanes.redo(); }
    else if (id === 'openSettings') { showView('activity'); }
    else if (id === 'openProject') { showView('workbench'); }
    else if (id === 'cycleProject') { showView('workbench'); workbenchPanes.cycleProject(); }
    else if (id === 'cycleTerminal') { showView('workbench'); workbenchPanes.cycleTerminal(); }
    else if (id === 'cycleAgent') { showView('workbench'); workbenchPanes.cycleActiveAgent(); }
    else if (id === 'focusChat') { showView('workbench'); workbenchPanes.focusChat(); }
    else if (id === 'findInPane') { workbenchPanes.openFinder(target); }
    else if (id === 'zoomPane') { showView('workbench'); workbenchPanes.toggleZoom(); }
  },
});

const chatAccounts = $('view-mux-chat').firstElementChild;
const accountsView = $('view-providers');
const alertBanner = $('usage-alert');
const providerSections = [...accountsView.children].filter((node) => node !== alertBanner);
const providersGroup = item('div', null, 'accounts-provider-group');
providersGroup.append(...providerSections);
const agentOnboarding = createAgentOnboardingUi({
  post,
  tell,
  showView,
  onAgentsChanged: () => {
    refresh();
    post('provider.refresh').then(() => refresh()).catch(() => {});
  },
  onOpenAgent: (agent) => workbenchPanes.openAgentTabs([agent], { waitReady: false }),
});
accountsView.append(agentOnboarding.agentsSection, chatAccounts, providersGroup);
document.body.append(agentOnboarding.consentDialog);
$('view-library')?.prepend(agentOnboarding.firstRunBanner);
document.body.append(alertBanner);
showView('workbench');
refresh();
agentOnboarding.refresh();
post('provider.refresh').then(() => refresh()).catch((error) => tell(error.message, true));
setInterval(() => {
  if (requestCount > 0 || document.hidden) return;
  refresh();
  if (selectedView === 'library') refreshSkillLibrary();
}, 1600);

$('mux-add').addEventListener('click', (event) => workbenchPanes.addChatAccount(event));
const refreshChatAccounts = () => refreshMuxChat().catch((error) => tell(error.message, true));
refreshChatAccounts();
refreshRoles();
setInterval(refreshChatAccounts, 30_000);

if (window.chrome?.webview) {
  document.body.dataset.desktopHost = 'true';
  const winControls = $('window-controls');
  const winMin = $('win-minimize');
  const winMax = $('win-maximize');
  const winClose = $('win-close');
  const masthead = document.querySelector('.masthead');
  let usingNativeFrame = false;
  let chromeSyncFrame = 0;
  const syncChromeRects = () => {
    chromeSyncFrame = 0;
    if (usingNativeFrame || !masthead) return;
    const rects = measureChromeRects({
      masthead,
      maxButton: winMax,
      dpr: window.devicePixelRatio || 1,
    });
    window.chrome.webview.postMessage({ action: 'window.chromeRects', ...rects });
  };
  const scheduleChromeSync = () => {
    if (chromeSyncFrame || usingNativeFrame) return;
    chromeSyncFrame = requestAnimationFrame(syncChromeRects);
  };
  if (winControls) winControls.hidden = false;
  winMin?.addEventListener('click', () => window.chrome.webview.postMessage({ action: 'window.minimize' }));
  winMax?.addEventListener('click', () => window.chrome.webview.postMessage({ action: 'window.maximize' }));
  winClose?.addEventListener('click', () => window.chrome.webview.postMessage({ action: 'window.close' }));
  if (masthead && typeof ResizeObserver !== 'undefined') {
    new ResizeObserver(scheduleChromeSync).observe(masthead);
  }
  window.addEventListener('resize', scheduleChromeSync);
  window.visualViewport?.addEventListener('resize', scheduleChromeSync);
  const watchDpi = () => {
    const mq = window.matchMedia?.(`(resolution: ${window.devicePixelRatio || 1}dppx)`);
    mq?.addEventListener?.('change', () => {
      scheduleChromeSync();
      watchDpi();
    }, { once: true });
  };
  watchDpi();
  scheduleChromeSync();
  window.chrome.webview.addEventListener('message', ({ data }) => {
    if (data?.type === 'window.accelerator') {
      keybindingsController.triggerKey(data);
      return;
    }
    if (data?.type === 'window.maxHover' && winMax) {
      winMax.classList.toggle('is-hovered', Boolean(data.hovered));
      return;
    }
    if (data?.type !== 'window.state') return;
    usingNativeFrame = Boolean(data.nativeFrame);
    document.body.dataset.nativeFrame = usingNativeFrame ? 'true' : 'false';
    if (winControls) winControls.hidden = usingNativeFrame;
    if (winMax) {
      const isMax = Boolean(data.maximized);
      const maxIcon = winMax.querySelector('.icon-maximize');
      const restoreIcon = winMax.querySelector('.icon-restore');
      if (maxIcon) maxIcon.hidden = isMax;
      if (restoreIcon) restoreIcon.hidden = !isMax;
      const label = isMax ? 'Restore' : 'Maximize';
      winMax.setAttribute('aria-label', label);
      winMax.title = label;
    }
    scheduleChromeSync();
  });
}

const { rememberWelcomeChoice, dismissWelcome, setupActions } = createAppSetup({
  post,
  tell,
  $,
  workbenchPanes,
  getSkillLibrary: () => skillLibrary,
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
});
const guidedSetup = createGuidedSetup(setupActions);
async function agentChoices() {
  const [listRes, catalogRes] = await Promise.all([
    post('agents.list').catch(() => ({ agents: [] })),
    post('agents.catalog').catch(() => ({ entries: [] })),
  ]);
  return [...(listRes?.agents ?? []), ...(catalogRes?.entries ?? [])];
}
const offerNextStep = () => showSkippedNextStep({
  loadHelpers: agentChoices,
  hasAgent: () => workbenchPanes.getOpenAgentTerminals().length > 0,
  openAgents: (agents) => workbenchPanes.openAgentTabs(agents, { waitReady: false }),
  reopen: () => firstRun.open(),
});
const firstRun = createFirstRun({
  ...setupActions,
  loadHelpers: agentChoices,
  onComplete: (status) => {
    setupActions.onComplete(status);
    if (status === 'skipped') void offerNextStep();
  },
  canPickFolder: Boolean(native),
  openFolder: () => workbenchPanes.openFolder(),
  newProject: () => workbenchPanes.newProject(),
  startHistory: () => post('tool.initVersionHistory', { rangeId: workbenchPanes.activeRangeId() }),
  useLayout: (name) => { showView('workbench'); return workbenchPanes.useStarterLayout(name); },
  addWorkflow: (readyAgents) => post('tool.projectSetupRun', {
    rangeId: workbenchPanes.activeRangeId(), consent: true, createStarterProfile: true, readyAgents,
  }),
  openAgents: (agents) => workbenchPanes.openAgentTabs(agents, { waitReady: false }),
});

$('welcome-start')?.addEventListener('click', () => dismissWelcome('skipped'));
$('welcome-guided-setup')?.addEventListener('click', () => {
  dismissWelcome('started');
  void guidedSetup.open();
});
$('welcome-dialog')?.addEventListener('cancel', () => {
  rememberWelcomeChoice('skipped');
});
$('welcome-open-guide')?.addEventListener('click', () => {
  dismissWelcome('skipped');
  openDocDialog('guide');
});
$('guide-close')?.addEventListener('click', () => $('guide-dialog')?.close());
$('open-welcome-btn')?.addEventListener('click', () => openDocDialog('welcome'));
$('run-setup-again-btn')?.addEventListener('click', () => { void guidedSetup.open(); });
$('open-guide-btn')?.addEventListener('click', () => openDocDialog('guide'));
$('handbook-copy-path-btn')?.addEventListener('click', async () => {
  const btn = $('handbook-copy-path-btn');
  const info = getAboutInfo() || await loadAboutInfo();
  const filePath = info?.agentHandbookPath || '';
  if (!filePath) return;
  const ok = await copyPlainText(filePath);
  if (btn) {
    btn.textContent = ok ? 'Copied' : 'Copy failed';
    setTimeout(() => { if (btn.isConnected) btn.textContent = 'Copy path'; }, 2000);
  }
});
$('handbook-open-folder-btn')?.addEventListener('click', () => {
  void post('tool.openHandbookFolder', {}).catch((error) => tell(error instanceof Error ? error.message : String(error), true));
});
const handbookInfoSlot = $('handbook-info-slot');
if (handbookInfoSlot && !handbookInfoSlot.childElementCount) {
  const handbookPopover = createInfoPopover({
    title: 'Agent handbook',
    ariaLabel: 'About the Agent handbook',
    paragraphs: [
      'Hand JACKALOPE-AGENT-HANDBOOK.md to any coding agent (Claude Code, Codex, Antigravity, or a file-capable chat) to ask questions or configure Jackalope safely.',
    ],
  });
  handbookInfoSlot.append(handbookPopover.button);
}
document.addEventListener('keydown', (event) => {
  if (event.key === 'F1') {
    event.preventDefault();
    openDocDialog('guide');
  }
});
