// @ts-check
import { renderDiffLines } from './terminal-media.mjs';
import { createGitMissingNotice, showInstallGitDialog } from './agent-dialogs.mjs';
import { NO_AGENT_DETECTED_NOTE, hasDetectedAgent } from './guided-setup-logic.mjs';

/**
 * @typedef {{
 *   ok: boolean | null,
 *   exitCode: number | null,
 *   durationMs: number | null,
 *   text: string | null,
 *   needsInput: boolean | null,
 *   quotaLimited: boolean | null,
 * }} RunDiagnostics
 */

/**
 * @param {{
 *   section: HTMLElement,
 *   element: (tag: string, text?: string, className?: string) => HTMLElement,
 *   button: (label: string, onClick: () => any) => HTMLButtonElement,
 *   safe: <T extends (...args: any[]) => any>(fn: T) => (...args: Parameters<T>) => Promise<void>,
 *   post: (action: string, payload?: any) => Promise<any>,
 *   tell: (message: string, isError?: boolean) => void,
 * }} deps
 */
export function mountRacePane({ section, element, button, safe, post, tell }) {
  const header = section.querySelector('.pane-header');
  const statusEl = element('span', 'Parallel worktree compare', 'pane-path');
  const reload = button('', () => safe(refresh)());
  reload.className = 'icon-button';
  reload.dataset.tip = 'Refresh comparisons';
  reload.setAttribute('aria-label', 'Refresh comparisons');
  reload.innerHTML = '<svg class="icon" aria-hidden="true"><use href="#icon-refresh"></use></svg>';
  header?.append(statusEl, reload);

  const body = element('div', '', 'race-pane-body');
  const gitNoticeSlot = element('div', '', 'race-git-notice');
  const form = /** @type {HTMLFormElement} */ (element('form', '', 'composer race-form'));

  const promptField = element('label', '', 'race-field race-field-prompt');
  promptField.append(element('span', 'Task prompt', 'race-label'));
  const promptInput = /** @type {HTMLTextAreaElement} */ (element('textarea'));
  promptInput.rows = 3;
  promptInput.placeholder = 'Task prompt to run in parallel worktrees...';
  promptInput.setAttribute('aria-label', 'Comparison task prompt');
  promptField.append(promptInput);

  const fallbackAgents = [
    { id: 'codex', label: 'Codex', executable: true, workspaceWrite: true },
    { id: 'agy', label: 'Antigravity (agy)', executable: true, workspaceWrite: true },
  ];

  const agentsSection = element('div', '', 'race-field');
  agentsSection.append(element('span', 'Agents (pick 2–4)', 'race-label'));
  const agentRow = element('div', '', 'race-agents-row');
  /** @type {HTMLSelectElement[]} */
  const agentSelects = [0, 1, 2, 3].map((slot) => {
    const sel = /** @type {HTMLSelectElement} */ (element('select'));
    sel.setAttribute('aria-label', `Agent ${slot + 1}`);
    agentRow.append(sel);
    return sel;
  });
  const qualifyNote = element('p', '', 'muted race-qualify-note');
  qualifyNote.hidden = true;
  agentsSection.append(agentRow, qualifyNote);

  /** @param {Array<{ id: string, label?: string, executable?: boolean, workspaceWrite?: boolean }>} agents */
  function populateAgentSelects(agents) {
    const eligible = agents.filter((a) => a.executable && a.workspaceWrite);
    if (eligible.length < 2) {
      qualifyNote.textContent = 'Fewer than two agents have an executable workspace-write headless adapter. Enable additional agents in GUIDE §5.2.';
      qualifyNote.hidden = false;
    } else {
      qualifyNote.textContent = '';
      qualifyNote.hidden = true;
    }
    const defaults = [eligible[0]?.id || '', eligible[1]?.id || '', '', ''];
    agentSelects.forEach((sel, slot) => {
      const prev = sel.value || defaults[slot];
      sel.replaceChildren();
      if (slot >= 2) {
        const none = /** @type {HTMLOptionElement} */ (element('option', `Agent ${slot + 1}: None`));
        none.value = '';
        sel.append(none);
      }
      for (const a of eligible) {
        const opt = /** @type {HTMLOptionElement} */ (element('option', a.label || a.id));
        opt.value = a.id;
        sel.append(opt);
      }
      if ([...sel.options].some((o) => o.value === prev)) sel.value = prev;
      else if (slot < 2 && sel.options[slot]) sel.value = sel.options[slot].value;
      else sel.value = '';
    });
  }
  populateAgentSelects(fallbackAgents);

  const verifyField = element('label', '', 'race-field');
  verifyField.append(element('span', 'Verify command (optional — overrides jackalope.toml)', 'race-label'));
  const verifyInput = /** @type {HTMLInputElement} */ (element('input'));
  verifyInput.type = 'text';
  verifyInput.placeholder = 'Blank = use jackalope.toml, or type e.g. npm test / pytest / cargo test';
  verifyInput.setAttribute('aria-label', 'Verify command');
  verifyField.append(verifyInput);

  const actionsRow = element('div', '', 'race-actions');
  const runBtn = /** @type {HTMLButtonElement} */ (element('button', 'Run Compare', 'primary'));
  runBtn.type = 'submit';
  actionsRow.append(runBtn);

  form.append(promptField, agentsSection, verifyField, actionsRow);

  const results = element('div', '', 'race-results');

  /** @param {any[]} races */
  function renderRaces(races) {
    results.replaceChildren();
    if (!races.length) {
      results.append(element('p', 'Dispatch a task to 2–4 agents in isolated Git worktrees and compare diffs side by side.', 'muted'));
      return;
    }
    for (const race of [...races].reverse()) {
      const card = element('section', '', 'race-card');
      const cardHead = element('div', '', 'race-card-head');
      cardHead.append(
        element('strong', race.prompt),
        element('span', race.status === 'applied' ? `Winner applied: ${race.winnerId}` : race.status, 'badge'),
      );
      if (race.status !== 'applied') {
        cardHead.append(button('Discard', () => safe(async () => {
          await post('race.discard', { raceId: race.id });
          tell('Comparison worktrees discarded.');
          await refresh();
        })()));
      }
      card.append(cardHead);

      const grid = element('div', '', 'race-grid');
      for (const c of race.contenders) {
        const col = element('article', '', 'race-col');
        const colHead = element('div', '', 'race-col-head');
        colHead.append(element('b', c.label));
        if (c.verify) {
          const vBadge = element('span', c.verify.passed ? 'VERIFY PASS' : `VERIFY FAIL (${c.verify.exitCode})`, 'badge');
          vBadge.dataset.status = c.verify.passed ? 'verified' : 'failed';
          colHead.append(vBadge);
        }
        if (race.status === 'ready') {
          const keepBtn = button('Keep this one', () => safe(async () => {
            await post('race.keep', { raceId: race.id, contenderId: c.id });
            tell(`Applied ${c.label} changes to workspace.`);
            await refresh();
          })());
          keepBtn.className = 'primary';
          keepBtn.disabled = !c.hasChanges;
          colHead.append(keepBtn);
        }
        col.append(colHead);
        if (c.error) col.append(element('p', c.error, 'muted'));
        if (c.stat) col.append(element('pre', c.stat, 'race-stat'));
        const diffPre = element('pre', '', 'tools-body race-diff');
        if (c.diff) renderDiffLines(diffPre, c.diff + (c.truncated ? '\n[Diff truncated]' : ''));
        else diffPre.textContent = 'No file changes.';
        col.append(diffPre);

        const diagnostics = /** @type {RunDiagnostics | null | undefined} */ (c.diagnostics);
        if (!c.diff && diagnostics?.text) {
          col.append(element('p', 'Agent finished without editing files; open Agent output to see its reply.', 'race-stat'));
        }
        const output = element('details');
        const status = [
          diagnostics?.ok == null ? 'Run status unavailable' : diagnostics.ok ? 'Run succeeded' : 'Run failed',
          'Exit code: ' + (diagnostics?.exitCode ?? 'unknown'),
          'Duration: ' + (diagnostics?.durationMs == null ? 'unknown' : diagnostics.durationMs + ' ms'),
          'Needs sign-in or input: ' + (diagnostics?.needsInput == null ? 'unknown' : diagnostics.needsInput ? 'yes' : 'no'),
          'Quota limited: ' + (diagnostics?.quotaLimited == null ? 'unknown' : diagnostics.quotaLimited ? 'yes' : 'no'),
        ];
        output.append(
          element('summary', 'Agent output', 'race-stat'),
          element('p', status.join(' · '), 'race-stat'),
          element('pre', diagnostics?.text || 'No agent reply available.', 'tools-body race-diff'),
        );
        col.append(output);
        grid.append(col);
      }
      card.append(grid);
      results.append(card);
    }
  }

  async function refresh() {
    if (!section.isConnected) return;
    const [res, agentsRes] = await Promise.all([
      post('race.list', {}),
      post('agents.list', {}).catch(() => null),
    ]);
    const gitMissing = res?.gitAvailable === false;
    const noAgents = Array.isArray(agentsRes?.agents) && !hasDetectedAgent(agentsRes.agents);
    gitNoticeSlot.replaceChildren();
    if (gitMissing) {
      gitNoticeSlot.append(createGitMissingNotice({
        message: "Git isn't installed, so side-by-side Compare is off. Install Git to turn it on.",
        onInstallGit: async () => {
          await showInstallGitDialog({ post, tell });
          await refresh();
        },
      }));
    } else if (noAgents) {
      gitNoticeSlot.append(element('p', NO_AGENT_DETECTED_NOTE, 'no-agent-note'));
    }
    runBtn.disabled = gitMissing || noAgents;
    form.classList.toggle('is-agent-disabled', noAgents);
    if (Array.isArray(agentsRes?.agents)) populateAgentSelects(agentsRes.agents);
    renderRaces(res?.races ?? []);
  }

  form.addEventListener('submit', (event) => {
    event.preventDefault();
    safe(async () => {
      const prompt = promptInput.value.trim();
      const ids = agentSelects.map((sel) => sel.value).filter(Boolean);
      const verifyRaw = verifyInput.value.trim();
      const verifyArgs = verifyRaw ? verifyRaw.split(/\s+/).filter(Boolean) : undefined;
      runBtn.disabled = true;
      statusEl.textContent = 'Running parallel worktrees...';
      try {
        await post('race.start', {
          prompt,
          contenders: ids.map((id, idx) => ({ id: `${id}-${idx + 1}`, providerId: id, label: id })),
          verifyArgs,
        });
        statusEl.textContent = 'Comparison ready';
        await refresh();
      } finally {
        runBtn.disabled = false;
      }
    })();
  });

  body.append(gitNoticeSlot, form, results);
  section.append(body);
  const onGitChanged = () => { void safe(refresh)(); };
  window.addEventListener('jackalope:git-changed', onGitChanged);
  window.addEventListener('jackalope:agents-changed', onGitChanged);
  requestAnimationFrame(() => safe(refresh)());
  return {
    dispose: () => {
      window.removeEventListener('jackalope:git-changed', onGitChanged);
      window.removeEventListener('jackalope:agents-changed', onGitChanged);
    },
  };
}
