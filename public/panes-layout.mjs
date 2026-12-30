import { recentKey, shownAgentName } from './agent-name.mjs';
import { activePane, cloneCleanLayout, collapse, hasPane, keepTerminals, linkedMembers, migrateLayout, newPane, paneGroup, replace, tabKinds, visitPanes } from './pane-tree.mjs';
import { confirmAutoApproveDialog, showActivityDialog } from './agent-dialogs.mjs';
import { showProjectTeamDialog } from './project-team-dialog.mjs';
import { mountTasksPane } from './stage-view.mjs';
import { showPermissionBypassBadge } from './paste-guard.mjs';
import { findTextOffsets, selectTextareaMatch } from './terminal-media.mjs';
import { mountChangesPane, mountLogEditorPane } from './pane-changes.mjs';
import { commitIcon } from './pane-files.mjs';
import { mountRacePane } from './pane-race.mjs';
import { mountLedgerPane } from './pane-ledger.mjs';
import { paneNeedsAttentionGlow } from './pane-terminal-detect.mjs';
import { paintPaneColor, paneOptionsGroup } from './pane-color.mjs';

export function defineLayoutPanes(scope) {
  scope.closeFlyouts = function closeFlyouts() {
    for (const flyout of scope.openFlyouts) flyout.hidden = true;
    scope.openFlyouts.clear();
    scope.subMenu.hidden = true;
    scope.deleteMenu.hidden = true;
  };

  scope.menuGroup = function menuGroup(label, items) {
    const trigger = scope.element('button', '', 'pane-menu-group-trigger');
    trigger.type = 'button';
    trigger.append(scope.element('span', label), scope.element('span', '›', 'pane-menu-arrow'));
    const flyout = scope.element('div', '', 'pane-menu pane-flyout');
    flyout.hidden = true;
    flyout.append(...items);
    const open = (focus) => {
      if (flyout.hidden) {
        scope.closeFlyouts();
        flyout.hidden = false;
        scope.openFlyouts.add(flyout);
        const row = trigger.getBoundingClientRect();
        const side = row.right + 2 + flyout.offsetWidth <= innerWidth ? row.right + 2 : row.left - flyout.offsetWidth - 2;
        flyout.style.left = `${Math.max(0, side)}px`;
        flyout.style.top = `${Math.max(0, Math.min(row.top - 5, innerHeight - flyout.offsetHeight))}px`;
        scope.scheduleNativeLayout();
      }
      if (focus) flyout.querySelector('button:enabled')?.focus();
    };
    trigger.addEventListener('pointerenter', () => open(false));
    trigger.addEventListener('click', (event) => { event.stopPropagation(); open(true); });
    trigger.addEventListener('keydown', (event) => { if (event.key === 'ArrowRight') { event.preventDefault(); open(true); } });
    flyout.addEventListener('keydown', (event) => {
      if (event.key !== 'ArrowLeft' && event.key !== 'Escape') return;
      event.preventDefault();
      event.stopPropagation();
      scope.closeFlyouts();
      trigger.focus();
    });
    return [trigger, flyout];
  };

  scope.refreshSavedLayouts = async function refreshSavedLayouts() {
    try {
      const result = await scope.post('tool.savedLayoutsList');
      if (result?.notice) scope.tell(result.notice, true);
      scope.savedLayoutsCache = Array.isArray(result?.layouts) ? result.layouts : [];
      scope.starterLayoutsCache = Array.isArray(result?.starters) ? result.starters : [];
      if (result?.defaultLayout) scope.defaultFlowStateLayout = result.defaultLayout;
    } catch {
      scope.savedLayoutsCache = [];
      scope.starterLayoutsCache = [];
    }
    return scope.savedLayoutsCache;
  };

  scope.confirmDeleteLayout = function confirmDeleteLayout(name) {
    return new Promise((resolve) => {
      if (!scope.layoutConfirmDialog) {
        scope.layoutConfirmDialog = document.createElement('dialog');
        scope.layoutConfirmDialog.className = 'routing-prompt layout-confirm-dialog';
        document.body.append(scope.layoutConfirmDialog);
      }
      scope.layoutConfirmDialog.replaceChildren();
      const msg = document.createElement('p');
      msg.textContent = 'Deleting this layout will permanently erase it, are you sure you want to continue?';
      const actions = scope.element('div', '', 'row');
      const finish = (answer) => {
        if (scope.layoutConfirmDialog.open) scope.layoutConfirmDialog.close();
        resolve(answer);
      };
      const yesBtn = scope.button('YES', () => finish(true));
      yesBtn.className = 'primary';
      const cancelBtn = scope.button('CANCEL', () => finish(false));
      actions.append(yesBtn, cancelBtn);
      scope.layoutConfirmDialog.append(msg, actions);
      scope.layoutConfirmDialog.oncancel = (event) => { event.preventDefault(); finish(false); };
      scope.layoutConfirmDialog.showModal();
      cancelBtn.focus();
    });
  };

  scope.applyLoadedLayout = function applyLoadedLayout(nextLayout) {
    scope.zoomed = null;
    scope.zoomedPaneId = null;
    scope.linkOrigin = undefined;
    scope.clearLinkPreview();
    scope.layout = keepTerminals(migrateLayout(cloneCleanLayout(nextLayout)), scope.openTerminals());
    scope.focused = activePane(scope.layout);
    scope.update();
    scope.saveLayout();
  };

  /** Terminal panes holding something: a running shell, or a conversation to resume. */
  scope.openTerminals = function openTerminals() {
    const open = [];
    visitPanes(scope.layout, (pane) => {
      if (pane.kind === 'terminal' && (scope.paneSession(pane) || pane.terminalRef || pane.conversation || pane.startedAgent)) {
        open.push(scope.leaves.get(pane.id)?.pane ?? pane);
      }
    });
    return open;
  };

  scope.hideLayoutTooltip = function hideLayoutTooltip() {
    clearTimeout(scope.layoutTipTimer);
    scope.layoutTipTimer = undefined;
    if (scope.tooltip) scope.tooltip.hidden = true;
  };

  scope.scheduleLayoutTooltip = function scheduleLayoutTooltip(target, text) {
    scope.hideLayoutTooltip();
    if (!text || !scope.tooltip) return;
    scope.layoutTipTimer = setTimeout(() => {
      if (scope.subMenu.hidden || !target.isConnected) return;
      scope.tooltip.textContent = text;
      scope.tooltip.hidden = false;
      const menuRect = scope.subMenu.getBoundingClientRect();
      const rowRect = target.getBoundingClientRect();
      const box = scope.tooltip.getBoundingClientRect();
      const gap = 6;
      const fitsRight = menuRect.right + gap + box.width <= innerWidth - gap;
      const fitsLeft = menuRect.left - gap - box.width >= gap;
      let left;
      if (fitsRight) left = menuRect.right + gap;
      else if (fitsLeft) left = menuRect.left - gap - box.width;
      else left = Math.max(gap, Math.min(menuRect.right + gap, innerWidth - box.width - gap));
      const top = Math.max(gap, Math.min(rowRect.top, innerHeight - box.height - gap));
      scope.tooltip.style.setProperty('left', `${Math.round(left)}px`);
      scope.tooltip.style.setProperty('top', `${Math.round(top)}px`);
    }, 300);
  };

  scope.openLayoutSubmenu = function openLayoutSubmenu(anchor) {
    scope.subMenu.replaceChildren();
    scope.deleteMenu.hidden = true;
    scope.hideLayoutTooltip();
    const savedNames = new Set(scope.savedLayoutsCache.map((e) => String(e.name || '').toLowerCase()));
    const visibleStarters = scope.starterLayoutsCache.filter((e) => !savedNames.has(String(e.name || '').toLowerCase()));
    if (visibleStarters.length) {
      scope.subMenu.append(scope.element('div', 'Starter layouts', 'pane-menu-label'));
      for (const entry of visibleStarters) {
        const itemBtn = scope.button(entry.name, () => {
          scope.dismissMenu();
          scope.applyLoadedLayout(entry.layout);
          scope.tell(`Loaded starter layout "${entry.name}".`);
        });
        itemBtn.dataset.starterLayout = entry.name;
        if (entry.description) {
          itemBtn.setAttribute('aria-description', entry.description);
          itemBtn.addEventListener('pointerenter', () => scope.scheduleLayoutTooltip(itemBtn, entry.description));
          itemBtn.addEventListener('pointerleave', scope.hideLayoutTooltip);
          itemBtn.addEventListener('focus', () => scope.scheduleLayoutTooltip(itemBtn, entry.description));
          itemBtn.addEventListener('blur', scope.hideLayoutTooltip);
        }
        scope.subMenu.append(itemBtn);
      }
      scope.subMenu.append(scope.element('div', '', 'pane-menu-divider'));
    }
    scope.subMenu.append(scope.element('div', 'Saved layouts', 'pane-menu-label'));
    if (!scope.savedLayoutsCache.length) {
      const empty = scope.element('div', 'No saved layouts', 'pane-menu-label');
      scope.subMenu.append(empty);
    } else {
      for (const entry of scope.savedLayoutsCache) {
        const itemBtn = scope.button(entry.name, () => {
          scope.dismissMenu();
          scope.applyLoadedLayout(entry.layout);
          scope.tell(`Loaded layout "${entry.name}".`);
        });
        itemBtn.dataset.savedLayout = entry.name;
        itemBtn.addEventListener('pointerenter', scope.hideLayoutTooltip);
        itemBtn.addEventListener('focus', scope.hideLayoutTooltip);
        itemBtn.addEventListener('contextmenu', (ev) => {
          ev.preventDefault();
          ev.stopPropagation();
          scope.hideLayoutTooltip();
          scope.deleteMenu.replaceChildren();
          const del = scope.button('Delete', async () => {
            scope.dismissMenu();
            const ok = await scope.confirmDeleteLayout(entry.name);
            if (!ok) return;
            const res = await scope.post('tool.savedLayoutDelete', { name: entry.name });
            scope.savedLayoutsCache = Array.isArray(res?.layouts) ? res.layouts : [];
            scope.tell(`Deleted layout "${entry.name}".`);
          });
          scope.deleteMenu.append(del);
          scope.deleteMenu.hidden = false;
          scope.deleteMenu.style.left = `${Math.max(0, Math.min(ev.clientX, innerWidth - scope.deleteMenu.offsetWidth))}px`;
          scope.deleteMenu.style.top = `${Math.max(0, Math.min(ev.clientY, innerHeight - scope.deleteMenu.offsetHeight))}px`;
        });
        scope.subMenu.append(itemBtn);
      }
    }
    scope.subMenu.onkeydown = (ev) => {
      if (ev.key !== 'ArrowDown' && ev.key !== 'ArrowUp') return;
      const items = [...scope.subMenu.querySelectorAll('button')];
      if (!items.length) return;
      ev.preventDefault();
      const idx = items.indexOf(/** @type {HTMLButtonElement} */ (document.activeElement));
      const next = ev.key === 'ArrowDown'
        ? items[(idx + 1 + items.length) % items.length]
        : items[(idx - 1 + items.length) % items.length];
      next.focus();
    };
    scope.subMenu.hidden = false;
    const rect = anchor.getBoundingClientRect();
    const rightSpace = innerWidth - rect.right;
    const left = rightSpace >= scope.subMenu.offsetWidth + 4 ? rect.right + 2 : Math.max(0, rect.left - scope.subMenu.offsetWidth - 2);
    const top = Math.max(0, Math.min(rect.top, innerHeight - scope.subMenu.offsetHeight));
    scope.subMenu.style.left = `${left}px`;
    scope.subMenu.style.top = `${top}px`;
  };

  scope.resetToFlowState = async function resetToFlowState() {
    if (!scope.defaultFlowStateLayout) await scope.refreshSavedLayouts();
    if (scope.defaultFlowStateLayout) {
      scope.applyLoadedLayout(scope.defaultFlowStateLayout);
      scope.tell('Layout reset to flow-state.');
    } else {
      scope.applyLoadedLayout(newPane('empty'));
      scope.tell('Layout reset.');
    }
  };

  scope.safe = function safe(action) {
    return async (...args) => {
      try { await action(...args); } catch (error) { scope.tell(error.message, true); }
    };
  };

  scope.button = function button(label, action) {
    const node = scope.element('button', label);
    node.type = 'button';
    node.addEventListener('click', scope.safe(action));
    return node;
  };

  scope.recordHistory = function recordHistory() {
    if (!scope.ready || scope.replayingHistory) return;
    scope.layoutHistory.record(scope.activeRange()?.id, scope.layout);
  };

  scope.reconcileLivePanes = function reconcileLivePanes(node) {
    if (!node) return node;
    if (node.children) {
      node.children = node.children.map(reconcileLivePanes);
      return node;
    }
    if (node.tabs) {
      node.tabs = node.tabs.map(reconcileLivePanes);
      return node;
    }
    const leaf = scope.leaves.get(node.id);
    if (!leaf || leaf.pane === node || leaf.pane.kind !== node.kind) return node;
    const live = leaf.pane;
    if (node.collapsed) live.collapsed = true; else delete live.collapsed;
    if (node.previousRatio !== undefined) live.previousRatio = node.previousRatio; else delete live.previousRatio;
    if (node.linkGroup) live.linkGroup = node.linkGroup; else delete live.linkGroup;
    if (node.bg) live.bg = node.bg; else delete live.bg;
    if (node.account !== undefined) live.account = node.account; else delete live.account;
    if (Array.isArray(node.accounts)) live.accounts = node.accounts; else delete live.accounts;
    return live;
  };

  scope.applyHistoryStep = function applyHistoryStep(delta) {
    if (!scope.ready) return false;
    const next = scope.layoutHistory.step(scope.activeRange()?.id, scope.layout, delta);
    if (!next) return false;
    scope.replayingHistory = true;
    try {
      scope.zoomed = null;
      scope.zoomedPaneId = null;
      scope.linkOrigin = undefined;
      scope.clearLinkPreview();
      scope.layout = keepTerminals(scope.reconcileLivePanes(next), scope.openTerminals());
      scope.focused = activePane(scope.layout);
      scope.update();
      scope.saveLayout();
    } finally { scope.replayingHistory = false; }
    return true;
  };

  scope.store = function store() {
    if (!scope.ready) return;
    scope.activeRange().layout = scope.layout;
    scope.recordHistory();
    clearTimeout(scope.saveTimer);
    scope.saveTimer = setTimeout(() => scope.saveLayout(), 500);
  };

  scope.saveLayout = function saveLayout(keepalive = false) {
    if (!scope.ready) return;
    clearTimeout(scope.saveTimer);
    const serialized = JSON.stringify(scope.data, (key, value) =>
      key === 'transport' || key === 'session' || key === 'agent' ? undefined : value);
    if (serialized === scope.savedLayout && !keepalive) return;
    scope.savedLayout = serialized;
    const body = JSON.stringify({ action: 'state.save', state: JSON.parse(serialized), writer: scope.writer, revision: ++scope.revision });
    fetch('/api/control', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body, keepalive })
      .then(async (response) => {
        if (!response.ok) throw new Error((await response.json()).error);
      }).catch((error) => {
        if (scope.savedLayout === serialized) scope.savedLayout = undefined;
        if (!keepalive) scope.tell(error.message, true);
      });
  };

  scope.focusTab = function focusTab(pane, expand = false) {
    const group = scope.groupFor(pane);
    scope.focused = pane;
    if (group) {
      group.active = pane.id;
      if (expand && group.collapsed) scope.setCollapsed(group, false);
    }
    if (scope.zoomed && group) scope.zoomed = pane.id;
    scope.update();
    const leaf = scope.leaves.get(pane.id);
    if (!leaf.section.getClientRects().length) {
      scope.groupViews.get(group)?.find((tab) => tab.pane === pane)?.select.focus();
    } else if (leaf.focus) leaf.focus();
    else leaf.section.focus();
  };

  scope.selectRange = function selectRange(range) {
    scope.showWorkbench();
    if (range.id === scope.data.activeRange) return;
    if (scope.recommendRangeId && scope.recommendRangeId !== range.id) {
      scope.recommendBanner.hidden = true;
      scope.recommendRangeId = null;
    }
    if (scope.linkOrigin) scope.selectLinkOrigin();
    scope.data.activeRange = range.id;
    scope.layout = range.layout ?? newPane('empty');
    scope.focused = null;
    scope.zoomed = null;
    scope.zoomedPaneId = null;
    scope.update();
    scope.detectAgents();
  };

  scope.renderRanges = function renderRanges() {
    scope.ranges.replaceChildren(...scope.data.ranges.map((range) => {
      const control = scope.button('', () => scope.selectRange(range));
      control.className = 'sidebar-row';
      if (range.id === scope.data.activeRange) control.setAttribute('aria-current', 'true');
      control.dataset.tip = range.root;
      control.append(scope.element('span', '', 'state-mark'), scope.element('span', range.name));
      control.addEventListener('contextmenu', (event) => {
        scope.beginMenu(event);
        const setupStatusRow = scope.element('div', 'Team rules: checking…', 'pane-menu-label');
        scope.menu.append(setupStatusRow);
        const setupBtn = scope.button('Set up team rules', async () => {
          const res = await scope.post('tool.projectSetupRun', { rangeId: range.id, consent: true });
          if (res?.setUp) scope.tell(`Team rules set up for ${range.name}.`);
        });
        setupBtn.hidden = true;
        scope.menu.append(setupBtn);
        scope.safe(async () => {
          const status = await scope.post('tool.projectSetupStatus', { rangeId: range.id });
          setupStatusRow.textContent = status?.setUp ? 'Team rules: set up' : 'Team rules: not set up';
          setupBtn.hidden = Boolean(status?.setUp);
        })();
        scope.menu.append(scope.menuDivider(), scope.button('Open agent terminals', () => {
          scope.selectRange(range);
          return scope.promptOpenAgentTerminals(range, { ignoreDontAsk: true });
        }));
        const reopenBtn = scope.button('Reopen recent terminals', () => {});
        reopenBtn.hidden = true;
        scope.menu.append(reopenBtn);
        scope.safe(async () => {
          const running = new Set();
          visitPanes(range.id === scope.data.activeRange ? scope.layout : range.layout, (pane) => {
            const agent = scope.terminalAgents.get(scope.paneSession(pane))?.agent;
            if (agent) running.add(recentKey(agent, pane));
          });
          const missing = [...await scope.recentFor(range)].filter((id) => !running.has(id));
          if (!missing.length) return;
          let dot = 'Codex dot';
          visitPanes(range.id === scope.data.activeRange ? scope.layout : range.layout, (pane) => { if (pane.dot) dot = pane.dot; });
          const labelOf = (id) => (id === 'codex-dot' ? dot : scope.agentLabels[id] ?? id);
          const names = missing.map(labelOf);
          reopenBtn.textContent = names.length > 1 ? `Reopen ${names.length} recent agents` : `Reopen ${names[0]}`;
          reopenBtn.title = names.join(', ');
          reopenBtn.onclick = scope.safe(async () => {
            scope.menu.hidden = true;
            scope.selectRange(range);
            await scope.openAgentTabs(missing.map((id) => ({ id, label: labelOf(id), approvalMode: 'ask' })), { waitReady: false });
          });
          reopenBtn.hidden = false;
        })();
        scope.menu.append(scope.menuDivider(), scope.button('Activity', () => showActivityDialog({
          folderName: range.name,
          rangeId: range.id,
          post: scope.post,
          tell: scope.tell,
          agentLabels: scope.agentLabels,
        })));
        scope.menu.append(scope.button('Project team', () => {
          if (scope.data.activeRange !== range.id) scope.selectRange(range);
          return showProjectTeamDialog({ folderName: range.name, rangeId: range.id, post: scope.post, tell: scope.tell, paneAssignments: () => scope.paneRoleAssignments(range.id) })
            .then(() => document.getElementById('jackalope-team-dialog')?.addEventListener('close', () => void scope.syncOrchestration(), { once: true }));
        }));
        scope.menu.append(scope.menuDivider(), scope.button('Rename', async () => {
          const name = window.prompt('Range name', range.name)?.trim();
          if (!name) return;
          await scope.post('tool.rangeSave', { id: range.id, name });
          range.name = name;
          scope.store();
          renderRanges();
        }));
        if (scope.data.ranges.length > 1) scope.menu.append(scope.button('Remove', async () => {
          const requests = [];
          visitPanes(range.layout, (pane) => requests.push(scope.disposePane(pane, range.id)));
          await Promise.all(requests);
          await scope.post('tool.rangeRemove', { id: range.id });
          scope.data.ranges = scope.data.ranges.filter((entry) => entry !== range);
          if (scope.data.activeRange === range.id) scope.selectRange(scope.data.ranges[0]);
          else { scope.store(); renderRanges(); }
        }));
        scope.presentMenu(event);
      });
      return control;
    }));
  };

  scope.toggleRangeForm = function toggleRangeForm(open) {
    scope.rangeForm.hidden = !open;
    scope.addRange.setAttribute('aria-expanded', String(open));
    if (open) scope.rangeForm.elements.root.focus();
  };

  scope.showNewProjectError = function showNewProjectError(message) {
    if (!scope.newProjectError) return;
    scope.newProjectError.textContent = message || '';
    scope.newProjectError.hidden = !message;
  };

  scope.openNewProjectDialog = function openNewProjectDialog() {
    if (!scope.newProjectDialog || !scope.newProjectForm) return;
    scope.toggleRangeForm(false);
    scope.newProjectForm.reset();
    scope.showNewProjectError('');
    scope.newProjectDialog.showModal();
    scope.newProjectForm.elements.name?.focus();
  };

  scope.disposePane = async function disposePane(pane, rangeId = scope.data.activeRange) {
    const session = scope.paneSession(pane);
    if (pane.kind === 'terminal' && session) {
      scope.terminalAgents.delete(session);
      await scope.post('tool.terminalStop', { id: session, rangeId });
      pane.session = null;
      const livePane = scope.leaves.get(pane.id)?.pane;
      if (livePane) livePane.session = null;
    }
    const leaf = scope.leaves.get(pane.id);
    leaf?.dispose?.();
    if (leaf && scope.parking.contains(leaf.section)) {
      const content = scope.contents[pane.kind];
      if (content?.parentNode === leaf.section) scope.moveElement(scope.parking, content);
      leaf.section.remove();
    }
    scope.leaves.delete(pane.id);
  };

  scope.addPane = function addPane(next, beside = scope.focused ?? scope.layout) {
    if (!scope.ready) return;
    if (scope.contents[next.kind] && hasPane(scope.layout, next.kind)) return;
    if (beside?.children) {
      let leaf = beside;
      while (leaf.children) leaf = leaf.children[leaf.children.length - 1];
      beside = leaf;
    }
    beside = scope.groupFor(beside) ?? beside;
    const direction = scope.splitDirection(beside);
    beside = scope.linkedSplit(beside) ?? beside;
    const node = paneGroup(next);
    scope.layout = beside ? replace(scope.layout, beside, { direction, children: [beside, node] }) : node;
    scope.update();
  };

  scope.showEditor = function showEditor() {
    let pane;
    visitPanes(scope.layout, (entry) => {
      if (entry.kind === 'editor') pane = entry;
    });
    if (!pane) {
      pane = newPane('editor');
      scope.addPane(pane);
    }
    scope.focusTab(pane, true);
  };

  scope.openLogEditor = async function openLogEditor(change) {
    let pane = scope.focused?.kind === 'log-editor' ? scope.focused : null;
    if (!pane) visitPanes(scope.layout, (entry) => {
      if (!pane && entry.kind === 'log-editor') pane = entry;
    });
    if (!pane) {
      pane = newPane('log-editor');
      scope.addPane(pane);
    }
    scope.focusTab(pane, true);
    await scope.leaves.get(pane.id).openChange(change);
  };

  scope.splitDirection = function splitDirection(node) {
    const panel = node && scope.leaves.get(activePane(node).id)?.section;
    return (panel ?? scope.root).getBoundingClientRect().width >= 740 ? 'right' : 'below';
  };

  scope.removeTab = function removeTab(group, pane) {
    const index = group.tabs.indexOf(pane);
    group.tabs.splice(index, 1);
    if (!group.tabs.length) scope.layout = collapse(scope.layout, group) ?? newPane('empty');
    else if (group.active === pane.id) group.active = group.tabs[Math.min(index, group.tabs.length - 1)].id;
  };

  scope.closePane = function closePane(pane) {
    const closing = recentKey(scope.terminalAgents.get(scope.paneSession(pane))?.agent ?? pane.startedAgent, pane);
    scope.unlinkPane(pane);
    const group = scope.groupFor(pane);
    if (group) scope.removeTab(group, pane);
    else scope.layout = collapse(scope.layout, pane) ?? newPane('empty');
    if (scope.zoomed === pane.id) scope.zoomed = null;
    if (scope.focused === pane) scope.focused = group?.tabs.length ? activePane(group) : null;
    if (closing) {
      let stillOpen = false;
      visitPanes(scope.layout, (other) => { if (recentKey(scope.terminalAgents.get(scope.paneSession(other))?.agent ?? other.startedAgent, other) === closing) stillOpen = true; });
      if (!stillOpen) void scope.changeRecent(scope.activeRange(), [], [closing]);
    }
    void scope.safe(scope.disposePane)(pane);
    scope.update();
  };

  scope.beginMenu = function beginMenu(event) {
    event.preventDefault();
    event.stopPropagation();
    scope.closeFlyouts();
    scope.menu.replaceChildren();
  };

  scope.presentMenu = function presentMenu(event) {
    const bounds = event.target.getBoundingClientRect();
    scope.menu.dataset.contextMenu = String(event.type === 'contextmenu' && event.button === 2);
    scope.menu.hidden = false;
    scope.menu.style.left = `${Math.max(0, Math.min(event.clientX || bounds?.left || 0, innerWidth - scope.menu.offsetWidth))}px`;
    scope.menu.style.top = `${Math.max(0, Math.min(event.clientY || bounds?.bottom || 0, innerHeight - scope.menu.offsetHeight))}px`;
    scope.menu.querySelector('select, input, button:enabled')?.focus();
    scope.syncNativeLayout();
  };

  scope.setPane = function setPane(pane, kind) {
    if (pane.kind === kind) return;
    if (scope.contents[kind]) {
      let existing;
      visitPanes(scope.layout, (entry) => { if (entry.kind === kind) existing = entry; });
      if (existing) { scope.focusTab(existing, true); return; }
    }
    const next = newPane(kind);
    const group = scope.groupFor(pane);
    scope.unlinkPane(pane);
    if (group && tabKinds.has(kind)) {
      group.tabs[group.tabs.indexOf(pane)] = next;
      group.active = next.id;
    } else if (group && group.tabs.length > 1) {
      group.tabs.splice(group.tabs.indexOf(pane), 1);
      group.active = group.tabs[0].id;
      const beside = scope.linkedSplit(group) ?? group;
      scope.layout = replace(scope.layout, beside, { direction: scope.splitDirection(group), children: [beside, next] });
    } else {
      scope.layout = replace(scope.layout, group ?? pane, paneGroup(next));
    }
    if (scope.zoomed === pane.id) scope.zoomed = null;
    if (scope.zoomedPaneId === pane.id) scope.zoomedPaneId = null;
    if (scope.focused === pane) scope.focused = next;
    void scope.safe(scope.disposePane)(pane);
    scope.update();
    scope.leaves.get(next.id)?.section.focus();
  };

  scope.showMenu = function showMenu(event, pane) {
    scope.beginMenu(event);
    const contextActions = scope.leaves.get(pane.id)?.contextActions?.(event) ?? [];
    if (event.ctrlKey) {
      const reveal = contextActions.find(([label]) => /in Explorer$/.test(label));
      if (reveal) { void scope.safe(reveal[1])(); return; }
    }
    for (const [label, action] of contextActions) scope.menu.append(scope.button(label, action));
    const group = scope.groupFor(pane);
    const target = group ?? pane;
    if (contextActions.length) scope.menu.append(scope.menuDivider());
    scope.menu.append(...scope.menuGroup('Set pane to', ['Terminal', 'Chat', 'Files', 'Editor', 'Preview', 'Changes', 'Log Editor', 'Compare', 'Ledger', 'Tasks']
      .map((kind) => scope.button(kind, () => scope.setPane(pane, kind === 'Log Editor' ? 'log-editor' : kind.toLowerCase())))));
    scope.menu.append(...scope.menuGroup('Split', [
      ['right', 'Split right', false], ['right', 'Split left', true],
      ['below', 'Split below', false], ['below', 'Split above', true],
    ].map(([direction, label, before]) => scope.button(label, () => {
      const next = newPane('empty');
      const beside = scope.linkedSplit(target) ?? target;
      scope.layout = replace(scope.layout, beside, { direction, children: before ? [next, beside] : [beside, next] });
      scope.zoomed = null;
      scope.update();
    }))));
    if (pane.kind !== 'empty') {
      const added = [scope.button('New terminal pane', () => scope.addPane(newPane('terminal'), pane)),
        scope.button('New chat pane', () => scope.addPane(newPane('chat'), pane))];
      if (pane.kind === 'files') added.push(scope.button('Open editor', () => scope.addPane(newPane('editor'), pane)),
        scope.button('Open preview', () => scope.addPane(newPane('preview'), pane)));
      scope.menu.append(...scope.menuGroup('New pane', added));
      scope.menu.append(scope.button(scope.zoomed === pane.id ? 'Restore' : 'Zoom', () => {
        scope.zoomed = scope.zoomed === pane.id ? null : pane.id;
        scope.update();
      }));
      for (const [label, action] of scope.leaves.get(pane.id)?.actions ?? []) scope.menu.append(scope.button(label, action));
    }
    if (group && !scope.linkedSplit(group)) {
      const groups = [];
      function collect(node) {
        if (node.children) node.children.forEach(collect);
        else if (node.tabs && node !== group && !scope.linkedSplit(node)) groups.push(node);
      }
      collect(scope.layout);
      const move = scope.button('Move into tab group of...', (click) => {
        scope.beginMenu(click);
        for (const destination of groups) {
          scope.menu.append(scope.button(scope.tabTitle(activePane(destination)), () => {
            scope.applyPaneDrop({ group, pane: activePane(group) }, { targetId: destination.id, index: destination.tabs.length }, true);
          }));
        }
        scope.presentMenu(event);
        click.stopPropagation();
      });
      move.disabled = groups.length === 0;
      scope.menu.append(move);
    }
    scope.menu.append(...paneOptionsGroup(scope, pane));
    scope.appendApprovalGroup(pane);
    scope.appendLayoutGroup();
    scope.menu.append(scope.menuDivider(), scope.button('Close pane', () => scope.closePane(pane)));
    scope.presentMenu(event);
  };

  scope.appendLayoutGroup = function appendLayoutGroup() {
    const layoutItems = [scope.button('Save Layout', async () => {
      scope.dismissMenu();
      const name = prompt('Name this layout:', '');
      if (!name || !name.trim()) return;
      const snapshot = cloneCleanLayout(scope.layout);
      const res = await scope.post('tool.savedLayoutSave', { name: name.trim(), layout: snapshot });
      scope.savedLayoutsCache = Array.isArray(res?.layouts) ? res.layouts : [];
      scope.tell(`Saved layout "${name.trim()}".`);
    })];
    const loadBtn = scope.element('button', '', 'pane-menu-submenu-trigger');
    loadBtn.type = 'button';
    loadBtn.append(scope.element('span', 'Load Layout'), scope.element('span', '›', 'pane-menu-arrow'));
    const showSaved = scope.safe(async () => {
      await scope.refreshSavedLayouts();
      if (!scope.menu.hidden) scope.openLayoutSubmenu(loadBtn);
    });
    loadBtn.addEventListener('pointerenter', () => showSaved());
    loadBtn.addEventListener('click', (click) => {
      click.stopPropagation();
      showSaved();
    });
    layoutItems.push(loadBtn);
    if (scope.defaultFlowStateLayout) {
      layoutItems.push(scope.button('Reset to flow-state', () => {
        scope.dismissMenu();
        void scope.resetToFlowState();
      }));
    }
    layoutItems.push(scope.button('Clear all panes', () => {
      scope.dismissMenu();
      scope.applyLoadedLayout(newPane('empty'));
      scope.tell('Cleared all panes.');
    }));
    scope.menu.append(...scope.menuGroup('Layouts', layoutItems));
  };

  scope.appendApprovalGroup = function appendApprovalGroup(pane) {
    const paneAgent = scope.terminalAgents.get(scope.paneSession(pane))?.agent;
    if (pane.kind !== 'terminal' || !paneAgent) return;
    const range = scope.activeRange();
    const manifest = scope.agentManifestMap.get(paneAgent);
    const currentMode = scope.terminalAgents.get(scope.paneSession(pane))?.approvalMode ?? 'ask';
    const items = [scope.button(currentMode === 'ask' ? '✓ Ask me' : 'Ask me', async () => {
      await scope.post('tool.projectApprovalSet', { rangeId: range.id, agentId: paneAgent, mode: 'ask', confirmed: true });
      scope.tell(`${scope.agentLabels[paneAgent] ?? paneAgent}: Ask me (applies on next terminal start).`);
    })];
    if (manifest?.autoApproveAvailable) {
      items.push(scope.button(currentMode === 'auto' ? '✓ Auto-approve in this project' : 'Auto-approve in this project', async () => {
        const ok = await confirmAutoApproveDialog(scope.agentLabels[paneAgent] ?? paneAgent, range.name);
        if (!ok) return;
        await scope.post('tool.projectApprovalSet', { rangeId: range.id, agentId: paneAgent, mode: 'auto', confirmed: true });
        scope.tell(`${scope.agentLabels[paneAgent] ?? paneAgent}: Auto-approve enabled (applies on next terminal start).`);
      }));
    } else {
      items.push(scope.element('div', `Auto-approve unavailable (${manifest?.autoApprove?.reason || 'unverified CLI'})`, 'pane-menu-label pane-menu-note'));
    }
    scope.menu.append(...scope.menuGroup('Approval mode', items));
  };

  scope.linkButton = function linkButton(paneAtHeader) {
    const control = scope.button('', (event) => {
      event.stopPropagation();
      const pane = scope.linkControls.get(control)?.() ?? paneAtHeader();
      if (!pane) return;
      const members = linkedMembers(scope.linkedSplit(scope.groupFor(pane) ?? pane));
      if (members) {
        scope.unlinkPane(members[0]);
        scope.update();
      } else {
        scope.selectLinkOrigin(scope.linkOrigin === pane ? undefined : pane);
      }
    });
    control.className = 'icon-button pane-link';
    control.innerHTML = '<svg class="icon" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M10 13a4 4 0 0 0 6 .5l4-4a4 4 0 0 0-5.7-5.7L12 6m2 5a4 4 0 0 0-6-.5l-4 4a4 4 0 0 0 5.7 5.7L12 18"/></svg>';
    scope.linkControls.set(control, paneAtHeader);
    return control;
  };

  scope.refreshLinkControls = function refreshLinkControls() {
    for (const control of scope.root.querySelectorAll('.pane-link')) {
      const pane = scope.linkControls.get(control)();
      const state = pane === scope.linkOrigin ? 'selecting' : scope.linkedSplit(scope.groupFor(pane) ?? pane) ? 'linked' : '';
      control.dataset.linkState = state;
      control.dataset.tip = state === 'selecting' ? 'Cancel link selection' : state === 'linked' ? 'Unlink panes' : 'Link to adjacent pane';
      control.setAttribute('aria-label', control.dataset.tip);
      control.setAttribute('aria-pressed', String(Boolean(state)));
    }
  };

  scope.clearLinkPreview = function clearLinkPreview() {
    scope.linkOverlay?.remove();
    scope.linkOverlay = undefined;
  };

  scope.selectLinkOrigin = function selectLinkOrigin(pane) {
    scope.linkOrigin = pane;
    scope.clearLinkPreview();
    scope.refreshLinkControls();
    scope.syncNativeLayout();
  };

  scope.dismissMenu = function dismissMenu() {
    scope.closeFlyouts();
    scope.menu.hidden = true;
    scope.subMenu.hidden = true;
    scope.deleteMenu.hidden = true;
    scope.hideLayoutTooltip();
    scope.scheduleNativeLayout();
  };

  scope.linkCandidate = function linkCandidate(target) {
    if (!scope.linkOrigin) return;
    const box = target.closest('.pane-group, .workbench-pane[data-pane]');
    const groupBox = box?.closest('.pane-group');
    const candidate = scope.dragGroups.get(groupBox) ?? scope.leaves.get(box?.dataset.pane)?.pane;
    const source = scope.groupFor(scope.linkOrigin) ?? scope.linkOrigin;
    const split = scope.parentSplit(source);
    if (!candidate || candidate === source || !split?.children.includes(candidate) ||
        source.collapsed || candidate.collapsed || linkedMembers(split)) return;
    const targetSlot = groupBox ?? box;
    const grid = targetSlot.parentElement;
    const [firstSlot, divider, secondSlot] = grid.children;
    const sourceSlot = split.children[0] === source ? firstSlot : secondSlot;
    if (!divider?.classList.contains('pane-divider') || divider.hidden ||
        targetSlot !== (sourceSlot === firstSlot ? secondSlot : firstSlot)) return;
    const from = sourceSlot.getBoundingClientRect();
    const rect = targetSlot.getBoundingClientRect();
    const side = divider.getAttribute('aria-orientation') === 'vertical';
    const across = side ? 'width' : 'height';
    const shared = side ? 'height' : 'width';
    const size = Math.min(from[shared], rect[shared]);
    if (!from[across] || !rect[across] || !size ||
        Math.abs(from[shared] - rect[shared]) > Math.min(10, size * 0.02)) return;
    const pane = activePane(candidate);
    const firstSize = split.children[0] === source ? from[across] : rect[across];
    if (!pane.linkGroup) return { pane, split, rect, ratio: 100 * firstSize / (from[across] + rect[across]) };
  };

  scope.applyPaneDrop = function applyPaneDrop(drag, { targetId, side, index, rect }, commit = false) {
    const { group, pane } = drag;
    const slot = scope.findNode(group?.id ?? pane.id);
    const hit = targetId === null ? scope.layout : scope.findNode(targetId);
    if (!hit || (group ? !slot?.tabs?.includes(pane) : slot !== pane)) return null;
    const source = scope.linkedSplit(slot) ?? slot;
    const target = targetId === null ? hit : scope.linkedSplit(hit) ?? hit;
    if (index !== undefined && (source.children || target.children)) return null;
    if (targetId !== null && source === target && (source.children || (index === undefined && !(side && source.tabs?.length > 1)))) return null;
    const merge = !side && !source.children && !target.children && tabKinds.has(pane.kind) && tabKinds.has(activePane(target).kind);
    const insertTab = !side && (merge || index !== undefined);
    if (merge && index === undefined && target.tabs?.length >= 101) return null;

    const changedLeaves = new Map();
    function withSlot(node, { collapsed, previousRatio }) {
      if (node.children || (node.collapsed === collapsed && node.previousRatio === previousRatio)) return node;
      const next = { ...node, collapsed, previousRatio };
      if (!node.tabs) changedLeaves.set(next, node);
      return next;
    }
    function remove(node) {
      if (node === source && (source.children || !source.tabs)) return null;
      if (node.children) {
        const children = node.children.map(remove).filter(Boolean);
        if (children.length === 1) return children[0];
        return children.every((child, index) => child === node.children[index]) ? node : { ...node, children };
      }
      if (node !== source) return node;
      const oldIndex = node.tabs.indexOf(pane);
      const tabs = node.tabs.filter((tab) => tab !== pane);
      if (!tabs.length) return null;
      const active = node.active === pane.id ? tabs[Math.min(oldIndex, tabs.length - 1)].id : node.active;
      return { ...node, tabs, active };
    }
    function replaceSlots(node, replacement, swapped, ratio) {
      if (node === target || (!target.children && node.id === targetId)) return replacement;
      if (swapped && node === source) return swapped;
      if (!node.children) return node;
      return { ...node, ratio: ratio !== undefined && node.children.includes(target) ? ratio : node.ratio,
        children: node.children.map((child) => replaceSlots(child, replacement, swapped, ratio)) };
    }

    let next;
    if (side) {
      const rest = remove(scope.layout);
      if (!rest) return null;
      const destination = targetId === null ? rest : target.children ? target : scope.findNode(targetId, rest);
      const beside = withSlot(destination, {});
      const fresh = source.children ? source : tabKinds.has(pane.kind)
        ? { id: drag.newGroupId ??= crypto.randomUUID(), tabs: [pane], active: pane.id }
        : withSlot(pane, {});
      const before = side === 'left' || side === 'top';
      const amount = targetId === null ? scope.WORKSPACE_SPLIT_RATIO : scope.PANE_SPLIT_RATIO;
      const split = { direction: scope.horizontalSide(side) ? 'right' : 'below', ratio: before ? amount : 100 - amount,
        children: before ? [fresh, beside] : [beside, fresh] };
      next = targetId === null ? split : replaceSlots(rest, split);
      if (!commit) {
        const workspace = scope.root.getBoundingClientRect();
        const grid = getComputedStyle(scope.root.parentElement);
        const required = scope.minimum(next);
        const probe = scope.element('div', '', 'pane-drop-measure');
        Object.assign(probe.style, { left: `${workspace.left}px`, top: `${workspace.top}px`,
          width: `${Math.max(parseFloat(grid.gridTemplateColumns), required.width)}px`,
          height: `${Math.max(parseFloat(grid.gridTemplateRows), required.height)}px` });
        const measure = { node: fresh };
        probe.append(scope.render(next, null, measure));
        scope.root.append(probe);
        rect = measure.element.getBoundingClientRect();
        probe.remove();
      }
    } else if (source.children || target.children) {
      next = replaceSlots(scope.layout, withSlot(source, target), withSlot(target, source));
    } else if (insertTab) {
      const tabs = target.tabs ? target.tabs.filter((tab) => tab !== pane) : [target];
      tabs.splice(index ?? tabs.length, 0, pane);
      const destination = { id: target.tabs ? target.id : (drag.newGroupId ??= crypto.randomUUID()), tabs, active: pane.id };
      next = replaceSlots(source === target ? scope.layout : remove(scope.layout), destination,
        undefined, target.collapsed ? target.previousRatio : undefined);
    } else {
      const targetPane = activePane(target);
      function fillSlot(slot, outgoing, incoming) {
        if (!slot.tabs) return withSlot(incoming, slot);
        const tabs = slot.tabs.map((tab) => tab === outgoing ? incoming : tab);
        return { ...slot, tabs, active: incoming.id };
      }
      if (source.tabs?.length > 1 || target.tabs?.length > 1) {
        next = replaceSlots(scope.layout, fillSlot(target, targetPane, pane), fillSlot(source, pane, targetPane));
      } else {
        next = replaceSlots(scope.layout, withSlot(source, target), withSlot(target, source));
      }
    }

    if (commit) {
      for (const [copy, original] of changedLeaves) {
        original.collapsed = copy.collapsed;
        original.previousRatio = copy.previousRatio;
        next = replace(next, copy, original);
      }
      scope.layout = next;
      scope.zoomed = null;
      scope.focusTab(pane);
    }
    return { layout: next, rect };
  };

  scope.edgeDistances = function edgeDistances(rect, x, y) {
    return { left: x - rect.left, right: rect.right - x, top: y - rect.top, bottom: rect.bottom - y };
  };

  scope.nearestSide = function nearestSide(edges) {
    return Object.keys(edges).reduce((best, side) => edges[side] < edges[best] ? side : best);
  };

  scope.distanceToRect = function distanceToRect(rect, x, y) {
    return Math.hypot(Math.max(rect.left - x, 0, x - rect.right), Math.max(rect.top - y, 0, y - rect.bottom));
  };

  scope.horizontalSide = function horizontalSide(side) {
    return side === 'left' || side === 'right';
  };

  scope.findDropTargetAt = function findDropTargetAt(drag, workspace, x, y) {
    const targets = [];
    const pairs = new Set();
    for (const box of scope.root.querySelectorAll('.pane-group, .workbench-pane[data-pane]')) {
      const target = scope.dragGroups.get(box) ?? (!box.closest('.pane-group') && scope.leaves.get(box.dataset.pane)?.pane);
      if (!target) continue;
      const pair = scope.linkedSplit(target);
      const pairBox = pair && box.parentElement.matches('.pane-split') && box.parentElement;
      if (pairBox && pairs.has(pair)) continue;
      if (pairBox) pairs.add(pair);
      const rect = (pairBox || box).getBoundingClientRect();
      if (!rect.width || !rect.height) continue;
      targets.push({ target, rect });
      if (target.id !== drag.group?.id || pair) continue;
      const strip = box.querySelector(':scope > .pane-header > .group-tabs');
      const bar = strip?.getBoundingClientRect();
      if (!bar?.width || !bar.height || scope.distanceToRect(bar, x, y)) continue;
      const tabs = [...strip.children]
        .filter((_, index) => target.tabs[index] !== drag.pane)
        .map((tab) => tab.getBoundingClientRect());
      const index = tabs.filter((tab) => x >= tab.left + tab.width / 2).length;
      const slot = tabs[index]?.left ?? tabs.at(-1)?.right ?? bar.left;
      return { targetId: target.id, index, rect: { left: Math.max(bar.left, Math.min(bar.right - 2, slot)),
        top: bar.top, width: 2, height: bar.height } };
    }

    const outer = scope.edgeDistances(workspace, x, y);
    const outerSide = scope.nearestSide(outer);
    if (outer[outerSide] <= scope.WORKSPACE_EDGE) return { targetId: null, side: outerSide };

    let hit, nearest = scope.PANE_SNAP;
    for (const entry of targets) {
      const distance = scope.distanceToRect(entry.rect, x, y);
      if (distance <= nearest) {
        hit = entry;
        nearest = distance;
        if (!distance) break;
      }
    }
    if (!hit) return null;
    const { target, rect } = hit;
    const nx = Math.max(0, Math.min(1, (x - rect.left) / rect.width));
    const ny = Math.max(0, Math.min(1, (y - rect.top) / rect.height));
    const center = nx >= 0.25 && nx <= 0.75 && ny >= 0.25 && ny <= 0.75;
    const side = center ? undefined : scope.nearestSide({ left: nx, right: 1 - nx, top: ny, bottom: 1 - ny });
    return { targetId: target.id, side, rect };
  };

  scope.updateDropPreview = function updateDropPreview(drag, x, y) {
    const workspace = scope.root.getBoundingClientRect();
    const inside = !scope.distanceToRect(workspace, x, y) && x >= 0 && y >= 0 && x < innerWidth && y < innerHeight;
    const destination = inside ? scope.findDropTargetAt(drag, workspace, x, y) : null;
    const result = destination && scope.applyPaneDrop(drag, destination);
    const rect = result?.rect;
    drag.destination = rect ? destination : null;
    drag.overlay.hidden = !rect;
    if (!rect) return;
    scope.positionDropOverlay(drag.overlay, rect);
  };

  scope.positionDropOverlay = function positionDropOverlay(overlay, rect) {
    Object.assign(overlay.style, { left: rect.left + 'px', top: rect.top + 'px',
      width: rect.width + 'px', height: rect.height + 'px' });
  };

  scope.isPaneDragHeader = function isPaneDragHeader(target) {
    return target.closest('.pane-header, .panel-head') &&
      !target.closest('button:not(#files-heading), input, label, select, a');
  };

  scope.startPaneDrag = function startPaneDrag(event, group, pane) {
    if (event.button !== 0 || scope.paneDrag || scope.linkOrigin) return;
    scope.paneDrag = { group, pane, pointerId: event.pointerId, x: event.clientX, y: event.clientY, source: event.currentTarget };
  };

  scope.endPaneDrag = function endPaneDrag(drop = false) {
    const drag = scope.paneDrag;
    if (!drag) return;
    scope.paneDrag = null;
    if (drag.active) {
      document.body.classList.remove('is-pane-dragging');
      scope.suppressDragClick = true;
      setTimeout(() => { scope.suppressDragClick = false; }, 0);
    }
    drag.ghost?.remove();
    drag.overlay?.remove();
    if (drag.source.hasPointerCapture(drag.pointerId)) drag.source.releasePointerCapture(drag.pointerId);
    if (drop && drag.active && drag.destination && scope.applyPaneDrop(drag, drag.destination, true)) {
      scope.saveLayout();
    }
    scope.scheduleNativeLayout();
  };

  scope.tabTitle = function tabTitle(pane) {
    const state = scope.terminalAgents.get(scope.paneSession(pane));
    return shownAgentName(state, scope.agentLabels, state?.agent ?? pane.startedAgent, pane)
      ?? (typeof pane.label === 'string' && pane.label.trim() ? pane.label.trim() : (pane.kind[0].toUpperCase() + pane.kind.slice(1)));
  };

  scope.beginTabRename = function beginTabRename(group, pane) {
    const view = scope.groupViews.get(group)?.find((entry) => entry.pane === pane);
    const tab = view?.select.parentElement;
    if (!view || !tab) return;
    const field = document.createElement('input');
    field.type = 'text';
    field.className = 'group-tab-rename';
    field.maxLength = 64;
    field.value = pane.label || scope.tabTitle(pane);
    field.setAttribute('aria-label', 'Tab label');
    let done = false;
    const finish = (commit) => {
      if (done) return;
      done = true;
      const trimmed = field.value.trim().slice(0, 64);
      if (commit) {
        if (trimmed) pane.label = trimmed;
        else delete pane.label;
      }
      field.remove();
      view.select.hidden = false;
      scope.updateTabLabels(group);
      if (commit) scope.store();
    };
    // Keep every mouse gesture inside the field so drag-selecting text never starts a pane drag.
    for (const type of ['pointerdown', 'mousedown', 'click', 'dblclick', 'contextmenu']) {
      field.addEventListener(type, (event) => event.stopPropagation());
    }
    field.addEventListener('keydown', (event) => {
      event.stopPropagation();
      if (event.key === 'Enter') { event.preventDefault(); finish(true); }
      else if (event.key === 'Escape') { event.preventDefault(); finish(false); }
    });
    field.addEventListener('blur', () => finish(true));
    view.select.hidden = true;
    tab.insertBefore(field, view.select);
    setTimeout(() => { field.focus(); field.select(); }, 0);
  };

  scope.showTabMenu = function showTabMenu(event, group, pane) {
    scope.beginMenu(event);
    if (pane.kind === 'terminal') {
      scope.menu.append(scope.button('Rename tab', () => {
        scope.dismissMenu();
        scope.beginTabRename(group, pane);
      }));
    }
    if (!pane.linkGroup) scope.menu.append(scope.button('Move out to new pane', () => {
      const direction = scope.splitDirection(group);
      scope.removeTab(group, pane);
      if (group.collapsed) scope.setCollapsed(group, false);
      const beside = scope.linkedSplit(group) ?? group;
      scope.layout = replace(scope.layout, beside, { direction, ratio: 50, children: [beside, paneGroup(pane)] });
      scope.zoomed = null;
      scope.focusTab(pane);
    }));
    scope.menu.append(...paneOptionsGroup(scope, pane));
    scope.appendApprovalGroup(pane);
    scope.appendLayoutGroup();
    scope.menu.append(scope.menuDivider(), scope.button('Close pane', () => scope.closePane(pane)));
    scope.presentMenu(event);
  };

  scope.changesPane = function changesPane(section, rangeId) {
    return mountChangesPane({
      section,
      rangeId,
      element: scope.element,
      button: scope.button,
      safe: scope.safe,
      post: scope.post,
      tell: scope.tell,
      openLogEditor: scope.openLogEditor,
      startVersionHistory: scope.startVersionHistory,
      versionHistoryMessage: scope.versionHistoryMessage,
    });
  };

  scope.logEditorPane = function logEditorPane(section, rangeId) {
    return mountLogEditorPane({
      section,
      rangeId,
      element: scope.element,
      button: scope.button,
      safe: scope.safe,
      post: scope.post,
      commitIcon: scope.commitIcon,
      startVersionHistory: scope.startVersionHistory,
      versionHistoryMessage: scope.versionHistoryMessage,
    });
  };

  scope.minimum = function minimum(node) {
    if (!node.children) {
      // Keep one tab icon and both header controls visible at the narrowest width.
      const width = node.tabs?.length > 1 && node.tabs.some((pane) => pane.kind === 'terminal') ? 86 + node.tabs.length * 26 : 0;
      if (node.collapsed) return { width, height: 28 };
      const { kind } = activePane(node);
      if (kind === 'chat') return { width: 420, height: 340 };
      return { width, height: 0 };
    }
    const [a, b] = node.children.map(minimum);
    if (node.children.some((child) => !child.children && child.collapsed)) return { width: Math.max(a.width, b.width), height: a.height + b.height };
    const dimension = node.direction === 'right' ? 'width' : 'height';
    const cross = dimension === 'width' ? 'height' : 'width';
    const size = a[dimension] + b[dimension];
    return { [dimension]: Math.ceil(size) + 8, [cross]: Math.max(a[cross], b[cross]) };
  };

  scope.resizeTerminals = function resizeTerminals() { for (const leaf of scope.leaves.values()) if (leaf.section.isConnected) leaf.resize?.(); };

  scope.moveElement = function moveElement(parent, child, before = null) {
    if (parent.moveBefore && child.isConnected) parent.moveBefore(child, before);
    else parent.insertBefore(child, before);
  };

  scope.updateTabLabels = function updateTabLabels(group) {
    const showYolo = showPermissionBypassBadge();
    for (const { pane, tab, select, title, attention, close } of scope.groupViews.get(group) ?? []) {
      const session = scope.paneSession(pane);
      const state = scope.terminalAgents.get(session);
      const agent = state?.agent ?? pane.startedAgent;
      const name = scope.tabTitle(pane);
      if (title.textContent !== name) {
        title.textContent = name;
        select.setAttribute('aria-label', name);
        close.setAttribute('aria-label', `Close ${name}`);
      }
      const mark = select.firstElementChild;
      if (mark.dataset.agent !== (agent ?? '')) {
        const next = agent ? scope.paneMark(agent) : scope.element('span', name[0], 'agent-mark');
        next.dataset.agent = agent ?? '';
        next.setAttribute('aria-hidden', 'true');
        mark.replaceWith(next);
      }
      const existingAuto = select.querySelector('.auto-approve-badge');
      if (state?.approvalMode === 'auto') {
        if (!existingAuto) {
          const badge = scope.element('span', 'AUTO', 'yolo-badge auto-approve-badge');
          badge.dataset.tip = 'Auto-approve enabled in this project';
          badge.title = 'Auto-approve enabled in this project';
          title.after(badge);
        }
      } else {
        existingAuto?.remove();
      }
      const existingYolo = select.querySelector('.yolo-badge:not(.auto-approve-badge)');
      if (state?.risky && showYolo) {
        if (!existingYolo) {
          const badge = scope.element('span', 'YOLO', 'yolo-badge');
          badge.dataset.tip = 'Launched with permission checks disabled';
          badge.title = 'Launched with permission checks disabled';
          title.after(badge);
        }
      } else {
        existingYolo?.remove();
      }
      const needsAttention = paneNeedsAttentionGlow(state);
      attention.hidden = !needsAttention;
      tab.toggleAttribute('data-attention', needsAttention);
      tab.toggleAttribute('data-seen', needsAttention && Boolean(state.seen));
    }
    const firstSelect = scope.groupViews.get(group)?.[0]?.select;
    const strip = firstSelect?.closest('.terminal-group-tabs');
    if (strip) {
      requestAnimationFrame(() => {
        if (!strip.isConnected) return;
        const tabs = [...strip.querySelectorAll('.group-tab')];
        if (!tabs.length) return;
        strip.style.removeProperty('--terminal-tab-width');
        let maxW = 0;
        for (const tab of tabs) {
          const prevW = tab.style.width;
          const prevFlex = tab.style.flex;
          tab.style.flex = '0 0 auto';
          tab.style.width = 'max-content';
          maxW = Math.max(maxW, Math.ceil(tab.getBoundingClientRect().width));
          tab.style.flex = prevFlex;
          tab.style.width = prevW;
        }
        if (maxW > 0) strip.style.setProperty('--terminal-tab-width', `${maxW}px`);
      });
    }
  };

  scope.renderGroup = function renderGroup(group, mounts) {
    const box = scope.element('div', '', 'pane-group');
    scope.dragGroups.set(box, group);
    box.addEventListener('pointerdown', (event) => {
      const tab = event.target.closest('.group-tab');
      if (tab) {
        if (event.target.closest('.group-tab-close')) return;
        const index = [...tab.parentElement.children].indexOf(tab);
        scope.startPaneDrag(event, group, group.tabs[index]);
      } else if ((group.tabs.length === 1 || scope.linkedSplit(group)) && scope.isPaneDragHeader(event.target)) {
        scope.startPaneDrag(event, group, activePane(group));
      }
    });
    const multi = group.tabs.length > 1;
    if (multi) {
      box.classList.add('panel');
      box.dataset.multiple = '';
      const header = scope.element('header', '', 'pane-header');
      const strip = scope.element('div', '', 'group-tabs');
      strip.classList.toggle('terminal-group-tabs', group.tabs.some((pane) => pane.kind === 'terminal'));
      const entries = group.tabs.map((pane) => {
        const tab = scope.element('div', '', 'group-tab');
        const select = scope.button('', () => scope.focusTab(pane));
        const title = scope.element('span', '', 'group-tab-title');
        const attention = scope.element('span', '•', 'group-tab-attention');
        const close = scope.button('×', () => scope.closePane(pane));
        close.className = 'group-tab-close';
        select.setAttribute('aria-pressed', String(group.active === pane.id));
        const badge = scope.element('span', scope.tabTitle(pane)[0], 'agent-mark');
        badge.dataset.agent = '';
        badge.setAttribute('aria-hidden', 'true');
        select.append(badge, title, attention);
        tab.append(select, close);
        tab.addEventListener('contextmenu', (event) => scope.showTabMenu(event, group, pane));
        tab.addEventListener('keydown', (event) => {
          if (event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10')) scope.showTabMenu(event, group, pane);
        });
        strip.append(tab);
        return { pane, tab, select, title, attention, close };
      });
      scope.groupViews.set(group, entries);
      scope.updateTabLabels(group);
      const eye = scope.button('', () => scope.togglePane(group));
      eye.className = 'icon-button pane-toggle';
      scope.styleToggle(eye, Boolean(group.collapsed));
      const active = activePane(group);
      if (active?.kind === 'terminal') {
        const st = scope.terminalAgents.get(scope.paneSession(active));
        const track = scope.createRunTrack(Boolean(scope.agentBusy(st) && scope.workbenchVisible()));
        header.append(strip, track, eye, scope.linkButton(() => activePane(group)));
      } else {
        header.append(strip, eye, scope.linkButton(() => activePane(group)));
      }
      header.addEventListener('contextmenu', (event) => scope.showMenu(event, activePane(group)));
      box.append(header);
    } else {
      scope.groupViews.delete(group);
    }
    box.toggleAttribute('data-collapsed', Boolean(group.collapsed));
    const selected = activePane(group);
    for (const pane of group.tabs) {
      const section = scope.renderPane(pane);
      paintPaneColor(section, pane.bg);
      mounts.push(() => {
        const content = scope.contents[pane.kind];
        scope.moveElement(box, section);
        if (content && content.parentNode !== section) scope.moveElement(section, content);
        if (pane.kind === 'editor') {
          const save = document.getElementById('save-file');
          const commit = document.getElementById('commit-file');
          const groupHeader = box.querySelector(':scope > .pane-header');
          if (group.tabs.length > 1 && pane === selected) {
            groupHeader.insertBefore(save, groupHeader.querySelector('.pane-toggle'));
            groupHeader.insertBefore(commit, groupHeader.querySelector('.pane-toggle'));
          } else content.querySelector('.header-actions').append(save, commit);
        }
        const toggle = section.querySelector('.pane-toggle, #toggle-files');
        if (toggle) toggle.onclick = (event) => { event.stopPropagation(); scope.togglePane(group); };
        section.hidden = pane !== selected;
      });
    }
    return box;
  };

  scope.render = function render(node, mounts, measure) {
    if (measure && !node.children) {
      const pane = activePane(node);
      const multi = node.tabs?.length > 1;
      const leaf = scope.element('section', '', 'panel workbench-pane');
      leaf.dataset.kind = pane.kind;
      leaf.toggleAttribute('data-collapsed', Boolean(node.collapsed) && !multi);
      const box = node.tabs ? scope.element('div', '', 'pane-group') : leaf;
      if (node.tabs) {
        box.toggleAttribute('data-collapsed', Boolean(node.collapsed));
        if (multi) {
          box.classList.add('panel');
          box.dataset.multiple = '';
          box.append(scope.element('header', '', 'pane-header'));
        }
        box.append(leaf);
      }
      if (node === measure.node) measure.element = box;
      return box;
    }
    if (node.tabs) return scope.renderGroup(node, mounts);
    if (node.children) {
      const split = scope.element('div', '', 'pane-split');
      split.dataset.direction = node.direction;
      const divider = scope.element('div', '', 'pane-divider');
      const locked = Boolean(linkedMembers(node));
      split.toggleAttribute('data-linked', locked);
      divider.tabIndex = locked ? -1 : 0;
      divider.setAttribute('role', 'separator');
      if (locked) divider.setAttribute('aria-disabled', 'true');
      const side = node.direction === 'right';
      const axis = side ? 'clientX' : 'clientY';
      const edge = side ? 'left' : 'top';
      const span = side ? 'width' : 'height';
      const minima = node.children.map(scope.minimum);
      const required = scope.minimum(node);
      split.style.minWidth = required.width + 'px';
      split.style.minHeight = required.height + 'px';
      const firstMin = side ? minima[0].width : minima[0].height;
      const secondMin = side ? minima[1].width : minima[1].height;
      const tracks = `minmax(${firstMin}px, var(--pane-ratio, 1fr)) 8px minmax(${secondMin}px, var(--pane-rest, 1fr))`;
      if (side) split.style.gridTemplateColumns = tracks;
      else split.style.gridTemplateRows = tracks;
      divider.setAttribute('aria-orientation', side ? 'vertical' : 'horizontal');
      divider.addEventListener('contextmenu', (event) => {
        let pane = node.children[0];
        while (pane.children) pane = pane.children[0];
        scope.showMenu(event, activePane(pane));
      });
      function resize(amount) {
        const available = (side ? split.clientWidth : split.clientHeight) - 8;
        const low = available > 0 ? 100 * firstMin / available : 0;
        const high = available > 0 ? 100 * (available - secondMin) / available : 100;
        node.ratio = Math.max(low, Math.min(high, amount));
        split.style.setProperty('--pane-ratio', `${node.ratio}fr`);
        split.style.setProperty('--pane-rest', `${100 - node.ratio}fr`);
      }
      divider.addEventListener('lostpointercapture', () => { scope.resizingDivider = false; scope.store(); scope.resizeTerminals(); });
      let grabOffset;
      divider.addEventListener('pointerdown', (event) => {
        if (locked || event.button !== 0) return;
        scope.resizingDivider = true;
        grabOffset = event[axis] - divider.getBoundingClientRect()[edge];
        divider.setPointerCapture(event.pointerId);
      });
      divider.addEventListener('pointermove', (event) => {
        if (!divider.hasPointerCapture(event.pointerId)) return;
        const rect = split.getBoundingClientRect();
        const available = rect[span] - divider.getBoundingClientRect()[span];
        if (available > 0) resize(100 * (event[axis] - rect[edge] - grabOffset) / available);
      });
      divider.addEventListener('keydown', (event) => {
        if (locked) return;
        const step = ['ArrowLeft', 'ArrowUp'].includes(event.key) ? -5 : ['ArrowRight', 'ArrowDown'].includes(event.key) ? 5 : 0;
        if (step) { event.preventDefault(); resize((node.ratio ?? 50) + step); scope.store(); }
      });
      split.append(render(node.children[0], mounts, measure), divider, render(node.children[1], mounts, measure));
      const collapsedIndex = node.children.findIndex((child) => !child.children && child.collapsed);
      if (collapsedIndex !== -1) {
        split.style.display = 'flex';
        split.style.flexDirection = 'column';
        split.children[collapsedIndex === 0 ? 0 : 2].style.flex = '0 0 28px';
        const sibling = split.children[collapsedIndex === 0 ? 2 : 0];
        sibling.style.flex = node.children[collapsedIndex === 0 ? 1 : 0].collapsed ? '0 0 28px' : '1 1 0';
        sibling.style.minWidth = '0';
        sibling.style.minHeight = sibling.dataset.kind === 'chat' && !node.children[collapsedIndex === 0 ? 1 : 0].collapsed ? '340px' : '0';
        if (sibling.dataset.kind === 'chat' && !node.children[collapsedIndex === 0 ? 1 : 0].collapsed) sibling.style.minWidth = '420px';
        divider.hidden = true;
      }
      if (node.ratio !== undefined) {
        split.style.setProperty('--pane-ratio', `${node.ratio}fr`);
        split.style.setProperty('--pane-rest', `${100 - node.ratio}fr`);
      }
      if (measure?.node === node) measure.element = split;
      return split;
    }
    const section = scope.renderPane(node);
    paintPaneColor(section, node.bg);
    const anchor = scope.element('div');
    anchor.dataset.kind = node.kind;
    mounts.push(() => {
      const content = scope.contents[node.kind];
      section.style.flex = anchor.style.flex;
      section.style.minWidth = anchor.style.minWidth;
      section.style.minHeight = anchor.style.minHeight;
      scope.moveElement(anchor.parentNode, section, anchor);
      if (content && content.parentNode !== section) scope.moveElement(section, content);
      const header = section.querySelector('.pane-header, .panel-head');
      const toggle = header?.querySelector('.pane-toggle, #toggle-files');
      if (toggle) toggle.onclick = (event) => { event.stopPropagation(); scope.togglePane(scope.groupFor(node) ?? node); };
      const link = header?.querySelector('.pane-link');
      if (link) scope.linkControls.set(link, () => node);
      anchor.remove();
    });
    return anchor;
  };

  scope.renderPane = function renderPane(node, range = scope.activeRange()) {
    const cached = scope.leaves.get(node.id);
    if (cached) return cached.section;
    const section = scope.element('section', '', 'panel workbench-pane');
    section.dataset.pane = node.id;
    section.dataset.kind = node.kind === 'log-editor' ? 'changes' : node.kind;
    const leaf = { section, kind: node.kind, pane: node };
    const rangeId = range.id;
    scope.leaves.set(node.id, leaf);
    if (node.kind === 'empty') {
      const header = scope.element('header', '', 'pane-header');
      header.append(scope.element('span', 'Pane', 'pane-name'));
      section.append(header);
    } else if (node.kind === 'terminal') {
      const header = scope.element('header', '', 'pane-header');
      const path = range.root;
      const location = scope.element('span', path, 'pane-path');
      header.append(scope.paneMark(), scope.element('span', 'Terminal', 'pane-name'), location);
      if (node.kind === 'terminal') {
        const attention = scope.element('span', 'Action needed', 'pane-attention');
        attention.hidden = true;
        header.append(attention);
      }
      section.append(header);
    } else if (!['chat', 'empty', 'files', 'editor', 'preview'].includes(node.kind)) {
      const header = scope.element('header', '', 'pane-header');
      header.append(scope.element('span', node.kind === 'log-editor' ? 'Log Editor' : node.kind[0].toUpperCase() + node.kind.slice(1)));
      section.append(header);
    }
    section.addEventListener('contextmenu', (event) => scope.showMenu(event, node));
    const focusPane = () => {
      if (scope.focused === node) return;
      scope.leaves.get(scope.focused?.id)?.section.removeAttribute('data-focused');
      scope.focused = node;
      section.dataset.focused = '';
      scope.renderDogies();
      scope.scheduleNativeLayout();
    };
    section.addEventListener('focusin', focusPane);
    section.addEventListener('pointerdown', focusPane);
    section.addEventListener('pointerdown', (event) => {
      if (!section.closest('.pane-group') && scope.isPaneDragHeader(event.target)) scope.startPaneDrag(event, null, node);
    });
    section.tabIndex = 0;
    section.addEventListener('keydown', (event) => {
      if (event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10')) scope.showMenu(event, node);
    });
    if (node.kind === 'empty') {
      section.append(scope.shellPlaceholder(() => {
        scope.setPane(node, 'terminal');
      }));
    } else if (node.kind === 'terminal') {
      leaf.dispose = scope.terminalPane(section, node, leaf, rangeId);
    } else if (node.kind === 'chat') {
      Object.assign(leaf, scope.chatPane(section, node));
      const header = scope.element('header', '', 'pane-header chat-header');
      header.append(section.querySelector('.pane-tabs'), section.querySelector('.chat-skin-notice'));
      section.prepend(header);
    } else if (node.kind === 'changes') {
      Object.assign(leaf, scope.changesPane(section, rangeId));
    } else if (node.kind === 'log-editor') {
      Object.assign(leaf, scope.logEditorPane(section, rangeId));
    } else if (node.kind === 'compare') {
      Object.assign(leaf, mountRacePane({ section, element: scope.element, button: scope.button, safe: scope.safe, post: scope.post, tell: scope.tell }));
    } else if (node.kind === 'tasks') {
      const folderName = scope.data.ranges.find((range) => range.id === rangeId)?.name ?? '';
      Object.assign(leaf, mountTasksPane({ section, folderName, rangeId, post: scope.post, tell: scope.tell }));
    } else if (node.kind === 'ledger') {
      Object.assign(leaf, mountLedgerPane({ section, element: scope.element, button: scope.button, safe: scope.safe, post: scope.post }));
    } else if (scope.contents[node.kind]) {
      section.append(scope.contents[node.kind]);
      if (node.kind === 'editor') {
        const ed = document.getElementById('editor');
        leaf.find = {
          search(query) { return ed?.value ? findTextOffsets(ed.value, query) : []; },
          go(match) { if (ed && match) selectTextareaMatch(ed, match.start, match.end); },
          clear() {},
        };
      } else if (node.kind === 'files') {
        leaf.find = {
          async search(query) {
            const res = await scope.post('tool.findFiles', { query, rangeId });
            return Array.isArray(res?.matches) ? res.matches : [];
          },
          async go(match, all) {
            const explorer = scope.contents.files;
            const listEl = document.getElementById('file-list');
            const targetRow = match && explorer?._revealFilePath ? await explorer._revealFilePath(match.path) : null;
            const hitPaths = new Set(all.map((m) => m.path));
            for (const row of listEl?.querySelectorAll('.file-tree-row') ?? []) {
              row.classList.toggle('pane-find-hit', hitPaths.has(row.dataset.filePath));
              row.classList.toggle('pane-find-current', row === targetRow);
            }
            targetRow?.scrollIntoView({ block: 'nearest' });
          },
          clear() {
            for (const row of document.getElementById('file-list')?.querySelectorAll('.file-tree-row') ?? []) {
              row.classList.remove('pane-find-hit', 'pane-find-current');
            }
          },
        };
      }
      leaf.dispose = () => {
        if (section.contains(scope.contents[node.kind])) scope.parking.append(scope.contents[node.kind]);
      };
    }
    const header = section.querySelector('.pane-header, .panel-head');
    let toggle = header?.querySelector('.pane-toggle, #toggle-files');
    if (header) {
      if (!toggle) { toggle = scope.element('button', '', 'icon-button pane-toggle'); toggle.type = 'button'; header.append(toggle); }
      if (node.kind === 'terminal' && !header.querySelector('.terminal-run-track')) {
        const track = scope.createRunTrack(false);
        const anchor = header.querySelector('.pane-path');
        if (anchor) anchor.after(track);
        else toggle.before(track);
      }
      toggle.onclick = (event) => { event.stopPropagation(); scope.togglePane(scope.groupFor(node) ?? node); };
      const link = header.querySelector('.pane-link') ?? scope.linkButton(() => node);
      scope.linkControls.set(link, () => node);
      toggle.after(link);
    }
    return section;
  };

  scope.update = function update() {
    if (!scope.ready) return;
    scope.clearLinkPreview();
    scope.onRange(scope.data.activeRange);
    const previous = scope.root.firstElementChild;
    const zoomPane = scope.leaves.get(scope.zoomed)?.pane;
    const mounts = [];
    const tree = scope.render(zoomPane ? scope.groupFor(zoomPane) ?? zoomPane : scope.layout, mounts);
    scope.root.append(tree);
    for (const mount of mounts) mount();
    if (previous && !tree.contains(previous)) {
      const save = document.getElementById('save-file');
      const commit = document.getElementById('commit-file');
      if (previous.contains(save)) scope.contents.editor.querySelector('.header-actions').append(save, commit);
      for (const section of previous.querySelectorAll('.pane-group > .workbench-pane')) {
        const leaf = scope.leaves.get(section.dataset.pane);
        if (leaf) {
          scope.moveElement(scope.parking, section);
        }
      }
      for (const content of Object.values(scope.contents)) {
        if (previous.contains(content)) scope.moveElement(scope.parking, content);
      }
      if (previous !== tree) previous.remove();
    }
    const required = scope.minimum(scope.layout);
    scope.root.style.minWidth = required.width + 'px';
    scope.root.style.minHeight = required.height + 'px';
    let filesPane;
    visitPanes(scope.layout, (pane) => {
      if (pane.kind === 'files') filesPane = pane;
      const section = scope.leaves.get(pane.id)?.section;
      if (!section) return;
      const group = scope.groupFor(pane);
      const collapsed = Boolean(group?.collapsed ?? pane.collapsed);
      section.toggleAttribute('data-collapsed', collapsed && !(group?.tabs.length > 1));
      const toggle = section.querySelector('.pane-toggle, #toggle-files');
      if (toggle) scope.styleToggle(toggle, collapsed);
    });
    for (const leaf of scope.leaves.values()) leaf.section.toggleAttribute('data-focused', scope.leaves.get(scope.focused?.id) === leaf);
    if (scope.linkOrigin && !scope.root.contains(scope.leaves.get(scope.linkOrigin.id)?.section)) scope.selectLinkOrigin();
    else scope.refreshLinkControls();
    scope.store();
    scope.renderRanges();
    scope.renderAgentActivity();
    if (filesPane && scope.root.contains(scope.leaves.get(filesPane.id)?.section)) scope.onFiles(filesPane, scope.store);
    scope.activateChats();
    scope.resizeTerminals();
    if (scope.zoomedPaneId || scope.root.classList.contains('pane-zoomed-active')) scope.applyZoom();
  };

  scope.styleToggle = function styleToggle(toggle, collapsed) {
    toggle.setAttribute('aria-expanded', String(!collapsed));
    toggle.dataset.tip = collapsed ? 'Show pane' : 'Hide pane';
    toggle.setAttribute('aria-label', toggle.dataset.tip);
    if (!toggle.querySelector('use')) toggle.innerHTML = '<svg class="icon" aria-hidden="true"><use></use></svg>';
    toggle.querySelector('use').setAttribute('href', collapsed ? '#icon-eye-off' : '#icon-eye');
  };

  scope.togglePane = function togglePane(target) {
    scope.setCollapsed(target, !target.collapsed);
    scope.update();
  };

  scope.setCollapsed = function setCollapsed(target, collapsed) {
    let parent;
    function find(node, owner) {
      if (node === target) parent = owner;
      else node.children?.forEach((child) => find(child, node));
    }
    find(scope.layout);
    target.collapsed = collapsed;
    if (parent) {
      if (target.collapsed) target.previousRatio = parent.ratio ?? 50;
      else if (target.previousRatio !== undefined) { parent.ratio = target.previousRatio; delete target.previousRatio; }
    }
  };

  scope.applyZoom = function applyZoom() {
    for (const el of scope.root.querySelectorAll('.pane-zoomed-target')) el.classList.remove('pane-zoomed-target');
    if (scope.zoomedPaneId && scope.leaves.has(scope.zoomedPaneId)) {
      const leaf = scope.leaves.get(scope.zoomedPaneId);
      const target = leaf?.section?.closest('.pane-group') ?? leaf?.section;
      if (target && scope.root.contains(target)) {
        scope.root.classList.add('pane-zoomed-active');
        target.classList.add('pane-zoomed-target');
        scope.scheduleNativeLayout();
        requestAnimationFrame(() => window.dispatchEvent(new Event('resize')));
        return;
      }
    }
    scope.zoomedPaneId = null;
    scope.root.classList.remove('pane-zoomed-active');
    scope.scheduleNativeLayout();
    requestAnimationFrame(() => window.dispatchEvent(new Event('resize')));
  };
}
