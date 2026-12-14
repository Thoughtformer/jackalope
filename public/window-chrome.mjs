export const HTCLIENT = 1;
export const HTCAPTION = 2;
export const HTMAXBUTTON = 9;
export const HTLEFT = 10;
export const HTRIGHT = 11;
export const HTTOP = 12;
export const HTTOPLEFT = 13;
export const HTTOPRIGHT = 14;
export const HTBOTTOM = 15;
export const HTBOTTOMLEFT = 16;
export const HTBOTTOMRIGHT = 17;

const DEFAULT_INTERACTIVE = 'button, a, input, select, textarea, [role="button"]';

/**
 * Scale a DOMRect-like object into integer physical pixels.
 * Returns null if the rect has zero or negative area.
 */
export function scaleRect(rect, dpr = 1) {
  if (!rect) return null;
  const scale = Number.isFinite(dpr) && dpr > 0 ? dpr : 1;
  const left = Math.round(rect.left * scale);
  const top = Math.round(rect.top * scale);
  const right = Math.round(rect.right * scale);
  const bottom = Math.round(rect.bottom * scale);
  if (right <= left || bottom <= top) return null;
  return { left, top, right, bottom };
}

/**
 * Measure custom title bar, maximize button, and interactive no-drag controls
 * in physical client pixels for the desktop host's WM_NCHITTEST handler.
 */
export function measureChromeRects({ masthead, maxButton = null, dpr = 1, interactiveSelector = DEFAULT_INTERACTIVE } = {}) {
  const titleBar = masthead ? scaleRect(masthead.getBoundingClientRect(), dpr) : null;
  const maxRect = maxButton && !maxButton.hidden ? scaleRect(maxButton.getBoundingClientRect(), dpr) : null;
  const noDrag = [];
  if (masthead && typeof masthead.querySelectorAll === 'function') {
    for (const el of masthead.querySelectorAll(interactiveSelector)) {
      if (el === maxButton) continue;
      if (el.hidden) continue;
      const rect = scaleRect(el.getBoundingClientRect(), dpr);
      if (rect) noDrag.push(rect);
    }
  }
  return { titleBar, maxButton: maxRect, noDrag };
}

function containsPoint(rect, point) {
  return Boolean(rect)
    && point.x >= rect.left
    && point.x < rect.right
    && point.y >= rect.top
    && point.y < rect.bottom;
}

/**
 * Pure hit-test helper matching desktop/WindowChromeHitTest.cs.
 */
export function hitTestChrome(point, clientSize, { maximized = false, grip = 6, chrome = null } = {}) {
  if (!point || !clientSize) return HTCLIENT;
  if (point.x < 0 || point.y < 0 || point.x >= clientSize.width || point.y >= clientSize.height) {
    return HTCLIENT;
  }
  if (!maximized && grip > 0) {
    const left = point.x < grip;
    const right = point.x >= clientSize.width - grip;
    const top = point.y < grip;
    const bottom = point.y >= clientSize.height - grip;
    if (top && left) return HTTOPLEFT;
    if (top && right) return HTTOPRIGHT;
    if (bottom && left) return HTBOTTOMLEFT;
    if (bottom && right) return HTBOTTOMRIGHT;
    if (top) return HTTOP;
    if (left) return HTLEFT;
    if (right) return HTRIGHT;
    if (bottom) return HTBOTTOM;
  }
  if (chrome) {
    if (containsPoint(chrome.maxButton, point)) return HTMAXBUTTON;
    if (containsPoint(chrome.titleBar, point)) {
      const noDrag = Array.isArray(chrome.noDrag) ? chrome.noDrag : [];
      for (const rect of noDrag) {
        if (containsPoint(rect, point)) return HTCLIENT;
      }
      return HTCAPTION;
    }
  }
  return HTCLIENT;
}
