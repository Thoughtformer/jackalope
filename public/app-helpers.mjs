const SPLASH_SEEN_KEY = 'jackalope-splash-seen';

export function setupLaunchSplash({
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

export function createUsageHelpers({ list, item, state, usageSettings, when, $ }) {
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
  let startColor;
  let endColor;
  if (n >= 40) {
    const w = Math.round(((n - 40) / 60) * 100);
    startColor = `color-mix(in oklch, color-mix(in oklch, var(--phosphor) 65%, var(--olive)) ${w}%, color-mix(in oklch, var(--attention) 72%, var(--problem)))`;
    endColor = `color-mix(in oklch, var(--phosphor-bright) ${w}%, var(--attention))`;
  } else {
    const w = Math.round((n / 40) * 100);
    startColor = `color-mix(in oklch, var(--attention) ${Math.round(w * 0.72)}%, var(--problem))`;
    endColor = `color-mix(in oklch, var(--attention) ${Math.max(25, w)}%, var(--problem))`;
  }
  bar.style.setProperty('--usage-start', startColor);
  bar.style.setProperty('--usage-end', endColor);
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

  return { measurable, usageNotReported, hasLocalUsageData, claudeStatusLineLabel, formatTokenCount, windowFor, percentFor, usageBar, updateDogieUsage };
}

export function createWorkflowUi({ $, button, item, setContent, list, state, getProviders, workbenchPanes, post, workflowRequirementsDialog, showView, tell, perform }) {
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


function syncWorkflowStart() {
  workflowStart.disabled = !workflowSelect.value;
  if (workflowSelect.value === 'plan-build-verify-review.md') {
    $('workflow-location').textContent = 'Editable example — your first edit saves a copy into your workflows folder.';
  }
}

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
  return { workflowSelect, workflowStart, jobList, syncWorkflowStart, renderJobs, startWorkflow, approveJob };
}

export function createUsageUi({ document, $, item, button, setContent, state, getProviders, getWorkbenchPanes, perform, tell, list, usageSettings, saveUsageSettings, measurable, usageNotReported, hasLocalUsageData, claudeStatusLineLabel, formatTokenCount, windowFor, percentFor, usageBar, updateDogieUsage, checkUsageAlerts }) {
  let openProvider = null;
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
    details.append(getWorkbenchPanes().paneMark(provider.id), item('span', provider.label, 'provider-name'), info);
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

  return { renderProviders, renderUsage, claudeUsageConsentDialog };
}

export function createUsageAlertQueue({ $, item, button, createUsageHandoff, alertAttention, getAlertController, providerAlertAgentId }) {
  let currentAlert = null;
  const pendingUsageAlerts = [];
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
    getAlertController().fireAlert('quota', banner, providerAlertAgentId(alert.id));
  }
  const handoff = button('Create handoff', () => {
    createUsageHandoff(alert);
    queueUsageAlerts([]);
  });
  handoff.disabled = Boolean(alert.handoffStarted);
  banner.replaceChildren(item('span', `${alert.label} is at ${alert.percent}% remaining`), handoff,
    button('Dismiss', () => { currentAlert = null; queueUsageAlerts([]); }));
}
  return { queueUsageAlerts, get current() { return currentAlert; }, set current(value) { currentAlert = value; } };
}
