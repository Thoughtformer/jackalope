// @ts-check

/**
 * @param {{
 *   element: (tag: string, text?: string, className?: string) => HTMLElement,
 *   button: (label: string, onClick: () => any) => HTMLButtonElement,
 *   safe: <T extends (...args: any[]) => any>(fn: T) => (...args: Parameters<T>) => Promise<void>,
 *   tabTitle: (pane: any) => string,
 *   leaves: Map<string, any>,
 *   root: HTMLElement,
 *   getFocused: () => any,
 * }} deps
 */
export function createPaneFinder({ element, button, safe, tabTitle, leaves, root, getFocused }) {
  /** @type {{ leaf: any, bar: HTMLElement, input: HTMLInputElement } | null} */
  let activeFinder = null;

  function close() {
    if (!activeFinder) return;
    activeFinder.leaf?.find?.clear?.();
    activeFinder.bar.remove();
    const prevLeaf = activeFinder.leaf;
    activeFinder = null;
    prevLeaf?.resize?.();
  }

  /** @param {any} pane */
  function open(pane) {
    const leaf = pane && leaves.get(pane.id);
    if (!leaf?.find) return false;
    if (activeFinder && activeFinder.leaf === leaf) {
      activeFinder.input.focus();
      activeFinder.input.select();
      return true;
    }
    close();
    const bar = element('div', '', 'pane-finder');
    const input = document.createElement('input');
    input.type = 'search';
    input.className = 'pane-finder-input';
    input.placeholder = `Find in ${tabTitle(pane)}...`;
    input.setAttribute('aria-label', `Find in ${tabTitle(pane)}`);
    const goBtn = button('Find it!', () => safe(runSearch)());
    goBtn.className = 'pane-finder-go';
    const count = element('span', '', 'pane-finder-count');
    const prevBtn = button('', () => safe(() => step(-1))());
    prevBtn.className = 'icon-button';
    prevBtn.dataset.tip = 'Previous match';
    prevBtn.setAttribute('aria-label', 'Previous match');
    prevBtn.innerHTML = '<svg class="icon" aria-hidden="true"><use href="#icon-up"></use></svg>';
    const nextBtn = button('', () => safe(() => step(1))());
    nextBtn.className = 'icon-button pane-finder-down';
    nextBtn.dataset.tip = 'Next match';
    nextBtn.setAttribute('aria-label', 'Next match');
    nextBtn.innerHTML = '<svg class="icon" aria-hidden="true"><use href="#icon-up"></use></svg>';
    const closeBtn = button('×', close);
    closeBtn.className = 'icon-button';
    closeBtn.dataset.tip = 'Close finder';
    closeBtn.setAttribute('aria-label', 'Close finder');
    bar.append(input, goBtn, count, prevBtn, nextBtn, closeBtn);
    /** @type {any[]} */
    let matches = [];
    let index = -1;
    let lastQuery = '';
    /** @param {number} nextIdx */
    async function jump(nextIdx) {
      if (!matches.length) { count.textContent = '0 / 0'; return; }
      index = ((nextIdx % matches.length) + matches.length) % matches.length;
      count.textContent = `${index + 1} / ${matches.length}`;
      await leaf.find.go(matches[index], matches);
    }
    async function runSearch() {
      const q = input.value.trim();
      if (!q) {
        matches = [];
        index = -1;
        lastQuery = '';
        count.textContent = '';
        leaf.find.clear?.();
        return;
      }
      lastQuery = q;
      count.textContent = '...';
      matches = await leaf.find.search(q) ?? [];
      index = -1;
      await jump(0);
    }
    /** @param {number} delta */
    async function step(delta) {
      if (!matches.length || input.value.trim() !== lastQuery) { await runSearch(); return; }
      await jump(index + delta);
    }
    input.addEventListener('keydown', (event) => {
      if (event.key === 'Escape') { event.preventDefault(); close(); leaf.focus?.(); }
      else if (event.key === 'Enter') {
        event.preventDefault();
        if (input.value.trim() !== lastQuery || !matches.length) safe(runSearch)();
        else safe(() => step(event.shiftKey ? -1 : 1))();
      } else if (event.key === 'ArrowDown') { event.preventDefault(); safe(() => step(1))(); }
      else if (event.key === 'ArrowUp') { event.preventDefault(); safe(() => step(-1))(); }
    });
    const hostHeader = leaf.section.querySelector('.pane-header, .panel-head');
    if (hostHeader) hostHeader.after(bar);
    else leaf.section.prepend(bar);
    activeFinder = { leaf, bar, input };
    leaf.resize?.();
    input.focus();
    return true;
  }

  /** @param {any} targetEl */
  function openFor(targetEl) {
    const view = /** @type {HTMLElement | null} */ (root.closest('.view'));
    if (!view || view.hidden) return false;
    const hitPaneEl = /** @type {HTMLElement | null} */ (targetEl?.closest?.('.workbench-pane[data-pane]'));
    const targetPane = (hitPaneEl?.dataset.pane && leaves.get(hitPaneEl.dataset.pane)?.pane) || getFocused();
    if (!targetPane || !leaves.get(targetPane.id)?.find) return false;
    return open(targetPane);
  }

  return { open, openFor, close };
}
