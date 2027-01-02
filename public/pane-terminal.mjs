// @ts-check
// @ts-ignore vendored xterm bundle
import { contextLabel, contextLevel, readThresholds } from './context-meter.mjs';
import { Terminal } from './vendor/xterm.mjs';
// @ts-ignore vendored xterm add-on
import { ImageAddon } from './vendor/addon-image.mjs';
import './pane-tree.mjs';
import { buildTerminalTheme, openTerminal } from './terminal-theme.mjs';
import { dotName, resumeOptions } from './agent-name.mjs';
import { extractImagePaths, extractTerminalFileCandidate, extractTerminalUrlCandidate, findDocumentLinks, joinWrappedTerminalRows, normalizeTerminalCandidate, normalizeTerminalUrl, openDocument, openInExplorer, sentFileAtRow, showTerminalImageLightbox } from './terminal-media.mjs';
import { analyzePaste, confirmRiskyPaste, hasPermissionBypassFlag, readPasteGuardSettings } from './paste-guard.mjs';
import { detectCommandAgentHint, detectNeedsPaneMarker, extractModelChangePrompt, matchesNeedsYouPrompt, modelChangeStillOpen, resolvePaneAgent, stallDecision, stripModelChangePrompt,
  isAgentProcessing,
  liveRows,
  ANSWER_SETTLE_MS,
  attentionPromptKey,
  nextAttentionState,
  promptInputKind,
  recentTouch,
  nextOutputStreak,
  shouldAlertNeedsYou,
} from './pane-terminal-detect.mjs';
import { clearInputKeys, findInput } from './terminal-roles.mjs';
import { defaultTerminalFeed } from './terminal-feed.mjs';
import { mountPaneSummary } from './pane-summary.mjs';

/** @param {boolean} ok */
function noteJackalopeContact(ok) {
  let banner = document.getElementById('lost-contact-banner');
  if (!banner) {
    banner = document.createElement('div');
    banner.id = 'lost-contact-banner';
    banner.className = 'away-digest-banner';
    banner.hidden = true;
    banner.textContent = 'Lost contact with Jackalope';
    document.body.prepend(banner);
  }
  const fails = ok ? 0 : Number(banner.dataset.fails || 0) + 1;
  banner.dataset.fails = String(fails);
  banner.hidden = fails < 3;
}

/** @param {any} error */
function isLostContactError(error) {
  const text = String(error?.message || error || '');
  return error?.name === 'TypeError' || /Failed to fetch|NetworkError|ECONNREFUSED|Missing or invalid workspace token/i.test(text);
}

// The Windows pseudo-terminal tells programs a cell is 10 by 20 pixels, so they size sixel pictures
// for that. Drawn at full size they spill past the cells set aside and leave strips behind on scroll.
/** @param {any} images */
function fitSixel(images) {
  const storage = /** @type {any} */ (images)._handlers.get('sixel')._storage;
  const scale = () => {
    const { width, height } = /** @type {any} */ (images)._renderer.cellSize;
    return width > 0 && height > 0 ? { x: width / 10, y: height / 20 } : { x: 1, y: 1 };
  };
  const addImage = storage.addImage.bind(storage);
  storage.addImage = (/** @type {any} */ picture) => {
    const { x, y } = scale();
    const fitted = document.createElement('canvas');
    fitted.width = Math.max(1, Math.floor(picture.width * x));
    fitted.height = Math.max(1, Math.floor(picture.height * y));
    /** @type {CanvasRenderingContext2D} */ (fitted.getContext('2d')).drawImage(picture, 0, 0, fitted.width, fitted.height);
    addImage(fitted);
  };
  const advanceCursor = storage.advanceCursor.bind(storage);
  storage.advanceCursor = (/** @type {number} */ height) => advanceCursor(Math.floor(height * scale().y));
}

// Codex takes a picture off the screen and puts it back on every redraw, sending its data only once.
// Kitty's lowercase "d=i" keeps that data, but the add-on throws it away, so the picture never returns.
/** @param {any} images */
export function keepKittyData(images) {
  const handler = /** @type {any} */ (images)._handlers.get('kitty');
  const remove = handler._handleDelete.bind(handler);
  handler._handleDelete = (/** @type {any} */ command) => {
    const stored = handler._kittyStorage.images;
    const data = command.deleteSelector === 'i' ? stored.get(command.id) : undefined;
    const result = remove(command);
    if (data) stored.set(command.id, data);
    return result;
  };
}

/**
 * @param {{
 *   section: HTMLElement,
 *   pane: any,
 *   leaf: any,
 *   rangeId: string,
 *   element: (tag: string, text?: string, className?: string) => HTMLElement,
 *   button: (label: string, onClick: (event: MouseEvent) => any) => HTMLButtonElement,
 *   safe: <T extends (...args: any[]) => any>(fn: T) => (...args: Parameters<T>) => Promise<void>,
 *   post: (action: string, payload?: any) => Promise<any>,
 *   tell: (message: string, isError?: boolean) => void,
 *   bindDrop: (zone: HTMLElement, insertTerminalPath?: (path: string) => void) => void,
 *   assignedRole: (target: any) => any,
 *   copyRole: (text: string) => any,
 *   onAgentChange: (sessionId: string, agent: string | null) => void,
 *   getLayout: () => any,
 *   isResizingDivider: () => boolean,
 *   leaves: Map<string, any>,
 *   terminalAgents: Map<string, any>,
 *   agentLabels: Record<string, string>,
 *   agentBanners: Record<string, RegExp>,
 *   agentNeedsYouPatterns?: Record<string, RegExp[]>,
   *   attentionPattern?: RegExp | null,
 *   processingPattern: RegExp,
 *   focusTab: (pane: any, focusInput?: boolean) => void,
 *   startShell: (rangeId: string, resume: any, size: any, options?: any) => Promise<any>,
 *   shellPlaceholder: (onStart: () => Promise<void>) => HTMLElement,
 *   renderAgent: (leaf: any) => void,
 *   renderDogies: () => void,
 *   notifyDesktop: (title: string, body: string, level?: string) => void,
 *   onTerminalAlert?: (type: 'finished' | 'attention', sessionId: string, paneId: string) => void,
 *   onNeedsPane?: (agentId: string, pane: any) => void,
 *   onNeedsYouEvent?: (kind: 'shown' | 'answered', agentId: string | undefined, paneName: string) => void,
 *   availableTargets?: (opts?: any) => any[],
 *   canAgentResume?: (agentId: string) => boolean,
 *   store: () => void,
 *   feed?: ReturnType<typeof import('./terminal-feed.mjs').createTerminalFeed>,
 * }} deps
 */
export function mountTerminalPane({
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

  isResizingDivider,
  leaves,
  terminalAgents,
  agentLabels,
  agentBanners,
  agentNeedsYouPatterns = {},
  attentionPattern = null,
  processingPattern,

  startShell,
  shellPlaceholder,
  renderAgent,
  renderDogies,
  notifyDesktop,
  onTerminalAlert,
  onNeedsPane,
  onNeedsYouEvent,
  availableTargets,
  canAgentResume = () => true,
  store,
  feed = defaultTerminalFeed,
}) {
  const feedToken = {};
  /** @type {any} */
  let terminal;
  /** @type {ReturnType<typeof findInput>} */
  let typed = null;
  let hoveredLink = '';
  let command = '';
  /** @type {string | undefined} */
  let agentHint;
  /** @type {string | undefined} */
  let startedAgent = pane.startedAgent || undefined;
  /** @type {string | null} */
  let lastNeedsPaneMarker = null;
  let consecutiveShellPrompts = 0;
  let clearedPrompt = '';
  let answeredModelChange = '';
  let taskOpen = false;
  let outputStreak = { start: 0, last: 0 };
  let nudgedAt = 0;
  let stalledAlerted = false;
  let lastSeenOutputAt = 0;
  let offset = 0;
  let inputQueue = Promise.resolve();
  /** @type {string | undefined} */
  let shellSize;
  let firstOutput = false;
  const output = element('div', '', 'pane-output');
  // A click drops the selection, so what is typed next is added rather than replacing it.
  output.addEventListener('pointerdown', () => { typed = null; }, true);
  /** @type {number | undefined} */
  let fitFrame;
  /** @type {ReturnType<typeof setTimeout> | undefined} */
  let resizeTimer;
  let disposed = false;
  /** @type {ReturnType<typeof setTimeout> | undefined} */
  let fitTimer;
  // Re-wrapping scrollback is slow, so fit once the size settles rather than on every frame of a drag.
  const queueResize = () => {
    if (isResizingDivider()) return;
    clearTimeout(fitTimer);
    fitTimer = setTimeout(() => {
      if (!fitFrame) fitFrame = requestAnimationFrame(() => { fitFrame = undefined; safe(fit)(); });
    }, 60);
  };
  const observer = new ResizeObserver(queueResize);
  observer.observe(output);
  output.addEventListener('paste', (event) => {
    if (!terminal || !pane.session) return;
    if ((event.clipboardData?.files?.length ?? 0) > 0) return;
    const text = event.clipboardData?.getData('text/plain') ?? '';
    if (!text) return;
    const settings = readPasteGuardSettings();
    if (!settings.warnSecrets && !settings.warnRisky) return;
    event.preventDefault();
    event.stopPropagation();
    const sessionId = pane.session;
    const hasAgent = Boolean(terminalAgents.get(sessionId)?.agent);
    safe(async () => {
      let secretKinds = [];
      if (settings.warnSecrets && text.length <= 256 * 1024) {
        try {
          const scanned = await post('tool.scanText', { text });
          if (Array.isArray(scanned?.kinds)) secretKinds = scanned.kinds;
        } catch {}
      }
      const analysis = analyzePaste(text, {
        hasAgent,
        lineThreshold: settings.lineThreshold,
        secretKinds,
        warnSecrets: settings.warnSecrets,
        warnRisky: settings.warnRisky,
      });
      if (!analysis.secrets.length && !analysis.risky.length) {
        if (terminal && pane.session === sessionId) terminal.paste(text);
        return;
      }
      const ok = await confirmRiskyPaste(analysis);
      if (ok && terminal && pane.session === sessionId) {
        terminal.focus();
        terminal.paste(text);
      }
    })();
  }, true);
  const limited = element('p', 'Limited shell: install Herdr core (hc) for a full terminal.', 'pane-chat-connection');
  limited.hidden = true;
  const target = { target: { kind: 'terminal', paneId: pane.id }, rangeId };
  const roleNotice = element('div', '', 'terminal-role');
  const roleLabel = element('span');
  roleNotice.append(roleLabel, button('Copy role', () => {
    const role = assignedRole(target);
    if (role) return copyRole('Use this role for this session:\n' + role.instructions);
  }));
  leaf.updateRole = () => {
    const role = assignedRole(target);
    roleNotice.hidden = !pane.session || !firstOutput || !role;
    roleLabel.textContent = role ? `Role: ${role.name}` : '';
  };
  roleNotice.hidden = true;
  section.dataset.drop = 'terminal';
  bindDrop(section, (path) => {
    if (!pane.session) return;
    const quoted = `'${path.replaceAll("'", "''")}'`;
    terminal.focus();
    terminal.paste(quoted);
  });
  // Clicking or typing here says "seen it": the moving light stops.
  leaf.acknowledge = () => {
    const state = terminalAgents.get(pane.session);
    if (!state || state.seen || !(state.attention || state.contextAlert)) return;
    state.seen = true;
    state.contextAlert = false;
    if (terminal) {
      state.acknowledgedKey = attentionPromptKey({
        hostState: state.hostStatus?.state ?? null,
        fallbackNeedsYou: Boolean(state.attention),
        tail: needsYouTail(),
      });
    }
    renderAgent(leaf);
    renderDogies();
  };
  section.addEventListener('pointerdown', () => leaf.acknowledge(), true);
  section.addEventListener('keydown', () => leaf.acknowledge(), true);
  let starting = false;
  leaf.adopting = false;
  function canResumePane() {
    const options = resumeOptions(pane);
    return Boolean(options && canAgentResume(options.agent));
  }
  function resetStoppedUi() {
    feed.unregister(feedToken);
    pane.session = null;
    leaf.openDot = null;
    delete leaf.processingIndicator;
    firstOutput = false;
    delete leaf.context;
    delete leaf.contextKey;
    delete leaf.contextLevel;
    leaf.updateRole();
    terminal?.dispose();
    terminal = undefined;
    empty.hidden = false;
    stage.hidden = true;
    output.hidden = true;
    limited.hidden = true;
    summary.reset();
    agentHint = undefined;
    if (pane.conversation?.agentId && !pane.startedAgent) {
      pane.startedAgent = pane.conversation.agentId;
    }
    startedAgent = pane.startedAgent || undefined;
    lastNeedsPaneMarker = null;
    consecutiveShellPrompts = 0;
    taskOpen = false;
    nudgedAt = 0;
    stalledAlerted = false;
    lastSeenOutputAt = 0;
    delete section.dataset.stalled;
    syncPlaceholder();
    renderAgent(leaf);
    renderDogies();
  }
  /** @param {any} [resume] @param {any} [options] */
  async function start(resume, options) {
    if (starting || pane.session) return;
    const isAdopt = Boolean(options?.adoptRef);
    starting = true;
    let session;
    empty.hidden = true;
    resumeBtn.hidden = true;
    stage.hidden = false;
    output.hidden = false;
    attach();
    try {
      const size = fit() ?? {};
      if (disposed) return;
      session = await startShell(rangeId, resume, size, { ...options, paneId: pane.id, ...(isAdopt ? { adoptDot: Boolean(pane.dot), job: pane.job } : {}) });
    } catch (error) {
      starting = false;
      leaf.adopting = false;
      // Nothing to reattach (terminal ended, or another window owns it): keep agent + conversation and show Resume.
      if (isAdopt) {
        const status = /** @type {any} */ (error)?.status ?? /** @type {any} */ (error)?.statusCode;
        if (!status || status === 404) delete pane.terminalRef;
        resetStoppedUi();
        store();
        return;
      }
      resetStoppedUi();
      throw error;
    }
    finally {
      starting = false;
    }
    if (leaves.get(pane.id) !== leaf) {
      await post('tool.terminalStop', { id: session.id, rangeId });
      return;
    }
    pane.session = session.id;
    const initialAgent = options?.agent || session.agent || pane.startedAgent || undefined;
    if (options?.dot) {
      pane.dot ||= 'Codex dot';
      leaf.openDot = { tries: 0, at: 0 };
    } else if (!isAdopt) delete pane.dot;
    const approvalMode = options?.approvalMode || session.approvalMode || 'ask';
    if (initialAgent) {
      startedAgent = initialAgent;
      pane.startedAgent = initialAgent;
    }
    if (options?.job) pane.job = options.job;
    else if (!isAdopt) delete pane.job;
    if (session.terminalName) pane.terminalName = session.terminalName;
    if (session.terminalRef) pane.terminalRef = session.terminalRef;
    if (session.conversation?.id) {
      pane.conversation = session.conversation;
    } else if (initialAgent && !options?.resumeConversation && !isAdopt) {
      delete pane.conversation;
    }
    terminalAgents.set(session.id, {
      agent: initialAgent,
      startedAgent: initialAgent,
      approvalMode,
      terminalName: session.terminalName || '',
      attention: false,
      activity: 0,
      working: false,
      startedAt: initialAgent ? Date.now() : 0,
    });
    if (initialAgent) {
      onAgentChange(session.id, initialAgent);
    }
    pane.transport = session.transport;
    terminal.options.convertEol = pane.transport === 'pipe';
    limited.hidden = pane.transport !== 'pipe';
    if (isAdopt) leaf.adopting = false;
    renderAgent(leaf);
    renderDogies();
    summary.sync();
    store();
    queueResize();
    syncFeed();
    if (resume && pane.transport === 'pipe') terminal.write(resume);
    return session;
  }
  async function startFreshShell() {
    delete pane.startedAgent;
    delete pane.conversation;
    delete pane.terminalRef;
    startedAgent = undefined;
    syncPlaceholder();
    return start();
  }
  async function resumePane() {
    if (starting || pane.session || !canResumePane()) return null;
    if (pane.terminalRef) {
      const job = start(undefined, { adoptRef: pane.terminalRef });
      const tracked = job.catch(() => {}).finally(() => { if (leaf.adopting === tracked) leaf.adopting = false; });
      leaf.adopting = tracked;
      const adopted = await job;
      if (adopted?.id || pane.session) return adopted;
    }
    const options = resumeOptions(pane);
    return options ? start(undefined, options) : null;
  }
  leaf.start = start;
  leaf.canResume = () => !disposed && !pane.session && !starting && !leaf.adopting && canResumePane();
  leaf.resume = resumePane;
  const empty = shellPlaceholder(() => startFreshShell());
  const startShellBtn = empty.querySelector('button');
  const resumeBtn = button('Resume', async () => {
    resumeBtn.disabled = true;
    try { await resumePane(); } finally { resumeBtn.disabled = false; }
  });
  resumeBtn.className = 'btn primary pane-resume-btn';
  resumeBtn.hidden = true;
  const noCaptureNote = element('p', '', 'pane-chat-connection pane-no-resume-note');
  noCaptureNote.hidden = true;
  if (startShellBtn) {
    empty.insertBefore(resumeBtn, startShellBtn);
    empty.insertBefore(noCaptureNote, startShellBtn);
  } else {
    empty.append(resumeBtn, noCaptureNote);
  }
  function syncPlaceholder() {
    const resumable = !pane.session && !starting && canResumePane();
    resumeBtn.hidden = !resumable;
    if (resumable) {
      const agentId = pane.conversation?.agentId || pane.startedAgent;
      resumeBtn.title = pane.dot ? `Reopen ${pane.dot}` : `Resume ${agentLabels[agentId] ?? agentId} (${pane.conversation.id})`;
    }
    const uncapturedAgent = !pane.session && !starting && !resumable && pane.startedAgent ? (agentLabels[pane.startedAgent] ?? pane.startedAgent) : '';
    noCaptureNote.hidden = !uncapturedAgent;
    noCaptureNote.textContent = uncapturedAgent ? `No saved conversation ID to resume for ${uncapturedAgent}.` : '';
  }
  leaf.syncResume = syncPlaceholder;
  syncPlaceholder();
  if (pane.terminalRef && !pane.session) {
    const job = Promise.resolve().then(() => {
      if (!disposed && !pane.session && pane.terminalRef) return safe(start)(undefined, { adoptRef: pane.terminalRef });
    }).finally(() => { if (leaf.adopting === job) leaf.adopting = false; });
    leaf.adopting = job;
  } else if (pane.autoStart === true && !pane.startedAgent && !pane.conversation && !pane.session) {
    queueMicrotask(() => {
      if (!disposed && !pane.session) void safe(start)();
    });
  }
  const stage = element('div', '', 'pane-terminal-stage');
  stage.hidden = true;
  output.hidden = true;
  stage.append(output);
  const summary = mountPaneSummary({
    section,
    stage,
    output,
    pane,
    leaf,
    element,
    post,
    tell,
    getAgent: () => (pane.session ? (terminalAgents.get(pane.session)?.agent || startedAgent) : undefined),
    getTerminal: () => terminal,
    getCellSize: () => terminal?._core?._renderService?.dimensions?.css?.cell,
  });
  const mediaStrip = element('div', '', 'terminal-media-strip');
  const mediaItems = element('div', '', 'terminal-media-items');
  const clearMedia = button('×', () => {
    seenMedia.clear();
    mediaItems.replaceChildren();
    mediaStrip.hidden = true;
    queueResize();
  });
  clearMedia.className = 'icon-button terminal-media-clear';
  clearMedia.dataset.tip = 'Clear images';
  clearMedia.setAttribute('aria-label', 'Clear images');
  mediaStrip.append(mediaItems, clearMedia);
  mediaStrip.hidden = true;
  /** @type {Map<string, HTMLElement>} */
  const seenMedia = new Map();
  let mediaTail = '';
  /** @param {string} chunk */
  function scanTerminalImages(chunk) {
    mediaTail = (mediaTail + chunk).slice(-800);
    for (const rawPath of extractImagePaths(mediaTail)) {
      const key = rawPath.toLowerCase();
      if (seenMedia.has(key)) continue;
      const url = `/api/terminal-image?path=${encodeURIComponent(rawPath)}&rangeId=${encodeURIComponent(rangeId ?? '')}`;
      const name = (normalizeTerminalCandidate(rawPath) ?? rawPath).split(/[\\/]/).pop() || rawPath;
      const card = element('div', '', 'terminal-media-card');
      card.dataset.tip = rawPath;
      const openBtn = /** @type {HTMLButtonElement} */ (element('button', '', 'terminal-media-open'));
      openBtn.type = 'button';
      const img = document.createElement('img');
      img.alt = name;
      const caption = element('span', name, 'terminal-media-name');
      openBtn.append(img, caption);
      openBtn.addEventListener('click', () => showTerminalImageLightbox(url, rawPath, name));
      const remove = button('×', (event) => {
        event.stopPropagation();
        card.remove();
        seenMedia.delete(key);
        if (!mediaItems.childElementCount) { mediaStrip.hidden = true; queueResize(); }
      });
      remove.className = 'terminal-media-remove';
      remove.setAttribute('aria-label', `Dismiss ${name}`);
      card.append(openBtn, remove);
      seenMedia.set(key, card);
      img.addEventListener('load', () => {
        if (disposed || !seenMedia.has(key)) return;
        while (mediaItems.childElementCount >= 12) {
          const oldest = mediaItems.firstElementChild;
          if (!oldest) break;
          for (const [k, v] of seenMedia) if (v === oldest) { seenMedia.delete(k); break; }
          oldest.remove();
        }
        const wasHidden = mediaStrip.hidden;
        mediaItems.append(card);
        mediaStrip.hidden = false;
        mediaItems.scrollLeft = mediaItems.scrollWidth;
        if (wasHidden) queueResize();
      }, { once: true });
      img.addEventListener('error', () => { seenMedia.delete(key); }, { once: true });
      img.src = url;
    }
  }
  const staleBadge = element('div', '', 'terminal-role terminal-settings-stale');
  staleBadge.append(element('span', 'Settings changed since this agent started.'), button('Send update', async () => {
    try { await post('tool.teamSync', { rangeId }); staleBadge.hidden = true; } catch (error) { tell(error instanceof Error ? error.message : String(error), true); }
  }));
  staleBadge.hidden = true;
  section.append(limited, roleNotice, staleBadge, empty, stage, mediaStrip);
  // The 2s poll is too slow for the glow: look again as soon as the screen or the host status changes.
  /** @type {ReturnType<typeof setTimeout> | undefined} */
  let glowTimer;
  /** @type {ReturnType<typeof setTimeout> | undefined} */
  let settleTimer;
  /** How the person last used the prompt in this terminal. */
  let touch = { kind: /** @type {'answer' | 'move' | null} */ (null), at: 0 };
  const touching = (asking = false) => recentTouch(touch, { now: Date.now(), asking });
  function touchPrompt(/** @type {'answer' | 'move'} */ kind) {
    touch = { kind, at: Date.now() };
    clearTimeout(settleTimer);
    settleTimer = setTimeout(checkGlowSoon, ANSWER_SETTLE_MS);
  }
  function checkGlowSoon() {
    glowTimer ??= setTimeout(() => { glowTimer = undefined; if (!disposed) leaf.detectAgent(true); }, 80);
  }
  /** @param {any} result @param {string} id */
  function processResult(result, id) {
    if (disposed || pane.session !== id || !terminal) return;
    offset = result.nextOffset;
    if (result.output) {
      scanTerminalImages(result.output);
      terminal.write(result.output, () => {
        if (pane.session !== id) return;
        delete leaf.processingIndicator;
        if (!firstOutput && pane.session === id) { firstOutput = true; leaf.updateRole(); queueResize(); }
        summary.onOutput();
        checkGlowSoon();
      });
    }
    staleBadge.hidden = !result.settingsStale;
    const meterKey = result.context ? `${contextLabel(result.context.value)}|${result.context.grok ?? ''}` : '';
    if (meterKey !== (leaf.contextKey ?? '')) {
      const level = contextLevel(result.context?.value, readThresholds());
      const turnedRed = level === 'red' && leaf.contextLevel !== 'red';
      leaf.contextKey = meterKey;
      leaf.contextLevel = level;
      // A dot is not the Codex session the context figure belongs to.
      leaf.context = terminalAgents.get(pane.session)?.dotName ? undefined : result.context;
      const measured = terminalAgents.get(pane.session);
      if (measured) {
        if (turnedRed) { measured.contextAlert = true; }
        else if (level !== 'red') measured.contextAlert = false;
      }
      renderAgent(leaf);
      renderDogies();
      if (turnedRed) {
        notifyDesktop('Context window nearly full', `${contextLabel(result.context.value)}. Compact or start a new session.`, 'warning');
        onTerminalAlert?.('attention', pane.session, pane.id);
      }
    }
    if (result.conversation?.id && (pane.conversation?.id !== result.conversation.id || pane.conversation?.agentId !== result.conversation.agentId)) {
      pane.conversation = result.conversation;
      if (result.conversation.agentId && !pane.startedAgent) {
        startedAgent = result.conversation.agentId;
        pane.startedAgent = result.conversation.agentId;
      }
      store();
    }
    if (result.resume && pane.resume !== result.resume) {
      pane.resume = result.resume;
      store();
    }
    const state = terminalAgents.get(id);
    if (!state) {
      if (!result.active) end();
      return;
    }
    if ('hostStatus' in result) {
      const changed = state.hostStatus?.state !== result.hostStatus?.state;
      state.hostStatus = result.hostStatus ?? null;
      if (changed) checkGlowSoon();
    }
    const now = Date.now();
    const nudgeEcho = Boolean(nudgedAt && result.lastOutputAt && result.lastOutputAt - nudgedAt <= 500);
    if (result.lastOutputAt && result.lastOutputAt > lastSeenOutputAt && !nudgeEcho) {
      lastSeenOutputAt = result.lastOutputAt;
      if (nudgedAt || state.stalled) {
        nudgedAt = 0;
        stalledAlerted = false;
        state.stalled = false;
        delete section.dataset.stalled;
        if (state.agent) { renderAgent(leaf); renderDogies(); }
      }
    }
    state.activity = result.lastOutputAt;
    const typingEcho = Boolean(state.lastTypingAt && result.lastOutputAt - state.lastTypingAt <= 400);
    if (!typingEcho) outputStreak = nextOutputStreak(outputStreak, result.lastOutputAt ?? 0);
    const indicator = Boolean(state.agent) && (leaf.processingIndicator ??= processingPattern.test(needsYouTail()));
    const working = Boolean(state.agent && !state.attention) && isAgentProcessing({ now, streak: outputStreak, indicator });
    if (state.working !== working) {
      state.working = working;
      if (state.agent) { renderAgent(leaf); renderDogies(); }
    }
    if (result.active && state.agent) {
      const decision = stallDecision({
        now,
        lastOutputAt: lastSeenOutputAt || state.activity || 0,
        hasApprovalPrompt: Boolean(state.attention),
        taskOpen,
        nudgedAt,
      });
      if (decision === 'nudge') {
        // Never type into an agent terminal: quiet often means finished, and Enter accepts an open menu.
        nudgedAt = now;
      } else if (decision === 'stalled' && !stalledAlerted && indicator) {
        // Silent with no busy indicator means finished, so only a frozen spinner is worth a flash.
        stalledAlerted = true;
        state.stalled = true;
        section.dataset.stalled = 'true';
        renderAgent(leaf);
        renderDogies();
        notifyDesktop(`${agentLabels[state.agent] ?? state.agent} stalled`, 'Agent terminal has been silent for a while. It may be finished, or waiting for you.', 'warning');
        onTerminalAlert?.('attention', pane.session, pane.id);
      }
    }
    if (!result.active) end();
  }
  function syncFeed() {
    if (disposed || !pane.session) {
      feed.unregister(feedToken);
      return;
    }
    const id = pane.session;
    feed.register(feedToken, {
      id,
      offset,
      onResult: (result) => processResult(result, id),
      onContact: (ok, error) => {
        if (ok) noteJackalopeContact(true);
        else if (isLostContactError(error)) noteJackalopeContact(false);
        else noteJackalopeContact(true);
      },
    });
  }
  function end() {
    feed.unregister(feedToken);
    const endingAgent = terminalAgents.get(pane.session)?.agent;
    if (endingAgent) {
      onAgentChange(pane.session, null);
      notifyDesktop(`${agentLabels[endingAgent] ?? endingAgent} finished`, 'Agent terminal session completed.', 'info');
      onTerminalAlert?.('finished', pane.session, pane.id);
    }
    terminalAgents.delete(pane.session);
    delete pane.terminalRef;
    resetStoppedUi();
    store();
  }
  function fit() {
    if (isResizingDivider() && pane.session) return null;
    const width = output.clientWidth, height = output.clientHeight;
    if (!terminal || !section.isConnected || !output.getClientRects().length) return null;
    if (!width || !height) { queueResize(); return null; }
    const cell = terminal._core?._renderService?.dimensions?.css?.cell;
    let cellWidth = cell?.width, cellHeight = cell?.height;
    if (!cellWidth || !cellHeight) {
      const measure = element('span', 'W');
      measure.style.cssText = 'position:absolute;visibility:hidden;white-space:pre;';
      measure.style.fontFamily = terminal.options.fontFamily;
      measure.style.fontSize = terminal.options.fontSize + 'px';
      measure.style.lineHeight = String(terminal.options.lineHeight);
      output.append(measure);
      const rect = measure.getBoundingClientRect();
      cellWidth = rect.width;
      cellHeight = rect.height;
      measure.remove();
    }
    if (!cellWidth || !cellHeight) { queueResize(); return null; }
    let cols = Math.floor(width / cellWidth), rows = Math.floor(height / cellHeight);
    if (pane.session && (cols < 10 || rows < 2)) return null;
    cols = Math.max(2, Math.min(300, cols));
    rows = Math.max(2, Math.min(300, rows));
    if (terminal.cols !== cols || terminal.rows !== rows) terminal.resize(cols, rows);
    const signature = cols + 'x' + rows;
    if (pane.session && pane.transport === 'herdr' && shellSize !== signature) {
      clearTimeout(resizeTimer);
      const sessionId = pane.session;
      resizeTimer = setTimeout(() => {
        resizeTimer = undefined;
        if (disposed || pane.session !== sessionId || isResizingDivider()) return;
        shellSize = signature;
        post('tool.terminalResize', { id: sessionId, cols, rows }).catch((error) => {
          if (shellSize === signature) shellSize = undefined;
          tell(error.message, true);
        });
      }, 120);
    }
    summary.sync();
    summary.syncLayout();
    return { cols, rows };
  }
  function attach() {
    terminal?.dispose();
    command = '';
    clearedPrompt = '';
    consecutiveShellPrompts = 0;
    taskOpen = false;
    nudgedAt = 0;
    stalledAlerted = false;
    lastSeenOutputAt = 0;
    delete section.dataset.stalled;
    renderAgent(leaf);
    renderDogies();
    offset = 0;
    firstOutput = false;
    shellSize = undefined;
    empty.hidden = true;
    resumeBtn.hidden = true;
    stage.hidden = false;
    output.hidden = false;
    const piped = pane.transport === 'pipe';
    limited.hidden = !piped;
    terminal = new Terminal({
      cursorStyle: 'block', cursorBlink: false, cursorInactiveStyle: 'block',
      fontFamily: '"Cascadia Mono", Consolas, monospace', fontSize: 14,
      convertEol: piped,
      // Dragging always selects, even in an agent that uses the mouse. Alt+click reaches the agent; the wheel still scrolls it.
      mouseEventsRequireAlt: true,
      theme: buildTerminalTheme(output),
      // The default opens a blank window first, which the desktop app drops, so nothing happened.
      // The address under the pointer is kept for the right-click menu: agents wrap long ones over several rows.
      linkHandler: {
        activate: (/** @type {MouseEvent} */ _event, /** @type {string} */ uri) => {
          const url = normalizeTerminalUrl(uri);
          if (url) void safe(() => post('tool.openExternal', { url }))();
        },
        hover: (/** @type {MouseEvent} */ _event, /** @type {string} */ uri) => { hoveredLink = uri; },
        leave: () => { hoveredLink = ''; },
      },
    });
    const untrackTerminal = openTerminal(terminal, output, () => (pane.session ? terminalAgents.get(pane.session)?.agent : undefined));
    // Pictures come from whatever runs in the pane, so their size and the memory kept are capped.
    const images = new ImageAddon({ iipSupport: false, kittySupport: true, pixelLimit: 8_000_000, sixelSizeLimit: 8_000_000, kittySizeLimit: 8_000_000, storageLimit: 64 });
    terminal.loadAddon(images);
    fitSixel(images);
    keepKittyData(images);
    terminal.registerLinkProvider({ provideLinks: documentLinks });
    typed = null;
    terminal.attachCustomKeyEventHandler((/** @type {KeyboardEvent} */ event) => {
      if (event.type !== 'keydown') return true;
      const ctrl = event.ctrlKey && !event.altKey && !event.metaKey;
      const key = event.key.toLowerCase();
      if (ctrl && !event.shiftKey && key === 'a') {
        if (!selectTyped()) return true;
        event.preventDefault();
        return false;
      }
      if (ctrl && key === 'v') return false;
      // With text highlighted, Ctrl+C copies it instead of interrupting the agent.
      if (ctrl && key === 'c' && terminal.hasSelection()) {
        event.preventDefault();
        void navigator.clipboard.writeText(terminal.getSelection());
        typed = null;
        terminal.clearSelection();
        return false;
      }
      if (!typed || ['control', 'shift', 'alt', 'meta'].includes(key)) return true;
      if (key === 'backspace' || key === 'delete') {
        event.preventDefault();
        // The Delete key: nothing is left after the cursor, so it only sets off the clearing.
        terminal.input('\x1b[3~');
        return false;
      }
      if (key === 'escape') {
        event.preventDefault();
        typed = null;
        terminal.clearSelection();
        return false;
      }
      return true;
    });
    const origDispose = terminal.dispose.bind(terminal);
    terminal.dispose = () => { untrackTerminal(); origDispose(); };
    queueResize();
    terminal.onData((/** @type {string} */ data) => {
      let text = data;
      /** @type {string[]} */
      let clearing = [];
      // Typing or pasting over a selected input replaces it; any other key just drops the selection.
      if (typed) {
        const replaces = !data.startsWith('\x1b') ? data >= ' ' : data.startsWith('\x1b[200~') || data === '\x1b[3~';
        // Input over the server limit is refused, so keep what was typed.
        if (replaces && new TextEncoder().encode(data).length <= 16384) { clearing = clearInputKeys(typed.count); text = clearing.join('') + data; }
        typed = null;
        terminal.clearSelection();
      }
      const id = pane.session;
      if (!id) return;
      const submitted = /[\r\n]/.test(text);
      const state = terminalAgents.get(id);
      if (state) {
        state.lastInputAt = Date.now();
        state.lastTypingAt = submitted ? 0 : state.lastInputAt;
        const kind = promptInputKind(text);
        const answered = state.attention && kind === 'answer';
        // "1" and then Enter is one answer, so the next question still counts as new.
        if (answered || (kind === 'answer' && touching() === 'answer')) touchPrompt('answer');
        else if (kind !== 'report' && (state.attention || touching())) touchPrompt('move');
        if (submitted) {
          clearedPrompt = needsYouTail();
          answeredModelChange = extractModelChangePrompt(clearedPrompt) || answeredModelChange;
          if (state.agent) {
            taskOpen = true;
            nudgedAt = 0;
            stalledAlerted = false;
            state.stalled = false;
            delete section.dataset.stalled;
          }
        }
        if (answered) {
          state.attention = false;
          state.seen = true;
          state.acknowledgedKey = attentionPromptKey({
            hostState: state.hostStatus?.state ?? null,
            fallbackNeedsYou: true,
            tail: needsYouTail(),
          });
          onNeedsYouEvent?.('answered', state.agent, pane.terminalName || agentLabels[state.agent] || 'Terminal');
        }
      }
      trackCommand(text);
      summary.onTerminalInput();
      renderAgent(leaf);
      renderDogies();
      inputQueue = inputQueue.then(async () => {
        const pause = (/** @type {number} */ ms) => new Promise((resolve) => setTimeout(resolve, ms));
        for (const group of clearing) {
          await post('tool.terminalInput', { id, text: group });
          await pause(40);
        }
        // Text that arrives while the agent is still deleting is lost.
        if (clearing.length && data !== '\x1b[3~') await pause(250);
        await post('tool.terminalInput', { id, text: data });
        if (pane.session === id) feed.nudge();
      })
        .catch((error) => tell(error.message, true));
    });
    if (section.getClientRects().length) terminal.focus();
    syncFeed();
  }
  /** Selects what is typed in the agent's input box. A plain shell does this itself. */
  function selectTyped() {
    if (!terminal || !pane.session || !terminalAgents.get(pane.session)?.agent) return false;
    const buffer = terminal.buffer.active;
    const rows = Array.from({ length: terminal.rows }, (_, i) => {
      const line = buffer.getLine(buffer.baseY + i);
      if (!line) return '';
      let text = '';
      for (let x = 0; x < terminal.cols; x += 1) {
        const cell = line.getCell(x);
        if (!cell || cell.getWidth() === 0) continue;
        // Dim text is a hint the agent shows, not something you typed.
        // One character per screen column, so a wide character does not shift the selection.
        const width = cell.getWidth() || 1;
        text += cell.isDim() ? ' '.repeat(width) : (cell.getChars() || ' ').padEnd(width, '\u200b').slice(0, width);
      }
      return text.trimEnd();
    });
    const found = findInput(rows, buffer.cursorY);
    if (!found) return false;
    terminal.scrollToBottom();
    typed = found;
    terminal.select(found.col, buffer.baseY + found.row, (found.endRow - found.row) * terminal.cols + found.endCol - found.col);
    return true;
  }
  function visibleRows() {
    return liveRows(terminal);
  }
  function needsYouTail(rows = visibleRows()) {
    return rows.join('\n').trimEnd().split('\n').slice(-6).join('\n');
  }
  /** @param {string | undefined} agent */
  function setAgent(agent) {
    const state = terminalAgents.get(pane.session);
    if (!state || state.agent === agent) return;
    consecutiveShellPrompts = 0;
    state.agent = agent;
    state.startedAt = agent ? (state.startedAt || Date.now()) : 0;
    if (!agent) {
      state.risky = false;
      state.stalled = false;
      taskOpen = false;
      nudgedAt = 0;
      stalledAlerted = false;
      delete section.dataset.stalled;
    }
    onAgentChange(pane.session, agent ?? null);
    if (pane.session) safe(() => post('tool.terminalAgent', { id: pane.session, agent: agent ?? null }))();
    renderAgent(leaf);
    renderDogies();
    summary.sync();
  }
  /** @param {string} text */
  function trackCommand(text) {
    for (const character of text.replace(/\x1b(?:\[[0-?]*[ -/]*[@-~]|O.)/g, '')) {
      if (character === '\r' || character === '\n') {
        const state = terminalAgents.get(pane.session);
        const hint = detectCommandAgentHint(command, { currentAgent: state?.agent, startedAgent });
        if (hint) {
          // Note: permission modes toggled interactively inside the agent TUI cannot be detected here.
          const risky = hasPermissionBypassFlag(command);
          if (state) state.risky = risky;
          agentHint = hint;
          startedAgent = hint;
          pane.startedAgent = hint;
          setAgent(hint);
          renderAgent(leaf);
          renderDogies();
        }
        command = '';
      } else if (character === '\x7f' || character === '\b') {
        command = command.slice(0, -1);
      } else if (character === '\x03' || character === '\x15') {
        command = '';
      } else if (character >= ' ') {
        command = (command + character).slice(0, 4096);
      }
    }
  }
  // A quick check only updates the glow; the 2s poll alone decides that an agent has exited.
  leaf.detectAgent = (quick = false) => {
    if (!terminal || !pane.session) return;
    const rows = visibleRows();
    const state = terminalAgents.get(pane.session);
    const resolved = quick ? /** @type {any} */ ({ consecutiveShellPrompts }) : resolvePaneAgent({
      currentAgent: state?.agent,
      startedAgent,
      agentHint,
      rows,
      agentBanners,
      consecutiveShellPrompts,
    });
    consecutiveShellPrompts = resolved.consecutiveShellPrompts;
    if (resolved.clearHint) agentHint = undefined;
    if (resolved.clearStarted) {
      startedAgent = undefined;
      delete pane.startedAgent;
      delete pane.dot;
    }
    if (resolved.shellPrompt) setAgent(undefined);
    else if (resolved.agent) setAgent(resolved.agent);

    const named = terminalAgents.get(pane.session);
    if (named?.agent === 'codex') {
      const dot = dotName(rows);
      // Codex has no launch option for this, so /dot is typed once its input line is ready.
      // Codex refuses it until its thread has started, so it is typed again while it says so.
      if (dot) leaf.openDot = null;
      const early = () => rows.some((row) => row.includes('Wait for the coding thread'));
      if (leaf.openDot && dot === null && leaf.openDot.tries < 8 && Date.now() - leaf.openDot.at > 4000
        && (leaf.openDot.tries === 0 || early())) {
        leaf.openDot = { tries: leaf.openDot.tries + 1, at: Date.now() };
        const id = pane.session;
        void post('tool.terminalInput', { id, text: '/dot' })
          .then(() => new Promise((resolve) => setTimeout(resolve, 600)))
          .then(() => post('tool.terminalInput', { id, text: '\r' }))
          .catch(() => {});
      }
      if (dot !== undefined && dot !== named.dotName) {
        if (dot || named.dotName) void safe(() => post('tool.terminalAgent', { id: pane.session, agent: 'codex', dot: Boolean(dot) }))();
        if (dot) pane.dot = dot;
        else if (named.dotName) delete pane.dot;
        store();
        named.dotName = dot;
        renderAgent(leaf);
      }
    } else if (named?.agent === 'muse-cli' && !named.museName && Date.now() - (named.museAsked ?? 0) > 60_000) {
      // Asked again later when there was no answer, for example while still signing in.
      named.museAsked = Date.now();
      void post('tool.museName', {}).then((result) => { named.museName = result.name; if (result.name) { pane.muse = result.name; store(); } renderAgent(leaf); }).catch(() => {});
    }

    const needsPaneAgent = detectNeedsPaneMarker(rows);
    if (needsPaneAgent && needsPaneAgent !== lastNeedsPaneMarker) {
      lastNeedsPaneMarker = needsPaneAgent;
      onNeedsPane?.(needsPaneAgent, pane);
    } else if (!needsPaneAgent) {
      lastNeedsPaneMarker = null;
    }

    const fullScreenTail = needsYouTail(rows);
    leaf.processingIndicator = processingPattern.test(fullScreenTail);
    const agentPatterns = state?.agent ? (agentNeedsYouPatterns[state.agent] ?? []) : [];
    let fallbackNeedsYou = Boolean(state?.agent) && matchesNeedsYouPrompt(fullScreenTail, {
      agent: state?.agent,
      attentionPattern,
      agentPatterns,
    });
    const openChange = extractModelChangePrompt(fullScreenTail);
    const changeOpen = Boolean(openChange && modelChangeStillOpen(fullScreenTail, answeredModelChange));
    if (fallbackNeedsYou && openChange && !changeOpen) {
      const withoutChange = stripModelChangePrompt(fullScreenTail);
      fallbackNeedsYou = matchesNeedsYouPrompt(withoutChange, {
        agent: state?.agent,
        attentionPattern,
        agentPatterns,
      });
    }
    if (changeOpen) answeredModelChange = '';
    if (state) {
      const hostState = state.hostStatus?.state ?? null;
      const promptKey = attentionPromptKey({
        hostState,
        fallbackNeedsYou,
        modelChangeOpen: changeOpen,
        tail: fullScreenTail,
      });
      const next = nextAttentionState({
        hostState,
        fallbackNeedsYou: fallbackNeedsYou && fullScreenTail !== clearedPrompt,
        modelChangeOpen: changeOpen && fullScreenTail !== clearedPrompt,
        processing: Boolean(state.agent) && isAgentProcessing({
          now: Date.now(),
          streak: outputStreak,
          indicator: leaf.processingIndicator,
        }),
        promptKey,
        touched: touching(fallbackNeedsYou || changeOpen),
        previous: { attention: state.attention, seen: state.seen, acknowledgedKey: state.acknowledgedKey },
      });
      const wasAttention = state.attention;
      const wasSeen = state.seen;
      state.attention = next.attention;
      state.seen = next.seen;
      state.acknowledgedKey = next.acknowledgedKey;
      // The agent went back to work, so its next question is a new one and lights up at once.
      if (hostState === 'working') touch.kind = null;
      if (wasAttention !== next.attention || wasSeen !== next.seen) renderAgent(leaf);
      if (next.attention && fullScreenTail !== clearedPrompt) {
        if (!wasAttention && shouldAlertNeedsYou({ now: Date.now(), alertedAt: state.alertedAt ?? 0, lastInputAt: state.lastInputAt ?? 0 })) {
          state.alertedAt = Date.now();
          const titleLabel = (state.agent ? agentLabels[state.agent] ?? state.agent : '') || pane.terminalName || pane.label || 'Terminal';
          notifyDesktop(`${titleLabel} needs input`, 'An agent terminal is waiting for your response.', 'warning');
          onTerminalAlert?.('attention', pane.session, pane.id);
          onNeedsYouEvent?.('shown', state.agent, pane.terminalName || agentLabels[state.agent] || 'Terminal');
        }
      }
      if (!next.attention) clearedPrompt = '';
    }
  };
  leaf.find = {
    /** @param {string} query */
    search(query) {
      if (!terminal) return [];
      const needle = query.toLowerCase();
      const buf = terminal.buffer.active;
      const hits = [];
      for (let row = 0; row < buf.length; row++) {
        const line = buf.getLine(row)?.translateToString(true) ?? '';
        const lower = line.toLowerCase();
        let pos = 0;
        while (pos < lower.length) {
          const col = lower.indexOf(needle, pos);
          if (col === -1) break;
          hits.push({ row, col, len: needle.length });
          pos = col + needle.length;
        }
      }
      return hits;
    },
    /** @param {{ row: number, col: number, len: number } | undefined} match */
    go(match) {
      if (!terminal || !match) return;
      terminal.scrollToLine(Math.max(0, match.row - 2));
      terminal.select(match.col, match.row, match.len);
    },
    clear() { terminal?.clearSelection(); },
  };
  /** One screen row as text, and the screen column of each character. Some characters fill two columns. */
  function rowCells(/** @type {number} */ y) {
    const line = terminal?.buffer.active.getLine(y);
    let text = '';
    /** @type {number[]} */
    const columns = [];
    for (let x = 0; line && x < line.length; x += 1) {
      const cell = line.getCell(x);
      if (!cell || cell.getWidth() === 0) continue;
      const chars = cell.getChars() || ' ';
      for (let i = 0; i < chars.length; i += 1) columns.push(x);
      text += chars;
    }
    return { text, columns };
  }
  /** @param {number} y Row in the buffer. @returns {string | null} */
  function sentFileAt(y) {
    const from = Math.max(0, y - 4);
    return sentFileAtRow(Array.from({ length: y - from + 5 }, (_, i) => rowCells(from + i).text), y - from);
  }
  const paneAgent = () => terminalAgents.get(pane.session ?? '')?.agent ?? '';
  let lastOpened = { value: '', at: 0 };
  /** Underlines file names and web addresses under the pointer; a click opens them. */
  function documentLinks(/** @type {number} */ bufferRow, /** @type {(links: any[] | undefined) => void} */ done) {
    const buffer = terminal?.buffer.active;
    if (!buffer) { done(undefined); return; }
    /** @param {string} value @param {() => Promise<any>} open */
    const activate = (value, open) => () => {
      // Dragging over a name selects it, and a double-click must not open it twice.
      if (terminal?.hasSelection() || (lastOpened.value === value && Date.now() - lastOpened.at < 1500)) return;
      lastOpened = { value, at: Date.now() };
      void safe(open)();
    };
    const y = bufferRow - 1;
    const sent = sentFileAt(y);
    if (sent) {
      const { text, columns } = rowCells(y);
      const first = text.search(/[^\s\u2500-\u259f]/);
      done([{ text: sent, range: { start: { x: columns[first] + 1, y: bufferRow }, end: { x: columns[text.trimEnd().length - 1] + 1, y: bufferRow } },
        activate: activate(sent, () => openDocument(post, tell, { path: sent, sent: true, agent: paneAgent(), rangeId })) }]);
      return;
    }
    let from = y;
    while (from > 0 && buffer.getLine(from)?.isWrapped) from -= 1;
    let text = '';
    /** @type {Array<{ x: number, y: number }>} */
    const places = [];
    for (let r = from; r === from || buffer.getLine(r)?.isWrapped; r += 1) {
      const row = rowCells(r);
      text += row.text;
      for (const x of row.columns) places.push({ x: x + 1, y: r + 1 });
    }
    done(findDocumentLinks(text).map((link) => ({
      text: link.value,
      range: { start: places[link.start], end: places[link.end - 1] },
      activate: activate(link.value, () => {
        if (link.kind === 'file') return openDocument(post, tell, { path: link.value, rangeId });
        // An agent can break a long address over several rows; open all of it.
        const at = places[link.start];
        const first = Math.max(0, at.y - 17);
        const rows = Array.from({ length: Math.min(buffer.length, at.y + 16) - first }, (_, i) => ({ text: buffer.getLine(first + i)?.translateToString(!buffer.getLine(first + i + 1)?.isWrapped) ?? '', isWrapped: Boolean(buffer.getLine(first + i)?.isWrapped) }));
        const whole = joinWrappedTerminalRows(rows, at.y - 1 - first, at.x - 1, terminal.cols);
        return post('tool.openExternal', { url: (whole && extractTerminalUrlCandidate(whole.line, whole.col)) ?? link.value });
      }),
    })));
  }
  /** @param {MouseEvent} event */
  function terminalLineAtEvent(event) {
    if (!terminal) return null;
    const screen = output.querySelector('.xterm-screen') ?? output;
    if (!(event.target instanceof Node) || !output.contains(event.target)) return null;
    const cell = terminal._core?._renderService?.dimensions?.css?.cell;
    if (!cell?.width || !cell?.height) return null;
    const rect = screen.getBoundingClientRect();
    const col = Math.floor((event.clientX - rect.left) / cell.width);
    const row = Math.floor((event.clientY - rect.top) / cell.height);
    if (col < 0 || row < 0 || col >= terminal.cols || row >= terminal.rows) return null;
    const buf = terminal.buffer.active;
    const targetRow = buf.viewportY + row;
    if (!buf.getLine(targetRow)) return null;
    let windowStart = Math.max(0, targetRow - 16);
    while (windowStart > 0 && buf.getLine(windowStart)?.isWrapped) windowStart -= 1;
    let windowEnd = Math.min(buf.length - 1, targetRow + 16);
    while (windowEnd + 1 < buf.length && buf.getLine(windowEnd + 1)?.isWrapped) windowEnd += 1;
    /** @type {Array<{ text: string, isWrapped: boolean }>} */
    const rows = [];
    for (let r = windowStart; r <= windowEnd; r += 1) {
      const nextWrapped = r + 1 <= windowEnd && Boolean(buf.getLine(r + 1)?.isWrapped);
      rows.push({
        text: buf.getLine(r)?.translateToString(!nextWrapped) ?? '',
        isWrapped: r > windowStart && Boolean(buf.getLine(r)?.isWrapped),
      });
    }
    const joined = joinWrappedTerminalRows(rows, targetRow - windowStart, col, terminal.cols);
    return joined && { ...joined, row: targetRow };
  }
  /** @param {MouseEvent} event */
  function urlCandidateAtEvent(event) {
    if (!terminal) return null;
    if (terminal.hasSelection?.()) {
      const joined = terminal.getSelection().replace(/\r?\n\s*/g, '');
      const selected = normalizeTerminalUrl(joined);
      if (selected) return selected;
    }
    const linked = output.contains(/** @type {Node} */ (event.target)) ? normalizeTerminalUrl(hoveredLink) : null;
    if (linked) return linked;
    const loc = terminalLineAtEvent(event);
    return loc ? extractTerminalUrlCandidate(loc.line, loc.col) : null;
  }
  /** @param {MouseEvent} event */
  function fileCandidateAtEvent(event) {
    if (!terminal) return null;
    if (terminal.hasSelection?.()) {
      const joined = terminal.getSelection().replace(/\r?\n\s*/g, '');
      const selected = normalizeTerminalCandidate(joined);
      if (selected) return selected;
    }
    const loc = terminalLineAtEvent(event);
    if (!loc) return null;
    return findDocumentLinks(loc.line).find((link) => link.kind === 'file' && loc.col >= link.start && loc.col < link.end)?.value
      ?? extractTerminalFileCandidate(loc.line, loc.col);
  }
  leaf.contextActions = (/** @type {MouseEvent} */ event) => {
    const summaryActions = summary.contextActions(event);
    if (summaryActions.length) return summaryActions;
    const sentRow = terminalLineAtEvent(event)?.row;
    const sent = sentRow === undefined ? null : sentFileAt(sentRow);
    if (sent) {
      const file = { path: sent, sent: true, agent: paneAgent(), rangeId };
      return [
        ['Open file', () => openDocument(post, tell, file)],
        ['Show file in Explorer', () => openDocument(post, tell, { ...file, folder: true })],
        ['Copy file name', async () => { await navigator.clipboard.writeText(sent); tell('File name copied.'); }],
      ];
    }
    const url = urlCandidateAtEvent(event);
    if (url) {
      let host = url;
      try { host = new URL(url).host; } catch {}
      return [
        [`Open ${host} in browser`, () => post('tool.openExternal', { url })],
        ['Copy link', async () => { await navigator.clipboard.writeText(url); tell('Link copied.'); }],
      ];
    }
    const candidate = fileCandidateAtEvent(event);
    if (!candidate) return [];
    const shortName = candidate.split(/[\\/]/).filter(Boolean).pop() ?? candidate;
    const label = shortName.length > 36 ? shortName.slice(0, 33) + '...' : shortName;
    /** @type {Array<[string, () => any]>} */
    const actions = [
      ['Open file', () => openDocument(post, tell, { path: candidate, rangeId })],
      [`Open "${label}" in Explorer`, () => openInExplorer(post, { path: candidate, rangeId, select: true, fromTerminal: true })],
      ['Copy path', async () => {
        const res = await post('tool.resolveTerminalFile', { path: candidate, rangeId });
        await navigator.clipboard.writeText(res.display);
        tell(`Copied ${res.display}`);
      }],
      ['Copy full path', async () => {
        const res = await post('tool.resolveTerminalFile', { path: candidate, rangeId });
        await navigator.clipboard.writeText(res.fullPath);
        tell('Copied full path.');
      }],
    ];
    const targets = (availableTargets?.({ exclude: pane.session ? [pane.session] : [], rangeId }) ?? [])
      .filter((t) => t.kind === 'terminal')
      .slice(0, 6);
    for (const t of targets) {
      actions.push([`Send path to ${t.label}`, async () => {
        const res = await post('tool.resolveTerminalFile', { path: candidate, rangeId });
        const text = /\s/.test(res.display) ? `"${res.display}"` : res.display;
        await post('tool.terminalInput', { id: t.id, text, submit: false });
        tell(`Sent path to ${t.label}.`);
      }]);
    }
    return actions;
  };
  leaf.actions = [['Attach files…', () => {
    if (!pane.session) { tell('Start a terminal session first.', true); return; }
    const pick = document.createElement('input');
    pick.type = 'file';
    pick.multiple = true;
    // Handed to the same path as a drop, so both put the saved file's name in the input box.
    pick.addEventListener('change', () => {
      if (!pick.files?.length) return;
      const transfer = new DataTransfer();
      for (const file of pick.files) transfer.items.add(file);
      section.dispatchEvent(new DragEvent('drop', { dataTransfer: transfer, bubbles: true, cancelable: true }));
    });
    pick.click();
  }], ['Save scrollback…', async () => {
    if (!pane.session) { tell('Start a terminal session first.', true); return; }
    const res = await post('tool.terminalExport', { id: pane.session, rangeId });
    const agent = terminalAgents.get(pane.session)?.agent || 'shell';
    const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
    const blob = new Blob([res.text ?? ''], { type: 'text/plain;charset=utf-8' });
    const href = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = href;
    link.download = `terminal-${agent}-${stamp}.txt`;
    document.body.append(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(href), 1000);
    tell(`Saved. ${res.redactions ?? 0} secrets redacted (best-effort — review before sharing)`);
  }]];
  leaf.focus = () => terminal ? terminal.focus() : section.focus();
  leaf.cellSize = () => terminal?._core?._renderService?.dimensions?.css?.cell;
  leaf.resize = queueResize;
  document.fonts.ready.then(() => { if (!disposed) queueResize(); });
  return () => { disposed = true; summary.dispose(); feed.unregister(feedToken); observer.disconnect(); clearTimeout(resizeTimer); clearTimeout(fitTimer); clearTimeout(settleTimer); clearTimeout(glowTimer); if (fitFrame !== undefined) cancelAnimationFrame(fitFrame); terminal?.dispose(); };
}
