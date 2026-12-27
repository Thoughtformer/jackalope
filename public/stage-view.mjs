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
export async function showStageViewDialog({
  folderName,
  rangeId,
  post,
  tell,
  confirmFn = (msg) => window.confirm(msg),
  copyFn = (text) => navigator.clipboard.writeText(text),
}) {
  let dialog = /** @type {HTMLDialogElement | null} */ (document.getElementById('jackalope-stage-dialog'));
  if (!dialog) {
    dialog = document.createElement('dialog');
    dialog.id = 'jackalope-stage-dialog';
    dialog.className = 'routing-prompt agent-dialog stage-dialog';
    document.body.append(dialog);
  }
  const root = dialog;
  const err = (/** @type {any} */ e) => tell(e instanceof Error ? e.message : String(e), true);

  async function render() {
    /** @type {any} */ let data;
    try { data = await post('tool.stageViewGet', { rangeId }); } catch (e) { err(e); return; }
    root.replaceChildren();

    const head = el('div', '', 'activity-dialog-header');
    head.append(el('h3', `Tasks — ${folderName}`));
    head.append(btn('Refresh', () => void render()), btn('Close', () => root.close()));
    root.append(head);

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
    root.append(skillsLine);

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
    root.append(skillsSec);

    // Tasks list
    const listSec = el('section', '', 'stage-tasks-section');
    listSec.append(el('h4', 'Tasks'));
    const tasks = data.tasks ?? [];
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
      for (const task of tasks) {
        const card = el('article', '', 'stage-task-card');
        const top = el('div', '', 'stage-task-head');
        const gateStatus = !data.enabled ? 'not checked' : `${task.gate?.status ?? 'failed'}${task.gate?.selfReview ? ' (self-review)' : ''}`;
        const badgeCls = !data.enabled
          ? 'stage-badge stage-badge-muted'
          : (task.gate?.ok ? 'stage-badge stage-badge-ok' : 'stage-badge stage-badge-fail');
        top.append(
          el('strong', task.id),
          el('span', `path: ${task.path}`, 'stage-meta'),
          ...(task.blockedBy?.length ? [el('span', `blocked by: ${task.blockedBy.join(', ')}`, 'stage-meta')] : []),
          el('span', gateStatus, badgeCls),
        );
        card.append(top);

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
        listSec.append(card);
      }
    }
    root.append(listSec);
  }

  root.addEventListener('cancel', () => { if (root.open) root.close(); });
  await render();
  if (!root.open) root.showModal();
}
