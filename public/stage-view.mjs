// @ts-check
/** Compact Tasks & Stage View dialog for engineering-loop projects. Pure DOM + textContent. */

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

const OLDER_THAN_MS = 7 * 24 * 60 * 60 * 1000;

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
    return task.gate.status === 'accepted'
      ? say(`accepted${self}`, 'ok', 'Tested, reviewed and accepted.')
      : say(`ready${self}`, 'ready', 'Passed every check.');
  }
  if (has(/sent this back|standards check did not pass|spec check did not pass/)) return say('failed', 'fail', 'The reviewer sent it back.');
  if (has(/^Files changed while/)) return say('out of date', 'stale', 'Files changed while it was being tested. Run the checks again.');
  if (has(/^(?:Verify failed|Frozen acceptance tests failed|Exercise command failed)/)) return say('failed', 'fail', 'Its tests failed.');
  if (task.unconfirmed?.length) return say('needs you', 'need', 'Jackalope could not confirm who did part of it.');
  if (task.ask && !task.ask.settled && task.ownedPaths?.length) return say('needs you', 'need', 'Check that the plan matches your request.');
  if (has(/^Unsealed: .*older records created before sealing/)) return say('out of date', 'stale', 'These records may be from before sealing. Delete the record and redo the steps.');
  if (has(/^Unsealed/)) return say('out of date', 'stale', 'The records could not be verified. Open the details for the next step.');
  if (has(/Frozen acceptance file/)) return say('failed', 'fail', 'The agreed checks were changed.');
  if (has(/is stale/)) return say('out of date', 'stale', 'The code changed after it was tested or reviewed.');
  if (has(/Missing user approval/)) return say('needs you', 'need', 'Waiting for your approval.');
  if (has(/^(?:Missing|Required stage|Stage ")|has invalid status|No learning line/)) return say('unfinished', 'muted', 'Work or checks are still to be done.');
  return say('blocked', 'fail', reasons[0] ?? 'Open it to see why.');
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
 * The Tasks pane: the same rows as a live feed, newest at the bottom.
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
  folderName,
  rangeId,
  post,
  tell,
  confirmFn = (msg) => window.confirm(msg),
  copyFn = (text) => navigator.clipboard.writeText(text),
  close,
  openPane,
  feed = false,
}) {
  const opened = new Set();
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
    try { data = await post('tool.stageViewGet', { rangeId }); } catch (e) { err(e); return; }
    // A feed follows the newest entry unless the reader has scrolled up.
    const follow = feed && (!root.firstChild || root.scrollHeight - root.scrollTop - root.clientHeight < 24);
    const scrolled = root.scrollTop;
    root.replaceChildren();

    if (!feed) {
      const head = el('div', '', 'activity-dialog-header');
      head.append(el('h3', `Tasks — ${folderName}`));
      head.append(btn('Refresh', () => void render()));
      if (openPane) head.append(btn('Open as pane', () => { close?.(); openPane(); }));
      head.append(btn('Close', () => close?.()));
      root.append(head);
    }

    if (!data.enabled) {
      root.append(el('p', 'Orchestration is off: gate status is not checked; approvals and skill sends are disabled.', 'stage-off-notice'));
    }

    // Skill versions per agent
    const sv = data.skillVersions ?? {};
    const skillsLine = el('div', '', 'stage-skill-versions');
    skillsLine.append(
      el('strong', 'mattpocock-skills:'),
      el('span', `Claude ${sv.claude ?? 'not found'}`),
      el('span', `Codex ${sv.codex ?? 'not found'}`),
      el('span', `Antigravity ${sv.agy ?? 'not found'}`),
      el('span', `Grok ${sv.grok ?? 'not found'}`),
      el('span', `Gemini ${sv.gemini ?? 'not found'}`),
    );

    // Stage buttons (user-only skills)
    const skillsSec = el('section', '', 'stage-skills-section');
    const plannerAgent = data.planner?.agent ?? '';
    const isClaude = plannerAgent === 'claude';
    const skillsHint = isClaude
      ? 'User-only skills: sends /mattpocock-skills:<skill> to the open Claude planner pane (never into a prompted pane). Sending records no stage or evidence.'
      : `User-only skills: command form for ${plannerAgent || 'this planner'} is unproven, so Copy command is offered instead of typing. Copying records no stage or evidence.`;
    skillsSec.append(el('h4', 'User-only stage skills'), el('p', skillsHint, 'stage-hint'));

    const btnBar = el('div', '', 'stage-skill-buttons');
    for (const skill of data.stageSkills ?? []) {
      const cmd = commandForStageSkill(plannerAgent, skill);
      if (isClaude) {
        const sendBtn = btn(skill, async () => {
          sendBtn.disabled = true;
          try {
            const res = await post('tool.stageSkillSend', { rangeId, skill });
            tell(res.sent ? `Sent ${res.command} to Claude planner pane.` : `Copied command: ${res.command}`);
          } catch (e) { err(e); }
          finally { await render(); }
        }, 'btn btn-compact');
        if (!data.enabled || !data.planner?.canSend) {
          sendBtn.disabled = true;
          sendBtn.title = !data.enabled
            ? 'Orchestration is off.'
            : (!data.planner?.paneId ? 'Open a Claude planner pane first.' : 'Claude planner pane is waiting at a prompt.');
        } else {
          sendBtn.title = `Send ${cmd} to Claude planner pane`;
        }
        btnBar.append(sendBtn);
      } else {
        const copyBtn = btn(`Copy ${skill}`, async () => {
          try {
            await copyFn(cmd);
            tell(`Copied ${cmd}`);
          } catch (e) { err(e); }
        }, 'btn btn-compact');
        copyBtn.title = `Copy ${cmd}`;
        btnBar.append(copyBtn);
      }
    }
    skillsSec.append(btnBar);
    const extras = fold('skills', 'stage-extras');
    extras.append(el('summary', 'Skills'), skillsLine, skillsSec);

    // Tasks list
    const listSec = el('section', '', 'stage-tasks-section');
    const tasks = feed ? [...(data.tasks ?? [])].reverse() : data.tasks ?? [];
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
      listSec.append(box);
    }
    if (!tasks.length) {
      listSec.append(el('p', 'No tasks with Stage lines in .agent/tasks/*.md yet.', 'stage-hint'));
    } else {
      const list = el('ul', '', 'stage-list');
      const olderList = el('ul', '', 'stage-list');
      let olderCount = 0;
      for (const task of tasks) {
        const state = summarizeTask(task, data.enabled);
        const item = el('li', '', `stage-item stage-tone-${state.tone}`);
        const card = fold(`task:${task.id}`, 'stage-task-card');
        const top = el('summary', '', 'stage-task-head');
        const title = el('div', '', 'stage-task-title');
        title.append(el('strong', task.id), el('span', task.why || 'No reason written down.', 'stage-why'), el('span', state.badge, `stage-badge stage-badge-${state.tone}`));
        const facts = el('div', '', 'stage-task-facts');
        const lead = task.orderedBy ? `${task.orderedBy.name}${task.orderedBy.fromTeam ? ' (team lead)' : ''}` : 'not recorded';
        facts.append(
          el('time', when(task.at), 'stage-when'),
          el('span', `ran by ${task.builder ?? 'not recorded'}`),
          el('span', `ordered by ${lead}`),
          el('span', state.line, 'stage-line'),
        );
        top.append(title, facts);
        card.append(top);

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

        if (data.enabled && task.gate?.reasons?.length) {
          const ul = el('ul', '', 'stage-reasons');
          for (const reason of task.gate.reasons) ul.append(el('li', reason));
          card.append(ul);
        }
        item.append(card);
        const old = !feed && state.tone !== 'need' && Date.now() - (Date.parse(task.at) || Date.now()) > OLDER_THAN_MS;
        if (old) olderCount += 1;
        (old ? olderList : list).append(item);
      }
      listSec.append(list);
      if (olderCount) {
        const older = fold('older', 'stage-older');
        older.append(el('summary', `Older (${olderCount})`), olderList);
        listSec.append(older);
      }
    }
    root.append(listSec);
    if (!feed) root.append(extras);
    else root.scrollTop = follow ? root.scrollHeight : scrolled;
  }

  return render;
}
