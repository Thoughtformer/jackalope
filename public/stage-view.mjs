// @ts-check
/** The Tasks dialog and pane: every task and result, grouped by what it needs. Pure DOM + textContent. */

/** @param {string} tag @param {string} [text] @param {string} [cls] */
function el(tag, text = '', cls = '') {
  const n = document.createElement(tag);
  if (text) n.textContent = text;
  if (cls) n.className = cls;
  return n;
}

/** @param {string} label @param {() => void} onClick @param {string} [cls] */
function btn(label, onClick, cls = 'btn btn-compact') {
  const b = /** @type {HTMLButtonElement} */ (el('button', label, cls));
  b.type = 'button';
  b.addEventListener('click', onClick);
  return b;
}

// A task with no result counts as in progress only this long; after that nobody can tell.
const RUNNING_WINDOW_MS = 2 * 60 * 60 * 1000;

function noteJackalopeContact(ok) {
  let banner = document.getElementById('lost-contact-banner');
  if (!banner) {
    banner = document.createElement('div');
    banner.id = 'lost-contact-banner';
    banner.className = 'away-digest-banner';
    banner.hidden = true;
    banner.textContent = 'Lost contact with Jackalope';
    document.body.prepend(banner);
  }
  const fails = ok ? 0 : Number(banner.dataset.fails || 0) + 1;
  banner.dataset.fails = String(fails);
  banner.hidden = fails < 3;
}

function isLostContactError(error) {
  const text = String(error?.message || error || '');
  return error?.name === 'TypeError' || /Failed to fetch|NetworkError|ECONNREFUSED|Missing or invalid workspace token/i.test(text);
}

const when = (/** @type {string} */ at) => (Date.parse(at)
  ? new Date(at).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })
  : 'no date');

/** Weak-proof items on an accepted or ready task: shown in its row and listed when opened. */
export function weakProofPoints(/** @type {any} */ task) {
  if (Array.isArray(task?.weakPoints)) return task.weakPoints;
  const warnings = task?.gate?.warnings ?? [];
  const points = [];
  for (const w of warnings) {
    if (/^No frozen checks are recorded/i.test(w)) points.push('No frozen checks are recorded for this task.');
    else if (/^No exercise_command is declared/i.test(w)) points.push('No exercise command is declared for this task.');
    else if (/^Reviewer identity is declared/i.test(w)) points.push('Reviewer identity is only declared (not confirmed by terminal).');
    else if (/^Reviewer .+ is also the (?:planner|orchestrator)/i.test(w)) points.push(w);
  }
  return points;
}

/** One badge and one plain sentence for a task, from everything the gate says about it. */
export function summarizeTask(/** @type {any} */ task, enabled = true) {
  const say = (badge, tone, line) => ({ badge, tone, line });
  if (!enabled) return say('not checked', 'muted', 'Orchestration is off.');
  const reasons = task.gate?.reasons ?? [];
  const has = (pattern) => reasons.some((r) => pattern.test(r));
  const self = task.gate?.selfReview ? ' (self-review)' : '';
  if (task.moved) return say('needs you', 'need', 'The project folder moved. Confirm it above.');
  if (task.ruleChanges?.length) return say('needs you', 'need', 'Its rules changed. Approve them or undo the change.');
  if (task.gate?.ok) {
    const weak = weakProofPoints(task);
    if (weak.length) {
      const points = `${weak.length} weak ${weak.length === 1 ? 'point' : 'points'}`;
      return task.gate.status === 'accepted'
        ? say(`accepted${self}, ${points}`, 'ok', `Accepted${self}, ${points}`)
        : say(`ready${self}, ${points}`, 'ready', `Ready${self}, ${points}`);
    }
    return task.gate.status === 'accepted'
      ? say(`accepted${self}`, 'ok', 'Tested, reviewed and accepted.')
      : say(`ready${self}`, 'ready', 'Passed every check.');
  }
  if (has(/sent this back|standards check did not pass|spec check did not pass/)) return say('failed', 'fail', 'The reviewer sent it back.');
  if (has(/^Files changed while/)) return say('out of date', 'stale', 'Files changed while it was being tested. Run the checks again.');
  if (has(/^(?:Verify failed|Frozen acceptance tests failed|Exercise command failed)/)) return say('failed', 'fail', 'Its tests failed.');
  if (task.unconfirmed?.length) return say('needs you', 'need', 'Jackalope could not confirm who did part of it.');
  if (task.ask && !task.ask.settled && task.ownedPaths?.length) return say('needs you', 'need', 'Check that the plan matches your request.');
  if (task.beforeSealing || task.gate?.beforeSealing || has(/^Made before sealing:/i)) {
    return say('made before sealing', 'stale', 'Made before sealing. Archive the old record and redo the steps.');
  }
  if (has(/^Unsealed: .*older records created before sealing/)) return say('out of date', 'stale', 'These records have no seal (or may be from before sealing).');
  if (has(/^Unsealed/)) return say('out of date', 'stale', 'The records could not be verified. Open the details for the next step.');
  if (has(/Frozen acceptance file/)) return say('failed', 'fail', 'The agreed checks were changed.');
  if (has(/is stale/)) return say('out of date', 'stale', 'The code changed after it was tested or reviewed.');
  if (has(/Missing user approval/)) return say('needs you', 'need', 'Waiting for your approval.');
  if (has(/^(?:Missing|Required stage|Stage ")|has invalid status|No learning line/)) return say('unfinished', 'muted', 'Work or checks are still to be done.');
  return say('blocked', 'fail', reasons[0] ?? 'Open it to see why.');
}

const AGENT_NAMES = { claude: 'Claude Code', codex: 'Codex', agy: 'Antigravity', grok: 'Grok Build', gemini: 'Gemini CLI', muse: 'Muse Code', 'muse-cli': 'muse.ai' };

/** "just now" and "4 min ago" for fresh rows; the time alone under a day heading, else the date too. */
function rowTime(/** @type {string} */ at, underDay) {
  const time = Date.parse(at);
  if (!time) return 'no date';
  const minutes = Math.floor((Date.now() - time) / 60_000);
  if (minutes < 1) return 'just now';
  if (minutes < 60) return `${minutes} min ago`;
  return underDay ? new Date(time).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' }) : when(at);
}

/** Which group a row belongs to, and its one line. */
export function rowState(/** @type {any} */ task, enabled) {
  const recent = Date.now() - (Date.parse(task.at) || 0) < RUNNING_WINDOW_MS;
  if (task.plain) {
    // The task was changed well after its result, so there is new work. Old ones stay done.
    const reopened = task.result && Date.parse(task.taskAt) - Date.parse(task.result.at) > 60_000;
    if (reopened && recent) return { badge: 'in progress', tone: 'ready', kind: 'running', line: 'Reopened. Waiting for a new result.' };
    if (task.result) return { badge: 'done', tone: 'ok', kind: 'done', line: task.result.line || 'Result written.' };
    return recent
      ? { badge: 'in progress', tone: 'ready', kind: 'running', line: 'No result yet.' }
      : { badge: 'no result', tone: 'muted', kind: 'other', line: 'No result was written.' };
  }
  const state = summarizeTask(task, enabled);
  const kind = state.tone === 'need' ? 'need' : task.gate?.ok ? 'done' : state.badge === 'unfinished' && recent ? 'running' : 'other';
  return { ...state, kind };
}

function dayName(/** @type {string} */ at) {
  const time = Date.parse(at);
  if (!time) return 'No date';
  const day = (ms) => new Date(ms).toDateString();
  if (day(time) === day(Date.now())) return 'Today';
  if (day(time) === day(Date.now() - 86_400_000)) return 'Yesterday';
  return new Date(time).toLocaleDateString(undefined, { month: 'long', day: 'numeric' });
}

/** @param {string} agent @param {string} skill */
export function commandForStageSkill(agent, skill) {
  if (agent === 'claude') return `/mattpocock-skills:${skill}`;
  if (['codex', 'ollama', 'lmstudio'].includes(agent)) return `$${skill}`;
  return `/${skill}`;
}

/**
 * @param {{ folderName: string, rangeId: string, post: (a: string, p?: any) => Promise<any>,
 *   tell: (m: string, e?: boolean) => void, confirmFn?: (msg: string) => boolean,
 *   copyFn?: (text: string) => Promise<void> }} opts
 */
export async function showStageViewDialog(opts) {
  let dialog = /** @type {HTMLDialogElement | null} */ (document.getElementById('jackalope-stage-dialog'));
  if (!dialog) {
    dialog = document.createElement('dialog');
    dialog.id = 'jackalope-stage-dialog';
    dialog.className = 'routing-prompt agent-dialog stage-dialog';
    document.body.append(dialog);
  }
  const root = dialog;
  const render = tasksView(root, { ...opts, close: () => root.close() });
  root.addEventListener('cancel', () => { if (root.open) root.close(); });
  await render();
  if (!root.open) root.showModal();
}

/**
 * The Tasks pane: the same rows, newest first.
 * It redraws only when a task or its record changes on disk.
 * @param {any} opts
 */
export function mountTasksPane({ section, ...opts }) {
  const body = el('div', '', 'tasks-pane-body');
  section.append(body);
  const render = tasksView(body, { ...opts, feed: true });
  let seen = null;
  let busy = false;
  const look = async () => {
    if (busy || document.hidden || (seen !== null && !body.offsetParent)) return;
    busy = true;
    try {
      const { stamp } = await opts.post('tool.gateTasksStamp', { rangeId: opts.rangeId });
      noteJackalopeContact(true);
      if (stamp !== seen) { await render(); seen = stamp; }
    } catch (error) {
      if (isLostContactError(error)) noteJackalopeContact(false);
      else noteJackalopeContact(true);
    } finally { busy = false; }
  };
  void look();
  const timer = setInterval(look, 3000);
  return { dispose: () => clearInterval(timer) };
}

/**
 * @param {HTMLElement} root
 * @param {{ folderName: string, rangeId: string, post: (a: string, p?: any) => Promise<any>,
 *   tell: (m: string, e?: boolean) => void, confirmFn?: (msg: string) => boolean,
 *   copyFn?: (text: string) => Promise<void>, close?: () => void, openPane?: () => void, feed?: boolean }} opts
 */
function tasksView(root, {

  rangeId,
  post,
  tell,
  confirmFn = (msg) => window.confirm(msg),
  close,
  openPane,
  feed = false,
}) {
  const opened = new Set();
  let filter = 'all';
  let archivedNoticeCount = 0;
  /** A collapsible block that stays open across a refresh. */
  const fold = (key, cls) => {
    const box = /** @type {HTMLDetailsElement} */ (el('details', '', cls));
    box.open = opened.has(key);
    box.addEventListener?.('toggle', () => { if (box.open) opened.add(key); else opened.delete(key); });
    return box;
  };
  const err = (/** @type {any} */ e) => tell(e instanceof Error ? e.message : String(e), true);

  async function render() {
    /** @type {any} */ let data;
    try { data = await post('tool.stageViewGet', { rangeId, archiveOld: true }); } catch (e) { err(e); return; }
    if ((data.archivedOldCount ?? 0) > 0) {
      archivedNoticeCount = data.archivedOldCount;
      const word = archivedNoticeCount === 1 ? 'record' : 'records';
      tell(`Archived ${archivedNoticeCount} old before-sealing ${word}.`);
    }
    const scrolled = root.scrollTop;
    root.replaceChildren();

    const tasks = data.tasks ?? [];
    const rows = tasks.map((task) => ({ task, state: rowState(task, data.enabled) }));
    const counts = (kind) => rows.filter((row) => kind === 'all' || row.state.kind === kind).length;
    const bar = el('div', '', 'stage-bar');
    if (!feed) bar.append(el('h3', 'Tasks'));
    const tabs = el('div', '', 'stage-tabs');
    for (const [kind, label] of [['all', 'All'], ['need', 'Needs you'], ['running', 'In progress'], ['done', 'Done']]) {
      const tab = btn(`${label} ${counts(kind)}`, () => { filter = kind; void render(); }, 'stage-tab');
      tab.ariaPressed = String(filter === kind);
      tabs.append(tab);
    }
    bar.append(tabs);
    if (!feed) {
      const actions = el('div', '', 'stage-actions');
      actions.append(btn('Refresh', () => void render(), 'stage-tab'));
      if (openPane) actions.append(btn('Open as pane', () => { close?.(); openPane(); }, 'stage-tab'));
      actions.append(btn('Close', () => close?.(), 'stage-tab'));
      bar.append(actions);
    }
    root.append(bar);

    if (!data.enabled) {
      root.append(el('p', 'Orchestration is off: gate status is not checked; approvals and skill sends are disabled.', 'stage-off-notice'));
    }

    if (archivedNoticeCount > 0) {
      const word = archivedNoticeCount === 1 ? 'record' : 'records';
      root.append(el('p', `Archived ${archivedNoticeCount} old before-sealing ${word} to .jackalope/gate/archive/.`, 'stage-archive-notice'));
    }

    const from = tasks.find((task) => task.moved)?.moved;
    if (from) {
      const box = el('div', '', 'stage-review');
      box.append(el('div', `This folder was at ${from}. Its records are unsealed until you confirm the move.`, 'stage-meta'));
      const confirm = btn('This project moved', async () => {
        if (!confirmFn(`Re-seal this project's records for its new folder? It was at ${from}.`)) return;
        confirm.disabled = true;
        try { await post('tool.gateProjectMoved', { rangeId, confirmed: true }); tell('Records re-sealed for this folder.'); }
        catch (e) { err(e); }
        finally { await render(); }
      }, 'btn btn-compact');
      box.append(confirm);
      root.append(box);
    }

    const listSec = el('section', '', 'stage-tasks-section');
    const shown = rows.filter((row) => filter === 'all' || row.state.kind === filter);
    if (!shown.length) listSec.append(el('p', tasks.length ? 'Nothing here.' : 'No tasks in .agent/tasks or .agent/results yet.', 'stage-hint'));
    const groups = new Map([['Needs you', []], ['In progress', []]]);
    for (const row of shown) {
      const name = row.state.kind === 'need' ? 'Needs you' : row.state.kind === 'running' ? 'In progress' : dayName(row.task.at);
      if (!groups.has(name)) groups.set(name, []);
      groups.get(name).push(row);
    }
    for (const [name, group] of groups) {
      if (!group.length) continue;
      const list = el('ul', '', 'stage-list');
      const underDay = name !== 'Needs you' && name !== 'In progress';
      for (const { task, state } of group) {
        const item = el('li', '', `stage-item stage-tone-${state.tone}`);
        const card = fold(`task:${task.id}`, 'stage-task-card');
        const top = el('summary', '', 'stage-task-head');
        const text = el('div', '', 'stage-task-text');
        text.append(el('strong', task.title || task.why || task.id), el('span', state.line, 'stage-line'));
        const side = el('div', '', 'stage-task-facts');
        const agent = task.builder ?? task.doneBy ?? '';
        side.append(el('span', AGENT_NAMES[agent] ?? agent), el('time', rowTime(task.at, underDay), 'stage-when'));
        top.append(text, side);
        card.append(top);
        card.append(el('span', state.badge, `stage-badge stage-badge-${state.tone}`));
        if (task.result?.summary) card.append(el('p', task.result.summary, 'stage-summary'));
        if (task.result?.text) {
          const full = fold(`result:${task.id}`, 'stage-full');
          full.append(el('summary', 'Open result'), el('pre', task.result.text, 'stage-findings'));
          card.append(full);
        }
        if (task.plain) {
          card.append(el('div', `${task.id}${task.why ? ` · ${task.why}` : ''}`, 'stage-meta'));
          item.append(card);
          list.append(item);
          continue;
        }
        const lead = task.orderedBy ? `${task.orderedBy.name}${task.orderedBy.fromTeam ? ' (team lead)' : ''}` : 'not recorded';
        card.append(el('div', `${task.id} · ran by ${task.builder ?? 'not recorded'} · ordered by ${lead}${task.why ? ` · ${task.why}` : ''}`, 'stage-meta'));

        const about = el('div', `path: ${task.path}${task.blockedBy?.length ? ` · blocked by: ${task.blockedBy.join(', ')}` : ''}`, 'stage-meta');
        card.append(about);
        if (task.events?.length) {
          const timeline = el('ul', '', 'stage-events');
          for (const event of task.events) timeline.append(el('li', `${when(event.at)} · ${event.what}${event.by ? ` · ${event.by}` : ''}`));
          card.append(timeline);
        }

        const chips = el('div', '', 'stage-chips');
        for (const st of task.stages ?? []) {
          const text = st.detail ? `${st.name}: ${st.status} (${st.detail})` : `${st.name}: ${st.status}`;
          chips.append(el('span', text, `stage-chip stage-chip-${st.status}`));
        }
        card.append(chips);

        if (task.ask) {
          const box = el('div', '', 'stage-review');
          box.append(el('div', `What ${task.ask.by} understood you to ask (${task.ask.identity === 'terminal' ? 'confirmed by terminal' : 'self-declared'})`, 'stage-meta'),
            el('pre', task.ask.asked, 'stage-findings'));
          if (task.ask.settled) box.append(el('span', 'settled by you', 'stage-meta'));
          else {
            const settle = btn('The plan matches: settle', async () => {
              if (!confirmFn(`Does the plan for ${task.id} match this reading of your request?`)) return;
              settle.disabled = true;
              try { await post('tool.gateSettle', { rangeId, id: task.id, confirmed: true }); tell(`Settled ${task.id}.`); }
              catch (e) { err(e); }
              finally { await render(); }
            }, 'btn btn-compact primary');
            box.append(settle);
          }
          card.append(box);
        }
        if (task.checks) card.append(el('div', `Acceptance checks written by ${task.checks.by} (${task.checks.identity === 'terminal' ? 'confirmed by terminal' : 'self-declared'})`, 'stage-meta'));

        if (task.unconfirmed?.length) {
          const box = el('div', '', 'stage-review');
          for (const u of task.unconfirmed) box.append(el('div', `Unconfirmed: the ${u.what} is only declared to be by ${u.by}.`, 'stage-meta'));
          const vouch = btn('I vouch for these names', async () => {
            if (!confirmFn(`Jackalope could not confirm who wrote these for ${task.id}. Vouch for them?`)) return;
            vouch.disabled = true;
            try { await post('tool.gateVouch', { rangeId, id: task.id, confirmed: true }); tell(`Vouched for ${task.id}.`); }
            catch (e) { err(e); }
            finally { await render(); }
          }, 'btn btn-compact');
          box.append(vouch);
          card.append(box);
        }

        if (task.beforeSealing || task.gate?.beforeSealing) {
          const box = el('div', '', 'stage-review');
          box.append(el('div', 'This gate record was made before sealing and cannot be verified.', 'stage-meta'));
          const archive = btn('Archive old record', async () => {
            if (!confirmFn(`Archive the old before-sealing record for ${task.id} to .jackalope/gate/archive/?`)) return;
            archive.disabled = true;
            try {
              await post('tool.gateArchiveOld', { rangeId, id: task.id, confirmed: true });
              tell(`Archived old record for ${task.id}.`);
            } catch (e) { err(e); }
            finally { await render(); }
          }, 'btn btn-compact');
          box.append(archive);
          card.append(box);
        }

        if (task.ruleChanges?.length) {
          const box = el('div', '', 'stage-review');
          box.append(el('div', 'Rules changed since this task was locked:', 'stage-meta'));
          for (const c of task.ruleChanges) box.append(el('pre', `${c.label}\nwas: ${c.was}\nnow: ${c.now}`, 'stage-findings'));
          const approve = btn('Approve new rules', async () => {
            if (!confirmFn(`Approve the changed rules for ${task.id}?`)) return;
            approve.disabled = true;
            try { await post('tool.gateApproveRules', { rangeId, id: task.id, confirmed: true }); tell(`Approved the new rules for ${task.id}.`); }
            catch (e) { err(e); }
            finally { await render(); }
          }, 'btn btn-compact');
          box.append(approve);
          card.append(box);
        }

        const receiptText = el('pre', '', 'stage-findings');
        const receipt = btn('Receipt', async () => {
          if (receiptText.textContent) { receiptText.textContent = ''; return; }
          try { receiptText.textContent = (await post('tool.gateReceipt', { rangeId, id: task.id })).text; }
          catch (e) { err(e); }
        }, 'btn btn-compact');
        card.append(receipt, receiptText);

        // The reviewer's own words, shown as text, whatever anyone else reports.
        if (task.review) {
          const box = el('div', '', 'stage-review');
          for (const r of [...(task.review.earlier ?? []), task.review]) {
            const who = `${r === task.review ? 'Review' : 'Earlier review'} by ${r.by} (${r.identity === 'terminal' ? 'confirmed by terminal' : 'self-declared'}${r.selfReview ? ', self-review' : ''})`;
            const head = el('div', '', 'stage-review-head');
            head.append(el('span', who, 'stage-meta'), el('span', r.verdict, r.verdict === 'accept' && !r.stale ? 'stage-badge stage-badge-ok' : 'stage-badge stage-badge-fail'));
            if (r.stale) head.append(el('span', 'stale: the code changed after this review', 'stage-meta'));
            box.append(head, el('pre', r.findings || 'Findings were not recorded.', 'stage-findings'));
          }
          card.append(box);
        }

        if (task.path === 'full') {
          const approveRow = el('div', '', 'stage-approve-row');
          for (const stage of ['spec', 'tickets']) {
            const approved = Boolean(task.approvals?.[stage]);
            const label = approved ? `${stage} approved` : `Approve ${stage}`;
            const approveBtn = btn(label, async () => {
              if (!confirmFn(`Approve ${stage} for task ${task.id}?`)) return;
              approveBtn.disabled = true;
              try {
                await post('tool.gateApprove', { rangeId, id: task.id, stage, confirmed: true });
                tell(`Approved ${stage} for ${task.id}.`);
              } catch (e) { err(e); }
              finally { await render(); }
            }, approved ? 'btn btn-compact' : 'btn btn-compact primary');
            if (!data.enabled || approved) approveBtn.disabled = true;
            approveRow.append(approveBtn);
          }
          card.append(approveRow);
        }

        if (data.enabled && task.gate?.ok) {
          const weak = weakProofPoints(task);
          if (weak.length) {
            const ul = el('ul', '', 'stage-weak-points');
            for (const point of weak) ul.append(el('li', point));
            card.append(ul);
          }
        }

        if (data.enabled && task.gate?.reasons?.length) {
          const ul = el('ul', '', 'stage-reasons');
          for (const reason of task.gate.reasons) ul.append(el('li', reason));
          card.append(ul);
        }
        item.append(card);
        list.append(item);
      }
      listSec.append(el('h4', `${name} (${group.length})`, 'stage-group'), list);
    }
    root.append(listSec);
    root.scrollTop = scrolled;
  }

  return render;
}
