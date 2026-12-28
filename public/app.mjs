import { createWorkbenchPanes, createWorkbenchUi, defaultLogoChroma, logoChromaValue, noticeLifetime, setLogoChroma, startVersionHistory, syncTerminalTheme, versionHistoryMessage } from './ui-tools.mjs';
import { createKeybindingsController } from './keybindings.mjs';
import { createThemeEditor } from './theme-editor.mjs';
import { createAlertController, providerAlertAgentId } from './alerts.mjs';
import { createInfoPopover, showInstallGitDialog, workflowRequirementsDialog } from './agent-dialogs.mjs';
import { createGuidedSetup } from './guided-setup.mjs';
import { NO_AGENT_DETECTED_NOTE, hasDetectedAgent } from './guided-setup-logic.mjs';
import { measureChromeRects } from './window-chrome.mjs';

const $ = (id) => document.getElementById(id);
const list = (value) => Array.isArray(value) ? value : [];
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

function item(tag, value, className) {
  const result = document.createElement(tag);
  if (value !== undefined && value !== null) result.textContent = value;
  if (className) result.className = className;
  return result;
}

function button(label, handle, { variant, key, disabled = false } = {}) {
  const result = item('button', label, variant);
  result.type = 'button';
  result.disabled = disabled;
  if (key) result.dataset.focusKey = key;
  result.addEventListener('click', handle);
  return result;
}

function setContent(element, nodes, emptyMessage) {
  const focusKey = document.activeElement?.dataset.focusKey;
  const fallback = emptyMessage instanceof Node ? emptyMessage : item('p', emptyMessage, 'empty');
  element.replaceChildren(...(nodes.length ? nodes : [fallback]));
  if (focusKey) {
    element.querySelector(`[data-focus-key="${CSS.escape(focusKey)}"]`)?.focus({ preventScroll: true });
  }
}

const feedbackLifetime = noticeLifetime($('feedback'));

function alertAttention(element) {
  element.classList.remove('alert-pulse');
  void element.offsetWidth;
  element.classList.add('alert-pulse');
  try {
    const audio = new AudioContext();
    const tone = audio.createOscillator(), gain = audio.createGain();
    tone.frequency.value = 660;
    gain.gain.setValueAtTime(0.06, audio.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.001, audio.currentTime + 0.2);
    tone.connect(gain).connect(audio.destination);
    tone.start(); tone.stop(audio.currentTime + 0.2);
    tone.onended = () => audio.close();
  } catch {}
}

const silencedNotices = new Set((() => {
  try { return JSON.parse(localStorage.getItem('jackalope-silenced-notices') || '[]'); } catch { return []; }
})());
let currentFeedbackMessage = '';

function tell(message, error = false) {
  if (message && silencedNotices.has(message)) return;
  currentFeedbackMessage = message || '';
  $('feedback-text').textContent = message;
  $('feedback').dataset.error = error;
  const check = $('feedback-dont-show');
  if (check) check.checked = false;
  $('feedback').hidden = !message;
  if (message) feedbackLifetime.start(() => tell(''));
  else feedbackLifetime.stop();
}

function when(value) {
  const date = new Date(value);
  return value && !Number.isNaN(date.getTime()) ? date.toLocaleString() : '';
}

function allowedUrl(value) {
  try {
    const parsed = new URL(value);
    return parsed.protocol === 'https:' && !parsed.username && !parsed.password ? parsed.href : null;
  } catch { return null; }
}

function externalLink(label, url) {
  const href = allowedUrl(url);
  if (!href) return null;
  const link = item('a', label);
  link.href = href;
  link.target = '_blank';
  link.rel = 'noopener noreferrer';
  return link;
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

let currentAlert = null, openProvider = null;
const pendingUsageAlerts = [];
let testToolsEnabled = localStorage.getItem('jackalope-test-tools') === 'true';
function usageSettings(id) { return state.preferences.usageSettings?.[id] ?? {}; }
function saveUsageSettings(id, settings) { return perform('preference.save', { preferences: { usageSettings: { [id]: settings } } }); }
function measurable(entry) { return Number.isFinite(entry?.remaining) || entry?.limited || list(entry?.windows).some((window) => Number.isFinite(window.remainingPercent)); }
function usageNotReported(entry) {
  const reason = entry?.usageError
    || (entry?.source === 'stale' ? 'The last usage reading expired and has not been refreshed yet.' : 'No usage has been reported for this agent yet.');
  const note = item('span', 'Usage not reported', 'claude-statusline-note is-warn provider-usage-unreported');
  note.title = reason;
  note.dataset.tip = reason;
  return note;
}
function hasLocalUsageData(entry) {
  return Boolean(entry?.localUsage?.enabled && Number.isFinite(entry.localUsage.todayTokens) && Number.isFinite(entry.localUsage.weekTokens));
}
function claudeStatusLineLabel(statusLine) {
  const st = statusLine?.state || 'off';
  if (st === 'live') return `Live (last seen ${statusLine.lastSeenMinutes ?? 0} min ago)`;
  if (st === 'waiting') return 'Waiting for first session';
  if (st === 'stale') return 'Stale';
  if (st === 'blocked') return 'Blocked';
  return 'Off';
}
function formatTokenCount(value) {
  if (!Number.isFinite(value) || value < 0) return '0';
  if (value >= 1_000_000) return `${(value / 1_000_000).toFixed(1)}M`;
  if (value >= 1_000) return `${(value / 1_000).toFixed(1)}k`;
  return String(Math.round(value));
}
function windowFor(entry, period) {
  const windows = list(entry?.windows).filter((w) => Number.isFinite(w.remainingPercent) && (period === 'day' ? w.durationMinutes <= 1440 : w.durationMinutes > 1440));
  if (windows.length) {
    const lowest = windows.reduce((best, w) => (w.remainingPercent < best.remainingPercent ? w : best), windows[0]);
    return { percent: lowest.remainingPercent, resetAt: lowest.resetAt ?? null };
  }
  // A provider that reports timed windows has no figure for a period it has none for.
  if (list(entry?.windows).some((w) => w.durationMinutes) && !entry?.limited) return { percent: null, resetAt: null, none: period === 'day' ? 'No daily limit' : 'No weekly limit' };
  const percent = Number.isFinite(entry?.remaining) ? entry.remaining : entry?.limited ? 0 : null;
  return { percent, resetAt: entry?.resetAt ?? null };
}
function percentFor(entry, period) {
  return windowFor(entry, period).percent;
}
function usageBar(percent, { resetAt = null, showPercent = false } = {}) {
  if (!Number.isFinite(percent)) return item('span', '—');
  const n = Math.max(0, Math.min(100, percent));
  const formattedPct = `${n.toFixed(1)}% left`;
  const resetText = resetAt ? when(resetAt) : '';
  const tip = resetText ? `${n.toFixed(1)}% remaining · Resets ${resetText}` : `${n.toFixed(1)}% remaining`;
  const bar = item('span', null, 'usage-bar');
  bar.style.setProperty('--usage-color', `hsl(${Math.round(n * 1.2)} 70% ${30 + n * .18}%)`);
  bar.style.setProperty('--usage-width', `${n}%`);
  bar.dataset.tip = tip;
  bar.title = tip;
  bar.setAttribute('aria-label', tip);
  if (!showPercent) return bar;
  const wrap = item('span', null, 'usage-bar-cell');
  wrap.dataset.tip = tip;
  wrap.title = tip;
  const pct = item('span', formattedPct, 'usage-pct');
  wrap.append(pct, bar);
  return wrap;
}
let pendingClaudeConsent = null;
const claudeUsageConsentDialog = /** @type {HTMLDialogElement} */ (item('dialog', undefined, 'doc-dialog claude-usage-consent-dialog'));
claudeUsageConsentDialog.id = 'claude-usage-consent-dialog';
claudeUsageConsentDialog.setAttribute('aria-labelledby', 'claude-usage-consent-title');
claudeUsageConsentDialog.hidden = true;
const claudeConsentShell = item('div', undefined, 'doc-dialog-shell');
const claudeConsentHead = item('header', undefined, 'doc-dialog-head');
const claudeConsentTitle = item('h2', 'Allow Claude Code plan usage?');
claudeConsentTitle.id = 'claude-usage-consent-title';
claudeConsentHead.append(claudeConsentTitle);
const claudeConsentBody = item('div', undefined, 'doc-dialog-body');
claudeConsentBody.append(item('p', 'Jackalope will add a status line to your Claude Code settings so it can read your plan usage. It reads only the usage numbers. You can turn this off any time.'));
const claudeConsentFoot = item('footer', undefined, 'doc-dialog-foot');
const claudeConsentButtons = item('div', undefined, 'row');
function closeClaudeUsageConsent() {
  const trigger = pendingClaudeConsent?.trigger;
  pendingClaudeConsent = null;
  if (typeof claudeUsageConsentDialog.close === 'function' && claudeUsageConsentDialog.open) {
    claudeUsageConsentDialog.close();
  } else {
    claudeUsageConsentDialog.open = false;
  }
  claudeUsageConsentDialog.hidden = true;
  trigger?.focus?.();
}
function openClaudeUsageConsent(providerId, trigger = null) {
  pendingClaudeConsent = { providerId, trigger };
  claudeUsageConsentDialog.hidden = false;
  if (typeof claudeUsageConsentDialog.showModal === 'function') {
    if (!claudeUsageConsentDialog.open) claudeUsageConsentDialog.showModal();
  } else {
    claudeUsageConsentDialog.open = true;
  }
  claudeConsentAllowBtn.focus?.();
}
const claudeConsentCancelBtn = button('Cancel', () => closeClaudeUsageConsent());
const claudeConsentAllowBtn = button('Allow', async () => {
  const target = pendingClaudeConsent;
  if (!target) return;
  closeClaudeUsageConsent();
  const res = await perform('claude.statusline.enable', { providerId: target.providerId, consent: true });
  if (res?.blocked && res.reason) tell(res.reason, true);
}, { variant: 'primary' });
claudeConsentButtons.append(claudeConsentCancelBtn, claudeConsentAllowBtn);
claudeConsentFoot.append(claudeConsentButtons);
claudeConsentShell.append(claudeConsentHead, claudeConsentBody, claudeConsentFoot);
claudeUsageConsentDialog.append(claudeConsentShell);
claudeUsageConsentDialog.addEventListener('cancel', (event) => { event.preventDefault?.(); closeClaudeUsageConsent(); });
claudeUsageConsentDialog.addEventListener('keydown', (event) => {
  if (event.key === 'Escape') { event.preventDefault?.(); closeClaudeUsageConsent(); }
});
document.body?.append?.(claudeUsageConsentDialog);

function renderProviders() {
  setContent($('providers'), getProviders().filter((p) => p.mode === 'cli' || p.usagePoll).map((provider) => {
    const wrap = item('div'), row = item('div', null, 'provider-row');
    const usage = state.usage.find((entry) => entry.providerId === provider.id);
    const isClaudeLocal = Boolean(usage?.localUsage?.supported);
    const status = provider.installed || provider.available ? `Installed${provider.version ? ' ' + provider.version : ''}` : 'Not installed';
    const bell = button('🔔', () => { openProvider = openProvider === provider.id ? null : provider.id; renderProviders(); }, { variant: 'icon-button' });
    bell.dataset.tip = 'Set usage alert'; bell.setAttribute('aria-label', bell.dataset.tip);
    const show = /** @type {HTMLInputElement} */ (item('input'));
    show.type = 'checkbox';
    show.checked = Boolean(usageSettings(provider.id).showUnderAgent);
    show.addEventListener('change', () => {
      if (isClaudeLocal) {
        const slState = usage?.localUsage?.statusLine?.state;
        if (show.checked) {
          if (slState === 'live' || slState === 'waiting') {
            void saveUsageSettings(provider.id, { showUnderAgent: true });
          } else {
            show.checked = false;
            openClaudeUsageConsent(provider.id, show);
          }
        } else {
          void perform('claude.statusline.disable', { providerId: provider.id });
        }
        return;
      }
      void saveUsageSettings(provider.id, { showUnderAgent: show.checked });
    });
    const showLabel = item('label', null, 'check provider-usage-toggle'); showLabel.append(show, ' Show usage under agent');
    const focus = /** @type {HTMLInputElement} */ (item('input')); focus.type = 'checkbox'; focus.checked = Boolean(usageSettings(provider.id).autoFocusFallback); focus.addEventListener('change', () => saveUsageSettings(provider.id, { autoFocusFallback: focus.checked })); const focusLabel = item('label', null, 'check provider-usage-toggle'); focusLabel.append(focus, ' Auto-focus fallback on handoff');
    const details = item('div', null, 'provider-details');
    const info = item('div', null, 'provider-info');
    // Grok reports its plan name with its usage, not with discovery.
    const grokPlan = provider.id === 'grok' && usage?.windows?.[0]?.label;
    info.append(item('span', status), item('span', grokPlan ? `${grokPlan} plan` : provider.auth || provider.signIn || provider.authMode || ''));
    details.append(workbenchPanes.paneMark(provider.id), item('span', provider.label, 'provider-name'), info);
    row.append(details);
    if (measurable(usage)) row.append(showLabel, bell);
    else if (isClaudeLocal) row.append(showLabel);
    else row.append(usageNotReported(usage));
    row.append(focusLabel); wrap.append(row);
    if (isClaudeLocal && usage.localUsage.statusLine) {
      const sl = usage.localUsage.statusLine;
      const meta = item('div', null, 'claude-statusline-row');
      meta.dataset.statuslineState = sl.state;
      meta.append(item('span', claudeStatusLineLabel(sl), `claude-statusline-badge is-${sl.state}`));
      if (sl.state === 'waiting') {
        meta.append(item('span', sl.waitingHint || 'Plan usage appears after your next Claude Code reply.', 'claude-statusline-note'));
      } else if (sl.state === 'stale') {
        const repairBtn = button('Repair', () => {
          void perform('claude.statusline.repair', { providerId: provider.id, consent: true });
        });
        repairBtn.className = 'claude-statusline-repair';
        meta.append(repairBtn);
      } else if (sl.state === 'blocked' && sl.reason) {
        meta.append(item('span', sl.reason, 'claude-statusline-note is-warn'));
      }
      wrap.append(meta);
    }
    if (measurable(usage) && openProvider === provider.id) {
      const form = item('form', null, 'usage-popover'), selected = new Set(usageSettings(provider.id).thresholds || []), chips = item('div', null, 'usage-chips');
      for (const value of [25, 10, 5]) { const label = item('label', null, 'usage-chip'), check = item('input'); check.type = 'checkbox'; check.checked = selected.has(value); check.addEventListener('change', () => { check.checked ? selected.add(value) : selected.delete(value); saveUsageSettings(provider.id, { thresholds: [...selected] }); }); label.append(check, document.createTextNode(`${value}%`)); chips.append(label); }
      const custom = item('input'); custom.type = 'number'; custom.min = '0'; custom.max = '100'; custom.step = 'any'; custom.placeholder = 'Custom %'; custom.setAttribute('aria-label', 'Custom threshold percent');
      const customAdd = button('Add', () => { if (custom.value !== '' && custom.checkValidity()) { selected.add(Number(custom.value)); saveUsageSettings(provider.id, { thresholds: [...selected] }); } });
      const customList = item('div', null, 'usage-chips'); for (const value of selected) if (![25,10,5].includes(value)) customList.append(button(`${value}% ×`, () => { selected.delete(value); saveUsageSettings(provider.id, { thresholds: [...selected] }); }));
      form.append(item('span', 'Alert thresholds'), chips, custom, customAdd, customList);
      if (usage?.source !== 'provider') { const manual = item('input'); manual.type = 'number'; manual.min = '0'; manual.max = '100'; manual.step = 'any'; manual.placeholder = 'Update remaining %'; manual.setAttribute('aria-label', 'Update remaining %'); const limit = item('input'); limit.type = 'checkbox'; const label = item('label', null, 'check'); label.append(limit, ' Limit reached'); const submit = item('button', 'Save observation'); submit.type = 'submit'; form.append(item('span', `Manual entry for ${provider.label}`), manual, label, submit); form.addEventListener('submit', (event) => { event.preventDefault(); perform('usage.record', { providerId: provider.id, remaining: manual.value === '' ? undefined : Number(manual.value), limited: limit.checked }, { form, success: 'Quota observation saved.' }); }); } else form.addEventListener('submit', (event) => event.preventDefault());
      wrap.append(form);
    } return wrap;
  }), 'No providers detected. Click Discover.');
}
function renderUsage() {
  const table = item('table', null, 'usage-table'), head = item('tr'); for (const label of ['Provider', 'Today', 'This week']) head.append(item('th', label)); table.append(head);
  const cliUsage = state.usage.filter((entry) => getProviders().some((p) => p.id === entry.providerId && (p.mode === 'cli' || p.usagePoll)));
  const hasClaudeCodeUsage = cliUsage.some((entry) => entry.providerId === 'claude-code');
  const dedupedUsage = cliUsage.filter((entry) => !(entry.providerId === 'claude' && hasClaudeCodeUsage));
  for (const entry of dedupedUsage) {
    const displayLabel = (entry.providerId === 'claude' || entry.providerId === 'claude-code') ? 'Claude Code' : (entry.label || getProviders().find((p) => p.id === entry.providerId)?.label || entry.providerId);
    const row = item('tr');
    if (measurable(entry)) {
      row.append(item('th', displayLabel));
      for (const period of ['day', 'week']) {
        const cell = item('td');
        const { percent, resetAt, none } = windowFor(entry, period);
        cell.append(none ? item('span', none, 'usage-local-note') : usageBar(percent, { resetAt, showPercent: true }));
        row.append(cell);
      }
    } else if (hasLocalUsageData(entry)) {
      const th = item('th');
      th.append(
        item('span', displayLabel),
        item('span', entry.localUsage.note || 'tokens used here (not your plan limit)', 'usage-local-note'),
      );
      row.append(th);
      for (const [tokens, periodLabel] of [[entry.localUsage.todayTokens, 'Today'], [entry.localUsage.weekTokens, 'This week']]) {
        const cell = item('td');
        const label = item('span', `${formatTokenCount(tokens)} tokens`, 'usage-token-count');
        const tip = `${periodLabel}: ${tokens.toLocaleString()} ${entry.localUsage.note || 'tokens used here (not your plan limit)'}`;
        label.dataset.tip = tip;
        label.title = tip;
        cell.append(label);
        row.append(cell);
      }
    } else if (entry.localUsage?.supported) {
      row.append(item('th', displayLabel));
      const cell = /** @type {HTMLTableCellElement} */ (item('td'));
      cell.colSpan = 2;
      const hint = entry.localUsage.statusLine?.state === 'waiting'
        ? (entry.localUsage.statusLine.waitingHint || 'Plan usage appears after your next Claude Code reply.')
        : (entry.localUsage.note || 'Plan usage: type /usage inside Claude Code');
      cell.append(item('span', hint, 'usage-local-hint'));
      row.append(cell);
    } else {
      row.append(item('th', displayLabel));
      const cell = /** @type {HTMLTableCellElement} */ (item('td'));
      cell.colSpan = 2;
      cell.append(usageNotReported(entry));
      row.append(cell);
    }
    table.append(row);
  }
  $('usage').replaceChildren(table);
  updateDogieUsage();
  checkUsageAlerts();
}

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
        if (currentAlert === alert) queueUsageAlerts([]);
      }
    }
  });
}

function queueUsageAlerts(alerts) {
  for (const alert of alerts) {
    createUsageHandoff(alert, true);
    pendingUsageAlerts.push(alert);
  }
  const previousAlert = currentAlert;
  currentAlert ??= pendingUsageAlerts.shift() ?? null;
  const banner = $('usage-alert');
  const alert = currentAlert;
  banner.hidden = !alert;
  if (!alert) return;
  if (alert !== previousAlert) {
    alertAttention(banner);
    alertController.fireAlert('quota', banner, providerAlertAgentId(alert.id));
  }
  const handoff = button('Create handoff', () => {
    createUsageHandoff(alert);
    queueUsageAlerts([]);
  });
  handoff.disabled = Boolean(alert.handoffStarted);
  banner.replaceChildren(item('span', `${alert.label} is at ${alert.percent}% remaining`), handoff,
    button('Dismiss', () => { currentAlert = null; queueUsageAlerts([]); }));
}
async function checkUsageAlerts() {
  if (checkingUsageAlerts || legacy) return;
  checkingUsageAlerts = true;
  try {
    const alerts = await post('usage.crossings');
    queueUsageAlerts(alerts);
  } catch (error) { tell(error.message, true); }
  finally { checkingUsageAlerts = false; }
}

function updateDogieUsage() {
  for (const row of $('dogie-list').querySelectorAll('.dogie-row')) {
    const isAgent = Boolean(row.closest('.dogie-actions'));
    const agent = row.dataset.agentId;
    const key = isAgent ? agent === 'agy' ? 'gemini' : agent === 'gemini' ? 'gemini-cli' : agent : null;
    const candidates = key === 'claude' || key === 'claude-code'
      ? state.usage.filter((u) => u.providerId === 'claude-code' || u.providerId === 'claude')
      : (key ? state.usage.filter((u) => u.providerId === key) : []);
    const entry = candidates.find((u) => measurable(u)) ?? candidates[0] ?? null;
    const settingsKey = entry?.providerId ?? key;
    const showUsage = Boolean(
      usageSettings(settingsKey).showUnderAgent
      || ((key === 'claude' || key === 'claude-code') && (usageSettings('claude-code').showUnderAgent || usageSettings('claude').showUnderAgent)),
    );
    const showQuota = Boolean(entry && measurable(entry) && showUsage);
    const showLocal = Boolean(!showQuota && entry && hasLocalUsageData(entry) && showUsage);
    const day = showQuota ? windowFor(entry, 'day') : null;
    const week = showQuota ? windowFor(entry, 'week') : null;
    const signature = showQuota
      ? JSON.stringify([settingsKey, day.percent, day.resetAt, week.percent, week.resetAt])
      : showLocal
        ? JSON.stringify([settingsKey, 'local', entry.localUsage.todayTokens, entry.localUsage.weekTokens])
        : '';
    const existing = row.querySelector('.dogie-usage');
    if (existing?.dataset.signature === signature) continue;
    existing?.remove(); row.classList.toggle('dogie-has-usage', Boolean(signature));
    if (!signature) continue;
    if (showLocal) {
      const today = entry.localUsage.todayTokens;
      const week = entry.localUsage.weekTokens;
      const tip = `Today: ${today.toLocaleString()} · This week: ${week.toLocaleString()} ${entry.localUsage.note || 'tokens used here (not your plan limit)'}`;
      const wrap = item('span', null, 'dogie-usage dogie-usage-tokens');
      wrap.dataset.signature = signature;
      wrap.dataset.tip = tip;
      wrap.title = tip;
      wrap.append(item('span', `D ${formatTokenCount(today)} · W ${formatTokenCount(week)}`, 'dogie-usage-token-text'));
      row.append(wrap);
      continue;
    }
    const fmtWin = ({ percent, resetAt, none }) => {
      if (!Number.isFinite(percent)) return none ?? 'No data';
      const n = Math.max(0, Math.min(100, percent));
      const resetText = resetAt ? when(resetAt) : '';
      return resetText ? `${n.toFixed(1)}% remaining · Resets ${resetText}` : `${n.toFixed(1)}% remaining`;
    };
    const bars = item('span', null, 'dogie-usage');
    bars.dataset.signature = signature;
    bars.dataset.tip = `Daily: ${fmtWin(day)} · Weekly: ${fmtWin(week)}`;
    for (const [label, fullLabel, win] of [['D', 'Daily', day], ['W', 'Weekly', week]]) {
      const line = item('span', null, 'dogie-usage-line');
      const tip = `${fullLabel}: ${fmtWin(win)}`;
      line.dataset.tip = tip;
      line.title = tip;
      const bar = usageBar(win.percent, { resetAt: win.resetAt });
      if (!bar.dataset.tip) {
        bar.dataset.tip = tip;
        bar.title = tip;
      }
      line.append(label, win.none ? item('span', 'none', 'dogie-usage-token-text') : bar);
      bars.append(line);
    }
    row.append(bars);
  }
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

function syncWorkflowStart() {
  workflowStart.disabled = !workflowSelect.value;
  if (workflowSelect.value === 'plan-build-verify-review.md') {
    $('workflow-location').textContent = 'Editable example — your first edit saves a copy into your workflows folder.';
  }
}

/** @param {string} id */
async function startWorkflow(id) {
  const hasWorkbench = typeof workbenchPanes !== 'undefined' && typeof post === 'function';
  const activeRange = hasWorkbench ? workbenchPanes.getActiveRange?.() : null;
  const openTerminals = hasWorkbench ? (workbenchPanes.getOpenAgentTerminals?.() ?? []) : [];
  const projectRoot = activeRange?.root || '';
  const hasExistingAgentPane = openTerminals.length > 0;
  if (hasWorkbench) {
    try {
      const req = await post('workflow.requirements', {
        workflowId: id,
        openTerminals,
        projectRoot,
        hasExistingAgentPane,
      });
      if (req?.needsPrompt) {
        const settings = activeRange?.id
          ? await post('tool.projectSettingsGet', { rangeId: activeRange.id }).catch(() => ({ approvalModes: {} }))
          : { approvalModes: {} };
        const choice = await workflowRequirementsDialog({
          requirements: req,
          prompt: req.prompt,
          approvalModes: settings.approvalModes ?? {},
          onOpenAccounts: () => showView('providers'),
        });
        if (!choice.confirmed || !req.canStart) return false;
        const toOpen = (req.missing ?? []).map((agent) => ({
          id: agent.id,
          approvalMode: choice.approvalModes[agent.id] ?? 'ask',
        }));
        if (toOpen.length) {
          const opened = await workbenchPanes.openAgentTabs(toOpen, {
            preferredAgentId: req.plannerAgentId ?? null,
            waitReady: true,
          });
          if (!opened?.ok) return false;
        }
      }
    } catch (error) {
      tell(error instanceof Error ? error.message : String(error), true);
      return false;
    }
  }
  return perform('workflow.start', projectRoot ? { workflowId: id, projectRoot } : { workflowId: id }, { success: 'Workflow started.' });
}

/** @param {string} jobId */
async function approveJob(jobId) {
  const approved = await perform('job.approve', { jobId });
  if (approved) await perform('job.run', { jobId });
}

/**
 * @typedef {{
 *   id: string, type: string, task: string, status: string, access: string,
 *   createdAt: string, providerId?: string, isolate?: boolean,
 *   approvedAt?: string, stepId?: string, stepDescription?: string,
 *   cwd?: string, worktree?: { path: string }
 * }} LibraryJob
 */

function renderJobs() {
  const jobs = /** @type {LibraryJob[]} */ (list(state.jobs));
  const rows = jobs.filter((job) => job.type === 'managed').reverse()
    .sort((left, right) => right.createdAt.localeCompare(left.createdAt))
    .map((job) => {
      const row = item('article', undefined, 'library-job');
      const heading = item('header', undefined, 'skills-header');
      const task = state.tasks[job.task] || job.task;
      const status = job.status === 'queued' && job.approvedAt ? 'queued · approved' : job.status;
      heading.append(item('b', job.stepId ? job.stepId + ' · ' + task : task), item('span', status, 'badge'));
      if (job.status === 'awaiting-approval') {
        const approve = /** @type {HTMLButtonElement} */ (button('Approve', async () => {
          approve.disabled = true;
          try { await approveJob(job.id); }
          finally { approve.disabled = false; }
        }, { variant: 'btn btn-compact', key: 'approve-job-' + job.id }));
        heading.append(approve);
      }
      const provider = getProviders().find(({ id }) => id === job.providerId)?.label || job.providerId || 'Assigned at dispatch';
      const target = job.worktree?.path || job.cwd;
      const details = ['Agent: ' + provider, 'Access: ' + job.access,
        job.isolate ? 'Isolated worktree' : 'Not isolated',
        target ? 'Target: ' + (target === '.' ? 'Project root' : target) : ''].filter(Boolean);
      row.append(heading, item('div', details.join(' · '), 'library-location'));
      if (job.stepDescription) row.append(item('div', job.stepDescription));
      return row;
    });
  setContent(jobList, rows, 'No jobs.');
}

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
  getReadyAgents: () => getProviders().filter((p) => p.available && (p.mode === 'cli' || p.usagePoll)).map((p) => ({
    id: p.id === 'gemini' ? 'agy' : p.id === 'gemini-cli' ? 'gemini' : p.id,
    label: p.label,
  })),
  onOpenAccounts: () => showView('providers'),
});
new MutationObserver((records) => {
  if (records.some((record) => !record.target.closest?.('.dogie-usage'))) updateDogieUsage();
}).observe($('dogie-list'), { childList: true, subtree: true });
const updatePill = $('core-update');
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
const workflowSelect = /** @type {HTMLSelectElement} */ ($('workflows'));
const workflowStart = /** @type {HTMLButtonElement} */ (button('Start', () => {
  if (workflowSelect.value) return startWorkflow(workflowSelect.value);
}, { variant: 'btn', disabled: true }));
workflowStart.id = 'workflow-start';
const workflowControls = workflowSelect.closest('.skills-workflow');
const workflowSection = workflowControls.closest('section');
const workflowScroll = item('div', '', 'workflow-scroll');
const workflowFolderForm = $('workflow-folder-form');
workflowFolderForm.classList.add('workflow-folder-row');
workflowScroll.append($('workflow-create'), workflowFolderForm, $('workflow-preview'), $('workflow-library-list'));
workflowControls.append(workflowStart);
workflowSection.classList.add('library-workflows');
workflowSection.append(workflowScroll);

const jobSection = item('section', undefined, 'library-jobs');
jobSection.setAttribute('aria-label', 'Jobs');
const jobHeader = item('header', undefined, 'skills-header');
jobHeader.append(item('b', 'Jobs'));
const jobList = item('div', undefined, 'library-list');
jobSection.append(jobHeader, jobList);
$('library-roles').after(jobSection);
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
if (native) updatePill.querySelector('a').addEventListener('click', (event) => {
  event.preventDefault();
  native.postMessage({ action: 'core.openUpdates' });
});
async function checkCoreUpdate() {
  try {
    const { version } = await post('tool.coreUpdate');
    updatePill.querySelector('span').textContent = version ? `herdr-core ${version} is ready` : '';
    updatePill.hidden = !version;
  } catch {}
}
checkCoreUpdate();
setInterval(checkCoreUpdate, 60 * 60 * 1000);

let aboutInfo = null;
let jackalopeUpdateStatus = null;

async function copyPlainText(text) {
  if (!text) return false;
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {}
  try {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.setAttribute('readonly', '');
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.append(ta);
    ta.select();
    const ok = document.execCommand('copy');
    ta.remove();
    return Boolean(ok);
  } catch {
    return false;
  }
}

function renderAboutDetails(info) {
  const dl = $('about-details');
  if (!dl || !info) return;
  dl.replaceChildren();
  const install = info.install || { type: 'zip' };
  let installLabel = 'release ZIP';
  if (install.type === 'git') {
    const ref = [install.branch, install.commit].filter(Boolean).join(' @ ');
    installLabel = ref ? `git clone (${ref})` : 'git clone';
  }
  const rows = [
    ['Jackalope', `v${info.version}`],
    ['Install', installLabel],
    ['Node', info.nodeVersion || 'unknown'],
    ['Git', info.gitVersion || 'not installed'],
    ['herdr-core', info.herdrVersion || 'not installed'],
    ['Settings', info.settingsDir || ''],
    ['Backups', info.backupsDir || ''],
  ];
  if (info.userDataDir && info.userDataDir !== info.settingsDir) {
    rows.push(['App data', info.userDataDir]);
  }
  for (const [label, value] of rows) {
    const dt = document.createElement('dt');
    dt.textContent = label;
    const dd = document.createElement('dd');
    dd.textContent = value;
    dl.append(dt, dd);
  }
  const installGitBtn = $('settings-install-git-btn');
  const recheckGitBtn = $('settings-recheck-git-btn');
  const hasGit = Boolean(info.gitVersion);
  if (installGitBtn) installGitBtn.hidden = hasGit;
  if (recheckGitBtn) recheckGitBtn.hidden = hasGit;
}

async function loadAboutInfo() {
  try {
    const res = await fetch('/api/about');
    if (!res.ok) return null;
    const data = await res.json();
    aboutInfo = data;
    if (data.version && !docVersion) docVersion = data.version;
    renderAboutDetails(data);
    return data;
  } catch {
    return null;
  }
}

function renderJackalopeUpdatePill(status) {
  jackalopeUpdateStatus = status || null;
  const pill = $('jackalope-update-pill');
  const label = $('jackalope-update-label');
  if (!pill || !label) return;
  if (status?.showNotice && status?.latestVersion) {
    label.textContent = `Update available: v${status.latestVersion}`;
    pill.hidden = false;
  } else {
    label.textContent = '';
    pill.hidden = true;
  }
  window.dispatchEvent(new Event('resize'));
}

async function openJackalopeUpdateDialog() {
  const dialog = $('jackalope-update-dialog');
  const title = $('jackalope-update-dialog-title');
  const body = $('jackalope-update-body');
  if (!dialog || !body || !jackalopeUpdateStatus?.latestVersion) return;
  const info = aboutInfo || await loadAboutInfo();
  const latest = jackalopeUpdateStatus.latestVersion;
  const releaseUrl = jackalopeUpdateStatus.releaseUrl || 'https://github.com/Thoughtformer/jackalope/releases/latest';
  if (title) title.textContent = `Jackalope update available (v${latest})`;
  body.replaceChildren();

  const canSelfUpdate = Boolean(info?.selfUpdateAvailable && jackalopeUpdateStatus?.updateAvailable);

  if (canSelfUpdate) {
    const lead = document.createElement('p');
    lead.className = 'update-dialog-lead';
    lead.textContent = `Download and verify v${latest}, then confirm when you are ready to restart. Your projects, layouts, and .jackalope folder are kept.`;

    const actions = document.createElement('div');
    actions.className = 'row about-actions';
    const updateNowBtn = document.createElement('button');
    updateNowBtn.type = 'button';
    updateNowBtn.id = 'jackalope-update-now-btn';
    updateNowBtn.className = 'btn btn-compact primary';
    updateNowBtn.textContent = 'Update now';

    const openBtn = document.createElement('button');
    openBtn.type = 'button';
    openBtn.className = 'btn btn-compact';
    openBtn.textContent = 'Open release page';
    openBtn.addEventListener('click', () => {
      post('tool.openExternal', { url: releaseUrl }).catch(() => {});
    });
    actions.append(updateNowBtn, openBtn);

    const progressEl = document.createElement('p');
    progressEl.id = 'jackalope-update-progress';
    progressEl.className = 'about-status';
    progressEl.setAttribute('aria-live', 'polite');

    const confirmBox = document.createElement('div');
    confirmBox.id = 'jackalope-update-confirm';
    confirmBox.hidden = true;

    const formatMb = (bytes) => `${(bytes / (1024 * 1024)).toFixed(1)} MB`;

    const showRestartConfirm = (status) => {
      confirmBox.replaceChildren();
      const heading = document.createElement('p');
      heading.className = 'update-dialog-lead';
      heading.textContent = `v${latest} is verified and ready to install.`;
      confirmBox.append(heading);

      const runningJobs = Array.isArray(status?.runningJobs) ? status.runningJobs : [];
      const openTerminals = typeof workbenchPanes?.getOpenAgentTerminals === 'function'
        ? workbenchPanes.getOpenAgentTerminals()
        : [];
      const workItems = [
        ...runningJobs.map((j) => `Running job: ${j.task || j.id} (${j.owner || 'agent'})`),
        ...openTerminals.map((t) => `Open agent terminal: ${t.label || t.agent || 'agent'}`),
      ];

      if (workItems.length) {
        const warn = document.createElement('p');
        warn.className = 'about-status';
        warn.textContent = 'Restarting will close Jackalope while these are active:';
        const list = document.createElement('ul');
        list.id = 'jackalope-update-running-list';
        for (const text of workItems) {
          const li = document.createElement('li');
          li.textContent = text;
          list.append(li);
        }
        confirmBox.append(warn, list);
      } else {
        const clear = document.createElement('p');
        clear.className = 'about-status';
        clear.textContent = 'No running jobs or open agent terminals.';
        confirmBox.append(clear);
      }

      const confirmActions = document.createElement('div');
      confirmActions.className = 'row about-actions';
      const restartBtn = document.createElement('button');
      restartBtn.type = 'button';
      restartBtn.id = 'jackalope-update-restart-btn';
      restartBtn.className = 'btn btn-compact primary';
      restartBtn.textContent = 'Restart to update';
      const cancelBtn = document.createElement('button');
      cancelBtn.type = 'button';
      cancelBtn.id = 'jackalope-update-cancel-btn';
      cancelBtn.className = 'btn btn-compact';
      cancelBtn.textContent = 'Cancel';

      restartBtn.addEventListener('click', () => {
        restartBtn.disabled = true;
        cancelBtn.disabled = true;
        progressEl.textContent = 'Restarting to apply update...';
        window.chrome?.webview?.postMessage({ action: 'update.apply' });
      });
      cancelBtn.addEventListener('click', () => {
        if (dialog.open) dialog.close();
      });

      confirmActions.append(restartBtn, cancelBtn);
      confirmBox.append(confirmActions);
      confirmBox.hidden = false;
      restartBtn.focus();
    };

    const pollProgress = async () => {
      while (dialog.open) {
        await new Promise((r) => setTimeout(r, 250));
        if (!dialog.open) return;
        let statusRes;
        try {
          const res = await fetch('/api/update/status', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: '{}',
          });
          statusRes = await res.json();
        } catch {
          progressEl.textContent = 'Lost connection while checking update progress.';
          updateNowBtn.disabled = false;
          return;
        }
        if (statusRes.state === 'downloading') {
          const pct = Number.isFinite(statusRes.percent) ? ` ${statusRes.percent}%` : '';
          const bytes = statusRes.bytesDownloaded
            ? statusRes.totalBytes
              ? ` (${formatMb(statusRes.bytesDownloaded)} / ${formatMb(statusRes.totalBytes)})`
              : ` (${formatMb(statusRes.bytesDownloaded)})`
            : '';
          progressEl.textContent = `Downloading v${latest}...${pct}${bytes}`;
        } else if (statusRes.state === 'verifying') {
          progressEl.textContent = `Verifying signature and checksum for v${latest}...`;
        } else if (statusRes.state === 'ready') {
          progressEl.textContent = '';
          showRestartConfirm(statusRes);
          return;
        } else if (statusRes.state === 'error') {
          progressEl.textContent = statusRes.error || 'Update download failed.';
          updateNowBtn.disabled = false;
          return;
        } else {
          updateNowBtn.disabled = false;
          return;
        }
      }
    };

    updateNowBtn.addEventListener('click', async () => {
      updateNowBtn.disabled = true;
      confirmBox.hidden = true;
      progressEl.textContent = `Starting download for v${latest}...`;
      try {
        const res = await fetch('/api/update/download', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ version: latest }),
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) {
          progressEl.textContent = data.error || 'Could not start update download.';
          updateNowBtn.disabled = false;
          return;
        }
        void pollProgress();
      } catch {
        progressEl.textContent = 'Could not start update download.';
        updateNowBtn.disabled = false;
      }
    });

    body.append(lead, actions, progressEl, confirmBox);
  } else if (info?.install?.type === 'git' && Array.isArray(info.gitUpdateCommands) && info.gitUpdateCommands.length) {
    const lead = document.createElement('p');
    lead.className = 'update-dialog-lead';
    lead.textContent = 'Close Jackalope first, then run these three commands:';
    const pre = document.createElement('pre');
    pre.className = 'update-commands';
    const cmdText = info.gitUpdateCommands.join('\n');
    pre.textContent = cmdText;
    const actions = document.createElement('div');
    actions.className = 'row about-actions';
    const copyStatus = document.createElement('span');
    copyStatus.className = 'about-status';
    const copyBtn = document.createElement('button');
    copyBtn.type = 'button';
    copyBtn.className = 'btn btn-compact';
    copyBtn.textContent = 'Copy';
    copyBtn.addEventListener('click', async () => {
      const ok = await copyPlainText(cmdText);
      copyStatus.textContent = ok ? 'Copied' : 'Copy failed';
      setTimeout(() => { if (copyStatus.textContent === 'Copied') copyStatus.textContent = ''; }, 2500);
    });
    actions.append(copyBtn, copyStatus);
    body.append(lead, pre, actions);
  } else {
    const lead = document.createElement('p');
    lead.className = 'update-dialog-lead';
    lead.textContent = `Download the new ZIP from ${releaseUrl}, close Jackalope, back up the .jackalope folder inside your Jackalope folder, then extract the ZIP over that same folder, replace files, and launch it. Your projects and layouts are in .jackalope and are kept.`;
    const actions = document.createElement('div');
    actions.className = 'row about-actions';
    const openBtn = document.createElement('button');
    openBtn.type = 'button';
    openBtn.className = 'btn btn-compact';
    openBtn.textContent = 'Open release page';
    openBtn.addEventListener('click', () => {
      post('tool.openExternal', { url: releaseUrl }).catch(() => {});
    });
    const copyStatus = document.createElement('span');
    copyStatus.className = 'about-status';
    const copyBtn = document.createElement('button');
    copyBtn.type = 'button';
    copyBtn.className = 'btn btn-compact';
    copyBtn.textContent = 'Copy URL';
    copyBtn.addEventListener('click', async () => {
      const ok = await copyPlainText(releaseUrl);
      copyStatus.textContent = ok ? 'Copied' : 'Copy failed';
      setTimeout(() => { if (copyStatus.textContent === 'Copied') copyStatus.textContent = ''; }, 2500);
    });
    actions.append(openBtn, copyBtn, copyStatus);
    body.append(lead, actions);
  }

  if (jackalopeUpdateStatus.releaseNotes) {
    const notesHeading = document.createElement('h3');
    notesHeading.className = 'update-notes-heading';
    notesHeading.textContent = 'Release notes';
    const notesPre = document.createElement('pre');
    notesPre.className = 'update-release-notes';
    notesPre.textContent = jackalopeUpdateStatus.releaseNotes;
    body.append(notesHeading, notesPre);
  }

  if (!dialog.open) dialog.showModal();
  $('jackalope-update-close')?.focus();
}

async function dismissJackalopeUpdate() {
  const version = jackalopeUpdateStatus?.latestVersion;
  const dialog = $('jackalope-update-dialog');
  if (dialog?.open) dialog.close();
  if (!version) return;
  try {
    const next = await post('app.dismissUpdate', { version });
    renderJackalopeUpdatePill(next);
  } catch {}
}

async function checkJackalopeUpdate({ force = false } = {}) {
  try {
    const status = await post('app.updateCheck', { force });
    renderJackalopeUpdatePill(status);
    return status;
  } catch {
    return null;
  }
}

$('jackalope-update-open')?.addEventListener('click', () => { openJackalopeUpdateDialog(); });
$('jackalope-update-dismiss')?.addEventListener('click', () => { dismissJackalopeUpdate(); });
$('jackalope-update-dismiss-dialog')?.addEventListener('click', () => { dismissJackalopeUpdate(); });
$('jackalope-update-close')?.addEventListener('click', () => { $('jackalope-update-dialog')?.close(); });
$('jackalope-update-close-foot')?.addEventListener('click', () => { $('jackalope-update-dialog')?.close(); });

const updateCheckInfoSlot = $('update-check-info-slot');
if (updateCheckInfoSlot) {
  const updateInfoPopover = createInfoPopover({
    id: 'jackalope-update-check-info-popover',
    label: 'What the update check sends',
    paragraphs: [
      'Sends a plain GET request to GitHub Releases at most once a day with no token, no user data, and no identifiers; GitHub sees only your IP address.',
      'Jackalope never downloads, installs, pulls, or runs updates by itself.',
    ],
    container: document.body,
  });
  updateCheckInfoSlot.append(updateInfoPopover.button);
}

$('check-for-updates-toggle')?.addEventListener('change', async (event) => {
  const enabled = Boolean(event.currentTarget.checked);
  const statusEl = $('update-check-status');
  try {
    await post('preference.save', { preferences: { checkForUpdates: enabled } });
    state.preferences = { ...state.preferences, checkForUpdates: enabled };
    if (!enabled) {
      if (statusEl) statusEl.textContent = 'Update checks are turned off.';
    } else if (statusEl && statusEl.textContent === 'Update checks are turned off.') {
      statusEl.textContent = '';
    }
  } catch {}
});

$('check-updates-now-btn')?.addEventListener('click', async () => {
  const statusEl = $('update-check-status');
  const toggle = $('check-for-updates-toggle');
  if (toggle && !toggle.checked) {
    if (statusEl) statusEl.textContent = 'Update checks are turned off.';
    return;
  }
  if (statusEl) statusEl.textContent = 'Checking...';
  const result = await checkJackalopeUpdate({ force: true });
  if (!statusEl) return;
  if (!result || result.failed) {
    statusEl.textContent = 'Could not check right now. Try again later.';
  } else if (result.disabled) {
    statusEl.textContent = 'Update checks are turned off.';
  } else if (result.updateAvailable && result.latestVersion) {
    statusEl.textContent = `Update available: v${result.latestVersion}`;
  } else {
    statusEl.textContent = `Up to date (v${result.currentVersion})`;
  }
});

$('copy-about-details-btn')?.addEventListener('click', async () => {
  const statusEl = $('copy-about-status');
  const info = aboutInfo || await loadAboutInfo();
  if (!info?.copyText) return;
  const ok = await copyPlainText(info.copyText);
  if (statusEl) {
    statusEl.textContent = ok ? 'Copied' : 'Copy failed';
    setTimeout(() => { if (statusEl.textContent === 'Copied') statusEl.textContent = ''; }, 2500);
  }
});

$('settings-install-git-btn')?.addEventListener('click', async () => {
  await showInstallGitDialog({ post, tell });
  await loadAboutInfo();
});

$('settings-recheck-git-btn')?.addEventListener('click', async () => {
  const statusEl = $('copy-about-status');
  if (statusEl) statusEl.textContent = 'Checking for Git...';
  try {
    const res = await post('git.recheck', {});
    await loadAboutInfo();
    if (res?.available) {
      window.dispatchEvent(new CustomEvent('jackalope:git-changed', { detail: res }));
      if (statusEl) statusEl.textContent = `Git ready (${res.version || 'installed'})`;
    } else if (statusEl) {
      statusEl.textContent = 'Git not found yet.';
    }
  } catch {
    if (statusEl) statusEl.textContent = 'Could not check Git.';
  }
});

window.addEventListener('jackalope:git-changed', () => { void loadAboutInfo(); });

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

loadAboutInfo();
checkJackalopeUpdate();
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
const themeEditor = createThemeEditor({ item, button, pick, post, tell, defaultLogoChroma, setLogoChroma, syncTerminalTheme });
const SPLASH_SEEN_KEY = 'jackalope-splash-seen';
let earlySplashSkip = false;
const onEarlySplashInput = () => { earlySplashSkip = true; };
for (const ev of ['pointerdown', 'mousedown', 'touchstart', 'click', 'keydown']) {
  document.addEventListener(ev, onEarlySplashInput, true);
}

function setupLaunchSplash({
  overlay,
  enabled,
  reducedMotion,
  seenFromPrefs = false,
  earlySkipped = false,
  onSeen = null,
  storage = typeof localStorage !== 'undefined' ? localStorage : null,
  doc = typeof document !== 'undefined' ? document : null,
}) {
  if (!overlay) return { playing: false, skippable: false, skip() {} };
  if (!enabled || reducedMotion) {
    overlay.hidden = true;
    return { playing: false, skippable: false, skip() {} };
  }
  let seenLocal = false;
  try {
    seenLocal = storage?.getItem?.(SPLASH_SEEN_KEY) === '1';
  } catch {
    seenLocal = false;
  }
  const seenBefore = Boolean(seenFromPrefs) || seenLocal;
  const markSeen = () => {
    try { storage?.setItem?.(SPLASH_SEEN_KEY, '1'); } catch {}
    try { onSeen?.(); } catch {}
  };
  if (seenBefore && earlySkipped) {
    overlay.hidden = true;
    overlay.classList?.remove?.('playing', 'is-skippable');
    markSeen();
    return { playing: false, skippable: true, skip() {} };
  }
  const skipEvents = ['pointerdown', 'mousedown', 'touchstart', 'click', 'keydown'];
  let done = false;
  const finish = () => {
    if (done) return;
    done = true;
    overlay.hidden = true;
    overlay.classList?.remove?.('playing', 'is-skippable');
    markSeen();
    if (seenBefore) {
      for (const ev of skipEvents) doc?.removeEventListener?.(ev, onSkip, true);
    }
  };
  const onSkip = (event) => {
    if (done || overlay.hidden) return;
    event?.preventDefault?.();
    event?.stopPropagation?.();
    finish();
  };
  overlay.addEventListener('animationend', (event) => {
    if (!event?.target || event.target === overlay) finish();
  });
  if (seenBefore) {
    overlay.classList?.add?.('is-skippable');
    for (const ev of skipEvents) doc?.addEventListener?.(ev, onSkip, true);
  }
  return { playing: true, skippable: seenBefore, skip: finish };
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

const zoomNotice = item('div', '', 'zoom-notice');
zoomNotice.hidden = true;
zoomNotice.setAttribute('aria-live', 'polite');
document.body.append(zoomNotice);
let appZoom = 100;
let zoomNoticeTimer;
let zoomFrame;
let pendingZoomDelta = 0;
function setAppZoom(percent) {
  appZoom = Math.max(50, Math.min(200, percent));
  document.documentElement.style.zoom = `${appZoom.toFixed(2)}%`;
  zoomNotice.textContent = `${Math.round(appZoom)}%`;
  zoomNotice.hidden = false;
  clearTimeout(zoomNoticeTimer);
  zoomNoticeTimer = setTimeout(() => { zoomNotice.hidden = true; }, 1000);
}
document.addEventListener('wheel', (event) => {
  if (!event.ctrlKey || !event.deltaY) return;
  event.preventDefault();
  const pixels = event.deltaY * (event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? window.innerHeight : 1);
  pendingZoomDelta -= pixels * 0.08;
  if (zoomFrame) return;
  zoomFrame = requestAnimationFrame(() => {
    zoomFrame = undefined;
    setAppZoom(appZoom + pendingZoomDelta);
    pendingZoomDelta = 0;
  });
}, { passive: false, capture: true });
document.addEventListener('mousedown', (event) => {
  if (!event.ctrlKey || event.button !== 1) return;
  event.preventDefault();
  if (zoomFrame) cancelAnimationFrame(zoomFrame);
  zoomFrame = undefined;
  pendingZoomDelta = 0;
  setAppZoom(100);
});
document.addEventListener('auxclick', (event) => {
  if (event.ctrlKey && event.button === 1) event.preventDefault();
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

function appendInlineMarkdown(parent, text) {
  const tokenRe = /(\*\*[^*]+\*\*|`[^`]+`|https?:\/\/[^\s)]+)/g;
  let last = 0;
  let match;
  while ((match = tokenRe.exec(text)) !== null) {
    if (match.index > last) parent.append(document.createTextNode(text.slice(last, match.index)));
    const tok = match[0];
    if (tok.startsWith('**') && tok.endsWith('**')) {
      const strong = document.createElement('strong');
      strong.textContent = tok.slice(2, -2);
      parent.append(strong);
    } else if (tok.startsWith('`') && tok.endsWith('`')) {
      const code = document.createElement('code');
      code.textContent = tok.slice(1, -1);
      parent.append(code);
    } else {
      const a = document.createElement('a');
      a.href = tok;
      a.textContent = tok;
      a.target = '_blank';
      a.rel = 'noopener noreferrer';
      parent.append(a);
    }
    last = match.index + tok.length;
  }
  if (last < text.length) parent.append(document.createTextNode(text.slice(last)));
}

function renderMarkdown(container, markdown) {
  container.replaceChildren();
  const lines = String(markdown || '').split(/\r?\n/);
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    if (!line.trim() || line.trim() === '---') { i += 1; continue; }
    if (line.startsWith('```')) {
      const codeLines = [];
      i += 1;
      while (i < lines.length && !lines[i].startsWith('```')) { codeLines.push(lines[i]); i += 1; }
      i += 1;
      const pre = document.createElement('pre');
      const code = document.createElement('code');
      code.textContent = codeLines.join('\n');
      pre.append(code);
      container.append(pre);
      continue;
    }
    const heading = line.match(/^(#{1,3})\s+(.+)$/);
    if (heading) {
      const h = document.createElement(`h${heading[1].length}`);
      appendInlineMarkdown(h, heading[2]);
      container.append(h);
      i += 1;
      continue;
    }
    if (line.startsWith('|') && i + 1 < lines.length && /^\|[\s:-]+\|/.test(lines[i + 1])) {
      const table = document.createElement('table');
      const parseRow = (row) => row.replace(/^\|/, '').replace(/\|$/, '').split('|').map((c) => c.trim());
      const thead = document.createElement('thead');
      const trHead = document.createElement('tr');
      for (const cell of parseRow(line)) {
        const th = document.createElement('th');
        appendInlineMarkdown(th, cell);
        trHead.append(th);
      }
      thead.append(trHead);
      table.append(thead);
      const tbody = document.createElement('tbody');
      i += 2;
      while (i < lines.length && lines[i].startsWith('|')) {
        const tr = document.createElement('tr');
        for (const cell of parseRow(lines[i])) {
          const td = document.createElement('td');
          appendInlineMarkdown(td, cell);
          tr.append(td);
        }
        tbody.append(tr);
        i += 1;
      }
      table.append(tbody);
      container.append(table);
      continue;
    }
    if (/^[-*]\s+/.test(line)) {
      const ul = document.createElement('ul');
      while (i < lines.length && /^[-*]\s+/.test(lines[i])) {
        const li = document.createElement('li');
        appendInlineMarkdown(li, lines[i].replace(/^[-*]\s+/, ''));
        ul.append(li);
        i += 1;
      }
      container.append(ul);
      continue;
    }
    if (/^\d+\.\s+/.test(line)) {
      const ol = document.createElement('ol');
      while (i < lines.length && /^\d+\.\s+/.test(lines[i])) {
        const li = document.createElement('li');
        appendInlineMarkdown(li, lines[i].replace(/^\d+\.\s+/, ''));
        ol.append(li);
        i += 1;
      }
      container.append(ol);
      continue;
    }
    const p = document.createElement('p');
    appendInlineMarkdown(p, line);
    container.append(p);
    i += 1;
  }
}

let docVersion = '';
let welcomeChecked = false;
async function openDocDialog(kind) {
  const dialog = $(kind === 'welcome' ? 'welcome-dialog' : 'guide-dialog');
  const body = $(kind === 'welcome' ? 'welcome-dialog-body' : 'guide-dialog-body');
  if (!dialog || !body) return;
  try {
    const res = await fetch(`/api/docs/${kind}`);
    if (!res.ok) return;
    const data = await res.json();
    if (data.version) docVersion = data.version;
    renderMarkdown(body, data.markdown || '');
    if (!dialog.open) dialog.showModal();
    const focusTarget = kind === 'welcome' ? dialog : $('guide-close');
    focusTarget?.focus();
  } catch {}
}

function rememberWelcomeChoice(choice) {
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

const guidedSetup = createGuidedSetup({
  async loadHelpers() {
    const [catalogRes, listRes] = await Promise.all([
      post('agents.catalog').catch(() => ({ entries: [] })),
      post('agents.list').catch(() => ({ entries: [] })),
    ]);
    const byId = new Map();
    for (const entry of [...(listRes?.entries ?? []), ...(catalogRes?.entries ?? [])]) {
      if (!entry?.id) continue;
      byId.set(entry.id, { ...(byId.get(entry.id) ?? {}), ...entry });
    }
    return [...byId.values()];
  },
  async loadSkills() {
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
    const signal = opts?.signal;
    const onPhase = opts?.onPhase;
    const payload = helper.customBinary
      ? { consent: true, mode: 'install-only', attachIfRunning: true, custom: { id: helper.id, providerId: helper.id, binary: helper.customBinary, label: helper.label } }
      : { consent: true, mode: 'install-only', attachIfRunning: true, catalogId: helper.catalogId || helper.id };
    let started;
    try {
      started = await post('agents.add.start', payload);
    } catch (error) {
      return { ok: false, message: error?.message || `Could not start installing ${helper.label}.`, details: error?.message || '', activeRun: error?.activeRun };
    }
    const runId = started?.runId;
    if (!runId) return { ok: false, message: `Could not start installing ${helper.label}.` };
    if (started?.attached) onPhase?.('Installing');
    try {
      while (!signal?.aborted) {
        const status = await post('agents.add.status', { runId });
        if (signal?.aborted) break;
        if (status?.phaseLabel) onPhase?.(status.phaseLabel);
        if (status?.status === 'completed' || status?.status === 'done') {
          window.dispatchEvent(new CustomEvent('jackalope:agents-changed'));
          return { ok: true, logFile: status.logFile ?? null, logTail: status.logTail ?? '' };
        }
        if (status?.status === 'failed' || status?.status === 'canceled' || status?.status === 'cancelled') {
          const msg = status.error || `Could not install ${helper.label}.`;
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
      return { ok: false, message: `Installing ${helper.label} was stopped before it finished.` };
    } catch (error) {
      await post('agents.add.cancel', { runId }).catch(() => {});
      return { ok: false, message: error?.message || `Could not install ${helper.label}.`, details: error?.message || '' };
    }
  },
  cancelOnboardingRun: (runId) => post('agents.add.cancel', { runId }),
  openLogFolder: (filePath) => post('tool.openLogFolder', filePath ? { filePath } : {}),
  getHandbookPath: async () => {
    const info = aboutInfo || await loadAboutInfo();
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
  async installSkillPacks(packs) {
    const { results } = await post('tool.skillsInstall', { confirmed: true, packs });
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
  const info = aboutInfo || await loadAboutInfo();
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
function createAgentOnboardingUi({ post, tell, showView, onAgentsChanged, storage = typeof localStorage !== 'undefined' ? localStorage : null, pollIntervalMs = 1500 }) {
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

    detailsList.append(
      item('li', 'A sign-in window will open in your browser so you can sign in with your own account.'),
      item('li', 'Jackalope will run about 4 small checks that use a little of your plan allowance.'),
      item('li', 'Settings will be saved in your user .mux folder (with a backup of your routing file).'),
    );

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
      const signedInBtn = button("I'm signed in", () => { void confirmSignedIn(); }, { variant: 'primary' });
      signedInBtn.setAttribute('aria-label', "Confirm I'm signed in");
      callout.append(signedInBtn);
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
        const installBtn = button('Install', (event) => {
          openConsent(row.catalogEntry, event?.currentTarget || null);
        }, { variant: 'primary' });
        installBtn.setAttribute('aria-label', `Install ${row.label}`);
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

async function checkFirstRunWelcome(prefs) {
  if (welcomeChecked) return;
  welcomeChecked = true;
  try {
    const res = await fetch('/api/docs/welcome');
    if (!res.ok) return;
    const data = await res.json();
    if (data.version) docVersion = data.version;
    let storedSeen = null;
    let storedChoice = null;
    try {
      storedSeen = localStorage.getItem('jackalope-welcome-seen');
      storedChoice = localStorage.getItem('jackalope-setup-choice');
    } catch {}
    const seen = prefs?.welcomeSeenVersion || storedSeen;
    if (seen === docVersion || storedChoice === 'skipped' || storedChoice === 'completed') return;
    const show = () => {
      renderMarkdown($('welcome-dialog-body'), data.markdown || '');
      const dialog = $('welcome-dialog');
      if (dialog && !dialog.open) {
        dialog.showModal();
        dialog.focus();
      }
    };
    const splash = $('splash');
    if (splash && !splash.hidden) {
      const obs = new MutationObserver(() => {
        if (splash.hidden) { obs.disconnect(); show(); }
      });
      obs.observe(splash, { attributes: true, attributeFilter: ['hidden'] });
    } else {
      show();
    }
  } catch {}
}
