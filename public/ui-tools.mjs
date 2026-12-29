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
import { commitIcon } from './pane-files.mjs';
import { mountTerminalPane } from './pane-terminal.mjs';
import { mountChatPane } from './pane-chat.mjs';
import { mountRacePane } from './pane-race.mjs';
import { mountLedgerPane } from './pane-ledger.mjs';
import { defineLayoutPanes } from './panes-layout.mjs';
import { defineSessionPanes } from './panes-session.mjs';
import { defineChatPanes } from './panes-chat.mjs';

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
  const display = entries.map(({ pane, account, name, agent, model, attention, seen, working, risky, approvalMode, startedAt, activity, isConnected = true }) => {
    const effectiveStartedAt = !account && agent ? (startedAt || activity || now) : 0;
    return {
      pane,
      account,
      name,
      agent,
      model,
      needs: Boolean(attention),
      seen: Boolean(attention && seen),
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
  const scope = { root, bindDrop, chatAction, post, tell, onFiles, openFile, onRange, showWorkbench, pickFolder, openRoleTarget, assignedRole, copyRole, onAgentChange, onAlert, getReadyAgents, onOpenAccounts };
  scope.element = element;
  scope.tooltip = tooltip;
  scope.logoSources = logoSources;
  scope.logoCache = logoCache;
  Object.defineProperty(scope, 'logoChroma', { configurable: true, enumerable: true, get() { return logoChroma; } });
  scope.predictionsEnabled = predictionsEnabled;
  scope.buildDogiesRenderState = buildDogiesRenderState;
  scope.buildAgentHoursDisplay = buildAgentHoursDisplay;
  scope.noticeLifetime = noticeLifetime;
  scope.versionHistoryMessage = versionHistoryMessage;
  scope.startVersionHistory = startVersionHistory;
  scope.commitIcon = commitIcon;
  scope.alertAgentId = alertAgentId;
  defineLayoutPanes(scope);
  defineSessionPanes(scope);
  defineChatPanes(scope);
  const closeFlyouts = (...args) => scope.closeFlyouts(...args);
  const menuGroup = (...args) => scope.menuGroup(...args);
  const refreshSavedLayouts = (...args) => scope.refreshSavedLayouts(...args);
  const confirmDeleteLayout = (...args) => scope.confirmDeleteLayout(...args);
  const applyLoadedLayout = (...args) => scope.applyLoadedLayout(...args);
  const hideLayoutTooltip = (...args) => scope.hideLayoutTooltip(...args);
  const scheduleLayoutTooltip = (...args) => scope.scheduleLayoutTooltip(...args);
  const openLayoutSubmenu = (...args) => scope.openLayoutSubmenu(...args);
  const resetToFlowState = (...args) => scope.resetToFlowState(...args);
  const safe = (...args) => scope.safe(...args);
  const button = (...args) => scope.button(...args);
  const recordHistory = (...args) => scope.recordHistory(...args);
  const reconcileLivePanes = (...args) => scope.reconcileLivePanes(...args);
  const applyHistoryStep = (...args) => scope.applyHistoryStep(...args);
  const store = (...args) => scope.store(...args);
  const saveLayout = (...args) => scope.saveLayout(...args);
  const focusTab = (...args) => scope.focusTab(...args);
  const selectRange = (...args) => scope.selectRange(...args);
  const renderRanges = (...args) => scope.renderRanges(...args);
  const toggleRangeForm = (...args) => scope.toggleRangeForm(...args);
  const showNewProjectError = (...args) => scope.showNewProjectError(...args);
  const openNewProjectDialog = (...args) => scope.openNewProjectDialog(...args);
  const disposePane = (...args) => scope.disposePane(...args);
  const addPane = (...args) => scope.addPane(...args);
  const showEditor = (...args) => scope.showEditor(...args);
  const openLogEditor = (...args) => scope.openLogEditor(...args);
  const splitDirection = (...args) => scope.splitDirection(...args);
  const removeTab = (...args) => scope.removeTab(...args);
  const closePane = (...args) => scope.closePane(...args);
  const beginMenu = (...args) => scope.beginMenu(...args);
  const presentMenu = (...args) => scope.presentMenu(...args);
  const setPane = (...args) => scope.setPane(...args);
  const showMenu = (...args) => scope.showMenu(...args);
  const appendLayoutGroup = (...args) => scope.appendLayoutGroup(...args);
  const appendApprovalGroup = (...args) => scope.appendApprovalGroup(...args);
  const linkButton = (...args) => scope.linkButton(...args);
  const refreshLinkControls = (...args) => scope.refreshLinkControls(...args);
  const clearLinkPreview = (...args) => scope.clearLinkPreview(...args);
  const selectLinkOrigin = (...args) => scope.selectLinkOrigin(...args);
  const dismissMenu = (...args) => scope.dismissMenu(...args);
  const linkCandidate = (...args) => scope.linkCandidate(...args);
  const applyPaneDrop = (...args) => scope.applyPaneDrop(...args);
  const edgeDistances = (...args) => scope.edgeDistances(...args);
  const nearestSide = (...args) => scope.nearestSide(...args);
  const distanceToRect = (...args) => scope.distanceToRect(...args);
  const horizontalSide = (...args) => scope.horizontalSide(...args);
  const findDropTargetAt = (...args) => scope.findDropTargetAt(...args);
  const updateDropPreview = (...args) => scope.updateDropPreview(...args);
  const positionDropOverlay = (...args) => scope.positionDropOverlay(...args);
  const isPaneDragHeader = (...args) => scope.isPaneDragHeader(...args);
  const startPaneDrag = (...args) => scope.startPaneDrag(...args);
  const endPaneDrag = (...args) => scope.endPaneDrag(...args);
  const tabTitle = (...args) => scope.tabTitle(...args);
  const showTabMenu = (...args) => scope.showTabMenu(...args);
  const changesPane = (...args) => scope.changesPane(...args);
  const logEditorPane = (...args) => scope.logEditorPane(...args);
  const minimum = (...args) => scope.minimum(...args);
  const resizeTerminals = (...args) => scope.resizeTerminals(...args);
  const moveElement = (...args) => scope.moveElement(...args);
  const updateTabLabels = (...args) => scope.updateTabLabels(...args);
  const renderGroup = (...args) => scope.renderGroup(...args);
  const render = (...args) => scope.render(...args);
  const renderPane = (...args) => scope.renderPane(...args);
  const update = (...args) => scope.update(...args);
  const styleToggle = (...args) => scope.styleToggle(...args);
  const togglePane = (...args) => scope.togglePane(...args);
  const setCollapsed = (...args) => scope.setCollapsed(...args);
  const applyZoom = (...args) => scope.applyZoom(...args);
  const age = (...args) => scope.age(...args);
  const terminalTarget = (...args) => scope.terminalTarget(...args);
  const paneRoleAssignments = (...args) => scope.paneRoleAssignments(...args);
  const roleButton = (...args) => scope.roleButton(...args);
  const dogieEntries = (...args) => scope.dogieEntries(...args);
  const availableTargets = (...args) => scope.availableTargets(...args);
  const focusDogie = (...args) => scope.focusDogie(...args);
  const resumableLeaves = (...args) => scope.resumableLeaves(...args);
  const syncResumeAllButton = (...args) => scope.syncResumeAllButton(...args);
  const syncWorkflowUpgrade = (...args) => scope.syncWorkflowUpgrade(...args);
  const showNextStepRecommendation = (...args) => scope.showNextStepRecommendation(...args);
  const syncSkillOffer = (...args) => scope.syncSkillOffer(...args);
  const syncOrchestration = (...args) => scope.syncOrchestration(...args);
  const recentFor = (...args) => scope.recentFor(...args);
  const changeRecent = (...args) => scope.changeRecent(...args);
  const renderDogies = (...args) => scope.renderDogies(...args);
  const createRunTrack = (...args) => scope.createRunTrack(...args);
  const renderAgent = (...args) => scope.renderAgent(...args);
  const renderAgentActivity = (...args) => scope.renderAgentActivity(...args);
  const detectAgents = (...args) => scope.detectAgents(...args);
  const syncAgentHoursDisplay = (...args) => scope.syncAgentHoursDisplay(...args);
  const loadAgentHours = (...args) => scope.loadAgentHours(...args);
  const paneMark = (...args) => scope.paneMark(...args);
  const startShell = (...args) => scope.startShell(...args);
  const shellPlaceholder = (...args) => scope.shellPlaceholder(...args);
  const notifyDesktop = (...args) => scope.notifyDesktop(...args);
  const terminalPane = (...args) => scope.terminalPane(...args);
  const loadAgentManifests = (...args) => scope.loadAgentManifests(...args);
  const getOpenAgentTerminals = (...args) => scope.getOpenAgentTerminals(...args);
  const waitForTerminalReady = (...args) => scope.waitForTerminalReady(...args);
  const openAgentTabs = (...args) => scope.openAgentTabs(...args);
  const promptOpenAgentTerminals = (...args) => scope.promptOpenAgentTerminals(...args);
  const onboardRangeProject = (...args) => scope.onboardRangeProject(...args);
  const promptMissingAgentPane = (...args) => scope.promptMissingAgentPane(...args);
  const syncNativeLayout = (...args) => scope.syncNativeLayout(...args);
  const scheduleNativeLayout = (...args) => scope.scheduleNativeLayout(...args);
  const scheduleNativeLayoutAndActivate = (...args) => scope.scheduleNativeLayoutAndActivate(...args);
  const accountTarget = (...args) => scope.accountTarget(...args);
  const accountSelect = (...args) => scope.accountSelect(...args);
  const accountForm = (...args) => scope.accountForm(...args);
  const addChatAccount = (...args) => scope.addChatAccount(...args);
  const accountMenu = (...args) => scope.accountMenu(...args);
  const chatPane = (...args) => scope.chatPane(...args);
  const activateChats = (...args) => scope.activateChats(...args);

  const firstRange = { id: crypto.randomUUID(), root: '', layout: null };
  scope.firstRange = firstRange;

  let data = { activeRange: firstRange.id, ranges: [firstRange] };
  Object.defineProperty(scope, 'data', { configurable: true, enumerable: true, get() { return data; }, set(v) { data = v; } });

  let savedLayout;
  Object.defineProperty(scope, 'savedLayout', { configurable: true, enumerable: true, get() { return savedLayout; }, set(v) { savedLayout = v; } });

  let saveTimer;
  Object.defineProperty(scope, 'saveTimer', { configurable: true, enumerable: true, get() { return saveTimer; }, set(v) { saveTimer = v; } });

  let revision = 0;
  Object.defineProperty(scope, 'revision', { configurable: true, enumerable: true, get() { return revision; }, set(v) { revision = v; } });

  const writer = crypto.randomUUID();
  scope.writer = writer;

  let ready = false;
  Object.defineProperty(scope, 'ready', { configurable: true, enumerable: true, get() { return ready; }, set(v) { ready = v; } });

  const chatActivity = new Map();
  scope.chatActivity = chatActivity;

  const terminalAgents = new Map();
  scope.terminalAgents = terminalAgents;

  const externalChats = new Set();
  scope.externalChats = externalChats;

  const releasingChats = new Map();
  scope.releasingChats = releasingChats;

  const openingChats = new Set();
  scope.openingChats = openingChats;

  let chatAccounts;
  Object.defineProperty(scope, 'chatAccounts', { configurable: true, enumerable: true, get() { return chatAccounts; }, set(v) { chatAccounts = v; } });

  const agentLabels = { codex: 'Codex', claude: 'Claude Code', 'claude-code': 'Claude Code', gemini: 'Gemini', agy: 'Antigravity', grok: 'Grok Build', muse: 'Muse Code', 'muse-cli': 'muse.ai', ollama: 'Ollama (local)', lmstudio: 'LM Studio (local)' };
  scope.agentLabels = agentLabels;

  const agentBanners = { codex: /OpenAI Codex \(v\d/, claude: /Claude Code/, gemini: /Gemini CLI/, agy: /\bAntigravity\b/, grok: /Grok Build/, muse: /\bMuse Code\b/, 'muse-cli': /^You: /, ollama: /OpenAI Codex \(v\d/, lmstudio: /OpenAI Codex \(v\d/ };
  scope.agentBanners = agentBanners;

  const agentNeedsYouPatterns = {};
  scope.agentNeedsYouPatterns = agentNeedsYouPatterns;

  const agentManifestMap = new Map();
  scope.agentManifestMap = agentManifestMap;

  const attentionPattern = /(\[y\/n\]|\(y\/n\)|press enter)/i;
  scope.attentionPattern = attentionPattern;

  const processingPattern = /([⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏]|esc to interrupt|ctrl\+c to (?:cancel|interrupt)|\b(?:thinking|working|processing|searching|running|analyzing|planning)\b(?:\.{2,3}|…))/i;
  scope.processingPattern = processingPattern;

  const agentBusy = (state) => Boolean(state?.agent && !state.attention && state.working);
  scope.agentBusy = agentBusy;

  const activeRange = () => data.ranges.find((range) => range.id === data.activeRange);
  scope.activeRange = activeRange;

  let layout = activeRange().layout ?? newPane('empty');
  Object.defineProperty(scope, 'layout', { configurable: true, enumerable: true, get() { return layout; }, set(v) { layout = v; } });

  let focused = null;
  Object.defineProperty(scope, 'focused', { configurable: true, enumerable: true, get() { return focused; }, set(v) { focused = v; } });

  let zoomed = null;
  Object.defineProperty(scope, 'zoomed', { configurable: true, enumerable: true, get() { return zoomed; }, set(v) { zoomed = v; } });

  const ranges = document.getElementById('range-list');
  scope.ranges = ranges;

  const dogies = document.getElementById('dogie-list');
  scope.dogies = dogies;

  new MutationObserver(() => {
    for (const line of dogies.querySelectorAll('.dogie-usage-line')) {
      if (line.firstChild?.nodeType !== Node.TEXT_NODE) continue;
      if (line.firstChild.nodeValue === 'D') line.firstChild.nodeValue = 'Daily';
      else if (line.firstChild.nodeValue === 'W') line.firstChild.nodeValue = 'Weekly';
    }
  }).observe(dogies, { childList: true, subtree: true });

  const addRange = document.getElementById('range-add');
  scope.addRange = addRange;

  const rangeForm = document.getElementById('range-form');
  scope.rangeForm = rangeForm;

  const newProjectDialog = document.getElementById('new-project-dialog');
  scope.newProjectDialog = newProjectDialog;

  const newProjectForm = document.getElementById('new-project-form');
  scope.newProjectForm = newProjectForm;

  const newProjectPick = document.getElementById('new-project-pick');
  scope.newProjectPick = newProjectPick;

  const newProjectCancel = document.getElementById('new-project-cancel');
  scope.newProjectCancel = newProjectCancel;

  const newProjectError = document.getElementById('new-project-error');
  scope.newProjectError = newProjectError;

  const parking = document.createElement('div');
  scope.parking = parking;

  parking.hidden = true;

  document.body.append(parking);

  const contents = {
    files: document.querySelector('.explorer'),
    editor: document.querySelector('.editor-panel'),
    preview: document.querySelector('.preview-panel'),
  };
  scope.contents = contents;

  for (const content of Object.values(contents)) parking.append(content);

  const leaves = new Map();
  scope.leaves = leaves;

  const awayDigest = createAwayDigestController({
    onFocusPane(paneId) {
      const leaf = leaves.get(paneId);
      if (leaf?.pane) focusDogie({ pane: leaf.pane });
    },
  });
  scope.awayDigest = awayDigest;

  const groupViews = new WeakMap();
  scope.groupViews = groupViews;

  const native = window.chrome?.webview;
  scope.native = native;

  let lastNativeLayout = '';
  Object.defineProperty(scope, 'lastNativeLayout', { configurable: true, enumerable: true, get() { return lastNativeLayout; }, set(v) { lastNativeLayout = v; } });

  let layoutFrame;
  Object.defineProperty(scope, 'layoutFrame', { configurable: true, enumerable: true, get() { return layoutFrame; }, set(v) { layoutFrame = v; } });

  let paneDrag;
  Object.defineProperty(scope, 'paneDrag', { configurable: true, enumerable: true, get() { return paneDrag; }, set(v) { paneDrag = v; } });

  let linkOrigin;
  Object.defineProperty(scope, 'linkOrigin', { configurable: true, enumerable: true, get() { return linkOrigin; }, set(v) { linkOrigin = v; } });

  let linkOverlay;
  Object.defineProperty(scope, 'linkOverlay', { configurable: true, enumerable: true, get() { return linkOverlay; }, set(v) { linkOverlay = v; } });

  let resizingDivider = false;
  Object.defineProperty(scope, 'resizingDivider', { configurable: true, enumerable: true, get() { return resizingDivider; }, set(v) { resizingDivider = v; } });

  const linkControls = new WeakMap();
  scope.linkControls = linkControls;

  let suppressDragClick = false;
  Object.defineProperty(scope, 'suppressDragClick', { configurable: true, enumerable: true, get() { return suppressDragClick; }, set(v) { suppressDragClick = v; } });

  const dragGroups = new WeakMap();
  scope.dragGroups = dragGroups;

  const menu = element('div', '', 'pane-menu');
  scope.menu = menu;

  menu.hidden = true;

  const subMenu = element('div', '', 'pane-menu pane-submenu');
  scope.subMenu = subMenu;

  subMenu.hidden = true;

  const deleteMenu = element('div', '', 'pane-menu pane-submenu');
  scope.deleteMenu = deleteMenu;

  deleteMenu.hidden = true;

  document.body.append(menu, subMenu, deleteMenu);

  const openFlyouts = new Set();
  scope.openFlyouts = openFlyouts;

  const menuDivider = () => element('div', '', 'pane-menu-divider');
  scope.menuDivider = menuDivider;

  // Pointing at an ordinary row of the menu closes whatever group was open.
  menu.addEventListener?.('pointerover', (event) => {
    const row = event.target.closest?.('button');
    if (row?.parentElement === menu && row.className !== 'pane-menu-group-trigger') closeFlyouts();
  });

  let savedLayoutsCache = [];
  Object.defineProperty(scope, 'savedLayoutsCache', { configurable: true, enumerable: true, get() { return savedLayoutsCache; }, set(v) { savedLayoutsCache = v; } });

  let starterLayoutsCache = [];
  Object.defineProperty(scope, 'starterLayoutsCache', { configurable: true, enumerable: true, get() { return starterLayoutsCache; }, set(v) { starterLayoutsCache = v; } });

  let defaultFlowStateLayout = null;
  Object.defineProperty(scope, 'defaultFlowStateLayout', { configurable: true, enumerable: true, get() { return defaultFlowStateLayout; }, set(v) { defaultFlowStateLayout = v; } });

  let layoutConfirmDialog;
  Object.defineProperty(scope, 'layoutConfirmDialog', { configurable: true, enumerable: true, get() { return layoutConfirmDialog; }, set(v) { layoutConfirmDialog = v; } });

  let layoutTipTimer;
  Object.defineProperty(scope, 'layoutTipTimer', { configurable: true, enumerable: true, get() { return layoutTipTimer; }, set(v) { layoutTipTimer = v; } });

  const contextMenuMargin = 56;
  scope.contextMenuMargin = contextMenuMargin;

  const withinMenuBox = (el, x, y) => {
    if (el.hidden) return false;
    const r = el.getBoundingClientRect();
    return x >= r.left - contextMenuMargin && x <= r.right + contextMenuMargin &&
      y >= r.top - contextMenuMargin && y <= r.bottom + contextMenuMargin;
  };
  scope.withinMenuBox = withinMenuBox;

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
  Object.defineProperty(scope, 'initialized', { configurable: true, enumerable: true, get() { return initialized; }, set(v) { initialized = v; } });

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

  const layoutHistory = createLayoutHistory(20);
  scope.layoutHistory = layoutHistory;

  let replayingHistory = false;
  Object.defineProperty(scope, 'replayingHistory', { configurable: true, enumerable: true, get() { return replayingHistory; }, set(v) { replayingHistory = v; } });

  const paneSession = (pane) => leaves.get(pane?.id)?.pane?.session ?? pane?.session;
  scope.paneSession = paneSession;

  addEventListener('pagehide', () => saveLayout(true));



  const groupFor = (pane, node = layout) => groupForIn(pane, node);
  scope.groupFor = groupFor;

  const parentSplit = (slot, node = layout) => parentSplitIn(slot, node);
  scope.parentSplit = parentSplit;

  const linkedSplit = (slot) => linkedSplitIn(slot, layout);
  scope.linkedSplit = linkedSplit;

  const unlinkPane = (pane) => unlinkPaneIn(pane, layout);
  scope.unlinkPane = unlinkPane;


  let dogieSignature;
  Object.defineProperty(scope, 'dogieSignature', { configurable: true, enumerable: true, get() { return dogieSignature; }, set(v) { dogieSignature = v; } });


  const TEAM_ROLE_BY_LIBRARY_ID = { orchestrator: 'orchestrator', planner: 'planner', 'planner-checker': 'planner', builder: 'builder', explorer: 'explorer', reviewer: 'reviewer' };
  scope.TEAM_ROLE_BY_LIBRARY_ID = TEAM_ROLE_BY_LIBRARY_ID;


  const orchestrationBar = element('div', '', 'dogie-orchestration-bar');
  scope.orchestrationBar = orchestrationBar;

  const orchestrationRow = element('label', '', 'dogie-orchestration');
  scope.orchestrationRow = orchestrationRow;

  const orchestrationBox = element('input', '', 'toggle-switch');
  scope.orchestrationBox = orchestrationBox;

  orchestrationBox.type = 'checkbox';

  orchestrationBox.setAttribute('role', 'switch');

  orchestrationBox.setAttribute('aria-label', 'Orchestration');

  orchestrationRow.append(orchestrationBox, element('span', 'Orchestration'));

  const tasksBtn = button('Tasks', () => {
    const range = activeRange();
    if (!range) return;
    return showStageViewDialog({ folderName: range.name, rangeId: range.id, post, tell, openPane: () => addPane(newPane('tasks')) });
  });
  scope.tasksBtn = tasksBtn;

  tasksBtn.className = 'btn btn-compact dogie-tasks-btn';

  tasksBtn.hidden = true;

  orchestrationBar.append(orchestrationRow, tasksBtn);

  orchestrationBar.hidden = true;

  orchestrationRow.hidden = true;

  dogies.before?.(orchestrationBar);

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
  scope.resumeAllBtn = resumeAllBtn;

  resumeAllBtn.id = 'resume-all-agents';

  resumeAllBtn.className = 'btn btn-compact resume-all-btn';

  resumeAllBtn.hidden = true;

  dogies.before?.(resumeAllBtn);

  const upgradeBanner = element('div', '', 'workflow-upgrade-banner');
  scope.upgradeBanner = upgradeBanner;

  upgradeBanner.hidden = true;

  upgradeBanner.setAttribute('role', 'region');

  upgradeBanner.setAttribute('aria-label', 'Workflow upgrade offer');

  document.getElementById('view-workbench')?.before?.(upgradeBanner);

  const dismissedUpgradeRanges = new Set();
  scope.dismissedUpgradeRanges = dismissedUpgradeRanges;

  let upgradeSeq = 0;
  Object.defineProperty(scope, 'upgradeSeq', { configurable: true, enumerable: true, get() { return upgradeSeq; }, set(v) { upgradeSeq = v; } });


  const skillBanner = element('div', '', 'workflow-upgrade-banner');
  scope.skillBanner = skillBanner;

  skillBanner.hidden = true;

  skillBanner.setAttribute('role', 'region');

  skillBanner.setAttribute('aria-label', 'Skill install offer');

  document.getElementById('view-workbench')?.before?.(skillBanner);


  const recommendBanner = element('div', '', 'workflow-upgrade-banner next-step-banner');
  scope.recommendBanner = recommendBanner;

  recommendBanner.id = 'next-step-banner';

  recommendBanner.hidden = true;

  recommendBanner.setAttribute('role', 'region');

  recommendBanner.setAttribute('aria-label', 'Recommended next step');

  document.getElementById('view-workbench')?.before?.(recommendBanner);

  let recommendRangeId = null;
  Object.defineProperty(scope, 'recommendRangeId', { configurable: true, enumerable: true, get() { return recommendRangeId; }, set(v) { recommendRangeId = v; } });

  let skillsChecked = false;
  Object.defineProperty(scope, 'skillsChecked', { configurable: true, enumerable: true, get() { return skillsChecked; }, set(v) { skillsChecked = v; } });


  let orchestrationRange;
  Object.defineProperty(scope, 'orchestrationRange', { configurable: true, enumerable: true, get() { return orchestrationRange; }, set(v) { orchestrationRange = v; } });

  let orchestrationPending = false;
  Object.defineProperty(scope, 'orchestrationPending', { configurable: true, enumerable: true, get() { return orchestrationPending; }, set(v) { orchestrationPending = v; } });

  let orchestrationSyncSeq = 0;
  Object.defineProperty(scope, 'orchestrationSyncSeq', { configurable: true, enumerable: true, get() { return orchestrationSyncSeq; }, set(v) { orchestrationSyncSeq = v; } });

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


  const runTrackObserver = new ResizeObserver((entries) => {
    for (const { target, contentRect } of entries) {
      const distance = Math.max(0, contentRect.width - 20);
      target.style.setProperty('--run-duration', `${Math.max(0.6, distance / 70).toFixed(2)}s`);
    }
  });
  scope.runTrackObserver = runTrackObserver;

  const workbenchVisible = () => !document.hidden && !root.closest('.view').hidden;
  scope.workbenchVisible = workbenchVisible;


  setInterval(detectAgents, 2000);

  document.addEventListener('visibilitychange', renderAgentActivity);

  new MutationObserver(renderAgentActivity).observe(root.closest('.view'), { attributes: true, attributeFilter: ['hidden'] });


  let agentHoursDays = readAgentHours();
  Object.defineProperty(scope, 'agentHoursDays', { configurable: true, enumerable: true, get() { return agentHoursDays; }, set(v) { agentHoursDays = v; } });

  let lastRuntimeTick = Date.now();
  Object.defineProperty(scope, 'lastRuntimeTick', { configurable: true, enumerable: true, get() { return lastRuntimeTick; }, set(v) { lastRuntimeTick = v; } });

  let agentHoursEl = null;
  Object.defineProperty(scope, 'agentHoursEl', { configurable: true, enumerable: true, get() { return agentHoursEl; }, set(v) { agentHoursEl = v; } });

  syncAgentHoursDisplay();

  let hoursSavedAt = 0;
  Object.defineProperty(scope, 'hoursSavedAt', { configurable: true, enumerable: true, get() { return hoursSavedAt; }, set(v) { hoursSavedAt = v; } });

  let hoursUnsaved = false;
  Object.defineProperty(scope, 'hoursUnsaved', { configurable: true, enumerable: true, get() { return hoursUnsaved; }, set(v) { hoursUnsaved = v; } });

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


  const PANE_SPLIT_RATIO = 50;
  scope.PANE_SPLIT_RATIO = PANE_SPLIT_RATIO;

  const WORKSPACE_SPLIT_RATIO = 25;
  scope.WORKSPACE_SPLIT_RATIO = WORKSPACE_SPLIT_RATIO;

  const WORKSPACE_EDGE = 14;
  scope.WORKSPACE_EDGE = WORKSPACE_EDGE;

  const PANE_SNAP = 12;
  scope.PANE_SNAP = PANE_SNAP;


  const findNode = (id, node = layout) => findNodeIn(id, node);
  scope.findNode = findNode;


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

  document.addEventListener('click', (event) => {
    if ((!menu.contains(event.target) && !event.defaultPrevented) ||
        event.target.closest('button:not([type=submit])')) dismissMenu();
  });

  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') dismissMenu();
  });

  addEventListener('resize', resizeTerminals);

  const paneFinder = createPaneFinder({ element, button, safe, tabTitle, leaves, root, getFocused: () => focused });
  scope.paneFinder = paneFinder;

  const openFinderFor = (targetEl) => paneFinder.openFor(targetEl);
  scope.openFinderFor = openFinderFor;

  let zoomedPaneId = null;
  Object.defineProperty(scope, 'zoomedPaneId', { configurable: true, enumerable: true, get() { return zoomedPaneId; }, set(v) { zoomedPaneId = v; } });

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
    /** Picks a folder and makes it the active Range. */
    async openFolder() {
      const root = (await pickFolder())?.[0];
      if (!ready || !root) return false;
      let range = data.ranges.find((entry) => entry.root === root);
      if (!range) {
        range = await post('tool.rangeSave', { id: crypto.randomUUID(), root });
        range.layout = null;
        data.ranges.push(range);
      }
      selectRange(range);
      return true;
    },
    /** Opens the New project dialog and reports whether a project came of it. */
    async newProject() {
      if (!ready || !newProjectDialog) return false;
      const before = data.activeRange;
      openNewProjectDialog();
      await new Promise((resolve) => newProjectDialog.addEventListener('close', resolve, { once: true }));
      return data.activeRange !== before;
    },
    async useStarterLayout(name) {
      if (name === 'empty') { scope.applyLoadedLayout(newPane('empty')); return; }
      await scope.refreshSavedLayouts();
      const entry = scope.starterLayoutsCache.find((item) => item.name === name);
      if (entry) scope.applyLoadedLayout(entry.layout);
    },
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
      let target = leaves.has(focused?.id) ? focused : null;
      // After undo, redo or a loaded layout, focus can rest on a split: take the first terminal.
      if (!target) visitPanes(layout, (pane) => {
        if (!target && pane.kind === 'terminal' && leaves.has(pane.id)) target = groupFor(pane) ? activePane(groupFor(pane)) : pane;
      });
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

