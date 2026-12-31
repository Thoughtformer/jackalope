// @ts-check
import { fileCategory, openInExplorer, showFileItemMenu } from './terminal-media.mjs';

/** @param {HTMLButtonElement} control */
export function commitIcon(control) {
  control.className = 'icon-button';
  control.dataset.tip = 'Commit';
  control.setAttribute('aria-label', 'Commit');
  control.innerHTML = '<svg class="icon" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="3"></circle><path d="M3 12h6m6 0h6"></path></svg>';
}

/**
 * @param {{
 *   $: (id: string) => any,
 *   button: (label: string, onClick: (event: MouseEvent) => any) => HTMLButtonElement,
 *   item: (tag: string, text?: string, className?: string) => HTMLElement,
 *   post: (action: string, payload?: any) => Promise<any>,
 *   tell: (message: string, isError?: boolean) => void,
 *   showEditor: () => void,
 * }} deps
 */
export function createWorkbenchUi({ $, button, item, post, tell, showEditor }) {
  /** @type {string | undefined} */
  let rangeId;
  /** @type {any} */
  let filesPane;
  /** @type {(() => void) | undefined} */
  let saveFilesPane;
  let folder = '';
  /** @type {Map<string, { paths: string[], index: number }>} */
  const histories = new Map();
  const history = () => {
    const key = $('file-list').closest('.workbench-pane')?.dataset.pane ?? rangeId ?? '';
    let state = histories.get(key);
    if (!state) {
      state = { paths: [], index: -1 };
      histories.set(key, state);
    }
    return state;
  };
  /** @type {Map<string, { file: string, fileJobId?: string, text: string, edited: boolean, folder: string, previewPath: string }>} */
  const drafts = new Map();
  let file = '';
  /** @type {string | undefined} */
  let fileJobId;
  let edited = false;
  /** @type {any} */
  let preview;
  /** @type {HTMLElement} */
  const fileList = $('file-list');
  /** @type {HTMLIFrameElement} */
  const frame = $('preview-frame');
  /** @type {HTMLTextAreaElement} */
  const editor = $('editor');
  const editorCommit = button('', () => safe(async () => {
    if (!file || fileJobId) return;
    const id = rangeId;
    const path = file;
    const message = prompt('Add a commit message (optional)', '');
    if (message === null) return;
    if (edited) await saveFile();
    if (id !== rangeId || path !== file) return;
    await post('git.commit', { rangeId: id, paths: [path], message: message.trim() || `Update ${path.split('/').at(-1)}` });
    tell('File committed.');
  }));
  commitIcon(editorCommit);
  editorCommit.id = 'commit-file';
  editorCommit.hidden = true;
  $('save-file').after(editorCommit);

  /** @param {() => Promise<any> | any} fn */
  async function safe(fn) {
    try {
      return await fn();
    } catch (error) {
      tell(error instanceof Error ? error.message : String(error), true);
      return null;
    }
  }

  const explorerPanel = /** @type {any} */ (fileList.closest('.explorer'));
  if (explorerPanel) {
    /** @param {string} targetPath */
    explorerPanel._revealFilePath = async (targetPath) => {
      const parts = String(targetPath).split('/').filter(Boolean);
      const expanded = new Set(filesPane?.openFolders ?? []);
      let acc = '';
      for (let i = 0; i < parts.length - 1; i++) {
        acc = acc ? `${acc}/${parts[i]}` : parts[i];
        expanded.add(acc);
      }
      if (filesPane) { filesPane.openFolders = [...expanded]; saveFilesPane?.(); }
      await list('', rangeId);
      return [...fileList.querySelectorAll('.file-tree-row')].find((el) => /** @type {HTMLElement} */ (el).dataset.filePath === targetPath) ?? null;
    };
  }

  /**
   * @param {string} [path]
   * @param {string | undefined} [id]
   * @param {number | undefined} [targetIndex]
   */
  async function list(path = folder, id = rangeId, targetIndex) {
    const result = await post('tool.files', { path, rangeId: id });
    if (id !== rangeId) return;
    folder = result.path;
    $('file-location').textContent = result.workspace + (folder ? '/' + folder : '');
    const state = history();
    if (targetIndex !== undefined) state.index = targetIndex;
    else if (state.paths[state.index] !== folder) {
      state.paths = state.paths.slice(0, state.index + 1);
      state.paths.push(folder);
      state.index = state.paths.length - 1;
    }
    $('files-back').disabled = state.index <= 0;
    $('files-forward').disabled = state.index >= state.paths.length - 1;
    $('files-up').disabled = !folder;
    fileList.replaceChildren();
    const changed = await post('tool.changes', { rangeId: id });
    if (id !== rangeId) return;
    /** @type {string[]} */
    const paths = changed.changes.filter((/** @type {any} */ change) => !change.jobId).map((/** @type {any} */ change) => change.path);

    /**
     * @param {Array<{ name: string, path: string, kind: string }>} entries
     * @param {HTMLElement} container
     */
    async function appendEntries(entries, container) {
      for (const entry of entries) {
        const row = item('li');
        const isDirectory = entry.kind === 'directory';
        const open = filesPane?.openFolders?.includes(entry.path);
        const marked = paths.some((p) => p === entry.path || p.startsWith(entry.path + '/'));
        /** @type {ReturnType<typeof setTimeout> | undefined} */
        let clickTimer;
        const control = button('', (event) => {
          if (!isDirectory) { safe(() => openFile(entry.path)); return; }
          if (event.detail > 1) return;
          clearTimeout(clickTimer);
          clickTimer = setTimeout(() => safe(async () => {
            const expanded = new Set(filesPane?.openFolders ?? []);
            if (expanded.has(entry.path)) expanded.delete(entry.path); else expanded.add(entry.path);
            if (filesPane) { filesPane.openFolders = [...expanded]; saveFilesPane?.(); }
            await list(folder, id);
          }), 300);
        });
        control.classList.add('file-tree-row');
        control.dataset.fileKind = fileCategory(entry.name, isDirectory);
        control.dataset.filePath = entry.path;
        if (isDirectory) {
          control.setAttribute('aria-expanded', String(Boolean(open)));
          control.addEventListener('dblclick', (event) => { clearTimeout(clickTimer); event.preventDefault(); safe(() => list(entry.path, id)); });
        }
        const chevron = item('span', isDirectory ? (open ? '▾' : '▸') : '', 'file-chevron');
        control.append(chevron);
        if (isDirectory) {
          const icon = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
          icon.setAttribute('viewBox', '0 0 24 24');
          icon.setAttribute('aria-hidden', 'true');
          icon.classList.add('file-icon');
          const shape = document.createElementNS('http://www.w3.org/2000/svg', 'path');
          shape.setAttribute('d', 'M3 6h7l2 2h9v11H3Z');
          icon.append(shape);
          control.append(icon);
        }
        control.append(item('span', (marked ? '• ' : '') + entry.name));
        control.draggable = true;
        control.addEventListener('dragstart', (event) => {
          event.dataTransfer?.setData('application/x-jackalope-file', entry.path);
          event.dataTransfer?.setData('text/plain', entry.path);
        });
        control.addEventListener('contextmenu', (event) => {
          showFileItemMenu(event, { path: entry.path, name: entry.name, rangeId: id, post, tell });
        });
        row.append(control);
        container.append(row);
        if (isDirectory && open) {
          const loaded = await post('tool.files', { path: entry.path, rangeId: id });
          if (id !== rangeId) return;
          const nested = item('ul', '', 'plain-list file-tree-children');
          row.append(nested);
          await appendEntries(loaded.entries, nested);
        }
      }
    }
    await appendEntries(result.entries, fileList);
  }

  /**
   * @param {string} path
   * @param {string} [jobId]
   */
  async function read(path, jobId) {
    if (edited && !confirm('Discard the unsaved edit?')) return;
    const id = rangeId;
    const selected = await post('tool.read', { path, rangeId: id, jobId });
    if (id !== rangeId) return;
    file = selected.path;
    fileJobId = jobId;
    edited = false;
    editor.disabled = false;
    editor.value = selected.text;
    $('editor-location').textContent = jobId ? `${file} (worktree)` : file;
    $('editor-location').dataset.fileKind = fileCategory(file, false);
    $('save-file').disabled = true;
    editorCommit.disabled = Boolean(jobId);
    $('preview-path').value = file;
    const changes = await post('tool.changes', { rangeId: id });
    if (id === rangeId) editorCommit.hidden = !changes.repository;
    return true;
  }

  /**
   * @param {string} path
   * @param {string} [jobId]
   */
  async function openFile(path, jobId) {
    if (await read(path, jobId)) showEditor();
  }

  /** @param {File} blob */
  function fileBytes(blob) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result).split(',')[1]);
      reader.onerror = () => reject(new Error('Could not read the selected file'));
      reader.readAsDataURL(blob);
    });
  }

  /**
   * @param {string | undefined} target
   * @param {string} path
   * @param {((path: string) => void) | undefined} insertTerminalPath
   */
  async function acceptPath(target, path, insertTerminalPath) {
    if (!path) return;
    if (target === 'preview') {
      $('preview-path').value = path;
      $('preview-path').focus();
    } else if (target === 'terminal') {
      insertTerminalPath?.(path);
    } else if (target === 'file') {
      await read(path);
    }
  }

  /** @param {string} baseName @param {number} attempt */
  function copyName(baseName, attempt) {
    const dot = baseName.lastIndexOf('.');
    const hasExt = dot > 0 && dot < baseName.length - 1;
    const stem = hasExt ? baseName.slice(0, dot) : baseName;
    const ext = hasExt ? baseName.slice(dot) : '';
    return `${stem} (${attempt})${ext}`;
  }

  /**
   * @param {string | undefined} target
   * @param {FileList | File[]} selected
   * @param {{ insertTerminalPath?: (path: string) => void }} [opts]
   */
  async function files(target, selected, { insertTerminalPath } = {}) {
    const id = rangeId;
    const destination = target === 'terminal' ? '' : folder;
    for (const f of [...selected]) {
      if (f.size > 5 * 1024 * 1024) throw new Error('Uploads are limited to 5 MiB per file');
      const baseName = f.name || `paste-${Date.now()}-clipboard.bin`;
      const data = await fileBytes(f);
      let saved;
      for (let attempt = 0; attempt <= 50; attempt += 1) {
        const name = attempt === 0 ? baseName : copyName(baseName, attempt);
        try {
          saved = await post('tool.upload', { name, path: destination, rangeId: id, data });
          break;
        } catch (err) {
          if (/** @type {any} */ (err)?.status !== 409 || attempt === 50) throw err;
        }
      }
      if (id !== rangeId || !saved) return;
      if (target !== 'file') await acceptPath(target, saved.path, insertTerminalPath);
    }
    if (target === 'file') await list();
  }

  /**
   * @param {string} id
   * @param {string} event
   * @param {(ev: any) => void} fn
   */
  const listen = (id, event, fn) => $(id)?.addEventListener(event, fn);
  listen('files-heading', 'click', () => safe(() => list('')));
  listen('files-back', 'click', () => { const state = history(); if (state.index > 0) safe(() => list(state.paths[state.index - 1], rangeId, state.index - 1)); });
  listen('files-forward', 'click', () => { const state = history(); if (state.index < state.paths.length - 1) safe(() => list(state.paths[state.index + 1], rangeId, state.index + 1)); });
  listen('files-up', 'click', () => safe(() => list(folder.split('/').slice(0, -1).join('/'))));
  listen('files-refresh', 'click', () => safe(() => list()));
  listen('system-explorer', 'click', () => safe(() => openInExplorer(post, { path: folder, rangeId })));
  listen('import-files', 'change', (event) => {
    const input = /** @type {HTMLInputElement} */ (event.target);
    if (input.files) safe(() => files('file', /** @type {FileList} */ (input.files))).finally(() => { input.value = ''; });
  });

  /**
   * @param {HTMLElement} zone
   * @param {(path: string) => void} [insertTerminalPath]
   */
  function bindDrop(zone, insertTerminalPath) {
    const target = zone.dataset.drop;
    zone.addEventListener('dragover', (event) => event.preventDefault());
    zone.addEventListener('drop', (event) => {
      event.preventDefault();
      const transfer = event.dataTransfer;
      if (!transfer) return;
      const path = transfer.getData('application/x-jackalope-file');
      if (path) safe(() => acceptPath(target, path, insertTerminalPath));
      else if (transfer.files.length) safe(() => files(target, [...transfer.files], { insertTerminalPath }));
    });
    zone.addEventListener('paste', (event) => {
      const attached = [...(event.clipboardData?.files ?? [])];
      if (attached.length) {
        event.preventDefault();
        event.stopPropagation();
        safe(() => files(target, attached, { insertTerminalPath }));
        return;
      }
      const plain = event.clipboardData?.getData('text/plain') ?? '';
      if (!plain && target === 'terminal') {
        const id = rangeId;
        safe(async () => {
          const res = await post('tool.pasteFiles', { path: '', rangeId: id });
          if (id !== rangeId || !Array.isArray(res?.paths) || !res.paths.length) return;
          for (const pastedPath of res.paths) await acceptPath(target, pastedPath, insertTerminalPath);
        });
      }
    }, true);
  }
  for (const zone of document.querySelectorAll('[data-drop]')) bindDrop(/** @type {HTMLElement} */ (zone));

  listen('editor', 'input', () => {
    edited = true;
    $('save-file').disabled = false;
  });
  async function saveFile() {
    const id = rangeId;
    await post('tool.write', { path: file, rangeId: id, jobId: fileJobId, text: editor.value });
    if (id !== rangeId) return;
    edited = false;
    $('save-file').disabled = true;
    tell('File saved.');
  }
  listen('save-file', 'click', () => safe(saveFile));

  async function stopPreview() {
    const previous = preview;
    preview = null;
    frame.hidden = true;
    frame.removeAttribute('src');
    $('preview-empty').hidden = false;
    $('stop-preview').disabled = true;
    $('preview-status').textContent = 'Stopped';
    if (previous) await post('tool.previewStop', { id: previous.id });
  }

  listen('stop-preview', 'click', () => safe(stopPreview));
  listen('preview-form', 'submit', (event) => {
    event.preventDefault();
    safe(async () => {
      const path = $('preview-path').value;
      const mode = $('preview-mode').value;
      const trusted = mode === 'node' && confirm('Run this local JavaScript file as a Node process? It executes your code with loopback network access.');
      if (mode === 'node' && !trusted) return;
      const id = rangeId;
      if (preview) await stopPreview();
      if (id !== rangeId) return;
      const result = await post('tool.previewStart', { path, mode, trusted, rangeId: id });
      if (id !== rangeId) { await post('tool.previewStop', { id: result.id }); return; }
      preview = result;
      frame.src = preview.url;
      frame.hidden = false;
      $('preview-empty').hidden = true;
      $('stop-preview').disabled = false;
      $('preview-status').textContent = preview.path;
    });
  });
  listen('browser-check', 'submit', (event) => {
    event.preventDefault();
    safe(async () => {
      if (!preview) throw new Error('Start a preview first');
      const input = Object.fromEntries(new FormData(/** @type {HTMLFormElement} */ (event.target)));
      const result = await post('tool.browserCheck', {
        id: preview.id, selector: input.selector, expected: input.expected || undefined,
        clickSelector: input.clickSelector || undefined,
      });
      $('browser-result').textContent = JSON.stringify(result, null, 2);
    });
  });

  return {
    bindDrop,
    openFile,
    /**
     * @param {any} pane
     * @param {() => void} save
     */
    open(pane, save) {
      if (filesPane === pane) return;
      filesPane = pane;
      saveFilesPane = save;
      safe(() => list());
    },
    /** @param {string} id */
    setRange(id) {
      if (rangeId === id) return;
      if (rangeId) drafts.set(rangeId, { file, fileJobId, text: editor.value, edited, folder, previewPath: $('preview-path').value });
      rangeId = id;
      filesPane = null;
      const draft = drafts.get(id);
      file = draft?.file ?? '';
      fileJobId = draft?.fileJobId;
      folder = draft?.folder ?? '';
      edited = draft?.edited ?? false;
      editor.value = draft?.text ?? '';
      editor.disabled = !file;
      $('editor-location').textContent = fileJobId ? `${file} (worktree)` : file;
      $('editor-location').dataset.fileKind = fileCategory(file, false);
      $('save-file').disabled = !edited;
      editorCommit.disabled = !file || Boolean(fileJobId);
      editorCommit.hidden = true;
      safe(async () => {
        const result = await post('tool.changes', { rangeId: id });
        if (id === rangeId) editorCommit.hidden = !result.repository;
      });
      $('preview-path').value = draft?.previewPath ?? '';
      fileList.replaceChildren();
      if (preview) safe(stopPreview);
    },
  };
}
