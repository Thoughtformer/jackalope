// @ts-check
import {
  changeStatusKind,
  fileCategory,
  findTextOffsets,
  renderDiffLines,
  selectTextareaMatch,
  showFileItemMenu,
} from './terminal-media.mjs';
import { createGitMissingNotice, showInstallGitDialog } from './agent-dialogs.mjs';

/**
 * @typedef {{
 *   path: string,
 *   status: string,
 *   owner?: string,
 *   firstSeen?: string | number,
 *   jobId?: string,
 * }} ChangeEntry
 */

/**
 * @param {ChangeEntry[]} changes
 * @param {boolean} newestAtBottom
 * @returns {ChangeEntry[]}
 */
export function sortChanges(changes, newestAtBottom) {
  /** @param {string | number | undefined} value */
  const toMs = (value) => (typeof value === 'number' && Number.isFinite(value) ? value : Date.parse(String(value ?? '')) || 0);
  return [...changes].sort((a, b) => {
    const diff = toMs(a.firstSeen) - toMs(b.firstSeen);
    return newestAtBottom ? diff : -diff;
  });
}

/**
 * @param {{
 *   section: HTMLElement,
 *   rangeId: string,
 *   element: (tag: string, text?: string, className?: string) => HTMLElement,
 *   button: (label: string, onClick: () => any) => HTMLButtonElement,
 *   safe: <T extends (...args: any[]) => any>(fn: T) => (...args: Parameters<T>) => Promise<void>,
 *   post: (action: string, payload?: any) => Promise<any>,
 *   tell: (message: string, isError?: boolean) => void,
 *   openLogEditor: (change: ChangeEntry) => Promise<void>,
 *   startVersionHistory: (post: any, rangeId: string) => Promise<any>,
 *   versionHistoryMessage: string,
 * }} deps
 */
export function mountChangesPane({
  section,
  rangeId,
  element,
  button,
  safe,
  post,
  tell,
  openLogEditor,
  startVersionHistory,
  versionHistoryMessage,
}) {
  const header = section.querySelector('.pane-header');
  const spacer = element('span', '', 'pane-path');
  let newestAtBottom = true;
  /** @type {ChangeEntry[]} */
  let lastChanges = [];
  let lastSignature = '';
  const sortBtn = button('', () => {
    newestAtBottom = !newestAtBottom;
    updateSortLabel();
    renderList(lastChanges, true);
  });
  sortBtn.className = 'icon-button';
  sortBtn.innerHTML = '<svg class="icon" aria-hidden="true"><use href="#icon-sort"></use></svg>';
  function updateSortLabel() {
    const label = newestAtBottom ? 'Sort: oldest to newest' : 'Sort: newest to oldest';
    sortBtn.dataset.tip = label;
    sortBtn.setAttribute('aria-label', label);
  }
  updateSortLabel();
  const reload = button('', () => safe(refresh)());
  reload.className = 'icon-button';
  reload.dataset.tip = 'refresh';
  reload.setAttribute('aria-label', 'refresh');
  reload.innerHTML = '<svg class="icon" aria-hidden="true"><use href="#icon-refresh"></use></svg>';
  header?.append(spacer, sortBtn, reload);
  const list = element('div', '', 'scroll-list');

  /**
   * @param {ChangeEntry[]} changes
   * @param {boolean} [forceScroll]
   */
  function renderList(changes, forceScroll = false) {
    const prevScroll = list.scrollTop;
    const ordered = sortChanges(changes, newestAtBottom);
    const signature = ordered.map((c) => `${c.status}|${c.path}|${c.firstSeen}`).join('\n');
    const changed = signature !== lastSignature;
    lastSignature = signature;
    list.replaceChildren();
    if (!ordered.length) {
      list.append(element('p', 'No uncommitted changes.', 'muted'));
      return;
    }
    for (const change of ordered) {
      const row = button('', async () => {
        await openLogEditor(change);
      });
      row.classList.add('change-row');
      row.addEventListener('contextmenu', (event) => {
        showFileItemMenu(event, {
          path: change.path,
          name: change.path.split('/').pop(),
          rangeId,
          jobId: change.jobId,
          deleted: String(change.status).includes('D'),
          post,
          tell,
        });
      });
      const badge = element('span', change.status, 'change-status');
      badge.dataset.status = changeStatusKind(change.status);
      const filePath = element('span', change.path, 'change-path');
      const meta = element('span', ` · ${change.owner} · ${new Date(change.firstSeen ?? 0).toLocaleString()}`, 'change-meta');
      row.append(badge, ' ', filePath, meta);
      list.append(row);
    }
    if (newestAtBottom) {
      list.scrollTop = (changed || forceScroll) ? list.scrollHeight : prevScroll;
    } else {
      list.scrollTop = forceScroll ? 0 : prevScroll;
    }
  }

  let pending = false;
  async function refresh() {
    if (pending || !section.isConnected || !section.getClientRects().length) return;
    pending = true;
    try {
      const result = await post('tool.changes', { rangeId });
      if (!result.repository) {
        lastChanges = [];
        lastSignature = '';
        list.replaceChildren();
        if (result.gitAvailable === false) {
          list.append(createGitMissingNotice({
            message: result.gitError || "Git isn't installed, so change tracking is off. Install Git to turn it on.",
            onInstallGit: async () => {
              await showInstallGitDialog({ post, tell });
              await refresh();
            },
          }));
        } else {
          list.append(element('p', result.gitError || versionHistoryMessage));
          if (!result.gitError) {
            const start = button('Start version history', async () => {
              start.disabled = true;
              try {
                const result = await startVersionHistory(post, rangeId);
                await refresh();
                if (result?.excluded?.length) tell(`Excluded from version history: ${result.excluded.slice(0, 5).join(', ')}${result.excluded.length > 5 ? ` and ${result.excluded.length - 5} more` : ''}`);
              }
              finally { start.disabled = false; }
            });
            list.append(start);
          }
        }
      } else {
        lastChanges = result.changes;
        renderList(lastChanges, false);
      }
    } finally { pending = false; }
  }

  section.append(list);
  const onGitChanged = () => { void safe(refresh)(); };
  window.addEventListener('jackalope:git-changed', onGitChanged);
  const timer = setInterval(() => safe(refresh)(), 3000);
  requestAnimationFrame(() => safe(refresh)());

  const find = {
    /** @param {string} query */
    search(query) {
      const needle = query.toLowerCase();
      const rows = [...list.querySelectorAll('.change-row')];
      /** @type {Element[]} */
      const hits = [];
      for (const row of rows) {
        const matched = (row.textContent || '').toLowerCase().includes(needle);
        row.classList.toggle('pane-find-hit', matched);
        row.classList.remove('pane-find-current');
        if (matched) hits.push(row);
      }
      return hits;
    },
    /**
     * @param {Element | undefined} row
     * @param {Element[]} all
     */
    go(row, all) {
      for (const item of all) item.classList.toggle('pane-find-current', item === row);
      row?.scrollIntoView({ block: 'nearest' });
    },
    clear() {
      for (const row of list.querySelectorAll('.change-row')) row.classList.remove('pane-find-hit', 'pane-find-current');
    },
  };

  return {
    find,
    dispose: () => {
      clearInterval(timer);
      window.removeEventListener('jackalope:git-changed', onGitChanged);
    },
  };
}

/**
 * @param {{
 *   section: HTMLElement,
 *   rangeId: string,
 *   element: (tag: string, text?: string, className?: string) => HTMLElement,
 *   button: (label: string, onClick: () => any) => HTMLButtonElement,
 *   safe: <T extends (...args: any[]) => any>(fn: T) => (...args: Parameters<T>) => Promise<void>,
 *   post: (action: string, payload?: any) => Promise<any>,
 *   commitIcon: (btn: HTMLButtonElement) => void,
 *   startVersionHistory: (post: any, rangeId: string) => Promise<any>,
 *   versionHistoryMessage: string,
 * }} deps
 */
export function mountLogEditorPane({
  section,
  rangeId,
  element,
  button,
  safe,
  post,
  commitIcon,
  startVersionHistory,
  versionHistoryMessage,
}) {
  const onramp = element('div');
  const detail = element('pre', '', 'tools-body');
  const editor = /** @type {HTMLTextAreaElement} */ (element('textarea', '', 'editor log-editor-content'));
  const header = section.querySelector('.pane-header');
  const count = element('span', '', 'pane-path');
  let editorExpanded = false;
  const editToggle = button('', () => setEditorExpanded(!editorExpanded, true));
  editToggle.className = 'icon-button log-editor-toggle';
  editToggle.innerHTML = '<svg class="icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M12 20h9"></path><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z"></path></svg>';
  /**
   * @param {boolean} expanded
   * @param {boolean} [focus]
   */
  function setEditorExpanded(expanded, focus = false) {
    editorExpanded = expanded && !editor.disabled;
    editor.hidden = !editorExpanded;
    editToggle.setAttribute('aria-pressed', String(editorExpanded));
    const tip = editorExpanded ? 'Hide editor' : 'Edit file';
    editToggle.dataset.tip = tip;
    editToggle.setAttribute('aria-label', tip);
    if (editorExpanded && focus) editor.focus();
  }
  const save = button('', () => safe(async () => { await saveEdit(); await refresh(); })());
  const commit = button('', () => safe(commitChanges)());
  const reload = button('', () => safe(refresh)());
  reload.className = 'icon-button';
  reload.dataset.tip = 'Refresh';
  reload.setAttribute('aria-label', 'Refresh');
  reload.innerHTML = '<svg class="icon" aria-hidden="true"><use href="#icon-refresh"></use></svg>';
  save.className = 'icon-button';
  save.dataset.tip = 'Save';
  save.setAttribute('aria-label', 'Save');
  save.innerHTML = '<svg class="icon" aria-hidden="true"><use href="#icon-save"></use></svg>';
  commitIcon(commit);
  header?.append(count, editToggle, reload, save, commit);
  editor.setAttribute('aria-label', 'File content');
  editor.disabled = true;
  editor.hidden = true;
  editToggle.disabled = true;
  setEditorExpanded(false);
  /** @type {ChangeEntry | undefined} */
  let selected;
  let dirty = false;
  /** @type {ChangeEntry[]} */
  let changes = [];
  let repository = false;
  let lastDiffText = '';
  let pending = false;
  save.disabled = true;
  commit.disabled = true;
  editor.addEventListener('input', () => { dirty = true; save.disabled = false; });

  async function saveEdit() {
    if (!dirty || !selected) return;
    const text = editor.value;
    await post('tool.write', { rangeId, path: selected.path, jobId: selected.jobId, text });
    if (editor.value === text) { dirty = false; save.disabled = true; }
  }

  async function commitChanges() {
    const paths = changes.filter((change) => !change.jobId).map((change) => change.path);
    if (!paths.length) return;
    const message = prompt('Add a commit message (optional)', '');
    if (message === null) return;
    commit.disabled = true;
    try {
      await saveEdit();
      if (dirty) throw new Error('Save the latest edit before committing');
      await post('git.commit', { rangeId, paths, message: message.trim() || `Update ${paths[0].split('/').at(-1)}` });
      await refresh();
    } finally { commit.disabled = !repository || !changes.some((change) => !change.jobId); }
  }

  /** @param {ChangeEntry} change */
  async function selectChange(change) {
    if (dirty && !confirm('Discard the unsaved edit?')) return;
    selected = change;
    count.textContent = change.path;
    count.dataset.fileKind = fileCategory(change.path, false);
    dirty = false;
    save.disabled = true;
    editor.disabled = true;
    editor.value = '';
    editor.hidden = true;
    editToggle.disabled = true;
    detail.textContent = '';
    let file;
    if (!String(change.status).includes('D')) {
      try {
        file = await post('tool.read', { path: change.path, jobId: change.jobId, rangeId });
      } catch (error) {
        if (selected !== change) return;
        const message = error instanceof Error ? error.message : String(error);
        if (!message.includes('This file contains binary data')) throw error;
        detail.textContent = `${change.path}\nBinary file — preview not available.`;
        setEditorExpanded(false);
        return;
      }
      if (selected !== change) return;
    }
    const result = await post('tool.diff', { path: change.path, jobId: change.jobId, rangeId });
    if (selected !== change) return;
    if (/^Binary files .+ differ$/m.test(result.text) || /^GIT binary patch$/m.test(result.text)) {
      detail.textContent = `${change.path}\nBinary file — preview not available.`;
      setEditorExpanded(false);
      return;
    }
    lastDiffText = result.text + (result.truncated ? '\n[Diff truncated]' : '');
    renderDiffLines(detail, lastDiffText);
    if (file) {
      editor.value = file.text;
      editor.disabled = false;
      editToggle.disabled = false;
      setEditorExpanded(editorExpanded);
    } else {
      setEditorExpanded(false);
    }
  }

  async function refresh() {
    if (pending || !section.isConnected || !section.getClientRects().length) return;
    pending = true;
    try {
      const result = await post('tool.changes', { rangeId });
      repository = result.repository;
      changes = result.changes;
      save.hidden = commit.hidden = editToggle.hidden = !repository;
      commit.disabled = !repository || !changes.some((change) => !change.jobId);
      onramp.replaceChildren();
      if (!result.repository) {
        detail.textContent = '';
        editor.disabled = true;
        if (result.gitAvailable === false) {
          onramp.append(createGitMissingNotice({
            message: result.gitError || "Git isn't installed, so change tracking is off. Install Git to turn it on.",
            onInstallGit: async () => {
              await showInstallGitDialog({ post });
              await refresh();
            },
          }));
        } else {
          onramp.append(element('p', result.gitError || versionHistoryMessage));
          if (!result.gitError) {
            const start = button('Start version history', async () => {
              start.disabled = true;
              try {
                const result = await startVersionHistory(post, rangeId);
                await refresh();
                if (result?.excluded?.length) onramp.prepend(element('p', `Excluded from version history: ${result.excluded.slice(0, 5).join(', ')}${result.excluded.length > 5 ? ` and ${result.excluded.length - 5} more` : ''}`));
              } finally {
                start.disabled = false;
              }
            });
            onramp.append(start);
          }
        }
      }
    } finally { pending = false; }
  }

  const logFinder = {
    /** @param {string} query */
    search(query) {
      const diffMarks = lastDiffText ? renderDiffLines(detail, lastDiffText, query) : [];
      /** @type {Array<{ kind: 'diff', el: Element } | { kind: 'editor', start: number, end: number }>} */
      const hits = diffMarks.map((el) => ({ kind: 'diff', el }));
      if (!editor.hidden && editor.value) {
        for (const range of findTextOffsets(editor.value, query)) hits.push({ kind: 'editor', ...range });
      }
      return hits;
    },
    /**
     * @param {{ kind: 'diff', el: Element } | { kind: 'editor', start: number, end: number } | undefined} match
     * @param {Array<{ kind: 'diff', el: Element } | { kind: 'editor', start: number, end: number }>} all
     */
    go(match, all) {
      for (const item of all) if (item.kind === 'diff') item.el.classList.toggle('find-mark-current', item === match);
      if (!match) return;
      if (match.kind === 'diff') {
        match.el.scrollIntoView({ block: 'nearest' });
      } else {
        if (editor.hidden && !editor.disabled) setEditorExpanded(true);
        selectTextareaMatch(editor, match.start, match.end);
      }
    },
    clear() {
      if (lastDiffText) renderDiffLines(detail, lastDiffText);
    },
  };

  section.append(onramp, detail, editor);
  detail.textContent = 'Select a file in Changes to inspect its diff and edit.';
  const onGitChanged = () => { void safe(refresh)(); };
  window.addEventListener('jackalope:git-changed', onGitChanged);
  requestAnimationFrame(() => safe(refresh)());
  return { openChange: selectChange, find: logFinder, dispose: () => window.removeEventListener('jackalope:git-changed', onGitChanged) };
}
