// @ts-check
/** Project team panel: resolved roles, verify, paths, workflow. Pure DOM + textContent. */

const ROLES = ['orchestrator', 'planner', 'builder', 'explorer', 'reviewer', 'scout', 'researcher'];
const OPTIONAL_ROLES = ['scout', 'researcher'];

/** @param {string} tag @param {string} [text] @param {string} [cls] */
function el(tag, text = '', cls = '') {
  const n = document.createElement(tag);
  if (text) n.textContent = text;
  if (cls) n.className = cls;
  return n;
}

/** @param {string} label @param {() => void} onClick */
function btn(label, onClick) {
  const b = /** @type {HTMLButtonElement} */ (el('button', label, 'btn btn-compact'));
  b.type = 'button';
  b.addEventListener('click', onClick);
  return b;
}

/**
 * @param {{ folderName: string, rangeId: string, post: (a: string, p?: any) => Promise<any>,
 *   tell: (m: string, e?: boolean) => void, paneAssignments?: () => Record<string, string> }} opts
 */
export async function showProjectTeamDialog({ folderName, rangeId, post, tell, paneAssignments = () => ({}) }) {
  let dialog = /** @type {HTMLDialogElement | null} */ (document.getElementById('jackalope-team-dialog'));
  if (!dialog) {
    dialog = document.createElement('dialog');
    dialog.id = 'jackalope-team-dialog';
    dialog.className = 'routing-prompt agent-dialog team-dialog';
    document.body.append(dialog);
  }
  const root = dialog;
  const err = (/** @type {any} */ e) => tell(e instanceof Error ? e.message : String(e), true);

  async function render() {
    /** @type {any} */ let data;
    try { data = await post('tool.teamGet', { rangeId, paneAssignments: paneAssignments() }); } catch (e) { err(e); return; }
    root.replaceChildren();
    const head = el('div', '', 'activity-dialog-header');
    head.append(el('h3', `Project team — ${folderName}`));
    head.append(btn('Check', async () => {
      try {
        const res = await post('tool.teamDoctor', { rangeId, runVerify: true });
        findings.replaceChildren(...(res.findings.length ? res.findings.map((/** @type {any} */ f) => el('li', `[${f.level}] ${f.message}`, `team-finding team-${f.level}`)) : [el('li', 'No problems found.', 'team-finding')]));
      } catch (e) { err(e); }
    }), btn('Close', () => root.close()));
    const findings = el('ul', '', 'team-findings');
    // One switch for the whole mode, stored per project in jackalope.toml. Off means no role text is sent,
    // no muster, and no charters are delivered; the team settings below are kept for when it is turned on.
    const modeRow = el('label', '', 'team-mode-switch');
    const modeBox = /** @type {HTMLInputElement} */ (el('input', '', 'toggle-switch'));
    modeBox.type = 'checkbox';
    modeBox.checked = data.enabled !== false;
    modeBox.setAttribute('role', 'switch');
    modeBox.setAttribute('aria-label', 'Orchestration');
    modeBox.addEventListener('change', async () => {
      const next = modeBox.checked;
      modeBox.disabled = true;
      try {
        const res = await post('tool.teamSave', { rangeId, edits: { team: { enabled: next } } });
        if (next) post('workflow.resume', {}).catch(() => {});
        tell(next ? `Orchestration is on. ${res.panesUpdated} open pane(s) updated.` : 'Orchestration is off. Already briefed sessions keep their instructions until restarted; your team settings are kept.');
      } catch (e) {
        modeBox.checked = !next;
        err(e);
      } finally {
        modeBox.disabled = false;
        await render();
      }
    });
    modeRow.append(el('strong', 'Orchestration'), modeBox, el('span', modeBox.checked ? 'On: roles, backups and muster are active for this project.' : 'Off: no role instructions are sent. Already briefed sessions keep their instructions until restarted; your team settings are kept.'));
    const order = el('p', `Resolution order: ${data.resolutionOrder.join('  ›  ')}`);
    if (data.error) order.append(el('strong', ` Profile error: ${data.error}`, 'team-error'));
    root.append(head, modeRow, order);
    if (!data.found) root.append(el('p', 'No jackalope.toml yet. Saving a change creates one.'));

    /** @type {Record<string, HTMLSelectElement>} */ const selects = {};
    /** @type {Record<string, HTMLSelectElement>} */ const backups = {};
    const table = el('div', '', 'team-roles');
    for (const role of ROLES) {
      const info = data.roles[role];
      if (!info) continue;
      const row = el('div', '', 'team-role-row');
      const sel = /** @type {HTMLSelectElement} */ (el('select'));
      sel.setAttribute('aria-label', `${info.label} agent`);
      sel.append(new Option(OPTIONAL_ROLES.includes(role) ? 'None' : '(not set)', ''));
      for (const a of data.agents) sel.append(new Option(a.label || a.id, a.id));
      sel.value = info.teamValue ?? '';
      selects[role] = sel;
      const backupSel = /** @type {HTMLSelectElement} */ (el('select'));
      backupSel.setAttribute('aria-label', `${info.label} backup agent`);
      backupSel.append(new Option('(no backup)', ''));
      for (const a of data.agents) backupSel.append(new Option(a.label || a.id, a.id));
      backupSel.value = info.backup ?? '';
      backups[role] = backupSel;
      const policy = info.policy ? `Typical model: ${info.policy.tier} tier, ${info.policy.effort} effort` : '';
      const status = info.pane ? `pane ${info.pane.name || 'open'}: ${info.pane.state}${info.pane.settingsStale ? ' (needs update)' : ''}` : 'no open pane';
      row.append(el('strong', info.label), sel, backupSel,
        el('span', info.agent ? `→ ${info.agent}${info.usedBackup ? ' (backup covering)' : ''}` : '→ unassigned', 'team-resolved'),
        el('span', status, 'team-pane-status'),
        el('span', `Why: ${info.why}${policy ? ` · ${policy}` : ''}`, 'team-why'));
      table.append(row);
    }
    const wf = /** @type {HTMLSelectElement} */ (el('select'));
    wf.setAttribute('aria-label', 'Workflow');
    wf.append(new Option('(default)', ''));
    for (const w of data.workflows) wf.append(new Option(w, w));
    wf.value = data.workflow ?? '';
    const wfRow = el('div', '', 'team-role-row');
    wfRow.append(el('strong', 'Workflow'), wf);
    const header = el('div', '', 'team-role-row');
    header.append(el('strong', 'Role'), el('span', 'Primary agent'), el('span', 'Backup agent'));
    const recommend = btn('Use recommended team', () => {
      const pick = data.recommended;
      if (!pick) return;
      for (const role of ROLES) { selects[role].value = pick.team[role] ?? ''; backups[role].value = pick.backup[role] ?? ''; }
      tell('Recommended team filled in. Review it, then Save to jackalope.toml.');
    });
    recommend.title = 'Fills every role from the agents that are ready: reasoning roles to the strongest, building to Codex, reading to Antigravity, with a backup for each.';
    root.append(recommend, header, table, wfRow);

    // Verify command
    const verifyInput = /** @type {HTMLInputElement} */ (el('input'));
    verifyInput.type = 'text';
    verifyInput.setAttribute('aria-label', 'Verify command');
    verifyInput.placeholder = 'needs a verify command (e.g. npm test)';
    verifyInput.value = (data.verifyCommand ?? []).join(' ');
    const verifyResult = el('span', '', 'team-verify-result');
    const verifyRow = el('div', '', 'team-role-row');
    verifyRow.append(el('strong', 'Verify'), verifyInput, btn('Run now', async () => {
      verifyResult.textContent = 'Running…';
      try {
        const r = await post('tool.teamVerify', { rangeId });
        verifyResult.textContent = `${r.exitCode === 0 ? 'Passed' : `Failed (exit ${r.exitCode})`} at ${new Date(r.at).toLocaleTimeString()}`;
        verifyResult.title = r.output;
      } catch (e) { verifyResult.textContent = ''; err(e); }
    }), verifyResult);
    root.append(verifyRow);

    // Path lists
    /** @type {Record<string, HTMLTextAreaElement>} */ const lists = {};
    for (const [key, label, paths] of /** @type {const} */ ([['ownedPaths', 'Owned paths', data.ownedPaths], ['protectedPaths', 'Protected paths', data.protectedPaths]])) {
      const area = /** @type {HTMLTextAreaElement} */ (el('textarea'));
      area.rows = 4;
      area.setAttribute('aria-label', label);
      area.value = paths.join('\n');
      lists[key] = area;
      const counts = el('ul', '', 'team-path-counts');
      for (const p of paths) {
        const n = data.matchCounts[p] ?? 0;
        counts.append(el('li', `${p}: ${n} match${n === 1 ? '' : 'es'}`, n === 0 && key === 'ownedPaths' ? 'team-zero' : 'team-ok'));
      }
      root.append(el('h4', label), area, counts);
    }
    for (const w of data.warnings) root.append(el('p', w, 'team-error'));
    root.append(findings);

    const actions = el('div', '', 'dialog-actions');
    actions.append(btn('Save to jackalope.toml', async () => {
      const lines = (/** @type {string} */ v) => v.split('\n').map((x) => x.trim()).filter(Boolean);
      const team = Object.fromEntries(ROLES.map((r) => [r, selects[r].value || null]));
      team.backup = Object.fromEntries(ROLES.map((r) => [r, backups[r].value || null]));
      team.workflow = /** @type {any} */ (wf.value || null);
      try {
        const res = await post('tool.teamSave', { rangeId, edits: {
          team,
          verifyCommand: verifyInput.value.trim() ? verifyInput.value.trim().split(/\s+/) : null,
          ownedPaths: lines(lists.ownedPaths.value),
          protectedPaths: lines(lists.protectedPaths.value),
        } });
        tell(res.changed.length ? `Saved. Backup kept. ${res.panesUpdated} open pane(s) updated.` : 'Nothing changed.');
        await render();
      } catch (e) { err(e); }
    }));
    actions.append(btn('Muster team', async () => {
      try {
        const res = await post('tool.muster', { rangeId });
        const gaps = res.missing.length ? ` Open a terminal for: ${res.missing.map((m) => `${m.role} (${m.agent})`).join(', ')}.` : '';
        tell(`${res.briefed.length} agent(s) briefed.${gaps} Now tell the Orchestrator: muster.`);
      } catch (e) { err(e); }
    }));
    root.append(actions);
  }

  root.addEventListener('cancel', () => { if (root.open) root.close(); });
  await render();
  if (!root.open) root.showModal();
}
