// @ts-check
import { renderDiffLines } from './terminal-media.mjs';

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
  const form = /** @type {HTMLFormElement} */ (element('form', '', 'composer race-form'));

  const promptField = element('label', '', 'race-field race-field-prompt');
  promptField.append(element('span', 'Task prompt', 'race-label'));
  const promptInput = /** @type {HTMLTextAreaElement} */ (element('textarea'));
  promptInput.rows = 3;
  promptInput.placeholder = 'Task prompt to run in parallel worktrees...';
  promptInput.setAttribute('aria-label', 'Comparison task prompt');
  promptField.append(promptInput);

  const metaRow = element('div', '', 'race-meta-row');
  const contendersField = element('label', '', 'race-field');
  contendersField.append(element('span', 'Agents', 'race-label'));
  const contendersInput = /** @type {HTMLInputElement} */ (element('input'));
  contendersInput.type = 'text';
  contendersInput.value = 'codex, gemini';
  contendersInput.placeholder = 'codex, gemini';
  contendersInput.setAttribute('aria-label', 'Contender agents');
  contendersField.append(contendersInput);

  const verifyField = element('label', '', 'race-field');
  verifyField.append(element('span', 'Verify command (optional)', 'race-label'));
  const verifyInput = /** @type {HTMLInputElement} */ (element('input'));
  verifyInput.type = 'text';
  verifyInput.placeholder = 'Uses jackalope.toml or e.g. npm test';
  verifyInput.setAttribute('aria-label', 'Verify command');
  verifyField.append(verifyInput);
  metaRow.append(contendersField, verifyField);

  const actionsRow = element('div', '', 'race-actions');
  const runBtn = /** @type {HTMLButtonElement} */ (element('button', 'Run Compare', 'primary'));
  runBtn.type = 'submit';
  actionsRow.append(runBtn);

  form.append(promptField, metaRow, actionsRow);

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
        grid.append(col);
      }
      card.append(grid);
      results.append(card);
    }
  }

  async function refresh() {
    if (!section.isConnected) return;
    const res = await post('race.list', {});
    renderRaces(res?.races ?? []);
  }

  form.addEventListener('submit', (event) => {
    event.preventDefault();
    safe(async () => {
      const prompt = promptInput.value.trim();
      const ids = contendersInput.value.split(',').map((s) => s.trim()).filter(Boolean);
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

  body.append(form, results);
  section.append(body);
  requestAnimationFrame(() => safe(refresh)());
  return { dispose: () => {} };
}
