// @ts-check

/**
 * @param {string} name
 * @param {boolean} isDirectory
 */
export function fileCategory(name, isDirectory) {
  if (isDirectory) return 'dir';
  const lower = String(name).toLowerCase();
  const base = lower.split(/[\\/]/).pop() ?? lower;
  const ext = base.includes('.') ? base.slice(base.lastIndexOf('.')) : '';
  if (['.js','.mjs','.cjs','.ts','.tsx','.jsx','.py','.ps1','.sh','.bash','.bat','.cmd','.cs','.go','.rs','.java','.c','.h','.cpp','.hpp','.rb','.php','.html','.htm','.css','.scss','.sql'].includes(ext)) return 'code';
  if (['.json','.jsonc','.yaml','.yml','.toml','.ini','.env','.xml','.lock','.npmrc','.editorconfig'].includes(ext) || base.startsWith('.env') || base === '.gitignore') return 'config';
  if (['.md','.txt','.rst','.log','.csv','.pdf','.doc','.docx','.xls','.xlsx','.ppt','.pptx','.rtf','.odt','.ods','.odp'].includes(ext)) return 'doc';
  if (['.png','.jpg','.jpeg','.gif','.webp','.svg','.ico','.bmp','.mp4','.webm','.mp3','.wav','.woff','.woff2','.ttf'].includes(ext)) return 'media';
  return 'other';
}

/** @param {string | null | undefined} status */
export function changeStatusKind(status) {
  const text = String(status ?? '').trim();
  if (text.includes('D')) return 'deleted';
  if (text.includes('A') || text.includes('?')) return 'added';
  if (text.includes('R') || text.includes('C')) return 'renamed';
  return 'modified';
}

/**
 * @param {HTMLElement} container
 * @param {string} text
 * @param {string} [query]
 * @returns {HTMLElement[]}
 */
export function renderDiffLines(container, text, query = '') {
  container.replaceChildren();
  const marks = [];
  const needle = query ? query.toLowerCase() : '';
  const lines = text.split('\n');
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const span = document.createElement('span');
    if (line.startsWith('+++') || line.startsWith('---') || line.startsWith('diff ') || line.startsWith('index ')) span.className = 'diff-meta';
    else if (line.startsWith('@@')) span.className = 'diff-hunk';
    else if (line.startsWith('+')) span.className = 'diff-add';
    else if (line.startsWith('-')) span.className = 'diff-del';
    const full = i < lines.length - 1 ? line + '\n' : line;
    if (!needle) {
      span.textContent = full;
    } else {
      const lower = full.toLowerCase();
      let pos = 0;
      while (pos < full.length) {
        const hit = lower.indexOf(needle, pos);
        if (hit === -1) { span.append(full.slice(pos)); break; }
        if (hit > pos) span.append(full.slice(pos, hit));
        const mark = document.createElement('mark');
        mark.className = 'find-mark';
        mark.textContent = full.slice(hit, hit + needle.length);
        marks.push(mark);
        span.append(mark);
        pos = hit + needle.length;
      }
    }
    container.append(span);
  }
  return marks;
}

/**
 * @param {string} text
 * @param {string} query
 * @returns {Array<{ start: number, end: number }>}
 */
export function findTextOffsets(text, query) {
  const needle = query.toLowerCase();
  const lower = text.toLowerCase();
  /** @type {Array<{ start: number, end: number }>} */
  const hits = [];
  if (!needle) return hits;
  let pos = 0;
  while (pos < lower.length) {
    const idx = lower.indexOf(needle, pos);
    if (idx === -1) break;
    hits.push({ start: idx, end: idx + needle.length });
    pos = idx + needle.length;
  }
  return hits;
}

/**
 * @param {HTMLTextAreaElement} textarea
 * @param {number} start
 * @param {number} end
 */
export function selectTextareaMatch(textarea, start, end) {
  const before = textarea.value.slice(0, start);
  const line = before.split('\n').length - 1;
  const lineHeight = parseFloat(getComputedStyle(textarea).lineHeight) || 20;
  textarea.scrollTop = Math.max(0, line * lineHeight - textarea.clientHeight / 3);
  textarea.setSelectionRange(start, end);
}

/**
 * @param {string} text
 * @returns {string[]}
 */
export function extractImagePaths(text) {
  const clean = text
    .replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g, '')
    .replace(/\x1b\[[0-9;?]*[ -/]*[@-~]/g, '');
  const found = [];
  const patterns = [
    /file:\/\/\/[^\s"'<>|)\]]+\.(?:png|jpe?g|gif|webp|svg|bmp|ico)\b/gi,
    /[A-Za-z]:[\\/][^\r\n"'<>|*?\t()[\]]+?\.(?:png|jpe?g|gif|webp|svg|bmp|ico)\b/gi,
    /(?:^|[\s"'([])((?:[\w.-]+[\\/])+[\w .()-]+\.(?:png|jpe?g|gif|webp|svg|bmp|ico))\b/gi,
  ];
  for (const pattern of patterns) {
    for (const match of clean.matchAll(pattern)) {
      const candidate = (match[1] ?? match[0]).trim();
      if (candidate && !/\p{Surrogate}/u.test(candidate)) found.push(candidate);
    }
  }
  return found;
}

const KNOWN_EXTENSIONLESS_FILES = new Set([
  'makefile', 'dockerfile', 'license', 'licence', 'readme', 'changelog',
  'contributing', 'authors', 'notice', 'gemfile', 'rakefile', 'procfile',
  'brewfile', 'justfile', 'vagrantfile', 'cmakelists',
]);

/**
 * Strip quotes, markdown wrappers, file:/// scheme, and :line(:col) / #L... suffixes.
 * @param {string} raw
 * @returns {string | null}
 */
export function normalizeTerminalCandidate(raw) {
  if (typeof raw !== 'string') return null;
  let token = raw.trim();
  if (!token || token.length > 1024 || /[\r\n\0]/.test(token)) return null;
  token = token.replace(/^["'`(<[{]+/, '').replace(/["'`)>\]}.,;!?]+$/, '');
  if (/^https?:\/\//i.test(token)) return null;
  if (/^file:\/\/\//i.test(token)) {
    try { token = decodeURIComponent(token.replace(/^file:\/\/\//i, '')); } catch { return null; }
  }
  token = token.replace(/#L\d+(?:-L?\d+)?$/i, '');
  token = token.replace(/:\d+(?::\d+)?(?:-\d+(?::\d+)?)?$/, '');
  token = token.replace(/[:.,;!?]+$/, '');
  if (!token || token === '.' || token === '..') return null;
  const base = token.split(/[\\/]/).filter(Boolean).pop() ?? '';
  if (!base) return null;
  const hasSlash = /[\\/]/.test(token);
  const hasExt = /^.+\.[a-z0-9]{1,12}$/i.test(base) && !/^\d+\.\d+(?:\.\d+)*$/.test(base);
  const isKnown = KNOWN_EXTENSIONLESS_FILES.has(base.toLowerCase());
  if (!hasSlash && !hasExt && !isKnown) return null;
  return token;
}

/**
 * Extract a file path or filename at the given 0-based column in a terminal line.
 * @param {string} line
 * @param {number} col
 * @returns {string | null}
 */
export function extractTerminalFileCandidate(line, col) {
  if (typeof line !== 'string' || !line.length || !Number.isInteger(col) || col < 0 || col >= line.length) return null;
  // 1. Check if cursor is inside a properly paired quoted span (by parity, left-to-right).
  for (const quote of ['"', "'", '`']) {
    let open = -1;
    for (let i = 0; i < line.length; i += 1) {
      if (line[i] !== quote) continue;
      if (open === -1) {
        open = i;
      } else {
        if (col > open && col < i) {
          const normalized = normalizeTerminalCandidate(line.slice(open + 1, i));
          if (normalized) return normalized;
        }
        open = -1;
      }
    }
  }
  // 2. Expand around cursor over path-compatible token characters.
  /** @param {string} ch */
  const isTokenChar = (ch) => !/[\s"'`<>|*?()[\]{}]/.test(ch);
  let anchor = col;
  if (!isTokenChar(line[anchor])) {
    if (anchor > 0 && isTokenChar(line[anchor - 1])) anchor -= 1;
    else return null;
  }
  let left = anchor;
  while (left > 0 && isTokenChar(line[left - 1])) left -= 1;
  let right = anchor + 1;
  while (right < line.length && isTokenChar(line[right])) right += 1;
  return normalizeTerminalCandidate(line.slice(left, right));
}

/**
 * Validate and normalize an HTTP/HTTPS URL candidate from terminal text.
 * Rejects non-http(s) schemes, embedded credentials, whitespace, and control chars.
 * @param {string} raw
 * @returns {string | null}
 */
export function normalizeTerminalUrl(raw) {
  if (typeof raw !== 'string') return null;
  let token = raw.trim();
  if (!token || token.length > 2048 || /[\s\x00-\x1f\x7f]/.test(token)) return null;
  token = token.replace(/^["'`(<[{]+/, '').replace(/["'`>\]}.,;:!?]+$/, '');
  while (token.endsWith(')')) {
    const opens = (token.match(/\(/g) ?? []).length;
    const closes = (token.match(/\)/g) ?? []).length;
    if (closes > opens) token = token.slice(0, -1);
    else break;
  }
  token = token.replace(/[.,;:!?'"}\]]+$/, '');
  if (!/^https?:\/\//i.test(token)) return null;
  try {
    const parsed = new URL(token);
    if ((parsed.protocol !== 'http:' && parsed.protocol !== 'https:') || !parsed.hostname || parsed.username || parsed.password) return null;
    return parsed.href;
  } catch {
    return null;
  }
}

/** @param {string} ch */
function isTerminalUrlChar(ch) {
  return !/[\s"'`<>]/.test(ch);
}

/**
 * Extract an HTTP/HTTPS URL at the given 0-based column in a terminal line.
 * @param {string} line
 * @param {number} col
 * @returns {string | null}
 */
export function extractTerminalUrlCandidate(line, col) {
  if (typeof line !== 'string' || !line.length || !Number.isInteger(col) || col < 0 || col >= line.length) return null;
  let anchor = col;
  if (!isTerminalUrlChar(line[anchor])) {
    if (anchor > 0 && isTerminalUrlChar(line[anchor - 1])) anchor -= 1;
    else return null;
  }
  let left = anchor;
  while (left > 0 && isTerminalUrlChar(line[left - 1])) left -= 1;
  let right = anchor + 1;
  while (right < line.length && isTerminalUrlChar(line[right])) right += 1;
  return normalizeTerminalUrl(line.slice(left, right));
}

// The chat's own frame, which is not part of a file's name.
const withoutFrame = (/** @type {string | undefined} */ text) => String(text ?? '').replace(/^[\s\u2500-\u259f]+|[\s\u2500-\u259f]+$/g, '');

/**
 * The file an agent sent from its own computer, when `row` is part of how its chat shows one.
 * Dot: a paperclip and the name. Muse: a badge and the title, with "Download" under it.
 * @param {ReadonlyArray<string>} rows
 * @param {number} row
 * @returns {string | null}
 */
export function sentFileAtRow(rows, row) {
  const here = withoutFrame(rows[row]);
  // The paperclip is drawn two cells wide, and an old character can show in the second one.
  const clip = /^\u{1F4CE}\ufe0f?\S?\s+(\S.*)$/u.exec(here);
  if (clip) {
    let name = clip[1];
    for (let next = row + 1; next <= row + 2 && !/\.[a-z0-9]{1,8}$/i.test(name); next += 1) {
      const more = withoutFrame(rows[next]);
      if (!more || /^\u{1F4CE}/u.test(more)) break;
      name += ` ${more}`;
    }
    return /\.[a-z0-9]{1,8}$/i.test(name) ? name : null;
  }
  let end = -1;
  for (let next = row; next <= row + 4 && next < rows.length; next += 1) {
    const text = withoutFrame(rows[next]);
    if (!text) break;
    if (/\u2193 Download$/.test(text)) { end = next; break; }
  }
  for (let start = Math.min(row, end - 1); start >= 0 && start >= end - 4 && end > 0; start -= 1) {
    const title = /^(?:IMG|VID|AUD|DOC|FILE)\s+(\S.*)$/.exec(withoutFrame(rows[start]));
    if (title) return [title[1], ...rows.slice(start + 1, end).map(withoutFrame)].join(' ');
    if (!withoutFrame(rows[start])) break;
  }
  return null;
}

/**
 * Web addresses and files named in a line, for links that can be clicked.
 * @param {string} line
 * @returns {Array<{ start: number, end: number, kind: 'url' | 'file', value: string }>}
 */
export function findDocumentLinks(line) {
  /** @type {Array<{ start: number, end: number, kind: 'url' | 'file', value: string }>} */
  const links = [];
  /** @param {number} start @param {number} end @param {'url' | 'file'} kind @param {string | null} value */
  const add = (start, end, kind, value) => {
    if (value && !links.some((link) => start < link.end && end > link.start)) links.push({ start, end, kind, value });
  };
  for (const match of line.matchAll(/https?:\/\/[^\s"'`<>]+/gi)) add(match.index, match.index + match[0].length, 'url', normalizeTerminalUrl(match[0]));
  for (const match of line.matchAll(/file:\/\/\/[^\s"'`<>]+/gi)) add(match.index, match.index + match[0].length, 'file', normalizeTerminalCandidate(match[0]));
  // A full Windows path may hold spaces, so it runs up to its extension.
  for (const match of line.matchAll(/(?<![A-Za-z])[A-Za-z]:[\\/][^"'`<>|*?\t]+?\.[A-Za-z0-9]{1,8}(?![A-Za-z0-9.\\/])/g)) {
    if (fileCategory(match[0], false) !== 'other') add(match.index, match.index + match[0].length, 'file', match[0]);
  }
  for (const match of line.matchAll(/[^\s"'`<>|*?()[\]{}]+/g)) {
    const value = normalizeTerminalCandidate(match[0]);
    if (value && fileCategory(value, false) !== 'other') add(match.index, match.index + match[0].length, 'file', value);
  }
  return links;
}

const MAX_HARD_WRAP_LINES = 8;

/**
 * @param {number} endRowLength
 * @param {number} cols
 */
function reachesHardWrapMargin(endRowLength, cols) {
  const width = Number.isInteger(cols) && cols > 0 ? cols : 80;
  const margin = Math.min(12, Math.max(4, Math.floor(width * 0.15)));
  return width >= 24 && endRowLength >= width - margin;
}

/**
 * @param {{ text: string, endRowLength: number }} logicalLine
 * @param {number} cols
 */
function extractHardWrapUrlStart(logicalLine, cols) {
  const { text, endRowLength } = logicalLine;
  if (!text.length || !isTerminalUrlChar(text[text.length - 1])) return null;
  let left = text.length;
  while (left > 0 && isTerminalUrlChar(text[left - 1])) left -= 1;
  const raw = text.slice(left);
  if (raw.startsWith('(') && raw.endsWith(')')) {
    const opens = (raw.match(/\(/g) ?? []).length;
    const closes = (raw.match(/\)/g) ?? []).length;
    if (opens <= closes) return null;
  }
  if ((raw.startsWith('[') && raw.endsWith(']')) || (raw.startsWith('{') && raw.endsWith('}'))) return null;
  const stripped = raw.replace(/^[(<[{]+/, '');
  if (!/^https?:\/\//i.test(stripped)) return null;
  if (!reachesHardWrapMargin(endRowLength, cols)) return null;
  return { raw };
}

/**
 * @param {{ text: string, endRowLength: number }} logicalLine
 * @param {number} cols
 */
function parseHardWrapUrlContinuation(logicalLine, cols) {
  const { text, endRowLength } = logicalLine;
  const indentMatch = text.match(/^( +)/);
  if (!indentMatch) return null;
  const indent = indentMatch[1].length;
  if (indent > 24 || indent >= text.length) return null;
  const rest = text.slice(indent);
  if (/^(?:[-*•⏺›>]|(?:\d+[.)]))\s/.test(rest)) return null;
  if (!isTerminalUrlChar(rest[0])) return null;
  let end = 0;
  while (end < rest.length && isTerminalUrlChar(rest[end])) end += 1;
  const token = rest.slice(0, end);
  const unbraced = token.replace(/^[(<[{]+/, '');
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(unbraced)) return null;
  if (token.includes('\\') || /^[A-Za-z]:/.test(token) || token.startsWith('[')) return null;
  const canContinueFurther = end === rest.length && reachesHardWrapMargin(endRowLength, cols);
  return { indent, token, rest, canContinueFurther };
}

/**
 * Join xterm soft-wrapped rows and agent hard-wrapped (newline + indent) HTTP(S) URL rows
 * around `targetRow`, returning the combined line and adjusted 0-based column.
 * @param {ReadonlyArray<string | { text: string, isWrapped?: boolean }>} rows
 * @param {number} targetRow
 * @param {number} col
 * @param {number} [cols]
 * @returns {{ line: string, col: number } | null}
 */
export function joinWrappedTerminalRows(rows, targetRow, col, cols = 80) {
  if (!Array.isArray(rows) || !Number.isInteger(targetRow) || targetRow < 0 || targetRow >= rows.length) return null;
  if (!Number.isInteger(col) || col < 0) return null;
  /** @type {Array<{ text: string, isWrapped: boolean }>} */
  const physical = rows.map((entry, idx) => (typeof entry === 'string'
    ? { text: entry, isWrapped: false }
    : { text: String(entry?.text ?? ''), isWrapped: idx > 0 && Boolean(entry?.isWrapped) }));

  /** @type {Array<{ text: string, endRowLength: number }>} */
  const lines = [];
  let targetLogicalIdx = 0;
  let logicalCol = col;
  let r = 0;
  while (r < physical.length) {
    const startR = r;
    while (r + 1 < physical.length && physical[r + 1].isWrapped) r += 1;
    const endR = r;
    let combined = '';
    for (let i = startR; i <= endR; i += 1) {
      const seg = i === endR ? physical[i].text.trimEnd() : physical[i].text;
      if (targetRow >= startR && targetRow <= endR && i < targetRow) logicalCol += seg.length;
      combined += seg;
    }
    if (targetRow >= startR && targetRow <= endR) targetLogicalIdx = lines.length;
    lines.push({
      text: combined,
      endRowLength: physical[endR].text.trimEnd().length,
    });
    r += 1;
  }

  const targetLine = lines[targetLogicalIdx];
  if (logicalCol >= targetLine.text.length) {
    return { line: targetLine.text, col: logicalCol };
  }

  let urlStartIdx = -1;
  if (extractHardWrapUrlStart(targetLine, cols)) {
    urlStartIdx = targetLogicalIdx;
  } else {
    const targetCont = parseHardWrapUrlContinuation(targetLine, cols);
    if (targetCont && logicalCol >= targetCont.indent) {
      const minIdx = Math.max(0, targetLogicalIdx - MAX_HARD_WRAP_LINES);
      for (let idx = targetLogicalIdx - 1; idx >= minIdx; idx -= 1) {
        if (extractHardWrapUrlStart(lines[idx], cols)) {
          urlStartIdx = idx;
          break;
        }
        const midCont = parseHardWrapUrlContinuation(lines[idx], cols);
        if (!midCont || !midCont.canContinueFurther) break;
      }
    }
  }
  if (urlStartIdx === -1) return { line: targetLine.text, col: logicalCol };

  const startInfo = extractHardWrapUrlStart(lines[urlStartIdx], cols);
  if (!startInfo) return { line: targetLine.text, col: logicalCol };

  /** @type {Array<{ indent: number, token: string, rest: string }>} */
  const continuations = [];
  let urlEndIdx = urlStartIdx;
  const maxIdx = Math.min(lines.length - 1, urlStartIdx + MAX_HARD_WRAP_LINES);
  for (let idx = urlStartIdx + 1; idx <= maxIdx; idx += 1) {
    const cont = parseHardWrapUrlContinuation(lines[idx], cols);
    if (!cont) break;
    continuations.push(cont);
    urlEndIdx = idx;
    if (!cont.canContinueFurther) break;
  }
  if (urlEndIdx === urlStartIdx || targetLogicalIdx > urlEndIdx) {
    return { line: targetLine.text, col: logicalCol };
  }

  let urlToken = startInfo.raw;
  for (const cont of continuations) urlToken += cont.token;
  if (!normalizeTerminalUrl(urlToken)) {
    return { line: targetLine.text, col: logicalCol };
  }

  let joined = lines[urlStartIdx].text;
  let mappedCol = logicalCol;
  let prefixLen = joined.length;
  for (let k = 0; k < continuations.length; k += 1) {
    const lineIdx = urlStartIdx + 1 + k;
    const cont = continuations[k];
    if (lineIdx < targetLogicalIdx) prefixLen += cont.rest.length;
    else if (lineIdx === targetLogicalIdx) mappedCol = prefixLen + (logicalCol - cont.indent);
    joined += cont.rest;
  }
  return { line: joined, col: mappedCol };
}

/** @type {HTMLDialogElement | undefined} */
let mediaLightbox;
/**
 * @param {string} url
 * @param {string} rawPath
 * @param {string} name
 */
export function showTerminalImageLightbox(url, rawPath, name) {
  if (!mediaLightbox) {
    mediaLightbox = document.createElement('dialog');
    mediaLightbox.className = 'terminal-media-lightbox';
    const box = mediaLightbox;
    box.addEventListener('click', (event) => {
      if (event.target === box) box.close();
    });
    document.body.append(box);
  }
  const lightbox = mediaLightbox;
  lightbox.replaceChildren();
  const bar = document.createElement('div');
  bar.className = 'terminal-media-lightbox-bar';
  const title = document.createElement('span');
  title.className = 'terminal-media-lightbox-title';
  title.textContent = name;
  title.title = rawPath;
  const checker = document.createElement('button');
  checker.type = 'button';
  checker.textContent = 'Grid';
  const stage = document.createElement('div');
  stage.className = 'terminal-media-lightbox-stage';
  checker.addEventListener('click', () => stage.classList.toggle('checker'));
  const copy = document.createElement('button');
  copy.type = 'button';
  copy.textContent = 'Copy path';
  copy.addEventListener('click', () => navigator.clipboard?.writeText(rawPath).catch(() => {}));
  const dl = document.createElement('a');
  dl.className = 'terminal-media-download';
  dl.href = url + '&download=1';
  dl.download = name;
  dl.textContent = 'Download';
  const close = document.createElement('button');
  close.type = 'button';
  close.textContent = 'Close';
  close.addEventListener('click', () => lightbox.close());
  bar.append(title, checker, copy, dl, close);
  const img = document.createElement('img');
  img.src = url;
  img.alt = name;
  stage.append(img);
  const pathLine = document.createElement('div');
  pathLine.className = 'terminal-media-lightbox-path';
  pathLine.textContent = rawPath;
  lightbox.append(bar, stage, pathLine);
  if (!lightbox.open) lightbox.showModal();
}

/** @type {HTMLDialogElement | undefined} */
let outsideRangeDialog;
/** @param {string} targetPath */
const confirmOutsideRange = (targetPath) => confirmFile('This file is outside of your project range, are you sure you want to proceed?', targetPath, 'YES');
/** @param {string} question @param {string} detail @param {string} yes */
function confirmFile(question, detail, yes) {
  return new Promise((resolve) => {
    if (!outsideRangeDialog) {
      outsideRangeDialog = document.createElement('dialog');
      outsideRangeDialog.className = 'routing-prompt layout-confirm-dialog';
      document.body.append(outsideRangeDialog);
    }
    const dialog = outsideRangeDialog;
    dialog.replaceChildren();
    const msg = document.createElement('p');
    msg.textContent = question;
    const pathEl = document.createElement('p');
    pathEl.className = 'meta';
    pathEl.textContent = detail;
    const actions = document.createElement('div');
    actions.className = 'row';
    /** @param {boolean} answer */
    const finish = (answer) => {
      if (dialog.open) dialog.close();
      resolve(answer);
    };
    const yesBtn = document.createElement('button');
    yesBtn.type = 'button';
    yesBtn.className = 'primary';
    yesBtn.textContent = yes;
    yesBtn.addEventListener('click', () => finish(true));
    const cancelBtn = document.createElement('button');
    cancelBtn.type = 'button';
    cancelBtn.textContent = 'CANCEL';
    cancelBtn.addEventListener('click', () => finish(false));
    actions.append(yesBtn, cancelBtn);
    dialog.append(msg, pathEl, actions);
    dialog.oncancel = (event) => { event.preventDefault(); finish(false); };
    dialog.showModal();
    cancelBtn.focus();
  });
}

/**
 * @param {(action: string, payload?: any) => Promise<any>} post
 * @param {Record<string, any>} params
 */
export async function openInExplorer(post, params) {
  const nativeHost = /** @type {any} */ (window).chrome?.webview;
  try {
    const res = await post('tool.openExplorer', { ...params, native: Boolean(nativeHost) });
    if (nativeHost && res?.fullPath) {
      nativeHost.postMessage({ action: 'explorer.open', fullPath: res.fullPath, select: Boolean(res.select) });
    }
  } catch (err) {
    const error = /** @type {any} */ (err);
    if (params.fromTerminal && error?.status === 403 && /outside this Range/i.test(String(error.message))) {
      const ok = await confirmOutsideRange(String(params.path ?? ''));
      if (!ok) return;
      await post('tool.openExplorer', { ...params, allowOutside: true, native: false });
      return;
    }
    throw err;
  }
}

/**
 * Opens a document named in a terminal. A file an agent sent is fetched first when that is possible.
 * @param {(action: string, payload?: any) => Promise<any>} post
 * @param {(message: string) => void} tell
 * @param {{ path: string, rangeId?: string, sent?: boolean, agent?: string, folder?: boolean }} params
 */
export async function openDocument(post, tell, params) {
  if (params.sent && params.agent === 'muse-cli') tell(`Getting "${params.path}" from Muse\u2026`);
  try {
    const result = await post('tool.openDocument', params);
    if (!result.direct && !params.folder) tell('This kind of file is shown in its folder, not opened.');
    else if (params.sent && params.agent === 'muse-cli') tell(`Saved ${result.fullPath}`);
  } catch (err) {
    const error = /** @type {any} */ (err);
    if (!params.sent && error?.status === 403 && /outside this Range/i.test(String(error.message))) {
      if (await confirmOutsideRange(params.path)) await post('tool.openDocument', { ...params, allowOutside: true });
      return;
    }
    if (params.sent && params.agent !== 'muse-cli' && error?.status === 404) {
      const open = await confirmFile('This file is still on Dot\u2019s computer, and Codex cannot download it here. You can view it in the ChatGPT app. If you choose Download there, clicking its name here will open it too.', params.path, 'Open ChatGPT app');
      if (open) await post('tool.openChatGptApp');
      return;
    }
    throw err;
  }
}

/** @type {HTMLDivElement | null} */
let itemContextMenu = null;
/**
 * @param {MouseEvent} event
 * @param {{
 *   path: string,
 *   name?: string,
 *   rangeId?: string,
 *   jobId?: string,
 *   deleted?: boolean,
 *   post: (action: string, payload?: any) => Promise<any>,
 *   tell: (message: string, isError?: boolean) => void,
 * }} opts
 */
export function showFileItemMenu(event, { path, name, rangeId, jobId, deleted = false, post, tell }) {
  event.preventDefault();
  event.stopPropagation();
  if (event.ctrlKey) {
    if (itemContextMenu) itemContextMenu.hidden = true;
    openInExplorer(post, { path, rangeId, jobId, select: true })
      .catch((err) => tell(err instanceof Error ? err.message : String(err), true));
    return;
  }
  if (!itemContextMenu) {
    itemContextMenu = document.createElement('div');
    itemContextMenu.className = 'pane-menu';
    itemContextMenu.hidden = true;
    document.body.append(itemContextMenu);
    const menuEl = itemContextMenu;
    const margin = 56;
    document.addEventListener('pointermove', (ev) => {
      if (menuEl.hidden) return;
      const r = menuEl.getBoundingClientRect();
      if (ev.clientX < r.left - margin || ev.clientX > r.right + margin ||
          ev.clientY < r.top - margin || ev.clientY > r.bottom + margin) {
        menuEl.hidden = true;
      }
    });
    document.addEventListener('click', (ev) => {
      if (!menuEl.hidden && ev.target instanceof Node && !menuEl.contains(ev.target)) menuEl.hidden = true;
    });
    document.addEventListener('keydown', (ev) => {
      if (ev.key === 'Escape') menuEl.hidden = true;
    });
  }
  const menu = itemContextMenu;
  menu.replaceChildren();
  /**
   * @param {string} label
   * @param {() => Promise<void> | void} handler
   * @param {boolean} [disabled]
   */
  const makeBtn = (label, handler, disabled = false) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.textContent = label;
    b.disabled = disabled;
    b.addEventListener('click', async () => {
      menu.hidden = true;
      try { await handler(); } catch (err) { tell(err instanceof Error ? err.message : String(err), true); }
    });
    return b;
  };
  menu.append(
    makeBtn('GoTo in Explorer', () => openInExplorer(post, { path, rangeId, jobId, select: true })),
    makeBtn('Copy', async () => {
      await post('tool.copyFile', { path, rangeId, jobId });
      tell(`Copied ${name || path} to clipboard.`);
    }, deleted),
  );
  menu.hidden = false;
  menu.style.left = `${Math.max(0, Math.min(event.clientX, innerWidth - menu.offsetWidth))}px`;
  menu.style.top = `${Math.max(0, Math.min(event.clientY, innerHeight - menu.offsetHeight))}px`;
}
