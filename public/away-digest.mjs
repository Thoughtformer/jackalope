// @ts-check

export const DEFAULT_AWAY_THRESHOLD_MS = 30_000;
export const AWAY_BANNER_AUTO_DISMISS_MS = 15_000;

/** @param {number} ms */
export function formatAwayDuration(ms) {
  const secs = Math.max(1, Math.floor(ms / 1000));
  if (secs < 60) return `${secs}s`;
  const mins = Math.floor(secs / 60);
  if (mins < 60) return `${mins}m`;
  const hrs = Math.floor(mins / 60);
  const rem = mins % 60;
  return rem ? `${hrs}h ${rem}m` : `${hrs}h`;
}

/**
 * @param {number} awayMs
 * @param {{ finished: number, attention: number }} counts
 */
export function formatAwaySummary(awayMs, { finished, attention }) {
  const parts = [];
  if (finished > 0) parts.push(`${finished} finished`);
  if (attention > 0) parts.push(`${attention} needs attention`);
  if (!parts.length) return '';
  return `While away ${formatAwayDuration(awayMs)}: ${parts.join(', ')}`;
}

/**
 * Pure away-digest state machine (unit-testable without DOM).
 * @param {{ thresholdMs?: number }} [opts]
 */
export function createAwayDigestState({ thresholdMs = DEFAULT_AWAY_THRESHOLD_MS } = {}) {
  /** @type {number | null} */
  let awaySince = null;
  const finished = new Set();
  const attention = new Set();
  /** @type {string | null} */
  let firstAttentionPaneId = null;
  /** @type {string | null} */
  let firstFinishedPaneId = null;

  function resetEvents() {
    finished.clear();
    attention.clear();
    firstAttentionPaneId = null;
    firstFinishedPaneId = null;
  }

  return {
    /** @param {number} [now] */
    markAway(now = Date.now()) {
      if (awaySince === null) awaySince = now;
    },
    /** @param {'finished' | 'attention'} kind @param {string} sessionId @param {string | null} [paneId] */
    record(kind, sessionId, paneId = null) {
      if (awaySince === null || !sessionId) return;
      if (kind === 'attention') {
        attention.add(sessionId);
        if (!firstAttentionPaneId && paneId) firstAttentionPaneId = paneId;
      } else if (kind === 'finished') {
        finished.add(sessionId);
        if (!firstFinishedPaneId && paneId) firstFinishedPaneId = paneId;
      }
    },
    /** @param {number} [now] */
    markReturn(now = Date.now()) {
      if (awaySince === null) return null;
      const awayMs = Math.max(0, now - awaySince);
      const result = awayMs >= thresholdMs && (finished.size > 0 || attention.size > 0)
        ? {
            awayMs,
            finished: finished.size,
            attention: attention.size,
            focusPaneId: firstAttentionPaneId ?? firstFinishedPaneId,
            summary: formatAwaySummary(awayMs, { finished: finished.size, attention: attention.size }),
          }
        : null;
      awaySince = null;
      resetEvents();
      return result;
    },
    isAway() { return awaySince !== null; },
  };
}

/** @returns {boolean} */
export function awayDigestEnabled() {
  return localStorage.getItem('jackalope-away-digest') !== 'false';
}

/**
 * Mount browser listeners and masthead banner for "while you were away" summaries.
 * @param {{ onFocusPane: (paneId: string) => void }} opts
 */
export function createAwayDigestController({ onFocusPane }) {
  const tracker = createAwayDigestState();
  /** @type {ReturnType<typeof setTimeout> | undefined} */
  let dismissTimer;
  /** @type {HTMLDivElement | null} */
  let banner = null;

  function hideBanner() {
    clearTimeout(dismissTimer);
    dismissTimer = undefined;
    if (banner) banner.hidden = true;
  }

  /** @param {{ summary: string, focusPaneId: string | null }} digest */
  function showBanner(digest) {
    if (!awayDigestEnabled() || !digest.summary) return;
    if (!banner) {
      banner = document.createElement('div');
      banner.id = 'away-digest-banner';
      banner.className = 'away-digest-banner';
      banner.setAttribute('role', 'status');
      const masthead = document.querySelector('.masthead');
      if (masthead) masthead.after(banner);
      else document.body.prepend(banner);
    }
    banner.replaceChildren();
    const textBtn = document.createElement('button');
    textBtn.type = 'button';
    textBtn.className = 'away-digest-text';
    textBtn.textContent = digest.summary;
    textBtn.addEventListener('click', () => {
      hideBanner();
      if (digest.focusPaneId) onFocusPane(digest.focusPaneId);
    });
    const closeBtn = document.createElement('button');
    closeBtn.type = 'button';
    closeBtn.className = 'icon-button away-digest-close';
    closeBtn.textContent = '×';
    closeBtn.setAttribute('aria-label', 'Dismiss summary');
    closeBtn.addEventListener('click', hideBanner);
    banner.append(textBtn, closeBtn);
    banner.hidden = false;
    clearTimeout(dismissTimer);
    dismissTimer = setTimeout(hideBanner, AWAY_BANNER_AUTO_DISMISS_MS);
  }

  function handleAway() {
    if (awayDigestEnabled()) tracker.markAway();
  }
  function handleReturn() {
    const digest = tracker.markReturn();
    if (digest) showBanner(digest);
  }

  document.addEventListener('visibilitychange', () => {
    if (document.hidden) handleAway();
    else handleReturn();
  });
  window.addEventListener('blur', handleAway);
  window.addEventListener('focus', () => { if (!document.hidden) handleReturn(); });

  return {
    /** @param {'finished' | 'attention'} kind @param {string} sessionId @param {string | null} [paneId] */
    record(kind, sessionId, paneId = null) {
      if (!awayDigestEnabled()) return;
      if (document.hidden || !document.hasFocus()) tracker.markAway();
      tracker.record(kind, sessionId, paneId);
    },
  };
}
