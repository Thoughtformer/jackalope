// @ts-check

/** @typedef {{ key?: string, ctrlKey?: boolean, altKey?: boolean, shiftKey?: boolean, metaKey?: boolean }} KeyEventLike */
/** @typedef {Record<string, string>} KeybindingMap */

export const keybindingDefs = [
  { id: 'newTerminal', label: 'Open a new terminal', defaultCombo: 'Ctrl+T' },
  { id: 'newPane', label: 'Open a new pane', defaultCombo: 'Ctrl+P' },
  { id: 'undo', label: 'Undo last action (up to 20)', defaultCombo: 'Ctrl+Z' },
  { id: 'redo', label: 'Redo action', defaultCombo: 'Ctrl+Y' },
  { id: 'openSettings', label: 'Settings', defaultCombo: 'Alt+S' },
  { id: 'openProject', label: 'Back to active Project page', defaultCombo: 'Alt+Space' },
  { id: 'cycleProject', label: 'Toggle through projects', defaultCombo: 'Shift+Tab' },
  { id: 'cycleTerminal', label: 'Cycle through open terminals', defaultCombo: 'Tab' },
  { id: 'cycleAgent', label: 'Toggle through active agents', defaultCombo: 'Shift+A' },
  { id: 'focusChat', label: 'Select Chat pane and text field', defaultCombo: 'Shift+C' },
  { id: 'findInPane', label: 'Find in focused pane', defaultCombo: 'Alt+F' },
  { id: 'zoomPane', label: 'Zoom / restore focused pane', defaultCombo: 'Alt+Z' },
];

/** @type {KeybindingMap} */
export const defaultKeybindings = Object.fromEntries(keybindingDefs.map((d) => [d.id, d.defaultCombo]));

/**
 * @param {KeyEventLike | null | undefined} event
 * @returns {string | null}
 */
export function formatKeyEvent(event) {
  const key = event?.key;
  if (!key || ['Control', 'Shift', 'Alt', 'Meta'].includes(key)) return null;
  const parts = [];
  if (event.ctrlKey) parts.push('Ctrl');
  if (event.altKey) parts.push('Alt');
  if (event.shiftKey) parts.push('Shift');
  if (event.metaKey) parts.push('Meta');
  const name = key === ' ' ? 'Space' : key.length === 1 ? key.toUpperCase() : key;
  parts.push(name);
  return parts.join('+');
}

/**
 * @param {KeybindingMap} bindings
 * @param {string} actionId
 * @param {string | null} combo
 * @returns {string | null}
 */
export function findConflict(bindings, actionId, combo) {
  if (!combo) return null;
  const target = combo.toLowerCase();
  const hit = Object.entries(bindings).find(([k, v]) => k !== actionId && v && v.toLowerCase() === target);
  return hit ? hit[0] : null;
}

/**
 * @param {KeybindingMap} bindings
 * @param {string | null} combo
 * @returns {string | null}
 */
export function matchBinding(bindings, combo) {
  if (!combo) return null;
  const target = combo.toLowerCase();
  const hit = Object.entries(bindings).find(([, v]) => v && v.toLowerCase() === target);
  return hit ? hit[0] : null;
}

/**
 * @param {{
 *   $: (id: string) => HTMLElement | null,
 *   item: (tag: string, text?: string | null, className?: string) => HTMLElement,
 *   button: (label: string, onClick: () => void) => HTMLButtonElement,
 *   post: (action: string, payload?: any) => Promise<any>,
 *   tell: (message: string, isError?: boolean) => void,
 *   onAction: (actionId: string, target: EventTarget | null) => void,
 * }} deps
 */
export function createKeybindingsController({ $, item, button, post, tell, onAction }) {
  /** @type {KeybindingMap} */
  let keybindings = { ...defaultKeybindings };
  /** @type {string | null} */
  let recordingAction = null;
  /** @type {HTMLDialogElement | undefined} */
  let conflictDialog;

  function saveKeybindings() {
    return post('preference.save', { preferences: { keybindings } })
      .catch((error) => tell(error.message, true));
  }

  function confirmConflict() {
    return new Promise((resolve) => {
      if (!conflictDialog) {
        conflictDialog = document.createElement('dialog');
        conflictDialog.className = 'routing-prompt';
        document.body.append(conflictDialog);
      }
      const dialog = conflictDialog;
      dialog.replaceChildren();
      const p = document.createElement('p');
      p.textContent = 'There is another binding set to this combination, are you sure you want to erase that keybinding?';
      const row = item('div', null, 'row');
      /** @param {boolean} ok */
      const finish = (ok) => { if (dialog.open) dialog.close(); resolve(ok); };
      const yesBtn = button('YES', () => finish(true));
      yesBtn.className = 'primary';
      const cancelBtn = button('CANCEL', () => finish(false));
      row.append(yesBtn, cancelBtn);
      dialog.append(p, row);
      dialog.oncancel = (ev) => { ev.preventDefault(); finish(false); };
      dialog.showModal();
      cancelBtn.focus();
    });
  }

  function render() {
    const host = $('keybindings-panel');
    if (!host) return;
    host.replaceChildren();
    const table = document.createElement('table');
    table.className = 'keybindings-table';
    const thead = document.createElement('thead');
    const hrow = document.createElement('tr');
    for (const heading of ['Action', 'Shortcut', '']) {
      const th = document.createElement('th');
      th.textContent = heading;
      hrow.append(th);
    }
    thead.append(hrow);
    table.append(thead);
    const tbody = document.createElement('tbody');
    for (const def of keybindingDefs) {
      const tr = document.createElement('tr');
      const tdLabel = document.createElement('td');
      tdLabel.textContent = def.label;
      const tdKey = document.createElement('td');
      const isRecording = recordingAction === def.id;
      const current = keybindings[def.id] || '';
      const bindBtn = button(isRecording ? 'Press keys...' : (current || 'Unbound'), () => {
        recordingAction = recordingAction === def.id ? null : def.id;
        render();
      });
      bindBtn.className = 'btn btn-compact keybind-capture' + (isRecording ? ' recording' : '') + (!current ? ' unbound' : '');
      tdKey.append(bindBtn);
      const tdReset = document.createElement('td');
      const resetBtn = button('↺', () => {
        keybindings[def.id] = def.defaultCombo;
        recordingAction = null;
        render();
        saveKeybindings();
      });
      resetBtn.className = 'btn btn-icon btn-compact';
      resetBtn.title = `Reset to ${def.defaultCombo}`;
      resetBtn.hidden = current === def.defaultCombo;
      tdReset.append(resetBtn);
      tr.append(tdLabel, tdKey, tdReset);
      tbody.append(tr);
    }
    table.append(tbody);
    const actions = item('div', null, 'row keybindings-actions');
    const restoreBtn = button('Restore Defaults', () => {
      keybindings = { ...defaultKeybindings };
      recordingAction = null;
      render();
      saveKeybindings();
      tell('Keybindings restored to defaults.');
    });
    restoreBtn.className = 'btn btn-compact';
    actions.append(restoreBtn);
    host.append(table, actions);
  }

  /** @param {EventTarget | null} target */
  function isTypingTarget(target) {
    if (!target || !(target instanceof Element)) return false;
    return Boolean(target.closest('input, textarea, select, [contenteditable="true"], .xterm'));
  }

  let lastHandledCombo = '';
  let lastHandledAt = 0;

  /**
   * @param {KeyEventLike & { target?: EventTarget | null, preventDefault?: () => void, stopImmediatePropagation?: () => void }} event
   * @param {{ fromHost?: boolean }} [options]
   * @returns {boolean}
   */
  function dispatchKey(event, { fromHost = false } = {}) {
    if (recordingAction) {
      if (fromHost) return false;
      event.preventDefault?.();
      event.stopImmediatePropagation?.();
      if (event.key === 'Escape') {
        recordingAction = null;
        render();
        return true;
      }
      const combo = formatKeyEvent(event);
      if (!combo) return false;
      const actionId = recordingAction;
      recordingAction = null;
      const conflictingId = findConflict(keybindings, actionId, combo);
      if (conflictingId) {
        render();
        confirmConflict().then((ok) => {
          if (!ok) return;
          keybindings[conflictingId] = '';
          keybindings[actionId] = combo;
          render();
          saveKeybindings();
        });
      } else {
        keybindings[actionId] = combo;
        render();
        saveKeybindings();
      }
      return true;
    }
    if (document.querySelector('dialog[open]')) return false;
    const combo = formatKeyEvent(event);
    const actionId = matchBinding(keybindings, combo);
    if (!actionId || !combo) return false;
    const now = Date.now();
    if (combo === lastHandledCombo && now - lastHandledAt < 80) return true;
    const target = event.target ?? document.activeElement;
    const typing = isTypingTarget(target);
    const inFormField = target instanceof Element && Boolean(target.closest('input, textarea, select, [contenteditable="true"]')) && !target.closest('.xterm');
    const hasPrimaryMod = Boolean(event.ctrlKey || event.altKey || event.metaKey);
    if (actionId === 'cycleTerminal') {
      if (inFormField && !hasPrimaryMod) return false;
    } else if (typing && !hasPrimaryMod) {
      return false;
    }
    if ((actionId === 'undo' || actionId === 'redo') && target instanceof Element && target.closest('input, textarea, [contenteditable="true"]')) return false;
    lastHandledCombo = combo;
    lastHandledAt = now;
    event.preventDefault?.();
    event.stopImmediatePropagation?.();
    onAction(actionId, target);
    return true;
  }

  document.addEventListener('keydown', (event) => {
    dispatchKey(event);
  }, true);

  render();
  return {
    /** @param {Record<string, string> | null | undefined} saved */
    load(saved) {
      keybindings = saved && typeof saved === 'object' ? { ...defaultKeybindings, ...saved } : { ...defaultKeybindings };
      render();
    },
    render,
    getBindings() {
      return { ...keybindings };
    },
    /** @param {KeyEventLike} eventLike */
    triggerKey(eventLike) {
      return dispatchKey(eventLike, { fromHost: true });
    },
  };
}
