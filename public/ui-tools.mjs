import { alertAgentId } from './alerts.mjs';

const tooltip = document.getElementById('tooltip');
let tipShow, tipHide, pointerX, pointerY;
function hideTip() {
  if (!tipHide) tipHide = setTimeout(() => { tooltip.hidden = true; tipHide = undefined; }, 500);
}
document.addEventListener('pointermove', (event) => {
  pointerX = event.clientX;
  pointerY = event.clientY;
  clearTimeout(tipShow);
  const current = document.elementFromPoint(pointerX, pointerY)?.closest('[data-tip]');
  if (current) { clearTimeout(tipHide); tipHide = undefined; } else hideTip();
  tipShow = setTimeout(() => {
    const target = document.elementFromPoint(pointerX, pointerY)?.closest('[data-tip]');
    if (!target) return;
    clearTimeout(tipHide);
    tipHide = undefined;
    tooltip.textContent = target.dataset.tip;
    tooltip.hidden = false;
    const rect = target.getBoundingClientRect(), box = tooltip.getBoundingClientRect();
    tooltip.style.setProperty('left', Math.max(0, Math.min(rect.left, innerWidth - box.width)) + 'px');
    tooltip.style.setProperty('top', (rect.bottom + 4 + box.height > innerHeight ? Math.max(0, rect.top - box.height - 4) : rect.bottom + 4) + 'px');
  }, 1000);
});
document.addEventListener('pointerout', (event) => {
  if (!event.relatedTarget) { clearTimeout(tipShow); hideTip(); }
});
import {
  activePane,
  addAgentTabsToLayout,
  assignAgentTerminalsToPlaceholders,
  cloneCleanLayout,
  collapse,
  createLayoutHistory,
  findNode as findNodeIn,
  groupFor as groupForIn,
  hasPane,
  linkedMembers,
  linkedSplit as linkedSplitIn,
  migrateLayout,
  newPane,
  paneGroup,
  parentSplit as parentSplitIn,
  replace,
  tabKinds,
  unlinkPane as unlinkPaneIn,
  visitPanes,
} from './pane-tree.mjs';
import {
  confirmAutoApproveDialog,
  confirmProjectSetupDialog,
  openAgentTerminalsDialog,
  showActivityDialog,
  workflowRequirementsDialog,
} from './agent-dialogs.mjs';
import { showProjectTeamDialog } from './project-team-dialog.mjs';
import { showStageViewDialog, mountTasksPane } from './stage-view.mjs';
import { SKILL_PACK_OPTIONS } from './guided-setup-logic.mjs';
import { syncTerminalTheme } from './terminal-theme.mjs';
import { showPermissionBypassBadge } from './paste-guard.mjs';
import { createAwayDigestController } from './away-digest.mjs';
import { accumulateAgentTime, formatDuration, readAgentHours, showAgentHoursCounter, showDogieRunTime, summarizeLast7Days, writeAgentHours } from './run-time.mjs';
import { findTextOffsets, selectTextareaMatch } from './terminal-media.mjs';
export { syncTerminalTheme };
import { createPaneFinder } from './pane-finder.mjs';
import { mountChangesPane, mountLogEditorPane } from './pane-changes.mjs';
import { commitIcon, createWorkbenchUi } from './pane-files.mjs';
import { mountTerminalPane } from './pane-terminal.mjs';
import { mountChatPane } from './pane-chat.mjs';
import { mountRacePane } from './pane-race.mjs';
import { mountLedgerPane } from './pane-ledger.mjs';
export { createWorkbenchUi };

export const defaultLogoChroma = '#68b8ff';
const logoSources = {
  idle: '/assets/jackalope-mono-idle.png',
  leap: '/assets/jackalope-mono-leap.png',
};
const logoImages = Object.fromEntries(Object.entries(logoSources).map(([pose, src]) => {
  const image = new Image();
  image.src = src;
  return [pose, image.decode().then(() => image)];
}));
const logoCache = new Map();
let logoChroma = localStorage.getItem('jackalope-logo-chroma') || defaultLogoChroma;
let logoRevision = 0;

export async function setLogoChroma(color) {
  logoChroma = color;
  document.documentElement.style.setProperty('--logo-chroma', color);
  document.getElementById('splash').style.color = color;
  localStorage.setItem('jackalope-logo-chroma', color);
  const revision = ++logoRevision;
  if (!logoCache.has(color)) {
    logoCache.set(color, Promise.all(Object.entries(logoImages).map(async ([pose, loaded]) => {
      const image = await loaded;
      const canvas = document.createElement('canvas');
      canvas.width = image.naturalWidth; canvas.height = image.naturalHeight;
      const context = canvas.getContext('2d');
      context.drawImage(image, 0, 0);
      const pixels = context.getImageData(0, 0, canvas.width, canvas.height);
      if (pose === 'idle') {
        let bottom = 0;
        for (let i = 3; i < pixels.data.length; i += 4) {
          if (pixels.data[i] === 255) bottom = Math.floor((i - 3) / 4 / canvas.width) + 1;
        }
        document.querySelector('.brand').style.setProperty('--logo-bottom-offset', (1 - bottom / canvas.height) * 20 + 'px');
      }
      const rgb = [1, 3, 5].map((offset) => parseInt(color.slice(offset, offset + 2), 16));
      const target = .2126 * rgb[0] + .7152 * rgb[1] + .0722 * rgb[2];
      for (let i = 0; i < pixels.data.length; i += 4) {
        const light = .2126 * pixels.data[i] + .7152 * pixels.data[i + 1] + .0722 * pixels.data[i + 2];
        for (let channel = 0; channel < 3; channel++) {
          pixels.data[i + channel] = light <= target && target > 0
            ? rgb[channel] * light / target
            : rgb[channel] + (255 - rgb[channel]) * (light - target) / (255 - target || 1);
        }
      }
      context.putImageData(pixels, 0, 0);
      return [pose, canvas.toDataURL()];
    })).then(Object.fromEntries));
  }
  const tinted = await logoCache.get(color);
  if (revision !== logoRevision) return;
  for (const image of document.querySelectorAll('[data-logo-pose]')) image.src = tinted[image.dataset.logoPose];
  updateAppIcon(tinted.idle, color);
}

function updateAppIcon(idleDataUrl, accentColor) {
  const img = new Image();
  img.onload = () => {
    const size = 64;
    const c = document.createElement('canvas');
    c.width = size; c.height = size;
    const ctx = c.getContext('2d');
    const pad = 2.5;
    const w = size - pad * 2;
    const r = w * 0.24;
    ctx.beginPath();
    ctx.moveTo(pad + r, pad);
    ctx.lineTo(pad + w - r, pad);
    ctx.quadraticCurveTo(pad + w, pad, pad + w, pad + r);
    ctx.lineTo(pad + w, pad + w - r);
    ctx.quadraticCurveTo(pad + w, pad + w, pad + w - r, pad + w);
    ctx.lineTo(pad + r, pad + w);
    ctx.quadraticCurveTo(pad, pad + w, pad, pad + w - r);
    ctx.lineTo(pad, pad + r);
    ctx.quadraticCurveTo(pad, pad, pad + r, pad);
    ctx.closePath();
    const bg = getComputedStyle(document.documentElement).getPropertyValue('--well').trim() || '#0c0e12';
    ctx.fillStyle = bg;
    ctx.fill();
    ctx.lineWidth = 2.5;
    ctx.strokeStyle = accentColor;
    ctx.stroke();
    const inner = w * 0.82;
    const scale = Math.min(inner / img.naturalWidth, inner / img.naturalHeight);
    const dw = img.naturalWidth * scale;
    const dh = img.naturalHeight * scale;
    ctx.drawImage(img, (size - dw) / 2, (size - dh) / 2, dw, dh);
    const dataUrl = c.toDataURL('image/png');
    const link = document.querySelector('link[rel="icon"]');
    if (link) link.href = dataUrl;
    if (window.chrome?.webview) {
      window.chrome.webview.postMessage({
        action: 'window.icon',
        png: dataUrl.split(',')[1],
        theme: document.documentElement.dataset.theme || 'default-dark',
        chroma: accentColor,
        well: bg,
      });
    }
  };
  img.src = idleDataUrl;
}

export function logoChromaValue() { return logoChroma; }

const brandIcon = document.querySelector('.brand-icon');
if (brandIcon) { brandIcon.dataset.logoPose = 'idle'; brandIcon.src = logoSources.idle; }
for (const image of document.querySelectorAll('img[src="/assets/jackalope-leap.png"]')) {
  image.dataset.logoPose = 'leap'; image.src = logoSources.leap;
}
setLogoChroma(logoChroma);

const predictionsEnabled = () => localStorage.getItem('jackalope-terminal-predictions') === 'true';

export const versionHistoryMessage = "Version history isn't set up for this project";

export function buildDogiesRenderState({ groupId, folder, entries, showYolo, showRuntime, showAgentHours, focusedPane, visible = true, formatAge = () => '', now = Date.now() }) {
  const display = entries.map(({ pane, account, name, agent, model, attention, working, risky, approvalMode, startedAt, activity, isConnected = true }) => {
    const effectiveStartedAt = !account && agent ? (startedAt || activity || now) : 0;
    return {
      pane,
      account,
      name,
      agent,
      model,
      needs: Boolean(attention),
      risky: Boolean(risky && showYolo),
      autoApprove: approvalMode === 'auto',
      startedAt: showRuntime && effectiveStartedAt ? effectiveStartedAt : 0,
      runtimeLabel: showRuntime && effectiveStartedAt ? `running ${formatDuration(now - effectiveStartedAt)}` : '',
      running: Boolean(working && activity > now - 3000 && visible && isConnected),
      age: formatAge(activity),
      current: focusedPane === pane && (!account || pane.account === account),
    };
  });
  const signature = JSON.stringify([groupId, folder, Boolean(showRuntime), Boolean(showAgentHours), display.map(({ pane, runtimeLabel, ...entry }) => [pane.id, entry])]);
  return { display, signature };
}

export function buildAgentHoursDisplay({ enabled, daysMap, now = Date.now() }) {
  if (!enabled) return null;
  const { todayMs, tooltip } = summarizeLast7Days(daysMap, now);
  return { text: `Agent time today ${formatDuration(todayMs)}`, tooltip, todayMs };
}

export function startVersionHistory(post, rangeId) {
  return post('tool.initVersionHistory', { rangeId });
}

function element(tag, text, className) {
  const node = document.createElement(tag);
  if (text) node.textContent = text;
  if (className) node.className = className;
  return node;
}

export function noticeLifetime(notice) {
  let timer;
  let flash;
  function stop() { clearTimeout(timer); }
  notice.addEventListener('pointerenter', stop);
  notice.addEventListener('focusin', stop);
  notice.addEventListener('click', stop);
  return {
    stop,
    start(expire) {
      stop();
      flash?.cancel();
      if (!matchMedia('(prefers-reduced-motion: reduce)').matches) {
        flash = notice.animate([
          { boxShadow: 'inset 0 0 0 2px var(--phosphor)' },
          { boxShadow: 'inset 0 0 0 2px transparent' },
        ], { duration: 500, iterations: 2, easing: 'ease-out' });
      }
      timer = setTimeout(expire, 120_000);
    },
  };
}

export function createWorkbenchPanes({ root, bindDrop, chatAction, post, tell, onFiles, openFile, onRange, showWorkbench, pickFolder, openRoleTarget, assignedRole, copyRole, onAgentChange, onAlert, getReadyAgents, onOpenAccounts }) {
  const firstRange = { id: crypto.randomUUID(), root: '', layout: null };
  let data = { activeRange: firstRange.id, ranges: [firstRange] };
  let savedLayout;
  let saveTimer;
  let revision = 0;
  const writer = crypto.randomUUID();
  let ready = false;
  const chatActivity = new Map();
  const terminalAgents = new Map();
  const externalChats = new Set();
  const releasingChats = new Map();
  const openingChats = new Set();
  let chatAccounts;
  const agentLabels = { codex: 'Codex', claude: 'Claude Code', 'claude-code': 'Claude Code', gemini: 'Gemini', agy: 'Antigravity', grok: 'Grok Build', ollama: 'Ollama (local)', lmstudio: 'LM Studio (local)' };
  const agentBanners = { codex: /OpenAI Codex \(v\d/, claude: /Claude Code/, gemini: /Gemini CLI/, agy: /\bAntigravity\b/, grok: /Grok Build/, ollama: /OpenAI Codex \(v\d/, lmstudio: /OpenAI Codex \(v\d/ };
  const agentNeedsYouPatterns = {};
  const agentManifestMap = new Map();
  const attentionPattern = /(\[y\/n\]|\(y\/n\)|press enter)/i;
  const processingPattern = /([⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏]|esc to interrupt|ctrl\+c to (?:cancel|interrupt)|\b(?:thinking|working|processing|searching|running|analyzing|planning)\b(?:\.{2,3}|…))/i;
  const agentBusy = (state) => Boolean(state?.agent && !state.attention && state.working);
  const activeRange = () => data.ranges.find((range) => range.id === data.activeRange);
  let layout = activeRange().layout ?? newPane('empty');
  let focused = null;
  let zoomed = null;
  const ranges = document.getElementById('range-list');
  const dogies = document.getElementById('dogie-list');
  new MutationObserver(() => {
    for (const line of dogies.querySelectorAll('.dogie-usage-line')) {
      if (line.firstChild?.nodeType !== Node.TEXT_NODE) continue;
      if (line.firstChild.nodeValue === 'D') line.firstChild.nodeValue = 'Daily';
      else if (line.firstChild.nodeValue === 'W') line.firstChild.nodeValue = 'Weekly';
    }
  }).observe(dogies, { childList: true, subtree: true });
  const addRange = document.getElementById('range-add');
  const rangeForm = document.getElementById('range-form');
  const newProjectDialog = document.getElementById('new-project-dialog');
  const newProjectForm = document.getElementById('new-project-form');
  const newProjectPick = document.getElementById('new-project-pick');
  const newProjectCancel = document.getElementById('new-project-cancel');
  const newProjectError = document.getElementById('new-project-error');
  const parking = document.createElement('div');
  parking.hidden = true;
  document.body.append(parking);
  const contents = {
    files: document.querySelector('.explorer'),
    editor: document.querySelector('.editor-panel'),
    preview: document.querySelector('.preview-panel'),
  };
  for (const content of Object.values(contents)) parking.append(content);
  const leaves = new Map();
  const awayDigest = createAwayDigestController({
    onFocusPane(paneId) {
      const leaf = leaves.get(paneId);
      if (leaf?.pane) focusDogie({ pane: leaf.pane });
    },
  });
  const groupViews = new WeakMap();
  const native = window.chrome?.webview;
  let lastNativeLayout = '';
  let layoutFrame;
  let paneDrag;
  let linkOrigin;
  let linkOverlay;
  let resizingDivider = false;
  const linkControls = new WeakMap();
  let suppressDragClick = false;
  const dragGroups = new WeakMap();
  const menu = element('div', '', 'pane-menu');
  menu.hidden = true;
  const subMenu = element('div', '', 'pane-menu pane-submenu');
  subMenu.hidden = true;
  const deleteMenu = element('div', '', 'pane-menu pane-submenu');
  deleteMenu.hidden = true;
  document.body.append(menu, subMenu, deleteMenu);
  const openFlyouts = new Set();
  function closeFlyouts() {
    for (const flyout of openFlyouts) flyout.hidden = true;
    openFlyouts.clear();
    subMenu.hidden = true;
    deleteMenu.hidden = true;
  }
  /** A menu row that opens its own list beside the menu. Returns the row and the list, to append in order. */
  function menuGroup(label, items) {
    const trigger = element('button', '', 'pane-menu-group-trigger');
    trigger.type = 'button';
    trigger.append(element('span', label), element('span', '›', 'pane-menu-arrow'));
    const flyout = element('div', '', 'pane-menu pane-flyout');
    flyout.hidden = true;
    flyout.append(...items);
    const open = (focus) => {
      if (flyout.hidden) {
        closeFlyouts();
        flyout.hidden = false;
        openFlyouts.add(flyout);
        const row = trigger.getBoundingClientRect();
        const side = row.right + 2 + flyout.offsetWidth <= innerWidth ? row.right + 2 : row.left - flyout.offsetWidth - 2;
        flyout.style.left = `${Math.max(0, side)}px`;
        flyout.style.top = `${Math.max(0, Math.min(row.top - 5, innerHeight - flyout.offsetHeight))}px`;
        scheduleNativeLayout();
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
      closeFlyouts();
      trigger.focus();
    });
    return [trigger, flyout];
  }
  const menuDivider = () => element('div', '', 'pane-menu-divider');
  // Pointing at an ordinary row of the menu closes whatever group was open.
  menu.addEventListener?.('pointerover', (event) => {
    const row = event.target.closest?.('button');
    if (row?.parentElement === menu && row.className !== 'pane-menu-group-trigger') closeFlyouts();
  });
  let savedLayoutsCache = [];
  let starterLayoutsCache = [];
  let defaultFlowStateLayout = null;
  async function refreshSavedLayouts() {
    try {
      const result = await post('tool.savedLayoutsList');
      if (result?.notice) tell(result.notice, true);
      savedLayoutsCache = Array.isArray(result?.layouts) ? result.layouts : [];
      starterLayoutsCache = Array.isArray(result?.starters) ? result.starters : [];
      if (result?.defaultLayout) defaultFlowStateLayout = result.defaultLayout;
    } catch {
      savedLayoutsCache = [];
      starterLayoutsCache = [];
    }
    return savedLayoutsCache;
  }
  let layoutConfirmDialog;
  function confirmDeleteLayout(name) {
    return new Promise((resolve) => {
      if (!layoutConfirmDialog) {
        layoutConfirmDialog = document.createElement('dialog');
        layoutConfirmDialog.className = 'routing-prompt layout-confirm-dialog';
        document.body.append(layoutConfirmDialog);
      }
      layoutConfirmDialog.replaceChildren();
      const msg = document.createElement('p');
      msg.textContent = 'Deleting this layout will permanently erase it, are you sure you want to continue?';
      const actions = element('div', '', 'row');
      const finish = (answer) => {
        if (layoutConfirmDialog.open) layoutConfirmDialog.close();
        resolve(answer);
      };
      const yesBtn = button('YES', () => finish(true));
      yesBtn.className = 'primary';
      const cancelBtn = button('CANCEL', () => finish(false));
      actions.append(yesBtn, cancelBtn);
      layoutConfirmDialog.append(msg, actions);
      layoutConfirmDialog.oncancel = (event) => { event.preventDefault(); finish(false); };
      layoutConfirmDialog.showModal();
      cancelBtn.focus();
    });
  }
  function applyLoadedLayout(nextLayout) {
    zoomed = null;
    linkOrigin = undefined;
    clearLinkPreview();
    layout = migrateLayout(cloneCleanLayout(nextLayout));
    focused = activePane(layout);
    update();
    saveLayout();
  }
  let layoutTipTimer;
  function hideLayoutTooltip() {
    clearTimeout(layoutTipTimer);
    layoutTipTimer = undefined;
    if (tooltip) tooltip.hidden = true;
  }
  function scheduleLayoutTooltip(target, text) {
    hideLayoutTooltip();
    if (!text || !tooltip) return;
    layoutTipTimer = setTimeout(() => {
      if (subMenu.hidden || !target.isConnected) return;
      tooltip.textContent = text;
      tooltip.hidden = false;
      const menuRect = subMenu.getBoundingClientRect();
      const rowRect = target.getBoundingClientRect();
      const box = tooltip.getBoundingClientRect();
      const gap = 6;
      const fitsRight = menuRect.right + gap + box.width <= innerWidth - gap;
      const fitsLeft = menuRect.left - gap - box.width >= gap;
      let left;
      if (fitsRight) left = menuRect.right + gap;
      else if (fitsLeft) left = menuRect.left - gap - box.width;
      else left = Math.max(gap, Math.min(menuRect.right + gap, innerWidth - box.width - gap));
      const top = Math.max(gap, Math.min(rowRect.top, innerHeight - box.height - gap));
      tooltip.style.setProperty('left', `${Math.round(left)}px`);
      tooltip.style.setProperty('top', `${Math.round(top)}px`);
    }, 300);
  }
  function openLayoutSubmenu(anchor) {
    subMenu.replaceChildren();
    deleteMenu.hidden = true;
    hideLayoutTooltip();
    const savedNames = new Set(savedLayoutsCache.map((e) => String(e.name || '').toLowerCase()));
    const visibleStarters = starterLayoutsCache.filter((e) => !savedNames.has(String(e.name || '').toLowerCase()));
    if (visibleStarters.length) {
      subMenu.append(element('div', 'Starter layouts', 'pane-menu-label'));
      for (const entry of visibleStarters) {
        const itemBtn = button(entry.name, () => {
          dismissMenu();
          applyLoadedLayout(entry.layout);
          tell(`Loaded starter layout "${entry.name}".`);
        });
        itemBtn.dataset.starterLayout = entry.name;
        if (entry.description) {
          itemBtn.setAttribute('aria-description', entry.description);
          itemBtn.addEventListener('pointerenter', () => scheduleLayoutTooltip(itemBtn, entry.description));
          itemBtn.addEventListener('pointerleave', hideLayoutTooltip);
          itemBtn.addEventListener('focus', () => scheduleLayoutTooltip(itemBtn, entry.description));
          itemBtn.addEventListener('blur', hideLayoutTooltip);
        }
        subMenu.append(itemBtn);
      }
      subMenu.append(element('div', '', 'pane-menu-divider'));
    }
    subMenu.append(element('div', 'Saved layouts', 'pane-menu-label'));
    if (!savedLayoutsCache.length) {
      const empty = element('div', 'No saved layouts', 'pane-menu-label');
      subMenu.append(empty);
    } else {
      for (const entry of savedLayoutsCache) {
        const itemBtn = button(entry.name, () => {
          dismissMenu();
          applyLoadedLayout(entry.layout);
          tell(`Loaded layout "${entry.name}".`);
        });
        itemBtn.dataset.savedLayout = entry.name;
        itemBtn.addEventListener('pointerenter', hideLayoutTooltip);
        itemBtn.addEventListener('focus', hideLayoutTooltip);
        itemBtn.addEventListener('contextmenu', (ev) => {
          ev.preventDefault();
          ev.stopPropagation();
          hideLayoutTooltip();
          deleteMenu.replaceChildren();
          const del = button('Delete', async () => {
            dismissMenu();
            const ok = await confirmDeleteLayout(entry.name);
            if (!ok) return;
            const res = await post('tool.savedLayoutDelete', { name: entry.name });
            savedLayoutsCache = Array.isArray(res?.layouts) ? res.layouts : [];
            tell(`Deleted layout "${entry.name}".`);
          });
          deleteMenu.append(del);
          deleteMenu.hidden = false;
          deleteMenu.style.left = `${Math.max(0, Math.min(ev.clientX, innerWidth - deleteMenu.offsetWidth))}px`;
          deleteMenu.style.top = `${Math.max(0, Math.min(ev.clientY, innerHeight - deleteMenu.offsetHeight))}px`;
        });
        subMenu.append(itemBtn);
      }
    }
    subMenu.onkeydown = (ev) => {
      if (ev.key !== 'ArrowDown' && ev.key !== 'ArrowUp') return;
      const items = [...subMenu.querySelectorAll('button')];
      if (!items.length) return;
      ev.preventDefault();
      const idx = items.indexOf(/** @type {HTMLButtonElement} */ (document.activeElement));
      const next = ev.key === 'ArrowDown'
        ? items[(idx + 1 + items.length) % items.length]
        : items[(idx - 1 + items.length) % items.length];
      next.focus();
    };
    subMenu.hidden = false;
    const rect = anchor.getBoundingClientRect();
    const rightSpace = innerWidth - rect.right;
    const left = rightSpace >= subMenu.offsetWidth + 4 ? rect.right + 2 : Math.max(0, rect.left - subMenu.offsetWidth - 2);
    const top = Math.max(0, Math.min(rect.top, innerHeight - subMenu.offsetHeight));
    subMenu.style.left = `${left}px`;
    subMenu.style.top = `${top}px`;
  }
  async function resetToFlowState() {
    if (!defaultFlowStateLayout) await refreshSavedLayouts();
    if (defaultFlowStateLayout) {
      applyLoadedLayout(defaultFlowStateLayout);
      tell('Layout reset to flow-state.');
    } else {
      applyLoadedLayout(newPane('empty'));
      tell('Layout reset.');
    }
  }
  const contextMenuMargin = 56;
  const withinMenuBox = (el, x, y) => {
    if (el.hidden) return false;
    const r = el.getBoundingClientRect();
    return x >= r.left - contextMenuMargin && x <= r.right + contextMenuMargin &&
      y >= r.top - contextMenuMargin && y <= r.bottom + contextMenuMargin;
  };
  document.addEventListener('pointermove', (event) => {
    if (menu.hidden || menu.dataset.contextMenu !== 'true') return;
    if (!withinMenuBox(menu, event.clientX, event.clientY) &&
        !withinMenuBox(subMenu, event.clientX, event.clientY) &&
        ![...openFlyouts].some((flyout) => withinMenuBox(flyout, event.clientX, event.clientY)) &&
        !withinMenuBox(deleteMenu, event.clientX, event.clientY)) {
      dismissMenu();
    }
  });
  let initialized = false;
  native?.addEventListener('message', ({ data }) => {
    if (data?.type === 'chat.released') {
      releasingChats.get(data.account)?.();
      return;
    }
    if (data?.type !== 'chat.status') return;
    if (!data.pane) {
      if (!data.ok) tell(data.message, true);
      return;
    }
    openingChats.delete(data.account);
    for (const leaf of leaves.values()) {
      if (!leaf.accounts?.().some(({ id }) => id === data.account)) continue;
      if (data.ok) leaf.docked(data.account, data.skinPath, data.browser);
      else leaf.failed(data.account, data.stage, data.detail, data.logPath);
    }
  });

  function syncNativeLayout() {
    if (!native) return;
    const slots = [];
    const update = document.getElementById('core-update');
    const overlay = update.hidden ? null : update.getBoundingClientRect();
    if (!paneDrag?.active && !linkOrigin && !document.querySelector('dialog[open]') && root.closest('.view') && !root.closest('.view').hidden &&
        document.getElementById('splash').hidden) {
      const surfaces = [...root.querySelectorAll('[data-native-chat]')];
      surfaces.sort((left, right) => Number(left.dataset.nativeChat === focused?.id) - Number(right.dataset.nativeChat === focused?.id));
      for (const surface of surfaces) {
        const rect = surface.getBoundingClientRect();
        if (!surface.dataset.account || externalChats.has(surface.dataset.account) || !rect.width || !rect.height) continue;
        if (!menu.hidden && [menu, ...openFlyouts].some((shown) => {
          const overlay = shown.getBoundingClientRect();
          return rect.left < overlay.right && rect.right > overlay.left &&
            rect.top < overlay.bottom && rect.bottom > overlay.top;
        })) continue;
        const scale = window.devicePixelRatio;
        slots.push({
          pane: surface.dataset.nativeChat, account: surface.dataset.account,
          left: Math.round(rect.left * scale), top: Math.round(rect.top * scale),
          right: Math.round(rect.right * scale), bottom: Math.round(rect.bottom * scale),
        });
      }
    }
    const scale = window.devicePixelRatio;
    const updatePill = overlay && {
      left: Math.round(overlay.left * scale), top: Math.round(overlay.top * scale),
      right: Math.round(overlay.right * scale), bottom: Math.round(overlay.bottom * scale),
    };
    const message = { action: 'chat.layout', slots, updatePill };
    const signature = JSON.stringify(message);
    if (signature !== lastNativeLayout) {
      lastNativeLayout = signature;
      native.postMessage(message);
    }
  }

  function scheduleNativeLayout() {
    if (!native) return;
    cancelAnimationFrame(layoutFrame);
    layoutFrame = requestAnimationFrame(syncNativeLayout);
  }
  function scheduleNativeLayoutAndActivate() {
    scheduleNativeLayout();
    if (!document.querySelector('dialog[open]') && document.getElementById('splash')?.hidden && root.closest('.view') && !root.closest('.view').hidden) {
      activateChats();
    }
  }
  if (native) {
    new ResizeObserver(scheduleNativeLayout).observe(root);
    new ResizeObserver(scheduleNativeLayout).observe(document.body);
    new ResizeObserver(scheduleNativeLayout).observe(document.getElementById('core-update'));
    new MutationObserver(scheduleNativeLayout).observe(root.closest('.view'), { attributes: true, attributeFilter: ['hidden'] });
    new MutationObserver(scheduleNativeLayoutAndActivate).observe(document.getElementById('splash'), { attributes: true, attributeFilter: ['hidden'] });
    new MutationObserver((records) => {
      const dialogChanged = records.some((r) => (r.type === 'attributes' && r.target instanceof Element && r.target.tagName === 'DIALOG')
        || [...r.removedNodes, ...r.addedNodes].some((n) => n instanceof Element && (n.tagName === 'DIALOG' || Boolean(n.querySelector?.('dialog')))));
      if (dialogChanged) scheduleNativeLayoutAndActivate();
    }).observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['open'] });
    addEventListener('resize', scheduleNativeLayout);
    addEventListener('scroll', scheduleNativeLayout, true);
  }

  function safe(action) {
    return async (...args) => {
      try { await action(...args); } catch (error) { tell(error.message, true); }
    };
  }
  function button(label, action) {
    const node = element('button', label);
    node.type = 'button';
    node.addEventListener('click', safe(action));
    return node;
  }
  const layoutHistory = createLayoutHistory(20);
  let replayingHistory = false;
  function recordHistory() {
    if (!ready || replayingHistory) return;
    layoutHistory.record(activeRange()?.id, layout);
  }
  function reconcileLivePanes(node) {
    if (!node) return node;
    if (node.children) {
      node.children = node.children.map(reconcileLivePanes);
      return node;
    }
    if (node.tabs) {
      node.tabs = node.tabs.map(reconcileLivePanes);
      return node;
    }
    const leaf = leaves.get(node.id);
    if (!leaf || leaf.pane === node || leaf.pane.kind !== node.kind) return node;
    const live = leaf.pane;
    if (node.collapsed) live.collapsed = true; else delete live.collapsed;
    if (node.previousRatio !== undefined) live.previousRatio = node.previousRatio; else delete live.previousRatio;
    if (node.linkGroup) live.linkGroup = node.linkGroup; else delete live.linkGroup;
    if (node.account !== undefined) live.account = node.account; else delete live.account;
    if (Array.isArray(node.accounts)) live.accounts = node.accounts; else delete live.accounts;
    return live;
  }
  const paneSession = (pane) => leaves.get(pane?.id)?.pane?.session ?? pane?.session;
  function applyHistoryStep(delta) {
    if (!ready) return false;
    const next = layoutHistory.step(activeRange()?.id, layout, delta);
    if (!next) return false;
    replayingHistory = true;
    try {
      zoomed = null;
      linkOrigin = undefined;
      clearLinkPreview();
      layout = reconcileLivePanes(next);
      focused = activePane(layout);
      update();
      saveLayout();
    } finally { replayingHistory = false; }
    return true;
  }
  function store() {
    if (!ready) return;
    activeRange().layout = layout;
    recordHistory();
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => saveLayout(), 500);
  }

  function saveLayout(keepalive = false) {
    if (!ready) return;
    clearTimeout(saveTimer);
    const serialized = JSON.stringify(data, (key, value) =>
      key === 'transport' || key === 'session' || key === 'agent' ? undefined : value);
    if (serialized === savedLayout && !keepalive) return;
    savedLayout = serialized;
    const body = JSON.stringify({ action: 'state.save', state: JSON.parse(serialized), writer, revision: ++revision });
    fetch('/api/control', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body, keepalive })
      .then(async (response) => {
        if (!response.ok) throw new Error((await response.json()).error);
      }).catch((error) => {
        if (savedLayout === serialized) savedLayout = undefined;
        if (!keepalive) tell(error.message, true);
      });
  }
  addEventListener('pagehide', () => saveLayout(true));


  const groupFor = (pane, node = layout) => groupForIn(pane, node);
  const parentSplit = (slot, node = layout) => parentSplitIn(slot, node);
  const linkedSplit = (slot) => linkedSplitIn(slot, layout);
  const unlinkPane = (pane) => unlinkPaneIn(pane, layout);

  function focusTab(pane, expand = false) {
    const group = groupFor(pane);
    focused = pane;
    if (group) {
      group.active = pane.id;
      if (expand && group.collapsed) setCollapsed(group, false);
    }
    if (zoomed && group) zoomed = pane.id;
    update();
    const leaf = leaves.get(pane.id);
    if (!leaf.section.getClientRects().length) {
      groupViews.get(group)?.find((tab) => tab.pane === pane)?.select.focus();
    } else if (leaf.focus) leaf.focus();
    else leaf.section.focus();
  }

  function age(timestamp) {
    if (!timestamp) return '';
    const minutes = Math.max(0, Math.floor((Date.now() - timestamp) / 60000));
    return minutes >= 1440 ? Math.floor(minutes / 1440) + 'd'
      : minutes >= 60 ? Math.floor(minutes / 60) + 'h'
        : minutes ? minutes + 'm' : 'now';
  }

  let dogieSignature;

  function accountTarget(account) {
    return { target: { kind: 'account', accountId: account.id }, name: account.label };
  }

  function terminalTarget(pane, range, name) {
    return { target: { kind: 'terminal', paneId: pane.id }, rangeId: range.id, name, project: range.name, sessionId: paneSession(pane) };
  }

  const TEAM_ROLE_BY_LIBRARY_ID = { orchestrator: 'orchestrator', planner: 'planner', 'planner-checker': 'planner', builder: 'builder', explorer: 'explorer', reviewer: 'reviewer' };
  /** Team role -> agent id for open agent panes in this range that have a Library role assigned. */
  function paneRoleAssignments(rangeId) {
    const out = {};
    if (rangeId !== data.activeRange) return out;
    for (const { pane, agent, account } of dogieEntries()) {
      if (account || !agent) continue;
      const teamRole = TEAM_ROLE_BY_LIBRARY_ID[assignedRole(terminalTarget(pane, activeRange(), ''))?.id];
      if (teamRole && !out[teamRole]) out[teamRole] = agent;
    }
    return out;
  }

  function roleButton(target) {
    const control = button('R', () => openRoleTarget(target));
    control.className = 'role-button';
    control.title = 'Assign role';
    control.setAttribute('aria-label', 'Assign role');
    return control;
  }

  function dogieEntries({ includeShells = false } = {}) {
    const entries = [];
    visitPanes(layout, (pane) => {
      const leaf = leaves.get(pane.id);
      const state = terminalAgents.get(paneSession(pane));
      const plannedAgent = !state && pane.kind === 'terminal' ? pane.startedAgent : null;
      if (leaf && state && (state.agent || includeShells)) {
        if (state.agent && !state.startedAt) state.startedAt = state.activity || Date.now();
        entries.push({ pane, agent: state.agent, name: agentLabels[state.agent] ?? 'Shell',
          model: state.model, attention: state.attention, working: state.working, risky: Boolean(state.risky), approvalMode: state.approvalMode ?? 'ask', startedAt: state.startedAt || 0, activity: state.activity });
      }
      else if (leaf && plannedAgent) entries.push({ pane, agent: plannedAgent, name: agentLabels[plannedAgent] ?? pane.label ?? plannedAgent,
        model: '', attention: false, working: false, risky: false, approvalMode: 'ask', startedAt: 0, activity: 0 });
      for (const account of leaf?.accounts?.() ?? []) {
        entries.push({ pane, account: account.id, accountProvider: account.provider, agent: account.provider === 'chatgpt' ? 'codex' : account.provider, name: account.label, model: account.model, activity: chatActivity.get(account.id) });
      }
    });
    return entries;
  }

  function availableTargets({ exclude = [], rangeId = data.activeRange } = {}) {
    if (!ready || rangeId !== data.activeRange) return [];
    const chatProviders = {
      chatgpt: ['chatgpt-web', 'chatgpt-images'],
      gemini: ['gemini-web', 'gemini-deep-research', 'nano-banana'],
      claude: ['claude'],
      grok: ['grok'],
    };
    return dogieEntries({ includeShells: true }).flatMap((entry) => {
      const { pane, account, accountProvider, agent, name } = entry;
      const id = account || paneSession(pane);
      const kind = account ? 'account' : 'terminal';
      const providerIds = account ? chatProviders[accountProvider] ?? [accountProvider]
        : [agent === 'agy' ? 'gemini' : agent === 'gemini' ? 'gemini-cli' : agent].filter(Boolean);
      if (!id || exclude.some((value) => value === id || providerIds.includes(value))) return [];
      return [{ id, kind, label: name, providerIds, entry }];
    });
  }

  function focusDogie({ pane, account }) {
    showWorkbench();
    const leaf = leaves.get(pane.id);
    if (account) leaf.selectAccount(account);
    if (groupFor(pane)) {
      if (zoomed && groupFor(pane) !== groupFor(leaves.get(zoomed)?.pane)) zoomed = null;
      focusTab(pane, true);
      return;
    }
    if (zoomed && zoomed !== pane.id) { zoomed = null; update(); }
    if (leaf.focus) leaf.focus();
    else leaf.section.focus();
  }

  const orchestrationBar = element('div', '', 'dogie-orchestration-bar');
  const orchestrationRow = element('label', '', 'dogie-orchestration');
  const orchestrationBox = element('input', '', 'toggle-switch');
  orchestrationBox.type = 'checkbox';
  orchestrationBox.setAttribute('role', 'switch');
  orchestrationBox.setAttribute('aria-label', 'Orchestration');
  orchestrationRow.append(orchestrationBox, element('span', 'Orchestration'));
  const tasksBtn = button('Tasks', () => {
    const range = activeRange();
    if (!range) return;
    return showStageViewDialog({ folderName: range.name, rangeId: range.id, post, tell, openPane: () => addPane(newPane('tasks')) });
  });
  tasksBtn.className = 'btn btn-compact dogie-tasks-btn';
  tasksBtn.hidden = true;
  orchestrationBar.append(orchestrationRow, tasksBtn);
  orchestrationBar.hidden = true;
  orchestrationRow.hidden = true;
  dogies.before?.(orchestrationBar);

  function resumableLeaves() {
    const found = [];
    if (!ready) return found;
    visitPanes(layout, (pane) => {
      if (pane.kind !== 'terminal') return;
      const leaf = leaves.get(pane.id);
      if (leaf?.canResume?.()) found.push(leaf);
    });
    return found;
  }
  const resumeAllBtn = button('Resume all', async () => {
    const targets = resumableLeaves();
    if (!targets.length) return;
    resumeAllBtn.disabled = true;
    try {
      for (const leaf of targets) {
        if (leaf.canResume?.()) await leaf.resume();
      }
    } finally {
      resumeAllBtn.disabled = false;
      syncResumeAllButton();
      renderDogies();
    }
  });
  resumeAllBtn.id = 'resume-all-agents';
  resumeAllBtn.className = 'btn btn-compact resume-all-btn';
  resumeAllBtn.hidden = true;
  dogies.before?.(resumeAllBtn);
  function syncResumeAllButton() {
    resumeAllBtn.hidden = resumableLeaves().length === 0;
  }
  const upgradeBanner = element('div', '', 'workflow-upgrade-banner');
  upgradeBanner.hidden = true;
  upgradeBanner.setAttribute('role', 'region');
  upgradeBanner.setAttribute('aria-label', 'Workflow upgrade offer');
  document.getElementById('view-workbench')?.before?.(upgradeBanner);
  const dismissedUpgradeRanges = new Set();
  let upgradeSeq = 0;
  async function syncWorkflowUpgrade(rangeId) {
    const seq = ++upgradeSeq;
    if (!ready || !rangeId || dismissedUpgradeRanges.has(rangeId)) { upgradeBanner.hidden = true; return; }
    let status = null;
    try { status = await post('tool.workflowUpgradeStatus', { rangeId }); } catch {}
    if (seq !== upgradeSeq || rangeId !== data.activeRange) return;
    if (!status?.eligible) { upgradeBanner.hidden = true; return; }
    upgradeBanner.replaceChildren();
    const text = element('div', '', 'workflow-upgrade-text');
    const title = element('strong', 'Upgrade this project to the Engineering loop?');
    const list = element('span', ` ${status.changes.join(' · ')}`, 'workflow-upgrade-changes');
    text.append(title, list);
    const actions = element('div', '', 'workflow-upgrade-actions');
    const choose = async (choice) => {
      for (const b of actions.querySelectorAll('button')) b.disabled = true;
      try {
        const res = await post('tool.workflowUpgradeApply', { rangeId, choice });
        upgradeBanner.hidden = true;
        if (choice === 'accept') {
          const editedNote = res.editedManagedFiles?.length ? ` Kept edited: ${res.editedManagedFiles.join(', ')}.` : '';
          tell(`Engineering loop enabled for this project.${editedNote}`);
        } else {
          tell('Kept lean workflow for this project.');
        }
        await syncOrchestration();
      } catch (error) {
        for (const b of actions.querySelectorAll('button')) b.disabled = false;
        tell(error instanceof Error ? error.message : String(error), true);
      }
    };
    const acceptBtn = button('Use engineering loop', () => choose('accept'), 'btn btn-compact primary');
    const declineBtn = button('Keep lean workflow', () => choose('decline'), 'btn btn-compact');
    const dismissBtn = button('Not now', () => { dismissedUpgradeRanges.add(rangeId); upgradeBanner.hidden = true; }, 'btn btn-compact quiet');
    actions.append(acceptBtn, declineBtn, dismissBtn);
    upgradeBanner.append(text, actions);
    upgradeBanner.hidden = false;
  }

  const skillBanner = element('div', '', 'workflow-upgrade-banner');
  skillBanner.hidden = true;
  skillBanner.setAttribute('role', 'region');
  skillBanner.setAttribute('aria-label', 'Skill install offer');
  document.getElementById('view-workbench')?.before?.(skillBanner);

  const recommendBanner = element('div', '', 'workflow-upgrade-banner next-step-banner');
  recommendBanner.id = 'next-step-banner';
  recommendBanner.hidden = true;
  recommendBanner.setAttribute('role', 'region');
  recommendBanner.setAttribute('aria-label', 'Recommended next step');
  document.getElementById('view-workbench')?.before?.(recommendBanner);
  let recommendRangeId = null;

  async function showNextStepRecommendation(range) {
    if (!range) return;
    let rec;
    try {
      rec = await post('tool.projectRecommend', { rangeId: range.id });
    } catch {
      return;
    }
    if (!rec?.skill || range.id !== data.activeRange) return;
    recommendRangeId = range.id;
    recommendBanner.replaceChildren();
    const text = element('div', '', 'workflow-upgrade-text next-step-body');
    const head = element('div', '', 'next-step-head');
    head.append(
      element('strong', rec.title),
      element('span', ` · Recommended: ${rec.skill}`, 'next-step-skill'),
    );
    const why = element('div', rec.why, 'workflow-upgrade-changes');
    const invoke = element('div', '', 'next-step-invoke');
    invoke.append(
      document.createTextNode('Run in your agent: '),
      element('code', `/jackalope:${rec.skill}`),
      document.createTextNode(' (Claude), '),
      element('code', `$${rec.skill}`),
      document.createTextNode(' (Codex), '),
      element('code', `/${rec.skill}`),
      document.createTextNode(' (others)'),
    );
    text.append(head, why, invoke);
    const actions = element('div', '', 'workflow-upgrade-actions');
    const dismissBtn = button('Dismiss', () => {
      recommendBanner.hidden = true;
      recommendRangeId = null;
    });
    dismissBtn.className = 'btn btn-compact quiet';
    actions.append(dismissBtn);
    recommendBanner.append(text, actions);
    recommendBanner.hidden = false;
  }
  let skillsChecked = false;
  async function syncSkillOffer() {
    if (!ready || skillsChecked) return;
    skillsChecked = true;
    let status = null;
    try { status = await post('tool.skillsStatus', {}); } catch {}
    if (!status?.offer) return;
    const missing = status.agents.filter((a) => a.installed && (a.missing?.length || !a.version)).map((a) => a.agent);
    if (!missing.length) return;
    const heading = status.whatsNew ? "What's new: optional workflow skill packs" : 'Add the recommended workflow skill packs?';
    const text = element('div', '', 'workflow-upgrade-text');
    text.append(element('strong', heading),
      element('span', ` Optional and highly recommended. Adds the packs you tick to ${missing.join(', ')} with each agent's own plugin installer, only where missing.${missing.includes('grok') ? ' Grok installs plugins as trusted.' : ''}`, 'workflow-upgrade-changes'));
    const lacked = SKILL_PACK_OPTIONS.filter((pack) => status.agents.some((a) => a.installed && a.missing?.includes(pack.id)));
    const boxes = lacked.map((pack) => {
      const label = element('label', '', 'check');
      const box = /** @type {HTMLInputElement} */ (document.createElement('input'));
      box.type = 'checkbox';
      box.checked = true;
      box.value = pack.id;
      label.append(box, element('span', `${pack.label}: ${pack.summary} (${pack.source})`));
      text.append(label);
      return box;
    });
    const actions = element('div', '', 'workflow-upgrade-actions');
    const installBtn = button('Install skills', async () => {
      const packs = boxes.filter((b) => b.checked).map((b) => b.value);
      if (!packs.length) { tell('Tick at least one pack, or choose No thanks.'); return; }
      for (const b of actions.querySelectorAll('button')) b.disabled = true;
      tell('Installing skills. This can take a few minutes.');
      try {
        const { results } = await post('tool.skillsInstall', { confirmed: true, packs });
        await post('tool.skillsDismiss', {}).catch(() => {});
        const failed = results.filter((r) => r.status === 'failed');
        if (failed.length) tell(`Skill install failed for ${failed.map((r) => `${r.agent}: ${r.detail}`).join('; ')}`, true);
        else tell('Skills installed. Restart open agents to load them.');
        skillBanner.hidden = true;
      } catch (error) {
        for (const b of actions.querySelectorAll('button')) b.disabled = false;
        tell(error instanceof Error ? error.message : String(error), true);
      }
    }, 'btn btn-compact primary');
    const skipBtn = button('No thanks', async () => {
      skillBanner.hidden = true;
      try { await post('tool.skillsDismiss', {}); } catch {}
    }, 'btn btn-compact quiet');
    actions.append(installBtn, skipBtn);
    skillBanner.append(text, actions);
    skillBanner.hidden = false;
  }

  let orchestrationRange;
  let orchestrationPending = false;
  let orchestrationSyncSeq = 0;
  async function syncOrchestration() {
    const rangeId = data.activeRange;
    const seq = ++orchestrationSyncSeq;
    orchestrationRange = rangeId;
    let team = null;
    try { team = await post('tool.teamGet', { rangeId }); } catch {}
    if (seq !== orchestrationSyncSeq || rangeId !== data.activeRange || orchestrationPending) return;
    const showRow = Boolean(team?.found && Object.values(team.roles ?? {}).some((role) => role.teamValue));
    orchestrationBar.hidden = !showRow;
    orchestrationRow.hidden = !showRow;
    tasksBtn.hidden = !(showRow && team?.workflow === 'engineering-loop');
    orchestrationBox.checked = team?.enabled !== false;
    void syncWorkflowUpgrade(rangeId);
    void syncSkillOffer();
  }
  orchestrationBox.addEventListener('change', async () => {
    if (orchestrationPending) return;
    const targetRange = data.activeRange;
    const next = orchestrationBox.checked;
    orchestrationPending = true;
    orchestrationBox.disabled = true;
    try {
      await post('tool.teamSave', { rangeId: targetRange, edits: { team: { enabled: next } } });
      if (next) post('workflow.resume', {}).catch(() => {});
      tell(next ? 'Orchestration is on.' : 'Orchestration is off. Already briefed sessions keep their instructions until restarted; your team settings are kept.');
    } catch (error) {
      orchestrationBox.checked = !next;
      tell(error.message, true);
    } finally {
      orchestrationPending = false;
      orchestrationBox.disabled = false;
      await syncOrchestration();
    }
  });
  window.addEventListener?.('focus', () => { if (ready) void syncOrchestration(); });

  // Which agents each Range had open. Closing the app keeps the list; closing a pane removes its agent.
  const recentAgents = new Map();
  function recentFor(range) {
    if (!recentAgents.has(range.id)) {
      recentAgents.set(range.id, Promise.resolve(post('tool.projectSettingsGet', { rangeId: range.id }))
        .then((saved) => new Set(saved?.recentAgents ?? [])).catch(() => new Set()));
    }
    return recentAgents.get(range.id);
  }
  async function changeRecent(range, add = [], drop = []) {
    if (!add.length && !drop.length) return;
    const set = await recentFor(range);
    const before = [...set].join();
    for (const id of add) set.add(id);
    for (const id of drop) set.delete(id);
    if ([...set].join() !== before) await Promise.resolve(post('tool.projectSettingsSave', { rangeId: range.id, recentAgents: [...set] })).catch(() => {});
  }

  function renderDogies() {
    if (ready && orchestrationRange !== data.activeRange) void syncOrchestration();
    syncResumeAllButton();
    const entries = dogieEntries().map((entry) => ({
      ...entry,
      isConnected: Boolean(leaves.get(entry.pane.id)?.section.isConnected),
    }));
    const group = activeRange();
    if (ready) void changeRecent(group, entries.filter((entry) => !entry.account && entry.agent && terminalAgents.get(paneSession(entry.pane))?.agent).map((entry) => entry.agent));
    const visible = workbenchVisible();
    const folder = group.root.split(/[\\/]/).filter(Boolean).at(-1) ?? group.name;
    const { display, signature } = buildDogiesRenderState({
      groupId: group.id,
      folder,
      entries,
      showYolo: showPermissionBypassBadge(),
      showRuntime: showDogieRunTime(),
      showAgentHours: showAgentHoursCounter(),
      focusedPane: focused,
      visible,
      formatAge: age,
    });
    if (signature === dogieSignature) return;
    dogieSignature = signature;
    dogies.replaceChildren();
    for (const [needs, title] of [[true, 'Needs you'], [false, 'Idle']]) {
      const matching = display.filter((entry) => entry.needs === needs);
      if (!matching.length) continue;
      const heading = element('h3', '', 'dogie-group');
      if (needs) heading.dataset.attention = '';
      heading.append(title, element('span', String(matching.length)));
      dogies.append(heading);
      for (const entry of matching) {
        const { pane, account } = entry;
        const row = button('', () => focusDogie(entry));
        row.className = 'sidebar-row dogie-row';
        if (entry.needs) row.dataset.attention = '';
        if (account) row.dataset.accountId = account;
        else row.dataset.agentId = entry.agent;
        if (entry.current) row.setAttribute('aria-current', 'true');
        const label = element('span', '', 'dogie-label');
        label.append(element('span', entry.name, 'dogie-name'));
        if (entry.risky) {
          const badge = element('span', 'YOLO', 'yolo-badge');
          badge.dataset.tip = 'Launched with permission checks disabled';
          badge.title = 'Launched with permission checks disabled';
          label.append(badge);
        }
        if (entry.autoApprove) {
          const autoBadge = element('span', 'AUTO', 'yolo-badge auto-approve-badge');
          autoBadge.dataset.tip = 'Auto-approve enabled in this project';
          autoBadge.title = 'Auto-approve enabled in this project';
          label.append(autoBadge);
        }
        if (entry.model) label.append(element('span', entry.model, 'dogie-folder'));
        if (entry.startedAt) {
          const rt = element('span', entry.runtimeLabel, 'dogie-runtime');
          rt.dataset.startedAt = String(entry.startedAt);
          label.append(rt);
        }
        const state = element('span', '', 'dogie-state');
        if (entry.needs) state.dataset.attention = '';
        row.dataset.tip = entry.name + ' · ' + group.root;
        row.append(paneMark(entry.agent, entry.running), label, element('span', entry.age, 'dogie-age'), state);
        if (account) dogies.append(row);
        else {
          const actions = element('div', '', 'dogie-actions');
          actions.append(row, roleButton(terminalTarget(pane, group, entry.name)));
          dogies.append(actions);
        }
      }
    }
  }

  const runTrackObserver = new ResizeObserver((entries) => {
    for (const { target, contentRect } of entries) {
      const distance = Math.max(0, contentRect.width - 20);
      target.style.setProperty('--run-duration', `${Math.max(0.6, distance / 70).toFixed(2)}s`);
    }
  });
  function createRunTrack(running = false) {
    const track = element('span', '', 'terminal-run-track');
    track.setAttribute('aria-hidden', 'true');
    const jackalope = element('span', '', 'terminal-jackalope');
    jackalope.dataset.running = String(running);
    track.append(jackalope);
    runTrackObserver.observe(track);
    return track;
  }
  const workbenchVisible = () => !document.hidden && !root.closest('.view').hidden;
  function renderAgent(leaf) {
    const icon = leaf.section.querySelector('.pane-mark, .agent-mark');
    const state = terminalAgents.get(leaf.pane.session);
    const agent = state?.agent ?? leaf.pane.startedAgent;
    const running = Boolean(agentBusy(state) && workbenchVisible() && leaf.section.isConnected);
    if (icon.dataset.agent !== (agent ?? '')) {
      icon.replaceWith(paneMark(agent, running));
    }
    leaf.section.querySelector('.pane-name').textContent = agentLabels[agent] ?? (leaf.pane.label || 'Terminal');
    const needsAttention = Boolean(state?.agent && state.attention);
    leaf.section.querySelector('.pane-attention').hidden = !needsAttention;
    leaf.section.toggleAttribute('data-attention', needsAttention);
    leaf.section.querySelector('.terminal-jackalope')?.setAttribute('data-running', String(running));
    const group = groupFor(leaf.pane);
    const groupHeader = leaf.section.closest('.pane-group')?.querySelector(':scope > .pane-header');
    if (groupHeader && group && activePane(group) === leaf.pane) {
      groupHeader.querySelector('.terminal-jackalope')?.setAttribute('data-running', String(running));
    }
    if (group) updateTabLabels(group);
  }

  function renderAgentActivity() {
    for (const leaf of leaves.values()) if (leaf.kind === 'terminal') renderAgent(leaf);
    renderDogies();
    syncAgentHoursDisplay();
  }

  function detectAgents() {
    if (!ready) return;
    visitPanes(layout, (pane) => leaves.get(pane.id)?.detectAgent?.());
    renderAgentActivity();
  }

  setInterval(detectAgents, 2000);
  document.addEventListener('visibilitychange', renderAgentActivity);
  new MutationObserver(renderAgentActivity).observe(root.closest('.view'), { attributes: true, attributeFilter: ['hidden'] });

  let agentHoursDays = readAgentHours();
  let lastRuntimeTick = Date.now();
  let agentHoursEl = null;
  function syncAgentHoursDisplay(now = Date.now()) {
    const display = buildAgentHoursDisplay({ enabled: showAgentHoursCounter(), daysMap: agentHoursDays, now });
    if (!display) {
      agentHoursEl?.remove();
      agentHoursEl = null;
      return;
    }
    if (!agentHoursEl) {
      agentHoursEl = element('span', '', 'agent-hours-counter');
      agentHoursEl.id = 'agent-hours-counter';
      document.querySelector('.dogies .sidebar-heading')?.append(agentHoursEl);
    }
    if (agentHoursEl.textContent !== display.text) agentHoursEl.textContent = display.text;
    agentHoursEl.dataset.tip = display.tooltip;
    agentHoursEl.title = display.tooltip;
  }
  syncAgentHoursDisplay();
  let hoursSavedAt = 0;
  let hoursUnsaved = false;
  function loadAgentHours(saved) {
    for (const [day, ms] of Object.entries(saved ?? {})) agentHoursDays[day] = Math.max(agentHoursDays[day] ?? 0, Number(ms) || 0);
    writeAgentHours(agentHoursDays);
    syncAgentHoursDisplay();
  }
  setInterval(() => {
    const now = Date.now();
    if (document.hidden) { lastRuntimeTick = now; return; }
    if (showDogieRunTime()) {
      for (const el of dogies.querySelectorAll('.dogie-runtime[data-started-at]')) {
        const started = Number(el.dataset.startedAt);
        if (started > 0) el.textContent = `running ${formatDuration(now - started)}`;
      }
    }
    let busyCount = 0;
    for (const st of terminalAgents.values()) if (agentBusy(st)) busyCount += 1;
    if (busyCount > 0) {
      agentHoursDays = accumulateAgentTime(agentHoursDays, { now, lastTickAt: lastRuntimeTick, busyCount });
      writeAgentHours(agentHoursDays);
      hoursUnsaved = true;
    }
    if (hoursUnsaved && (busyCount === 0 || now - hoursSavedAt >= 30_000)) {
      hoursSavedAt = now;
      hoursUnsaved = false;
      post('preference.save', { preferences: { agentHours: agentHoursDays } }).catch(() => {});
    }
    lastRuntimeTick = now;
    syncAgentHoursDisplay(now);
  }, 1000);


  function selectRange(range) {
    showWorkbench();
    if (range.id === data.activeRange) return;
    if (recommendRangeId && recommendRangeId !== range.id) {
      recommendBanner.hidden = true;
      recommendRangeId = null;
    }
    if (linkOrigin) selectLinkOrigin();
    data.activeRange = range.id;
    layout = range.layout ?? newPane('empty');
    focused = null;
    zoomed = null;
    update();
    detectAgents();
  }

  function renderRanges() {
    ranges.replaceChildren(...data.ranges.map((range) => {
      const control = button('', () => selectRange(range));
      control.className = 'sidebar-row';
      if (range.id === data.activeRange) control.setAttribute('aria-current', 'true');
      control.dataset.tip = range.root;
      control.append(element('span', '', 'state-mark'), element('span', range.name));
      control.addEventListener('contextmenu', (event) => {
        beginMenu(event);
        const setupStatusRow = element('div', 'Team rules: checking…', 'pane-menu-label');
        menu.append(setupStatusRow);
        const setupBtn = button('Set up team rules', async () => {
          const res = await post('tool.projectSetupRun', { rangeId: range.id, consent: true });
          if (res?.setUp) tell(`Team rules set up for ${range.name}.`);
        });
        setupBtn.hidden = true;
        menu.append(setupBtn);
        safe(async () => {
          const status = await post('tool.projectSetupStatus', { rangeId: range.id });
          setupStatusRow.textContent = status?.setUp ? 'Team rules: set up' : 'Team rules: not set up';
          setupBtn.hidden = Boolean(status?.setUp);
        })();
        menu.append(menuDivider(), button('Open agent terminals', () => {
          selectRange(range);
          return promptOpenAgentTerminals(range, { ignoreDontAsk: true });
        }));
        const reopenBtn = button('Reopen recent terminals', () => {});
        reopenBtn.hidden = true;
        menu.append(reopenBtn);
        safe(async () => {
          const running = new Set();
          visitPanes(range.id === data.activeRange ? layout : range.layout, (pane) => {
            const agent = terminalAgents.get(paneSession(pane))?.agent;
            if (agent) running.add(agent);
          });
          const missing = [...await recentFor(range)].filter((id) => !running.has(id));
          if (!missing.length) return;
          const names = missing.map((id) => agentLabels[id] ?? id);
          reopenBtn.textContent = names.length > 1 ? `Reopen ${names.length} recent agents` : `Reopen ${names[0]}`;
          reopenBtn.title = names.join(', ');
          reopenBtn.onclick = safe(async () => {
            menu.hidden = true;
            selectRange(range);
            await openAgentTabs(missing.map((id) => ({ id, approvalMode: 'ask' })), { waitReady: false });
          });
          reopenBtn.hidden = false;
        })();
        menu.append(menuDivider(), button('Activity', () => showActivityDialog({
          folderName: range.name,
          rangeId: range.id,
          post,
          tell,
          agentLabels,
        })));
        menu.append(button('Project team', () => {
          if (data.activeRange !== range.id) selectRange(range);
          return showProjectTeamDialog({ folderName: range.name, rangeId: range.id, post, tell, paneAssignments: () => paneRoleAssignments(range.id) })
            .then(() => document.getElementById('jackalope-team-dialog')?.addEventListener('close', () => void syncOrchestration(), { once: true }));
        }));
        menu.append(menuDivider(), button('Rename', async () => {
          const name = window.prompt('Range name', range.name)?.trim();
          if (!name) return;
          await post('tool.rangeSave', { id: range.id, name });
          range.name = name;
          store();
          renderRanges();
        }));
        if (data.ranges.length > 1) menu.append(button('Remove', async () => {
          const requests = [];
          visitPanes(range.layout, (pane) => requests.push(disposePane(pane, range.id)));
          await Promise.all(requests);
          await post('tool.rangeRemove', { id: range.id });
          data.ranges = data.ranges.filter((entry) => entry !== range);
          if (data.activeRange === range.id) selectRange(data.ranges[0]);
          else { store(); renderRanges(); }
        }));
        presentMenu(event);
      });
      return control;
    }));
  }

  function toggleRangeForm(open) {
    rangeForm.hidden = !open;
    addRange.setAttribute('aria-expanded', String(open));
    if (open) rangeForm.elements.root.focus();
  }

  function showNewProjectError(message) {
    if (!newProjectError) return;
    newProjectError.textContent = message || '';
    newProjectError.hidden = !message;
  }

  function openNewProjectDialog() {
    if (!newProjectDialog || !newProjectForm) return;
    toggleRangeForm(false);
    newProjectForm.reset();
    showNewProjectError('');
    newProjectDialog.showModal();
    newProjectForm.elements.name?.focus();
  }

  addRange.addEventListener('click', (event) => {
    if (!rangeForm.hidden) {
      toggleRangeForm(false);
      return;
    }
    beginMenu(event);
    const openBtn = button('Open existing', () => {
      dismissMenu();
      toggleRangeForm(true);
    });
    const createBtn = button('New project', () => {
      dismissMenu();
      openNewProjectDialog();
    });
    menu.append(openBtn, createBtn);
    presentMenu(event);
  });
  rangeForm.addEventListener('submit', safe(async (event) => {
    event.preventDefault();
    if (!ready) return;
    const path = rangeForm.elements.root.value.trim() || (await pickFolder())?.[0];
    if (!path) return;
    const range = await post('tool.rangeSave', { id: crypto.randomUUID(), root: path });
    range.layout = null;
    data.ranges.push(range);
    rangeForm.reset();
    toggleRangeForm(false);
    selectRange(range);
    await onboardRangeProject(range);
  }));
  newProjectPick?.addEventListener('click', safe(async () => {
    const chosen = (await pickFolder())?.[0];
    if (chosen && newProjectForm?.elements.parent) {
      newProjectForm.elements.parent.value = chosen;
      showNewProjectError('');
    }
  }));
  newProjectCancel?.addEventListener('click', () => {
    if (newProjectDialog?.open) newProjectDialog.close();
  });
  newProjectForm?.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (!ready) return;
    const name = newProjectForm.elements.name.value;
    const parent = newProjectForm.elements.parent.value.trim();
    const submitBtn = newProjectForm.querySelector('button[type="submit"]');
    showNewProjectError('');
    if (submitBtn) submitBtn.disabled = true;
    try {
      const range = await post('tool.projectCreate', { id: crypto.randomUUID(), name, parent });
      if (newProjectDialog?.open) newProjectDialog.close();
      newProjectForm.reset();
      range.layout = null;
      data.ranges.push(range);
      selectRange(range);
      if (range.gitInitialized === false && range.gitError) tell(range.gitError);
      await onboardRangeProject(range);
    } catch (error) {
      showNewProjectError(error instanceof Error ? error.message : String(error));
    } finally {
      if (submitBtn) submitBtn.disabled = false;
    }
  });

  async function disposePane(pane, rangeId = data.activeRange) {
    const session = paneSession(pane);
    if (pane.kind === 'terminal' && session) {
      terminalAgents.delete(session);
      await post('tool.terminalStop', { id: session, rangeId });
      pane.session = null;
      const livePane = leaves.get(pane.id)?.pane;
      if (livePane) livePane.session = null;
    }
    const leaf = leaves.get(pane.id);
    leaf?.dispose?.();
    if (leaf && parking.contains(leaf.section)) {
      const content = contents[pane.kind];
      if (content?.parentNode === leaf.section) moveElement(parking, content);
      leaf.section.remove();
    }
    leaves.delete(pane.id);
  }

  function addPane(next, beside = focused ?? layout) {
    if (!ready) return;
    if (contents[next.kind] && hasPane(layout, next.kind)) return;
    if (beside?.children) {
      let leaf = beside;
      while (leaf.children) leaf = leaf.children[leaf.children.length - 1];
      beside = leaf;
    }
    beside = groupFor(beside) ?? beside;
    const direction = splitDirection(beside);
    beside = linkedSplit(beside) ?? beside;
    const node = paneGroup(next);
    layout = beside ? replace(layout, beside, { direction, children: [beside, node] }) : node;
    update();
  }
  function showEditor() {
    let pane;
    visitPanes(layout, (entry) => {
      if (entry.kind === 'editor') pane = entry;
    });
    if (!pane) {
      pane = newPane('editor');
      addPane(pane);
    }
    focusTab(pane, true);
  }
  async function openLogEditor(change) {
    let pane = focused?.kind === 'log-editor' ? focused : null;
    if (!pane) visitPanes(layout, (entry) => {
      if (!pane && entry.kind === 'log-editor') pane = entry;
    });
    if (!pane) {
      pane = newPane('log-editor');
      addPane(pane);
    }
    focusTab(pane, true);
    await leaves.get(pane.id).openChange(change);
  }
  function splitDirection(node) {
    const panel = node && leaves.get(activePane(node).id)?.section;
    return (panel ?? root).getBoundingClientRect().width >= 740 ? 'right' : 'below';
  }

  function removeTab(group, pane) {
    const index = group.tabs.indexOf(pane);
    group.tabs.splice(index, 1);
    if (!group.tabs.length) layout = collapse(layout, group) ?? newPane('empty');
    else if (group.active === pane.id) group.active = group.tabs[Math.min(index, group.tabs.length - 1)].id;
  }

  function closePane(pane) {
    const closing = terminalAgents.get(paneSession(pane))?.agent ?? pane.startedAgent;
    unlinkPane(pane);
    const group = groupFor(pane);
    if (group) removeTab(group, pane);
    else layout = collapse(layout, pane) ?? newPane('empty');
    if (zoomed === pane.id) zoomed = null;
    if (focused === pane) focused = group?.tabs.length ? activePane(group) : null;
    if (closing) {
      let stillOpen = false;
      visitPanes(layout, (other) => { if ((terminalAgents.get(paneSession(other))?.agent ?? other.startedAgent) === closing) stillOpen = true; });
      if (!stillOpen) void changeRecent(activeRange(), [], [closing]);
    }
    void safe(disposePane)(pane);
    update();
  }
  function beginMenu(event) {
    event.preventDefault();
    event.stopPropagation();
    closeFlyouts();
    menu.replaceChildren();
  }
  function presentMenu(event) {
    const bounds = event.target.getBoundingClientRect();
    menu.dataset.contextMenu = String(event.type === 'contextmenu' && event.button === 2);
    menu.hidden = false;
    menu.style.left = `${Math.max(0, Math.min(event.clientX || bounds?.left || 0, innerWidth - menu.offsetWidth))}px`;
    menu.style.top = `${Math.max(0, Math.min(event.clientY || bounds?.bottom || 0, innerHeight - menu.offsetHeight))}px`;
    menu.querySelector('select, input, button:enabled')?.focus();
    syncNativeLayout();
  }
  function accountSelect(label, options, value) {
    const select = element('select');
    select.setAttribute('aria-label', label);
    for (const [id, name] of options) select.add(new Option(name, id));
    if (value !== undefined) select.value = value;
    return select;
  }

  function accountForm(position, controls, label, submit) {
    menu.replaceChildren();
    const form = element('form', '', 'tool-form account-popover');
    const save = element('button', label);
    save.type = 'submit';
    form.append(...controls, save);
    form.addEventListener('submit', safe(async (event) => {
      event.preventDefault();
      save.disabled = true;
      try {
        await submit();
        if (menu.contains(form)) {
          menu.hidden = true;
          scheduleNativeLayout();
        }
      } finally { save.disabled = false; }
    }));
    menu.append(form);
    presentMenu(position);
  }

  function addChatAccount(event, onSelect, existingAccounts = []) {
    beginMenu(event);
    const provider = accountSelect('Provider', [
      ['claude', 'Claude'], ['chatgpt', 'ChatGPT'], ['gemini', 'Gemini'], ['grok', 'Grok'],
    ]);
    const plan = accountSelect('Plan', [['free', 'Free'], ['paid', 'Paid']]);
    const controls = [provider, plan];
    if (existingAccounts.length) {
      const existing = accountSelect('Existing account', [
        ['', 'Open existing account'], ...existingAccounts.map(({ id, label }) => [id, label]),
      ]);
      existing.addEventListener('change', () => {
        if (!existing.value) return;
        menu.hidden = true;
        onSelect(existing.value);
      });
      controls.unshift(existing);
    }
    accountForm(event, controls, 'Add', async () => {
      const { id } = await chatAction('add', { provider: provider.value, tier: plan.value });
      onSelect?.(id);
    });
  }

  function accountMenu(event, account, open) {
    beginMenu(event);
    const anchor = event.target.getBoundingClientRect();
    const position = { target: { getBoundingClientRect: () => anchor }, clientX: event.clientX, clientY: event.clientY };
    const edit = (label, field, action, fields) => accountForm(position, [field], label, () =>
      chatAction(action, { account: account.id, ...fields(field.value) }));
    const target = accountTarget(account);
    const role = assignedRole(target);
    const options = [
      ['Open', open],
      ...(role ? [['Copy role', () => copyRole(role.instructions)]] : []),
      ['Rename', () => {
        const field = element('input');
        field.setAttribute('aria-label', 'Account name');
        field.value = account.label;
        field.maxLength = 80;
        field.required = true;
        edit('Rename', field, 'rename', (label) => ({ label }));
      }],
      ['Color', () => edit('Save color', accountSelect('Color', [
        ['', 'No color'], ...['amber', 'blue', 'green', 'pink', 'violet'].map((color) => [color, color]),
      ], account.color || ''), 'set', (color) => ({ color }))],
      ['Plan', () => edit('Save plan', accountSelect('Plan', [['free', 'Free'], ['paid', 'Paid']], account.tier || 'free'),
        'set', (tier) => ({ tier }))],
      ['Set cap', () => edit('Set cap', accountSelect('Cap duration', [['1h', '1 hour'], ['5h', '5 hours'], ['tomorrow', 'Tomorrow']]),
        'cap', (duration) => ({ duration }))],
      ['Remove account', () => chatAction('remove', { account: account.id })],
    ];
    for (const [label, action] of options) {
      const control = button(label, (click) => {
        menu.hidden = true;
        click.stopPropagation();
        scheduleNativeLayout();
        return action();
      });
      if (label === 'Open') control.disabled = !account.browser_profile;
      menu.append(control);
    }
    presentMenu(event);
  }

  function setPane(pane, kind) {
    if (pane.kind === kind) return;
    if (contents[kind]) {
      let existing;
      visitPanes(layout, (entry) => { if (entry.kind === kind) existing = entry; });
      if (existing) { focusTab(existing, true); return; }
    }
    const next = newPane(kind);
    const group = groupFor(pane);
    unlinkPane(pane);
    if (group && tabKinds.has(kind)) {
      group.tabs[group.tabs.indexOf(pane)] = next;
      group.active = next.id;
    } else if (group && group.tabs.length > 1) {
      group.tabs.splice(group.tabs.indexOf(pane), 1);
      group.active = group.tabs[0].id;
      const beside = linkedSplit(group) ?? group;
      layout = replace(layout, beside, { direction: splitDirection(group), children: [beside, next] });
    } else {
      layout = replace(layout, group ?? pane, paneGroup(next));
    }
    if (zoomed === pane.id) zoomed = null;
    if (focused === pane) focused = next;
    void safe(disposePane)(pane);
    update();
    leaves.get(next.id)?.section.focus();
  }

  function showMenu(event, pane) {
    beginMenu(event);
    const contextActions = leaves.get(pane.id)?.contextActions?.(event) ?? [];
    for (const [label, action] of contextActions) menu.append(button(label, action));
    const group = groupFor(pane);
    const target = group ?? pane;
    if (contextActions.length) menu.append(menuDivider());
    menu.append(...menuGroup('Set pane to', ['Terminal', 'Chat', 'Files', 'Editor', 'Preview', 'Changes', 'Log Editor', 'Compare', 'Ledger', 'Tasks']
      .map((kind) => button(kind, () => setPane(pane, kind === 'Log Editor' ? 'log-editor' : kind.toLowerCase())))));
    menu.append(...menuGroup('Split', [
      ['right', 'Split right', false], ['right', 'Split left', true],
      ['below', 'Split below', false], ['below', 'Split above', true],
    ].map(([direction, label, before]) => button(label, () => {
      const next = newPane('empty');
      const beside = linkedSplit(target) ?? target;
      layout = replace(layout, beside, { direction, children: before ? [next, beside] : [beside, next] });
      zoomed = null;
      update();
    }))));
    if (pane.kind !== 'empty') {
      const added = [button('New terminal pane', () => addPane(newPane('terminal'), pane)),
        button('New chat pane', () => addPane(newPane('chat'), pane))];
      if (pane.kind === 'files') added.push(button('Open editor', () => addPane(newPane('editor'), pane)),
        button('Open preview', () => addPane(newPane('preview'), pane)));
      menu.append(...menuGroup('New pane', added));
      menu.append(button(zoomed === pane.id ? 'Restore' : 'Zoom', () => {
        zoomed = zoomed === pane.id ? null : pane.id;
        update();
      }));
      for (const [label, action] of leaves.get(pane.id)?.actions ?? []) menu.append(button(label, action));
    }
    if (group && !linkedSplit(group)) {
      const groups = [];
      function collect(node) {
        if (node.children) node.children.forEach(collect);
        else if (node.tabs && node !== group && !linkedSplit(node)) groups.push(node);
      }
      collect(layout);
      const move = button('Move into tab group of...', (click) => {
        beginMenu(click);
        for (const destination of groups) {
          menu.append(button(tabTitle(activePane(destination)), () => {
            applyPaneDrop({ group, pane: activePane(group) }, { targetId: destination.id, index: destination.tabs.length }, true);
          }));
        }
        presentMenu(event);
        click.stopPropagation();
      });
      move.disabled = groups.length === 0;
      menu.append(move);
    }
    appendApprovalGroup(pane);
    appendLayoutGroup();
    menu.append(menuDivider(), button('Close pane', () => closePane(pane)));
    presentMenu(event);
  }

  function appendLayoutGroup() {
    const layoutItems = [button('Save Layout', async () => {
      dismissMenu();
      const name = prompt('Name this layout:', '');
      if (!name || !name.trim()) return;
      const snapshot = cloneCleanLayout(layout);
      const res = await post('tool.savedLayoutSave', { name: name.trim(), layout: snapshot });
      savedLayoutsCache = Array.isArray(res?.layouts) ? res.layouts : [];
      tell(`Saved layout "${name.trim()}".`);
    })];
    const loadBtn = element('button', '', 'pane-menu-submenu-trigger');
    loadBtn.type = 'button';
    loadBtn.append(element('span', 'Load Layout'), element('span', '›', 'pane-menu-arrow'));
    const showSaved = safe(async () => {
      await refreshSavedLayouts();
      if (!menu.hidden) openLayoutSubmenu(loadBtn);
    });
    loadBtn.addEventListener('pointerenter', () => showSaved());
    loadBtn.addEventListener('click', (click) => {
      click.stopPropagation();
      showSaved();
    });
    layoutItems.push(loadBtn);
    if (defaultFlowStateLayout) {
      layoutItems.push(button('Reset to flow-state', () => {
        dismissMenu();
        void resetToFlowState();
      }));
    }
    layoutItems.push(button('Clear all panes', () => {
      dismissMenu();
      applyLoadedLayout(newPane('empty'));
      tell('Cleared all panes.');
    }));
    menu.append(...menuGroup('Layouts', layoutItems));
  }

  /** Approval mode for an agent's terminal, for the pane menu and the tab menu alike. */
  function appendApprovalGroup(pane) {
    const paneAgent = terminalAgents.get(paneSession(pane))?.agent;
    if (pane.kind !== 'terminal' || !paneAgent) return;
    const range = activeRange();
    const manifest = agentManifestMap.get(paneAgent);
    const currentMode = terminalAgents.get(paneSession(pane))?.approvalMode ?? 'ask';
    const items = [button(currentMode === 'ask' ? '✓ Ask me' : 'Ask me', async () => {
      await post('tool.projectApprovalSet', { rangeId: range.id, agentId: paneAgent, mode: 'ask', confirmed: true });
      tell(`${agentLabels[paneAgent] ?? paneAgent}: Ask me (applies on next terminal start).`);
    })];
    if (manifest?.autoApproveAvailable) {
      items.push(button(currentMode === 'auto' ? '✓ Auto-approve in this project' : 'Auto-approve in this project', async () => {
        const ok = await confirmAutoApproveDialog(agentLabels[paneAgent] ?? paneAgent, range.name);
        if (!ok) return;
        await post('tool.projectApprovalSet', { rangeId: range.id, agentId: paneAgent, mode: 'auto', confirmed: true });
        tell(`${agentLabels[paneAgent] ?? paneAgent}: Auto-approve enabled (applies on next terminal start).`);
      }));
    } else {
      items.push(element('div', `Auto-approve unavailable (${manifest?.autoApprove?.reason || 'unverified CLI'})`, 'pane-menu-label pane-menu-note'));
    }
    menu.append(...menuGroup('Approval mode', items));
  }

  const PANE_SPLIT_RATIO = 50;
  const WORKSPACE_SPLIT_RATIO = 25;
  const WORKSPACE_EDGE = 14;
  const PANE_SNAP = 12;

  const findNode = (id, node = layout) => findNodeIn(id, node);

  function linkButton(paneAtHeader) {
    const control = button('', (event) => {
      event.stopPropagation();
      const pane = linkControls.get(control)?.() ?? paneAtHeader();
      if (!pane) return;
      const members = linkedMembers(linkedSplit(groupFor(pane) ?? pane));
      if (members) {
        unlinkPane(members[0]);
        update();
      } else {
        selectLinkOrigin(linkOrigin === pane ? undefined : pane);
      }
    });
    control.className = 'icon-button pane-link';
    control.innerHTML = '<svg class="icon" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M10 13a4 4 0 0 0 6 .5l4-4a4 4 0 0 0-5.7-5.7L12 6m2 5a4 4 0 0 0-6-.5l-4 4a4 4 0 0 0 5.7 5.7L12 18"/></svg>';
    linkControls.set(control, paneAtHeader);
    return control;
  }

  function refreshLinkControls() {
    for (const control of root.querySelectorAll('.pane-link')) {
      const pane = linkControls.get(control)();
      const state = pane === linkOrigin ? 'selecting' : linkedSplit(groupFor(pane) ?? pane) ? 'linked' : '';
      control.dataset.linkState = state;
      control.dataset.tip = state === 'selecting' ? 'Cancel link selection' : state === 'linked' ? 'Unlink panes' : 'Link to adjacent pane';
      control.setAttribute('aria-label', control.dataset.tip);
      control.setAttribute('aria-pressed', String(Boolean(state)));
    }
  }

  function clearLinkPreview() {
    linkOverlay?.remove();
    linkOverlay = undefined;
  }

  function selectLinkOrigin(pane) {
    linkOrigin = pane;
    clearLinkPreview();
    refreshLinkControls();
    syncNativeLayout();
  }

  function dismissMenu() {
    closeFlyouts();
    menu.hidden = true;
    subMenu.hidden = true;
    deleteMenu.hidden = true;
    hideLayoutTooltip();
    scheduleNativeLayout();
  }

  function linkCandidate(target) {
    if (!linkOrigin) return;
    const box = target.closest('.pane-group, .workbench-pane[data-pane]');
    const groupBox = box?.closest('.pane-group');
    const candidate = dragGroups.get(groupBox) ?? leaves.get(box?.dataset.pane)?.pane;
    const source = groupFor(linkOrigin) ?? linkOrigin;
    const split = parentSplit(source);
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
  }

  root.addEventListener('pointermove', (event) => {
    if (!linkOrigin) return;
    const match = linkCandidate(event.target);
    if (!match) { clearLinkPreview(); return; }
    if (!linkOverlay) {
      linkOverlay = element('div', '', 'pane-drag-overlay');
      document.body.append(linkOverlay);
    }
    positionDropOverlay(linkOverlay, match.rect);
  });
  root.addEventListener('pointerleave', clearLinkPreview);
  window.addEventListener('scroll', clearLinkPreview, true);
  window.addEventListener('resize', clearLinkPreview);
  root.addEventListener('pointerdown', (event) => {
    if (event.button === 0 && linkCandidate(event.target)) {
      event.preventDefault();
      event.stopPropagation();
    }
  }, true);
  root.addEventListener('click', (event) => {
    const match = linkCandidate(event.target);
    if (!match) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    linkOrigin.linkGroup = match.pane.linkGroup = crypto.randomUUID();
    match.split.ratio = match.ratio;
    focused = linkOrigin;
    selectLinkOrigin();
    dismissMenu();
    update();
    saveLayout();
  }, true);

  function applyPaneDrop(drag, { targetId, side, index, rect }, commit = false) {
    const { group, pane } = drag;
    const slot = findNode(group?.id ?? pane.id);
    const hit = targetId === null ? layout : findNode(targetId);
    if (!hit || (group ? !slot?.tabs?.includes(pane) : slot !== pane)) return null;
    const source = linkedSplit(slot) ?? slot;
    const target = targetId === null ? hit : linkedSplit(hit) ?? hit;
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
      const rest = remove(layout);
      if (!rest) return null;
      const destination = targetId === null ? rest : target.children ? target : findNode(targetId, rest);
      const beside = withSlot(destination, {});
      const fresh = source.children ? source : tabKinds.has(pane.kind)
        ? { id: drag.newGroupId ??= crypto.randomUUID(), tabs: [pane], active: pane.id }
        : withSlot(pane, {});
      const before = side === 'left' || side === 'top';
      const amount = targetId === null ? WORKSPACE_SPLIT_RATIO : PANE_SPLIT_RATIO;
      const split = { direction: horizontalSide(side) ? 'right' : 'below', ratio: before ? amount : 100 - amount,
        children: before ? [fresh, beside] : [beside, fresh] };
      next = targetId === null ? split : replaceSlots(rest, split);
      if (!commit) {
        const workspace = root.getBoundingClientRect();
        const grid = getComputedStyle(root.parentElement);
        const required = minimum(next);
        const probe = element('div', '', 'pane-drop-measure');
        Object.assign(probe.style, { left: `${workspace.left}px`, top: `${workspace.top}px`,
          width: `${Math.max(parseFloat(grid.gridTemplateColumns), required.width)}px`,
          height: `${Math.max(parseFloat(grid.gridTemplateRows), required.height)}px` });
        const measure = { node: fresh };
        probe.append(render(next, null, measure));
        root.append(probe);
        rect = measure.element.getBoundingClientRect();
        probe.remove();
      }
    } else if (source.children || target.children) {
      next = replaceSlots(layout, withSlot(source, target), withSlot(target, source));
    } else if (insertTab) {
      const tabs = target.tabs ? target.tabs.filter((tab) => tab !== pane) : [target];
      tabs.splice(index ?? tabs.length, 0, pane);
      const destination = { id: target.tabs ? target.id : (drag.newGroupId ??= crypto.randomUUID()), tabs, active: pane.id };
      next = replaceSlots(source === target ? layout : remove(layout), destination,
        undefined, target.collapsed ? target.previousRatio : undefined);
    } else {
      const targetPane = activePane(target);
      function fillSlot(slot, outgoing, incoming) {
        if (!slot.tabs) return withSlot(incoming, slot);
        const tabs = slot.tabs.map((tab) => tab === outgoing ? incoming : tab);
        return { ...slot, tabs, active: incoming.id };
      }
      if (source.tabs?.length > 1 || target.tabs?.length > 1) {
        next = replaceSlots(layout, fillSlot(target, targetPane, pane), fillSlot(source, pane, targetPane));
      } else {
        next = replaceSlots(layout, withSlot(source, target), withSlot(target, source));
      }
    }

    if (commit) {
      for (const [copy, original] of changedLeaves) {
        original.collapsed = copy.collapsed;
        original.previousRatio = copy.previousRatio;
        next = replace(next, copy, original);
      }
      layout = next;
      zoomed = null;
      focusTab(pane);
    }
    return { layout: next, rect };
  }

  function edgeDistances(rect, x, y) {
    return { left: x - rect.left, right: rect.right - x, top: y - rect.top, bottom: rect.bottom - y };
  }

  function nearestSide(edges) {
    return Object.keys(edges).reduce((best, side) => edges[side] < edges[best] ? side : best);
  }

  function distanceToRect(rect, x, y) {
    return Math.hypot(Math.max(rect.left - x, 0, x - rect.right), Math.max(rect.top - y, 0, y - rect.bottom));
  }

  function horizontalSide(side) {
    return side === 'left' || side === 'right';
  }

  function findDropTargetAt(drag, workspace, x, y) {
    const targets = [];
    const pairs = new Set();
    for (const box of root.querySelectorAll('.pane-group, .workbench-pane[data-pane]')) {
      const target = dragGroups.get(box) ?? (!box.closest('.pane-group') && leaves.get(box.dataset.pane)?.pane);
      if (!target) continue;
      const pair = linkedSplit(target);
      const pairBox = pair && box.parentElement.matches('.pane-split') && box.parentElement;
      if (pairBox && pairs.has(pair)) continue;
      if (pairBox) pairs.add(pair);
      const rect = (pairBox || box).getBoundingClientRect();
      if (!rect.width || !rect.height) continue;
      targets.push({ target, rect });
      if (target.id !== drag.group?.id || pair) continue;
      const strip = box.querySelector(':scope > .pane-header > .group-tabs');
      const bar = strip?.getBoundingClientRect();
      if (!bar?.width || !bar.height || distanceToRect(bar, x, y)) continue;
      const tabs = [...strip.children]
        .filter((_, index) => target.tabs[index] !== drag.pane)
        .map((tab) => tab.getBoundingClientRect());
      const index = tabs.filter((tab) => x >= tab.left + tab.width / 2).length;
      const slot = tabs[index]?.left ?? tabs.at(-1)?.right ?? bar.left;
      return { targetId: target.id, index, rect: { left: Math.max(bar.left, Math.min(bar.right - 2, slot)),
        top: bar.top, width: 2, height: bar.height } };
    }

    const outer = edgeDistances(workspace, x, y);
    const outerSide = nearestSide(outer);
    if (outer[outerSide] <= WORKSPACE_EDGE) return { targetId: null, side: outerSide };

    let hit, nearest = PANE_SNAP;
    for (const entry of targets) {
      const distance = distanceToRect(entry.rect, x, y);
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
    const side = center ? undefined : nearestSide({ left: nx, right: 1 - nx, top: ny, bottom: 1 - ny });
    return { targetId: target.id, side, rect };
  }

  function updateDropPreview(drag, x, y) {
    const workspace = root.getBoundingClientRect();
    const inside = !distanceToRect(workspace, x, y) && x >= 0 && y >= 0 && x < innerWidth && y < innerHeight;
    const destination = inside ? findDropTargetAt(drag, workspace, x, y) : null;
    const result = destination && applyPaneDrop(drag, destination);
    const rect = result?.rect;
    drag.destination = rect ? destination : null;
    drag.overlay.hidden = !rect;
    if (!rect) return;
    positionDropOverlay(drag.overlay, rect);
  }

  function positionDropOverlay(overlay, rect) {
    Object.assign(overlay.style, { left: rect.left + 'px', top: rect.top + 'px',
      width: rect.width + 'px', height: rect.height + 'px' });
  }

  function isPaneDragHeader(target) {
    return target.closest('.pane-header, .panel-head') &&
      !target.closest('button:not(#files-heading), input, label, select, a');
  }

  function startPaneDrag(event, group, pane) {
    if (event.button !== 0 || paneDrag || linkOrigin) return;
    paneDrag = { group, pane, pointerId: event.pointerId, x: event.clientX, y: event.clientY, source: event.currentTarget };
  }

  function endPaneDrag(drop = false) {
    const drag = paneDrag;
    if (!drag) return;
    paneDrag = null;
    if (drag.active) {
      document.body.classList.remove('is-pane-dragging');
      suppressDragClick = true;
      setTimeout(() => { suppressDragClick = false; }, 0);
    }
    drag.ghost?.remove();
    drag.overlay?.remove();
    if (drag.source.hasPointerCapture(drag.pointerId)) drag.source.releasePointerCapture(drag.pointerId);
    if (drop && drag.active && drag.destination && applyPaneDrop(drag, drag.destination, true)) {
      saveLayout();
    }
    scheduleNativeLayout();
  }

  document.addEventListener('pointermove', (event) => {
    const drag = paneDrag;
    if (!drag || event.pointerId !== drag.pointerId) return;
    if (!drag.active) {
      if (Math.hypot(event.clientX - drag.x, event.clientY - drag.y) < 6) return;
      drag.active = true;
      drag.source.setPointerCapture(drag.pointerId);
      const pair = linkedMembers(linkedSplit(drag.group ?? drag.pane));
      drag.ghost = element('div', pair ? pair.map(tabTitle).join(' + ') : tabTitle(drag.pane), 'pane-drag-ghost');
      drag.overlay = element('div', '', 'pane-drag-overlay');
      document.body.append(drag.overlay, drag.ghost);
      document.body.classList.add('is-pane-dragging');
      syncNativeLayout();
    }
    drag.ghost.style.left = `${event.clientX + 12}px`;
    drag.ghost.style.top = `${event.clientY + 12}px`;
    updateDropPreview(drag, event.clientX, event.clientY);
  });
  document.addEventListener('pointerup', (event) => {
    if (paneDrag?.pointerId !== event.pointerId) return;
    if (paneDrag.active) updateDropPreview(paneDrag, event.clientX, event.clientY);
    endPaneDrag(true);
  });
  document.addEventListener('pointercancel', (event) => { if (paneDrag?.pointerId === event.pointerId) endPaneDrag(); });
  document.addEventListener('lostpointercapture', (event) => { if (paneDrag?.pointerId === event.pointerId) endPaneDrag(); });
  document.addEventListener('click', (event) => {
    if (suppressDragClick) { event.preventDefault(); event.stopImmediatePropagation(); }
  }, true);
  document.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape') return;
    endPaneDrag();
    if (linkOrigin) selectLinkOrigin();
  });
  window.addEventListener('blur', () => {
    endPaneDrag();
    clearLinkPreview();
  });

  function tabTitle(pane) {
    const agent = terminalAgents.get(paneSession(pane))?.agent ?? pane.startedAgent;
    return agentLabels[agent]
      ?? (typeof pane.label === 'string' && pane.label.trim() ? pane.label.trim() : (pane.kind[0].toUpperCase() + pane.kind.slice(1)));
  }

  function showTabMenu(event, group, pane) {
    beginMenu(event);
    if (pane.kind === 'terminal') {
      menu.append(button('Rename tab', () => {
        dismissMenu();
        const next = prompt('Tab label:', pane.label || '');
        if (next === null) return;
        const trimmed = next.trim().slice(0, 64);
        if (trimmed) pane.label = trimmed;
        else delete pane.label;
        updateTabLabels(group);
        store();
      }));
    }
    if (!pane.linkGroup) menu.append(button('Move out to new pane', () => {
      const direction = splitDirection(group);
      removeTab(group, pane);
      if (group.collapsed) setCollapsed(group, false);
      const beside = linkedSplit(group) ?? group;
      layout = replace(layout, beside, { direction, ratio: 50, children: [beside, paneGroup(pane)] });
      zoomed = null;
      focusTab(pane);
    }));
    appendApprovalGroup(pane);
    appendLayoutGroup();
    menu.append(menuDivider(), button('Close pane', () => closePane(pane)));
    presentMenu(event);
  }
  document.addEventListener('click', (event) => {
    if ((!menu.contains(event.target) && !event.defaultPrevented) ||
        event.target.closest('button:not([type=submit])')) dismissMenu();
  });
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') dismissMenu();
  });

  function paneMark(agent) {
    const hasLogo = ['codex', 'claude', 'gemini', 'agy', 'grok'].includes(agent);
    const mark = element(hasLogo ? 'img' : 'span', hasLogo ? '' : (agent ? agent[0].toUpperCase() : ''), 'agent-mark');
    if (hasLogo) {
      mark.src = '/assets/agents/' + agent + '.svg';
      mark.alt = '';
      mark.addEventListener('error', () => {
        const badge = element('span', agent[0].toUpperCase(), 'agent-mark');
        badge.dataset.agent = agent;
        badge.setAttribute('aria-hidden', 'true');
        mark.replaceWith(badge);
      }, { once: true });
    }
    mark.dataset.agent = agent ?? '';
    mark.hidden = !agent;
    mark.setAttribute('aria-hidden', 'true');
    return mark;
  }

  function startShell(rangeId, resume, size, options = {}) {
    if (options.adoptRef) return post('tool.terminalAdopt', { rangeId, terminalRef: options.adoptRef, ...size });
    return post('tool.terminalStart', { path: '', rangeId, predictions: predictionsEnabled(), resume, ...size, ...options });
  }

  function shellPlaceholder(start) {
    const placeholder = element('div', '', 'pane-empty');
    const art = element('img');
    art.dataset.logoPose = 'leap';
    art.src = logoSources.leap;
    const color = logoChroma;
    logoCache.get(color)?.then((tinted) => { if (color === logoChroma) art.src = tinted.leap; });
    art.alt = '';
    const control = button('Start shell', async () => {
      control.disabled = true;
      try { await start(); } finally { control.disabled = false; }
    });
    placeholder.append(art, control);
    return placeholder;
  }

  function notifyDesktop(title, body, level = 'info') {
    if (localStorage.getItem('jackalope-desktop-notifications') === 'false') return;
    if (document.hasFocus()) return;
    if (native) {
      native.postMessage({ action: 'notify.toast', title, body, level });
    } else if (typeof Notification !== 'undefined' && Notification.permission === 'granted') {
      try { new Notification(title, { body }); } catch {}
    }
  }

  function terminalPane(section, pane, leaf, rangeId) {
    return mountTerminalPane({
      section,
      pane,
      leaf,
      rangeId,
      element,
      button,
      safe,
      post,
      tell,
      bindDrop,
      assignedRole,
      copyRole,
      onAgentChange,
      getLayout: () => layout,
      isResizingDivider: () => resizingDivider,
      leaves,
      terminalAgents,
      agentLabels,
      agentBanners,
      agentNeedsYouPatterns,
      attentionPattern,
      processingPattern,
      focusTab,
      startShell,
      shellPlaceholder,
      renderAgent,
      renderDogies,
      notifyDesktop,
      onTerminalAlert: (type, sessionId, paneId) => {
        if (type === 'finished' || type === 'attention') awayDigest.record(type, sessionId, paneId);
        const leaf = leaves.get(paneId);
        const agent = terminalAgents.get(sessionId)?.agent ?? leaf?.pane?.startedAgent;
        onAlert?.(type, leaf?.section ?? null, alertAgentId(agent));
      },
      onNeedsPane: (agentId) => {
        void promptMissingAgentPane(agentId);
      },
      onNeedsYouEvent: (kind, agentId, paneName) => {
        const eventType = kind === 'answered' ? 'needs_you.answered' : 'needs_you.shown';
        post('tool.activityRecord', { rangeId, agentId: agentId ?? '', paneName, eventType }).catch(() => {});
      },
      availableTargets,
      canAgentResume: (agentId) => Boolean(agentManifestMap.get(agentId)?.session?.resumeArgs?.length),
      store,
    });
  }

  function chatPane(section, pane) {
    return mountChatPane({
      section,
      pane,
      element,
      button,
      safe,
      native,
      menu,
      leaves,
      chatAction,
      noticeLifetime,
      getChatAccounts: () => chatAccounts,
      chatActivity,
      externalChats,
      openingChats,
      releasingChats,
      accountMenu,
      addChatAccount,
      scheduleNativeLayout,
      syncNativeLayout,
      store,
      renderDogies,
    });
  }
  function changesPane(section, rangeId) {
    return mountChangesPane({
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
    });
  }
  function logEditorPane(section, rangeId) {
    return mountLogEditorPane({
      section,
      rangeId,
      element,
      button,
      safe,
      post,
      commitIcon,
      startVersionHistory,
      versionHistoryMessage,
    });
  }
  function minimum(node) {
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
  }
  function resizeTerminals() { for (const leaf of leaves.values()) if (leaf.section.isConnected) leaf.resize?.(); }
  addEventListener('resize', resizeTerminals);
  function moveElement(parent, child, before = null) {
    if (parent.moveBefore && child.isConnected) parent.moveBefore(child, before);
    else parent.insertBefore(child, before);
  }

  function updateTabLabels(group) {
    const showYolo = showPermissionBypassBadge();
    for (const { pane, tab, select, title, attention, close } of groupViews.get(group) ?? []) {
      const session = paneSession(pane);
      const state = terminalAgents.get(session);
      const agent = state?.agent ?? pane.startedAgent;
      const name = tabTitle(pane);
      if (title.textContent !== name) {
        title.textContent = name;
        select.setAttribute('aria-label', name);
        close.setAttribute('aria-label', `Close ${name}`);
      }
      const mark = select.firstElementChild;
      if (mark.dataset.agent !== (agent ?? '')) {
        const next = agent ? paneMark(agent) : element('span', name[0], 'agent-mark');
        next.dataset.agent = agent ?? '';
        next.setAttribute('aria-hidden', 'true');
        mark.replaceWith(next);
      }
      const existingAuto = select.querySelector('.auto-approve-badge');
      if (state?.approvalMode === 'auto') {
        if (!existingAuto) {
          const badge = element('span', 'AUTO', 'yolo-badge auto-approve-badge');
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
          const badge = element('span', 'YOLO', 'yolo-badge');
          badge.dataset.tip = 'Launched with permission checks disabled';
          badge.title = 'Launched with permission checks disabled';
          title.after(badge);
        }
      } else {
        existingYolo?.remove();
      }
      const needsAttention = Boolean(state?.attention);
      attention.hidden = !needsAttention;
      tab.toggleAttribute('data-attention', needsAttention);
    }
    const firstSelect = groupViews.get(group)?.[0]?.select;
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
  }

  function renderGroup(group, mounts) {
    const box = element('div', '', 'pane-group');
    dragGroups.set(box, group);
    box.addEventListener('pointerdown', (event) => {
      const tab = event.target.closest('.group-tab');
      if (tab) {
        if (event.target.closest('.group-tab-close')) return;
        const index = [...tab.parentElement.children].indexOf(tab);
        startPaneDrag(event, group, group.tabs[index]);
      } else if ((group.tabs.length === 1 || linkedSplit(group)) && isPaneDragHeader(event.target)) {
        startPaneDrag(event, group, activePane(group));
      }
    });
    const multi = group.tabs.length > 1;
    if (multi) {
      box.classList.add('panel');
      box.dataset.multiple = '';
      const header = element('header', '', 'pane-header');
      const strip = element('div', '', 'group-tabs');
      strip.classList.toggle('terminal-group-tabs', group.tabs.some((pane) => pane.kind === 'terminal'));
      const entries = group.tabs.map((pane) => {
        const tab = element('div', '', 'group-tab');
        const select = button('', () => focusTab(pane));
        const title = element('span', '', 'group-tab-title');
        const attention = element('span', '•', 'group-tab-attention');
        const close = button('×', () => closePane(pane));
        close.className = 'group-tab-close';
        select.setAttribute('aria-pressed', String(group.active === pane.id));
        const badge = element('span', tabTitle(pane)[0], 'agent-mark');
        badge.dataset.agent = '';
        badge.setAttribute('aria-hidden', 'true');
        select.append(badge, title, attention);
        tab.append(select, close);
        tab.addEventListener('contextmenu', (event) => showTabMenu(event, group, pane));
        tab.addEventListener('keydown', (event) => {
          if (event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10')) showTabMenu(event, group, pane);
        });
        strip.append(tab);
        return { pane, tab, select, title, attention, close };
      });
      groupViews.set(group, entries);
      updateTabLabels(group);
      const eye = button('', () => togglePane(group));
      eye.className = 'icon-button pane-toggle';
      styleToggle(eye, Boolean(group.collapsed));
      const active = activePane(group);
      if (active?.kind === 'terminal') {
        const st = terminalAgents.get(paneSession(active));
        const track = createRunTrack(Boolean(agentBusy(st) && workbenchVisible()));
        header.append(strip, track, eye, linkButton(() => activePane(group)));
      } else {
        header.append(strip, eye, linkButton(() => activePane(group)));
      }
      header.addEventListener('contextmenu', (event) => showMenu(event, activePane(group)));
      box.append(header);
    } else {
      groupViews.delete(group);
    }
    box.toggleAttribute('data-collapsed', Boolean(group.collapsed));
    const selected = activePane(group);
    for (const pane of group.tabs) {
      const section = renderPane(pane);
      mounts.push(() => {
        const content = contents[pane.kind];
        moveElement(box, section);
        if (content && content.parentNode !== section) moveElement(section, content);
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
        if (toggle) toggle.onclick = (event) => { event.stopPropagation(); togglePane(group); };
        section.hidden = pane !== selected;
      });
    }
    return box;
  }

  function render(node, mounts, measure) {
    if (measure && !node.children) {
      const pane = activePane(node);
      const multi = node.tabs?.length > 1;
      const leaf = element('section', '', 'panel workbench-pane');
      leaf.dataset.kind = pane.kind;
      leaf.toggleAttribute('data-collapsed', Boolean(node.collapsed) && !multi);
      const box = node.tabs ? element('div', '', 'pane-group') : leaf;
      if (node.tabs) {
        box.toggleAttribute('data-collapsed', Boolean(node.collapsed));
        if (multi) {
          box.classList.add('panel');
          box.dataset.multiple = '';
          box.append(element('header', '', 'pane-header'));
        }
        box.append(leaf);
      }
      if (node === measure.node) measure.element = box;
      return box;
    }
    if (node.tabs) return renderGroup(node, mounts);
    if (node.children) {
      const split = element('div', '', 'pane-split');
      split.dataset.direction = node.direction;
      const divider = element('div', '', 'pane-divider');
      const locked = Boolean(linkedMembers(node));
      split.toggleAttribute('data-linked', locked);
      divider.tabIndex = locked ? -1 : 0;
      divider.setAttribute('role', 'separator');
      if (locked) divider.setAttribute('aria-disabled', 'true');
      const side = node.direction === 'right';
      const axis = side ? 'clientX' : 'clientY';
      const edge = side ? 'left' : 'top';
      const span = side ? 'width' : 'height';
      const minima = node.children.map(minimum);
      const required = minimum(node);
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
        showMenu(event, activePane(pane));
      });
      function resize(amount) {
        const available = (side ? split.clientWidth : split.clientHeight) - 8;
        const low = available > 0 ? 100 * firstMin / available : 0;
        const high = available > 0 ? 100 * (available - secondMin) / available : 100;
        node.ratio = Math.max(low, Math.min(high, amount));
        split.style.setProperty('--pane-ratio', `${node.ratio}fr`);
        split.style.setProperty('--pane-rest', `${100 - node.ratio}fr`);
      }
      divider.addEventListener('lostpointercapture', () => { resizingDivider = false; store(); resizeTerminals(); });
      let grabOffset;
      divider.addEventListener('pointerdown', (event) => {
        if (locked || event.button !== 0) return;
        resizingDivider = true;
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
        if (step) { event.preventDefault(); resize((node.ratio ?? 50) + step); store(); }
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
    const section = renderPane(node);
    const anchor = element('div');
    anchor.dataset.kind = node.kind;
    mounts.push(() => {
      const content = contents[node.kind];
      section.style.flex = anchor.style.flex;
      section.style.minWidth = anchor.style.minWidth;
      section.style.minHeight = anchor.style.minHeight;
      moveElement(anchor.parentNode, section, anchor);
      if (content && content.parentNode !== section) moveElement(section, content);
      const header = section.querySelector('.pane-header, .panel-head');
      const toggle = header?.querySelector('.pane-toggle, #toggle-files');
      if (toggle) toggle.onclick = (event) => { event.stopPropagation(); togglePane(groupFor(node) ?? node); };
      const link = header?.querySelector('.pane-link');
      if (link) linkControls.set(link, () => node);
      anchor.remove();
    });
    return anchor;
  }

  function renderPane(node, range = activeRange()) {
    const cached = leaves.get(node.id);
    if (cached) return cached.section;
    const section = element('section', '', 'panel workbench-pane');
    section.dataset.pane = node.id;
    section.dataset.kind = node.kind === 'log-editor' ? 'changes' : node.kind;
    const leaf = { section, kind: node.kind, pane: node };
    const rangeId = range.id;
    leaves.set(node.id, leaf);
    if (node.kind === 'empty') {
      const header = element('header', '', 'pane-header');
      header.append(element('span', 'Pane', 'pane-name'));
      section.append(header);
    } else if (node.kind === 'terminal') {
      const header = element('header', '', 'pane-header');
      const path = range.root;
      const location = element('span', path, 'pane-path');
      header.append(paneMark(), element('span', 'Terminal', 'pane-name'), location);
      if (node.kind === 'terminal') {
        const attention = element('span', 'Action needed', 'pane-attention');
        attention.hidden = true;
        header.append(attention);
      }
      section.append(header);
    } else if (!['chat', 'empty', 'files', 'editor', 'preview'].includes(node.kind)) {
      const header = element('header', '', 'pane-header');
      header.append(element('span', node.kind === 'log-editor' ? 'Log Editor' : node.kind[0].toUpperCase() + node.kind.slice(1)));
      section.append(header);
    }
    section.addEventListener('contextmenu', (event) => showMenu(event, node));
    const focusPane = () => {
      if (focused === node) return;
      leaves.get(focused?.id)?.section.removeAttribute('data-focused');
      focused = node;
      section.dataset.focused = '';
      renderDogies();
      scheduleNativeLayout();
    };
    section.addEventListener('focusin', focusPane);
    section.addEventListener('pointerdown', focusPane);
    section.addEventListener('pointerdown', (event) => {
      if (!section.closest('.pane-group') && isPaneDragHeader(event.target)) startPaneDrag(event, null, node);
    });
    section.tabIndex = 0;
    section.addEventListener('keydown', (event) => {
      if (event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10')) showMenu(event, node);
    });
    if (node.kind === 'empty') {
      section.append(shellPlaceholder(() => {
        setPane(node, 'terminal');
      }));
    } else if (node.kind === 'terminal') {
      leaf.dispose = terminalPane(section, node, leaf, rangeId);
    } else if (node.kind === 'chat') {
      Object.assign(leaf, chatPane(section, node));
      const header = element('header', '', 'pane-header chat-header');
      header.append(section.querySelector('.pane-tabs'), section.querySelector('.chat-skin-notice'));
      section.prepend(header);
    } else if (node.kind === 'changes') {
      Object.assign(leaf, changesPane(section, rangeId));
    } else if (node.kind === 'log-editor') {
      Object.assign(leaf, logEditorPane(section, rangeId));
    } else if (node.kind === 'compare') {
      Object.assign(leaf, mountRacePane({ section, element, button, safe, post, tell }));
    } else if (node.kind === 'tasks') {
      const folderName = data.ranges.find((range) => range.id === rangeId)?.name ?? '';
      Object.assign(leaf, mountTasksPane({ section, folderName, rangeId, post, tell }));
    } else if (node.kind === 'ledger') {
      Object.assign(leaf, mountLedgerPane({ section, element, button, safe, post }));
    } else if (contents[node.kind]) {
      section.append(contents[node.kind]);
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
            const res = await post('tool.findFiles', { query, rangeId });
            return Array.isArray(res?.matches) ? res.matches : [];
          },
          async go(match, all) {
            const explorer = contents.files;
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
        if (section.contains(contents[node.kind])) parking.append(contents[node.kind]);
      };
    }
    const header = section.querySelector('.pane-header, .panel-head');
    let toggle = header?.querySelector('.pane-toggle, #toggle-files');
    if (header) {
      if (!toggle) { toggle = element('button', '', 'icon-button pane-toggle'); toggle.type = 'button'; header.append(toggle); }
      if (node.kind === 'terminal' && !header.querySelector('.terminal-run-track')) {
        const track = createRunTrack(false);
        const anchor = header.querySelector('.pane-path');
        if (anchor) anchor.after(track);
        else toggle.before(track);
      }
      toggle.onclick = (event) => { event.stopPropagation(); togglePane(groupFor(node) ?? node); };
      const link = header.querySelector('.pane-link') ?? linkButton(() => node);
      linkControls.set(link, () => node);
      toggle.after(link);
    }
    return section;
  }
  function activateChats() {
    visitPanes(layout, (pane) => leaves.get(pane.id)?.activate?.());
    scheduleNativeLayout();
  }
  const paneFinder = createPaneFinder({ element, button, safe, tabTitle, leaves, root, getFocused: () => focused });
  const openFinderFor = (targetEl) => paneFinder.openFor(targetEl);

  function update() {
    if (!ready) return;
    clearLinkPreview();
    onRange(data.activeRange);
    const previous = root.firstElementChild;
    const zoomPane = leaves.get(zoomed)?.pane;
    const mounts = [];
    const tree = render(zoomPane ? groupFor(zoomPane) ?? zoomPane : layout, mounts);
    root.append(tree);
    for (const mount of mounts) mount();
    if (previous && !tree.contains(previous)) {
      const save = document.getElementById('save-file');
      const commit = document.getElementById('commit-file');
      if (previous.contains(save)) contents.editor.querySelector('.header-actions').append(save, commit);
      for (const section of previous.querySelectorAll('.pane-group > .workbench-pane')) {
        const leaf = leaves.get(section.dataset.pane);
        if (leaf) {
          moveElement(parking, section);
        }
      }
      for (const content of Object.values(contents)) {
        if (previous.contains(content)) moveElement(parking, content);
      }
      if (previous !== tree) previous.remove();
    }
    const required = minimum(layout);
    root.style.minWidth = required.width + 'px';
    root.style.minHeight = required.height + 'px';
    let filesPane;
    visitPanes(layout, (pane) => {
      if (pane.kind === 'files') filesPane = pane;
      const section = leaves.get(pane.id)?.section;
      if (!section) return;
      const group = groupFor(pane);
      const collapsed = Boolean(group?.collapsed ?? pane.collapsed);
      section.toggleAttribute('data-collapsed', collapsed && !(group?.tabs.length > 1));
      const toggle = section.querySelector('.pane-toggle, #toggle-files');
      if (toggle) styleToggle(toggle, collapsed);
    });
    for (const leaf of leaves.values()) leaf.section.toggleAttribute('data-focused', leaves.get(focused?.id) === leaf);
    if (linkOrigin && !root.contains(leaves.get(linkOrigin.id)?.section)) selectLinkOrigin();
    else refreshLinkControls();
    store();
    renderRanges();
    renderAgentActivity();
    if (filesPane && root.contains(leaves.get(filesPane.id)?.section)) onFiles(filesPane, store);
    activateChats();
    resizeTerminals();
  }
  function styleToggle(toggle, collapsed) {
    toggle.setAttribute('aria-expanded', String(!collapsed));
    toggle.dataset.tip = collapsed ? 'Show pane' : 'Hide pane';
    toggle.setAttribute('aria-label', toggle.dataset.tip);
    if (!toggle.querySelector('use')) toggle.innerHTML = '<svg class="icon" aria-hidden="true"><use></use></svg>';
    toggle.querySelector('use').setAttribute('href', collapsed ? '#icon-eye-off' : '#icon-eye');
  }

  function togglePane(target) {
    setCollapsed(target, !target.collapsed);
    update();
  }

  function setCollapsed(target, collapsed) {
    let parent;
    function find(node, owner) {
      if (node === target) parent = owner;
      else node.children?.forEach((child) => find(child, node));
    }
    find(layout);
    target.collapsed = collapsed;
    if (parent) {
      if (target.collapsed) target.previousRatio = parent.ratio ?? 50;
      else if (target.previousRatio !== undefined) { parent.ratio = target.previousRatio; delete target.previousRatio; }
    }
  }
  let zoomedPaneId = null;

  function applyZoom() {
    for (const el of root.querySelectorAll('.pane-zoomed-target')) el.classList.remove('pane-zoomed-target');
    if (zoomedPaneId && leaves.has(zoomedPaneId)) {
      const leaf = leaves.get(zoomedPaneId);
      const target = leaf?.section?.closest('.pane-group') ?? leaf?.section;
      if (target) {
        root.classList.add('pane-zoomed-active');
        target.classList.add('pane-zoomed-target');
        scheduleNativeLayout();
        requestAnimationFrame(() => window.dispatchEvent(new Event('resize')));
        return;
      }
    }
    zoomedPaneId = null;
    root.classList.remove('pane-zoomed-active');
    scheduleNativeLayout();
    requestAnimationFrame(() => window.dispatchEvent(new Event('resize')));
  }

  async function loadAgentManifests() {
    try {
      const res = await post('tool.agentManifests');
      for (const manifest of res?.agents ?? []) {
        agentManifestMap.set(manifest.id, manifest);
        if (manifest.label) agentLabels[manifest.id] = manifest.label;
        if (Array.isArray(manifest.needsYouPatterns) && manifest.needsYouPatterns.length) {
          agentNeedsYouPatterns[manifest.id] = manifest.needsYouPatterns.flatMap((pat) => {
            try { return [new RegExp(pat, 'i')]; } catch { return []; }
          });
        }
      }
    } catch {}
  }

  function getOpenAgentTerminals() {
    const open = [];
    visitPanes(layout, (pane) => {
      if (pane.kind !== 'terminal') return;
      const session = paneSession(pane);
      const state = session ? terminalAgents.get(session) : null;
      if (state?.agent) {
        open.push({ id: session, agent: state.agent, paneId: pane.id, approvalMode: state.approvalMode ?? 'ask' });
      }
    });
    return open;
  }

  async function waitForTerminalReady(sessionId, timeoutMs = 15000) {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      const res = await post('tool.terminalRead', { id: sessionId, tail: true }).catch(() => null);
      if (!res) break;
      if (!res.active) return { ok: false, reason: 'Terminal exited before becoming ready.' };
      if (res.output && res.output.trim().length > 0 && res.lastOutputAt) {
        return { ok: true };
      }
      await new Promise((r) => setTimeout(r, 250));
    }
    return { ok: false, reason: 'Timed out waiting for agent terminal prompt.' };
  }

  async function openAgentTabs(agentsToOpen, { preferredAgentId = null, waitReady = true } = {}) {
    if (!ready || !Array.isArray(agentsToOpen) || !agentsToOpen.length) return { ok: true, opened: [] };
    const range = activeRange();
    showWorkbench();
    const open = getOpenAgentTerminals();
    const preferredPaneId = preferredAgentId
      ? (open.find((t) => t.agent === preferredAgentId)?.paneId ?? null)
      : null;
    const existingAgentPaneIds = open.map((t) => t.paneId);
    const activePaneIds = [];
    visitPanes(layout, (pane) => {
      if (pane.kind === 'terminal' && paneSession(pane)) activePaneIds.push(pane.id);
    });

    const roleByAgent = {};
    try {
      const snap = await post('preference.get').catch(() => null);
      const routes = snap?.preferences?.routes;
      if (routes && typeof routes === 'object') {
        const addRole = (agentId, roleName) => {
          if (!agentId) return;
          const norm = agentId === 'gemini' ? 'agy' : agentId;
          roleByAgent[norm] ??= [];
          if (!roleByAgent[norm].includes(roleName)) roleByAgent[norm].push(roleName);
        };
        addRole(routes.architecture?.[0], 'Planner');
        addRole(routes.implementation?.[0], 'Builder');
        addRole(routes.review?.[0], 'Reviewer');
        addRole(routes.analysis?.[0] ?? routes.research?.[0], 'Explorer');
      }
    } catch {}

    const plan = assignAgentTerminalsToPlaceholders(
      layout,
      agentsToOpen.map((item) => ({ ...item, label: agentLabels[item.id] ?? item.id })),
      { activePaneIds, roleByAgent },
    );

    if (plan.created.length) {
      const placed = addAgentTabsToLayout(layout, plan.created, { preferredPaneId, existingAgentPaneIds });
      layout = placed.layout;
      range.layout = layout;
    }
    if (plan.assignments.length) {
      const firstPane = plan.assignments[0].pane;
      const grp = groupForIn(firstPane, layout);
      if (grp && Array.isArray(grp.tabs)) grp.active = firstPane.id;
    }
    update();

    const opened = [];
    for (let i = 0; i < plan.assignments.length; i += 1) {
      const { agent: item, pane } = plan.assignments[i];
      const leaf = leaves.get(pane.id);
      if (!leaf?.start) continue;
      if (item.approvalMode === 'auto') {
        await post('tool.projectApprovalSet', { rangeId: range.id, agentId: item.id, mode: 'auto', confirmed: true }).catch(() => {});
      }
      const session = await leaf.start(undefined, { agent: item.id, approvalMode: item.approvalMode ?? 'ask' });
      if (session?.id && waitReady) {
        const readyCheck = await waitForTerminalReady(session.id);
        if (!readyCheck.ok) {
          tell(`${agentLabels[item.id] ?? item.id}: ${readyCheck.reason}`, true);
          return { ok: false, failedAgent: item.id, reason: readyCheck.reason, opened };
        }
      }
      if (session?.id) opened.push({ id: session.id, agent: item.id, paneId: pane.id });
    }
    renderDogies();
    return { ok: true, opened };
  }

  async function promptOpenAgentTerminals(range = activeRange(), { ignoreDontAsk = false } = {}) {
    if (!range) return;
    const settings = await post('tool.projectSettingsGet', { rangeId: range.id }).catch(() => ({ approvalModes: {}, dontAskOpenTerminals: false }));
    if (!ignoreDontAsk && settings.dontAskOpenTerminals) return;
    const readyList = (typeof getReadyAgents === 'function' ? getReadyAgents() : [])
      .map((a) => {
        const m = agentManifestMap.get(a.id);
        return {
          id: a.id,
          label: m?.label || a.label || agentLabels[a.id] || a.id,
          autoApproveAvailable: Boolean(m?.autoApproveAvailable),
          autoApproveReason: m?.autoApprove?.reason ?? null,
        };
      });
    const openSet = new Set(getOpenAgentTerminals().map((t) => t.agent));
    const missingReady = readyList.filter((a) => !openSet.has(a.id));
    if (!missingReady.length) {
      if (ignoreDontAsk) tell('All ready agents already have terminals open in this folder.');
      return;
    }
    const result = await openAgentTerminalsDialog({
      folderName: range.name,
      agents: missingReady,
      approvalModes: settings.approvalModes ?? {},
    });
    if (result.dontAskAgain) {
      await post('tool.projectSettingsSave', { rangeId: range.id, dontAskOpenTerminals: true }).catch(() => {});
    }
    if (!result.confirmed || !result.selected.length) return;
    await openAgentTabs(result.selected, { waitReady: false });
  }

  async function onboardRangeProject(range) {
    if (!range) return;
    try {
      const status = await post('tool.projectSetupStatus', { rangeId: range.id });
      if (!status?.setUp || status?.needsInitialCommit || status?.needsStarterProfile) {
        const choice = await confirmProjectSetupDialog(range.name, {
          needsInitialCommit: Boolean(status?.needsInitialCommit),
          gitIdentityConfigured: status?.gitIdentityConfigured,
          needsStarterProfile: Boolean(status?.needsStarterProfile),
          detectedVerifyCommand: status?.detectedVerifyCommand ?? null,
        });
        if (choice.confirmed) {
          const readyAgents = (typeof getReadyAgents === 'function' ? getReadyAgents() : []).map((a) => a.id);
          const res = await post('tool.projectSetupRun', {
            rangeId: range.id,
            consent: true,
            createInitialCommit: choice.createInitialCommit,
            createStarterProfile: choice.createStarterProfile,
            readyAgents,
          });
          if (res?.initialCommit?.action === 'skipped-no-git-identity') {
            tell(res.initialCommit.reason);
          } else {
            tell(`Team rules set up for ${range.name}.`);
          }
        }
      }
    } catch (error) {
      tell(error instanceof Error ? error.message : String(error), true);
    }
    await promptOpenAgentTerminals(range, { ignoreDontAsk: false });
    await showNextStepRecommendation(range);
  }

  async function promptMissingAgentPane(agentId) {
    const range = activeRange();
    if (!range || !agentId) return;
    const open = getOpenAgentTerminals();
    if (open.some((t) => t.agent === agentId)) return;
    const settings = await post('tool.projectSettingsGet', { rangeId: range.id }).catch(() => ({ approvalModes: {} }));
    const manifest = agentManifestMap.get(agentId);
    const readyIds = new Set((typeof getReadyAgents === 'function' ? getReadyAgents() : []).map((a) => a.id));
    const isReady = Boolean(manifest && readyIds.has(agentId));
    const requirements = {
      folderName: range.name,
      canStart: isReady,
      agents: [{
        id: agentId,
        label: manifest?.label || agentLabels[agentId] || agentId,
        status: /** @type {'not-open' | 'unready'} */ (isReady ? 'not-open' : 'unready'),
        message: isReady ? undefined : `needs an agent you haven't set up: ${manifest?.label || agentId}`,
        autoApproveAvailable: Boolean(manifest?.autoApproveAvailable),
        autoApproveReason: manifest?.autoApprove?.reason ?? null,
      }],
      missing: isReady ? [{ id: agentId, label: manifest?.label || agentId }] : [],
      unready: isReady ? [] : [{ id: agentId, label: manifest?.label || agentId, message: `needs an agent you haven't set up: ${manifest?.label || agentId}` }],
    };
    const prompt = {
      title: 'Before this workflow can run',
      summary: `This workflow needs ${manifest?.label || agentId} in ${range.name}.`,
      question: isReady
        ? `Open the 1 missing terminal as a tab in ${open.length ? 'your existing agent terminal' : 'a new terminal pane'}?`
        : '',
      primaryLabel: isReady ? 'Open 1 tab and start' : '',
      cancelLabel: 'Cancel',
    };
    const choice = await workflowRequirementsDialog({
      requirements,
      prompt,
      approvalModes: settings.approvalModes ?? {},
      onOpenAccounts,
    });
    if (!choice.confirmed || !isReady) return;
    await openAgentTabs([{ id: agentId, approvalMode: choice.approvalModes[agentId] ?? 'ask' }], { waitReady: true });
  }

  return { addChatAccount, accountMenu, accountTarget, roleButton, paneMark, showEditor,
  syncNativeLayout,
  getActiveRange() { return ready ? activeRange() : null; },
  getOpenAgentTerminals,
  openAgentTabs,
  promptOpenAgentTerminals,
  promptMissingAgentPane,
  availableProviders(options) {
    return availableTargets(options).map(({ entry, ...target }) => target);
  }, focusFallback(target, rangeId) {
    const match = availableTargets({ rangeId }).find(({ id, kind }) => id === target.id && kind === target.kind);
    if (match) focusDogie(match.entry);
  }, handoffTerminal(providerId) {
    const activity = ({ id }) => {
      const state = terminalAgents.get(id);
      return Math.max(state.activity ?? 0, state.lastInputAt ?? 0);
    };
    const selected = availableTargets().filter(({ kind, providerIds }) => kind === 'terminal' && providerIds.includes(providerId))
      .sort((a, b) => activity(b) - activity(a))[0];
    return selected ? { sessionId: selected.id, paneId: selected.entry.pane.id, rangeId: data.activeRange } : {};
  }, activeRangeId() { return ready ? data.activeRange : null; },
    roleTargets() {
      return [
        ...dogieEntries().filter(({ account }) => !account).map(({ pane, name }) => terminalTarget(pane, activeRange(), name)),
        ...(chatAccounts ?? []).map(accountTarget),
      ];
    },
    refreshRoles() { for (const leaf of leaves.values()) leaf.updateRole?.(); },
    refreshTimers() { renderDogies(); syncAgentHoursDisplay(); },
    loadAgentHours,
    add(kind) { addPane(newPane(kind)); }, openChatAccount(id) {
    showWorkbench();
    let firstChat;
    let containingChat;
    visitPanes(layout, (pane) => {
      if (pane.kind !== 'chat') return;
      firstChat ??= pane;
      if (pane.accounts?.includes(id)) containingChat ??= pane;
    });
    const pane = containingChat ?? firstChat ?? newPane('chat');
    zoomed = null;
    pane.collapsed = false;
    if (!firstChat) addPane(pane);
    else {
      focused = pane;
      update();
    }
    leaves.get(pane.id)?.attachAccount?.(id);
  }, attachChatAccountToExistingPane(id, { autoCreate = false } = {}) {
    let firstChat = null;
    let containingChat = null;
    let freeSlotChat = null;
    let totalPanes = 0;
    visitPanes(layout, (pane) => {
      totalPanes += 1;
      if (pane.kind !== 'chat') return;
      firstChat ??= pane;
      if (pane.accounts?.includes(id)) containingChat ??= pane;
      const connectedCount = Array.isArray(pane.accounts) ? pane.accounts.length : 0;
      const slots = Number.isInteger(pane.slotCount) ? pane.slotCount : 0;
      if (slots > connectedCount) freeSlotChat ??= pane;
    });
    let target = containingChat ?? freeSlotChat ?? firstChat;
    if (!target) {
      if (!autoCreate || !ready || totalPanes >= 12) return false;
      const created = newPane('chat');
      addPane(created);
      let foundCreated = null;
      visitPanes(layout, (pane) => {
        if (pane.id === created.id) foundCreated = pane;
      });
      if (!foundCreated) return false;
      target = foundCreated;
    }
    const leaf = leaves.get(target.id);
    if (leaf?.attachAccountTab) {
      leaf.attachAccountTab(id);
      if (!document.querySelector('dialog[open]')) leaf.activate?.();
    } else {
      target.accounts = [...new Set([...(target.accounts ?? []), id])];
      target.account ??= id;
      store();
    }
    return true;
  }, setChatAccounts(accounts) {
    const ids = new Set(accounts.map(({ id }) => id));
    const previous = chatAccounts ?? [];
    const removed = previous.filter(({ id }) => !ids.has(id));
    chatAccounts = accounts;
    for (const { id } of removed) {
      externalChats.delete(id);
      openingChats.delete(id);
      chatActivity.delete(id);
      native?.postMessage({ action: 'chat.closeAccount', account: id });
      for (const leaf of leaves.values()) leaf.forgetAccount?.(id);
    }
    for (const leaf of leaves.values()) leaf.syncAccounts?.(previous.length ? previous : accounts);
    store();
    renderDogies();
  }, changeChatBrowser() {
    externalChats.clear();
    openingChats.clear();
    native?.postMessage({ action: 'chat.browserChanged' });
    for (const leaf of leaves.values()) leaf.changeBrowser?.();
  }, newTerminal() {
    if (ready) addPane(newPane('terminal'));
  }, newPane() {
    if (ready) addPane(newPane('empty'));
  }, undo() {
    if (zoomedPaneId) {
      zoomedPaneId = null;
      applyZoom();
      return true;
    }
    return applyHistoryStep(-1);
  }, redo() {
    return applyHistoryStep(1);
  }, toggleZoom() {
    if (!ready) return;
    if (zoomedPaneId) {
      zoomedPaneId = null;
    } else {
      const target = focused ?? [...leaves.keys()].map((id) => ({ id }))[0];
      if (!target?.id) return;
      zoomedPaneId = target.id;
    }
    applyZoom();
  }, cycleProject() {
    if (zoomedPaneId) { zoomedPaneId = null; applyZoom(); }
    if (!ready || data.ranges.length < 2) return;
    const cur = data.ranges.indexOf(activeRange());
    selectRange(data.ranges[(cur + 1) % data.ranges.length]);
  }, cycleTerminal() {
    if (!ready) return;
    const terminals = [];
    visitPanes(layout, (pane) => {
      if (pane.kind === 'terminal' && pane.id && leaves.has(pane.id)) terminals.push(pane);
    });
    if (!terminals.length) return;
    const idx = terminals.findIndex((p) => p === focused || p.id === focused?.id);
    const next = terminals[(idx + 1) % terminals.length];
    if (zoomedPaneId && zoomedPaneId !== next.id) {
      zoomedPaneId = next.id;
      applyZoom();
    }
    focusTab(next, true);
  }, cycleActiveAgent() {
    if (!ready) return;
    const active = [];
    visitPanes(layout, (pane) => {
      if (pane.kind === 'terminal' && terminalAgents.get(paneSession(pane))?.agent) active.push(pane);
      else if (pane.kind === 'chat' && pane.account) active.push(pane);
    });
    if (!active.length) return;
    const idx = active.indexOf(focused);
    const next = active[(idx + 1) % active.length];
    const group = groupFor(next);
    if (group) group.active = next.id;
    focused = next;
    update();
    leaves.get(next.id)?.focus?.();
    if (next.kind === 'chat') leaves.get(next.id)?.activate?.();
  }, focusChat() {
    if (!ready) return false;
    const chats = [];
    visitPanes(layout, (pane) => { if (pane.kind === 'chat') chats.push(pane); });
    if (!chats.length) return false;
    const target = chats.find((p) => p !== focused) ?? chats[0];
    const group = groupFor(target);
    if (group) group.active = target.id;
    focused = target;
    update();
    const leaf = leaves.get(target.id);
    leaf?.activate?.();
    const field = leaf?.section?.querySelector('textarea, input:not([type=hidden]), [contenteditable="true"], .native-chat-surface, button');
    (field ?? leaf?.section)?.focus?.();
    return true;
  }, openFinder(targetEl) {
    return openFinderFor(targetEl);
  }, open() {
    if (initialized) { if (ready) { activateChats(); detectAgents(); } return; }
    initialized = true;
    safe(async () => {
      const savedState = await post('state.load');
      if (savedState?.notice) tell(savedState.notice, true);
      let firstLaunchLayout = null;
      if (savedState?.ranges) data = savedState;
      else if (savedState?.firstLaunchLayout) firstLaunchLayout = savedState.firstLaunchLayout;
      const valid = [];
      for (const range of data.ranges) {
        try {
          const saved = await post('tool.rangeSave', { id: range.id, name: range.name, root: range.root || undefined });
          Object.assign(range, saved);
          valid.push(range);
        } catch (error) { tell(error.message, true); }
      }
      if (!valid.length) {
        Object.assign(firstRange, await post('tool.rangeSave', { id: firstRange.id, name: firstRange.name }));
        valid.push(firstRange);
      }
      for (const range of valid) if (!data.ranges.includes(range)) data.ranges.push(range);
      if (!valid.includes(activeRange())) data.activeRange = valid[0].id;
      if (firstLaunchLayout && !activeRange().layout) {
        activeRange().layout = firstLaunchLayout;
      }
      for (const range of data.ranges) {
        range.layout = migrateLayout(range.layout);
      }
      layout = activeRange().layout ?? newPane('empty');
      if (firstLaunchLayout) store();
      ready = true;
      await Promise.all([loadAgentManifests(), refreshSavedLayouts()]);
      for (const range of data.ranges) {
        if (!valid.includes(range)) continue;
        visitPanes(range.layout, (pane) => { if (pane.kind === 'terminal') renderPane(pane, range); });
      }
      for (const leaf of leaves.values()) leaf.syncResume?.();
      syncResumeAllButton();
      const url = new URL(location.href);
      const kind = url.searchParams.get('pane');
      if (kind === 'chat' || kind === 'terminal') {
        url.searchParams.delete('pane');
        url.searchParams.delete('session');
        history.replaceState(history.state, '', url);
        if (!hasPane(layout, kind)) { addPane(newPane(kind)); return; }
      }
      update();
    })();
  } };
}

