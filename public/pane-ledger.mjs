// @ts-check
import { renderDiffLines } from './terminal-media.mjs';
import { createGitMissingNotice, showInstallGitDialog } from './agent-dialogs.mjs';

/**
 * @param {{
 *   section: HTMLElement,
 *   element: (tag: string, text?: string, className?: string) => HTMLElement,
 *   button: (label: string, onClick: () => any) => HTMLButtonElement,
 *   safe: <T extends (...args: any[]) => any>(fn: T) => (...args: Parameters<T>) => Promise<void>,
 *   post: (action: string, payload?: any) => Promise<any>,
 * }} deps
 */
export function mountLedgerPane({ section, element, button, safe, post }) {
  const header = section.querySelector('.pane-header');
  const countEl = element('span', 'Session ledger', 'pane-path');
  const reload = button('', () => safe(refresh)());
  reload.className = 'icon-button';
  reload.dataset.tip = 'Refresh ledger';
  reload.setAttribute('aria-label', 'Refresh ledger');
  reload.innerHTML = '<svg class="icon" aria-hidden="true"><use href="#icon-refresh"></use></svg>';
  header?.append(countEl, reload);

  const body = element('div', '', 'ledger-pane-body');
  const controls = element('div', '', 'ledger-controls');
  const searchInput = /** @type {HTMLInputElement} */ (element('input'));
  searchInput.type = 'search';
  searchInput.placeholder = 'Search sessions, agents, outputs...';
  searchInput.setAttribute('aria-label', 'Search session ledger');

  const daysSelect = /** @type {HTMLSelectElement} */ (element('select'));
  daysSelect.setAttribute('aria-label', 'Timeframe');
  for (const [val, label] of [['7', 'Last 7 days'], ['30', 'Last 30 days'], ['0', 'All time']]) {
    const opt = /** @type {HTMLOptionElement} */ (element('option', label));
    opt.value = val;
    daysSelect.append(opt);
  }
  controls.append(searchInput, daysSelect);

  const gitNoticeSlot = element('div', '', 'ledger-git-notice');
  const summaryBar = element('div', '', 'ledger-summary');
  const list = element('div', '', 'ledger-list');

  /** @param {any} data */
  function render(data) {
    const entries = data?.entries ?? [];
    const summary = data?.summary ?? { totalRuns: 0, totalVerified: 0, agents: [] };
    countEl.textContent = `${summary.totalRuns} runs · ${summary.totalVerified} verified`;

    gitNoticeSlot.replaceChildren();
    if (data?.gitAvailable === false) {
      gitNoticeSlot.append(createGitMissingNotice({
        message: "Git isn't installed, so commit history is off. Install Git to turn it on.",
        onInstallGit: async () => {
          await showInstallGitDialog({ post });
          await refresh();
        },
      }));
    }

    summaryBar.replaceChildren();
    if (summary.agents?.length) {
      for (const a of summary.agents) {
        const chip = element('span', `${a.agent}: ${a.verified}/${a.runs} verified (${a.passRate}%)`, 'badge');
        summaryBar.append(chip);
      }
    }

    list.replaceChildren();
    if (!entries.length) {
      list.append(element('p', 'No recorded sessions match this filter yet.', 'muted'));
      return;
    }

    for (const entry of entries) {
      const card = element('details', '', 'ledger-card');
      const sum = element('summary', '', 'ledger-card-summary');
      const statusBadge = element('span', entry.status, 'badge');
      statusBadge.dataset.status = entry.verified ? 'verified' : entry.status;
      sum.append(
        statusBadge,
        element('strong', entry.agent),
        element('span', entry.title, 'ledger-title'),
        element('span', new Date(entry.timestamp).toLocaleString(), 'ledger-time'),
      );
      card.append(sum);

      const replay = element('div', '', 'ledger-replay');
      if (entry.tokensIn || entry.tokensOut) {
        replay.append(element('p', `Tokens: ${entry.tokensIn} in / ${entry.tokensOut} out`, 'muted'));
      }
      if (entry.output) {
        replay.append(element('pre', entry.output, 'tools-body ledger-output'));
      }
      if (entry.verifyOutput) {
        replay.append(element('pre', entry.verifyOutput, 'tools-body ledger-output'));
      }
      if (entry.diff) {
        const diffEl = element('pre', '', 'tools-body ledger-output');
        renderDiffLines(diffEl, entry.diff);
        replay.append(diffEl);
      }
      card.append(replay);
      list.append(card);
    }
  }

  async function refresh() {
    if (!section.isConnected) return;
    const days = Number(daysSelect.value) || 0;
    const data = await post('ledger.timeline', { query: searchInput.value.trim(), days });
    render(data);
  }

  /** @type {ReturnType<typeof setTimeout> | undefined} */
  let debounce;
  searchInput.addEventListener('input', () => {
    clearTimeout(debounce);
    debounce = setTimeout(() => safe(refresh)(), 200);
  });
  daysSelect.addEventListener('change', () => safe(refresh)());

  body.append(controls, gitNoticeSlot, summaryBar, list);
  section.append(body);
  const onGitChanged = () => { void safe(refresh)(); };
  window.addEventListener('jackalope:git-changed', onGitChanged);
  requestAnimationFrame(() => safe(refresh)());
  return {
    dispose: () => {
      clearTimeout(debounce);
      window.removeEventListener('jackalope:git-changed', onGitChanged);
    },
  };
}
