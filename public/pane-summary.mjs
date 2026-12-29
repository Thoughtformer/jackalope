// @ts-check

const RAW_COMMAND_TOOLS = /^(bash|shell|shell_command|exec|terminal|run_command|exec_command|write_stdin)$/i;
const RAW_READ_TOOLS = /^(read|read_file|view_file|view_file_outline|view_code_item)$/i;
const RAW_EDIT_TOOLS = /^(edit|multi_?edit|edit_file|write|write_file|create_file|replace_file_content|multi_replace_file_content|str_replace_editor|delete_file|notebook_?edit|patch|apply_patch)$/i;
const RAW_SEARCH_TOOLS = /^(grep|grep_search|ripgrep|search)$/i;
const RAW_LIST_TOOLS = /^(glob|find|find_by_name|list|list_dir|ls)$/i;
const RAW_TASK_TOOLS = /^(task|agent|invoke_subagent|subagent)$/i;
const RAW_PLAN_TOOLS = /^(todowrite|todo_write|update_steps|exitplanmode|exit_plan_mode)$/i;
const RAW_WEB_TOOLS = /^(webfetch|web_fetch|search_web|web_search)$/i;
const GENERIC_TITLES = /^(prompt|message|tool result|tool|bash|shell|shell_command|exec|terminal|run_command|exec_command|read|read_file|view_file|edit|edit_file|write|write_file|patch|apply_patch|grep|search|glob|find|list|list_dir|task|agent|invoke_subagent)$/i;
const RULE_ONLY_LINE = /^[─━═╌╍┄┅┈┉╭╮╯╰┌┐└┘├┤┬┴┼│┃_\-=~\s]+$/;
const PROMPT_ONLY_LINE = /^(?:[❯›>$%]|[a-z0-9_.-]+>)\s*$/i;
const LEADING_BULLET = /^[●•]\s+/;
const POLL_MS = 1000;
const MAX_FALLBACK_LINES = 60;

/**
 * Map an agent id to its dot colour slot:
 * Claude orange, Codex blue, Antigravity green, Grok purple, others their own theme colour.
 * @param {string | undefined | null} agent
 * @returns {string}
 */
export function agentColorKey(agent) {
  const id = String(agent ?? '').trim().toLowerCase();
  if (!id) return 'theme-0';
  if (id === 'claude' || id === 'claude-code' || id.startsWith('claude-')) return 'claude';
  if (id === 'codex' || id.startsWith('codex-')) return 'codex';
  if (id === 'agy' || id === 'antigravity' || id.startsWith('agy-')) return 'agy';
  if (id === 'grok' || id === 'grok-build' || id.startsWith('grok-')) return 'grok';
  let hash = 0;
  for (let i = 0; i < id.length; i += 1) hash = ((hash * 31) + id.charCodeAt(i)) >>> 0;
  return `theme-${hash % 4}`;
}

/** @param {unknown} value */
function firstLine(value) {
  const raw = String(value ?? '').replace(/<\/?(?:USER_REQUEST|hc)(?:\s[^>]*)?>/gi, '');
  for (const part of raw.split(/\r?\n/)) {
    const trimmed = part.trim();
    if (!trimmed || /^```/.test(trimmed) || RULE_ONLY_LINE.test(trimmed)) continue;
    const cleaned = trimmed
      .replace(LEADING_BULLET, '')
      .replace(/^#{1,6}\s+/, '')
      .replace(/\*\*([^*]+)\*\*/g, '$1')
      .replace(/\s+/g, ' ')
      .trim();
    if (cleaned) return cleaned;
  }
  return '';
}

/** @param {string} fragment */
function unescapeJsonFragment(fragment) {
  return String(fragment ?? '').replace(/\\(["\\/bfnrt]|u[0-9a-fA-F]{4})/g, (_m, seq) => {
    if (seq[0] === 'u') return String.fromCharCode(parseInt(seq.slice(1), 16));
    return /** @type {Record<string, string>} */ ({ '"': '"', '\\': '\\', '/': '/', b: '\b', f: '\f', n: '\n', r: '\r', t: '\t' })[seq] ?? seq;
  });
}

/** @param {unknown} raw */
function extractExecCommandCmds(raw) {
  const cmds = [];
  const re = /tools\.exec_command\(\s*\{[\s\S]*?\bcmd\s*:\s*(["'])((?:\\.|(?!\1).)*)\1/g;
  for (const m of String(raw ?? '').matchAll(re)) cmds.push(unescapeJsonFragment(m[2]));
  return cmds;
}

/** @param {unknown} raw */
function extractPatchFiles(raw) {
  const matches = [...String(raw ?? '').matchAll(/\*\*\*\s+(?:Update|Add|Delete)\s+File:\s*([^\r\n]+)/gi)];
  return [...new Set(matches.map((m) => {
    const path = m[1].trim().split(/\\n|\n/)[0].replace(/\\\\/g, '/').replace(/\\/g, '/');
    return path.replace(/^.*[/\\](?=[^/\\]+$)/, '') || path;
  }))];
}

/** @param {unknown} text */
function isCodexExecWrapper(text) {
  const s = String(text ?? '').trim();
  return /tools\.(?:exec_command|apply_patch)\s*\(/.test(s)
    || /^(?:Ran|Run) const\b/.test(s)
    || /^const\s+patch\s*=/m.test(s)
    || /^const\s+r\s*=\s*await\s+Promise\.allSettled\s*\(/m.test(s);
}

/**
 * Plain line for a Codex exec JS wrapper: first inner cmd +N more, Edited files, or "Ran a script".
 * @param {string} raw
 * @param {string | null | undefined} state
 * @param {string} [outcome]
 */
export function formatCodexExecLine(raw, state, outcome = '') {
  const text = String(raw ?? '');
  if (!isCodexExecWrapper(text)) return '';
  const cmds = extractExecCommandCmds(text);
  if (cmds.length) {
    const first = firstLine(cmds[0]);
    const extra = cmds.length > 1 ? ` +${cmds.length - 1} more` : '';
    const verb = state === 'done' || state === 'failed' ? 'Ran' : 'Run';
    const base = `${verb} ${first}${extra}`;
    return outcome && !base.includes(outcome) ? `${base} — ${outcome}` : base;
  }
  const files = extractPatchFiles(text);
  if (files.length) {
    const verb = state === 'running' ? 'Editing' : state === 'done' ? 'Edited' : 'Edit';
    const target = files.length > 1 ? `${files[0]} (+${files.length - 1} more)` : files[0];
    return `${verb} ${target}`;
  }
  const verb = state === 'done' || state === 'failed' ? 'Ran' : 'Run';
  const base = `${verb} a script`;
  return outcome && !base.includes(outcome) ? `${base} — ${outcome}` : base;
}

/**
 * Extract a short test/exit outcome phrase from tool output when present.
 * @param {unknown} output
 * @returns {string}
 */
export function summarizeOutcome(output) {
  const text = String(output ?? '').trim();
  if (!text) return '';
  const nodePass = /^ℹ\s+pass\s+(\d+)/m.exec(text)?.[1];
  const nodeFail = /^ℹ\s+fail\s+(\d+)/m.exec(text)?.[1];
  if (nodePass || nodeFail) {
    const pass = Number(nodePass ?? 0);
    const fail = Number(nodeFail ?? 0);
    if (fail > 0 && pass > 0) return `${fail} failed, ${pass} passed`;
    if (fail > 0) return `${fail} failed`;
    if (pass > 0) return `${pass} passed`;
  }
  const inline = /\b(\d+\s+passed(?:,\s*\d+\s+failed)?|\d+\s+failed(?:,\s*\d+\s+passed)?)\b/i.exec(text);
  if (inline?.[1]) return inline[1].replace(/\s+/g, ' ');
  const exitMatch = /^(?:Exit code:\s*([1-9]\d*)|Process exited with code\s+([1-9]\d*)|Command exited with code\s+([1-9]\d*))/im.exec(text);
  const code = exitMatch?.[1] ?? exitMatch?.[2] ?? exitMatch?.[3];
  if (code) return `exit ${code}`;
  return '';
}

/**
 * Extract the primary argument target (command, file path, search query, task brief) from tool JSON or patch text.
 * @param {unknown} detail
 * @returns {string}
 */
export function parseToolTarget(detail) {
  const text = String(detail ?? '').trim();
  if (!text) return '';
  if (isCodexExecWrapper(text)) {
    const cmds = extractExecCommandCmds(text);
    if (cmds.length) {
      const extra = cmds.length > 1 ? ` +${cmds.length - 1} more` : '';
      return `${firstLine(cmds[0])}${extra}`;
    }
    const files = extractPatchFiles(text);
    if (files.length) return files.length > 1 ? `${files[0]} (+${files.length - 1} more)` : files[0];
  }
  if (text.startsWith('{')) {
    try {
      const parsed = JSON.parse(text);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        if (typeof parsed.description === 'string' && parsed.description.trim()) return firstLine(parsed.description);
        if (typeof parsed.toolSummary === 'string' && parsed.toolSummary.trim()) return firstLine(parsed.toolSummary);
        if (typeof parsed.toolAction === 'string' && parsed.toolAction.trim()) return firstLine(parsed.toolAction);
        if (Array.isArray(parsed.command)) return firstLine(parsed.command.at(-1) ?? parsed.command.join(' '));
        const keys = [
          'command', 'cmd', 'CommandLine',
          'file_path', 'filePath', 'Path', 'path', 'target_file',
          'pattern', 'query', 'Query', 'url', 'Url',
          'Role', 'Prompt', 'prompt', 'name',
        ];
        for (const key of keys) {
          if (typeof parsed[key] === 'string' && parsed[key].trim()) {
            return firstLine(parsed[key].replace(/^["']+|["']+$/g, '').replace(/\\\\+/g, '/'));
          }
        }
      }
    } catch {}
  }
  const patchMatch = /\*\*\*\s+(?:Update|Add|Delete)\s+File:\s*([^\r\n]+)/i.exec(text);
  if (patchMatch?.[1]) return patchMatch[1].trim().replace(/\\\\+/g, '/');
  return '';
}

/** @param {string} rawName */
function humanizeToolIdentifier(rawName) {
  const stripped = rawName.replace(/^mcp__[^_]+__/, '').replace(/([a-z])([A-Z])/g, '$1 $2').replace(/[_-]+/g, ' ').trim();
  if (!stripped) return 'Action';
  return stripped[0].toUpperCase() + stripped.slice(1).toLowerCase();
}

/**
 * Format one short plain-English action line for a bullet (never raw tool names).
 * @param {{ id?: string, kind?: string, title?: string, detail?: string, output?: string, anchor?: string, state?: 'running' | 'done' | 'failed' | null }} bullet
 * @returns {string}
 */
export function formatBulletLine(bullet) {
  const title = String(bullet?.title ?? '').trim().replace(LEADING_BULLET, '');
  const detail = String(bullet?.detail ?? '').trim();
  const state = bullet?.state ?? null;
  const outcome = summarizeOutcome(bullet?.output);

  if (/^prompt$/i.test(title) || (bullet?.kind === 'prompt' && !title)) {
    const line = firstLine(detail);
    if (!line) return state === 'running' ? 'Working on prompt' : 'Prompt';
    return state === 'running' ? `Task: ${line}` : `Prompt: ${line}`;
  }
  if (/^(message|tool result)$/i.test(title)) {
    return firstLine(detail) || outcome || ( /^tool result$/i.test(title) ? 'Completed step' : 'Reply' );
  }
  const wrapperLine = formatCodexExecLine(`${title}\n${detail}`, state, outcome);
  if (wrapperLine) return wrapperLine;
  if (RAW_COMMAND_TOOLS.test(title)) {
    const target = parseToolTarget(detail) || (!detail.startsWith('{') ? firstLine(detail) : '');
    const verb = state === 'done' || state === 'failed' ? 'Ran' : 'Run';
    const base = target ? `${verb} ${target}` : `${verb} command`;
    return outcome ? `${base} — ${outcome}` : base;
  }
  if (RAW_READ_TOOLS.test(title)) {
    const target = parseToolTarget(detail) || (!detail.startsWith('{') ? firstLine(detail) : '');
    const verb = state === 'running' ? 'Reading' : 'Read';
    return target ? `${verb} ${target}` : `${verb} file`;
  }
  if (RAW_EDIT_TOOLS.test(title)) {
    const target = parseToolTarget(detail) || (!detail.startsWith('{') ? firstLine(detail) : '');
    const verb = state === 'running' ? 'Editing' : state === 'done' ? 'Edited' : 'Edit';
    return target ? `${verb} ${target}` : `${verb} file`;
  }
  if (RAW_SEARCH_TOOLS.test(title)) {
    const target = parseToolTarget(detail) || (!detail.startsWith('{') ? firstLine(detail) : '');
    const verb = state === 'running' ? 'Searching for' : state === 'done' ? 'Searched for' : 'Search';
    return target ? `${verb} "${target.replace(/^"+|"+$/g, '')}"` : verb;
  }
  if (RAW_LIST_TOOLS.test(title)) {
    const target = parseToolTarget(detail) || (!detail.startsWith('{') ? firstLine(detail) : '');
    const verb = state === 'running' ? 'Listing' : state === 'done' ? 'Listed' : 'List';
    return target ? `${verb} ${target}` : `${verb} files`;
  }
  if (RAW_TASK_TOOLS.test(title) || bullet?.kind === 'task') {
    const target = parseToolTarget(detail) || (!detail.startsWith('{') ? firstLine(detail) : '');
    const prefix = state === 'done' ? 'Completed task' : 'Task';
    return target ? `${prefix}: ${target}` : prefix;
  }
  if (RAW_PLAN_TOOLS.test(title)) {
    return state === 'running' ? 'Updating task steps' : 'Updated task steps';
  }
  if (RAW_WEB_TOOLS.test(title)) {
    const target = parseToolTarget(detail) || (!detail.startsWith('{') ? firstLine(detail) : '');
    const verb = state === 'running' ? 'Fetching' : state === 'done' ? 'Fetched' : 'Fetch';
    return target ? `${verb} ${target}` : `${verb} web source`;
  }
  const isRawIdentifier = /^[a-z0-9_:-]+$/i.test(title) && (/[_:]/.test(title) || detail.startsWith('{'));
  if (isRawIdentifier) {
    const target = parseToolTarget(detail);
    const label = humanizeToolIdentifier(title);
    const base = target ? `${label} ${target}` : label;
    return outcome ? `${base} — ${outcome}` : base;
  }
  const target = detail.startsWith('{') ? parseToolTarget(detail) : '';
  const plain = target && title ? `${title} ${target}` : (firstLine(title) || firstLine(detail) || String(bullet?.kind || 'Action'));
  return outcome && !plain.includes(outcome) ? `${plain} — ${outcome}` : plain;
}

/**
 * Readable detail text shown only after clicking a bullet.
 * @param {{ title?: string, detail?: string, output?: string }} bullet
 * @returns {string}
 */
export function formatBulletDetail(bullet) {
  const raw = String(bullet?.detail ?? '').trim();
  const out = String(bullet?.output ?? '').trim();
  let head = '';
  if (!raw) {
    head = String(bullet?.title ?? '').trim();
  } else if (raw.startsWith('{')) {
    try {
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        const entries = Object.entries(parsed).filter(([, v]) => v !== undefined && v !== null && v !== '');
        if (entries.length === 1 && typeof entries[0][1] === 'string') {
          head = entries[0][1];
        } else if (entries.length > 0) {
          head = entries
            .map(([k, v]) => `${k}: ${typeof v === 'string' ? v : JSON.stringify(v)}`)
            .join('\n');
        }
      }
    } catch {}
    if (!head) head = raw;
  } else {
    head = raw;
  }
  if (out && out !== head) return head ? `${head}\n\n${out}` : out;
  return head;
}

/**
 * Read bounded recent non-empty lines from xterm buffer when sessionFeed has no bullets.
 * State is always null so terminal-line fallback never guesses running vs finished.
 * @param {any} terminal
 */
export function extractTerminalBullets(terminal) {
  const buf = terminal?.buffer?.active;
  if (!buf || typeof buf.length !== 'number') return [];
  const cursorRow = (buf.baseY ?? 0) + (buf.cursorY ?? 0);
  const collected = [];
  for (let row = buf.length - 1; row >= 0 && collected.length < MAX_FALLBACK_LINES; row -= 1) {
    const raw = buf.getLine(row)?.translateToString(true) ?? '';
    const trimmed = raw.trim();
    if (!trimmed || RULE_ONLY_LINE.test(trimmed)) continue;
    if (row === cursorRow && PROMPT_ONLY_LINE.test(trimmed)) continue;
    const cleaned = trimmed.replace(LEADING_BULLET, '').trim();
    if (!cleaned) continue;
    collected.push({
      id: `term-${row}`,
      kind: 'terminal',
      title: cleaned.slice(0, 160),
      detail: trimmed,
      anchor: cleaned.slice(0, 120),
      at: null,
      state: null,
    });
  }
  collected.reverse();
  return collected;
}

/**
 * Search terminal scrollback via leaf.find for the best candidate matching a bullet.
 * @param {{ search: (query: string) => Array<{ row: number, col: number, len: number }> } | undefined} find
 * @param {{ title?: string, detail?: string, output?: string, anchor?: string, kind?: string }} bullet
 */
export function findBulletMatch(find, bullet) {
  if (!find || typeof find.search !== 'function') return null;
  /** @type {string[]} */
  const candidates = [];
  /** @param {string | undefined} text */
  const push = (text) => {
    const value = String(text ?? '').trim();
    if (value.length >= 2 && !candidates.includes(value)) candidates.push(value);
  };

  const target = parseToolTarget(bullet?.detail);
  if (target) {
    push(target);
    push(target.slice(0, 60));
    const parts = target.split(/[\\/]/).filter(Boolean);
    if (parts.length >= 2) push(parts.slice(-2).join('/'));
    if (parts.length >= 1) push(parts[parts.length - 1]);
  }
  if (bullet?.anchor && !String(bullet.anchor).startsWith('{')) push(bullet.anchor);
  const outLine = firstLine(bullet?.output);
  if (outLine) push(outLine.slice(0, 80));
  const detailLine = firstLine(bullet?.detail);
  if (detailLine && !detailLine.startsWith('{')) {
    push(detailLine.slice(0, 80));
    push(detailLine.slice(0, 44));
  }
  const line = formatBulletLine(bullet);
  push(line);
  push(line.replace(/^(?:Ran|Run|Reading|Read|Editing|Edited|Edit|Searching for|Searched for|Search|Listing|Listed|List|Task:|Completed task:|Prompt:)\s+/i, '').replace(/\s+—\s+.*$/, '').replace(/^"+|"+$/g, ''));
  const title = String(bullet?.title ?? '').trim().replace(LEADING_BULLET, '');
  if (title && !GENERIC_TITLES.test(title)) push(title);

  for (const query of candidates) {
    const hits = find.search(query);
    if (Array.isArray(hits) && hits.length > 0) return hits[hits.length - 1];
  }
  return null;
}

function isLightWell() {
  const hex = getComputedStyle(document.documentElement).getPropertyValue('--well').trim();
  if (!/^#[0-9a-f]{6}$/i.test(hex)) return false;
  const lum = [1, 3, 5]
    .map((i) => parseInt(hex.slice(i, i + 2), 16) / 255)
    .map((c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4))
    .reduce((sum, c, i) => sum + c * [0.2126, 0.7152, 0.0722][i], 0);
  return lum > 0.4;
}

/**
 * Mount the Live | Summary toggle and plain Summary view onto a terminal pane.
 * @param {{
 *   section: HTMLElement,
 *   stage: HTMLElement,
 *   output: HTMLElement,
 *   pane: any,
 *   leaf: any,
 *   element: (tag: string, text?: string, className?: string) => HTMLElement,
 *   post: (action: string, payload?: any) => Promise<any>,
 *   tell: (message: string, isError?: boolean) => void,
 *   getAgent: () => string | undefined,
 *   getTerminal: () => any,
 *   getCellSize: () => { width?: number, height?: number } | undefined,
 * }} deps
 */
export function mountPaneSummary({
  section,
  stage,
  output,
  pane,
  leaf,
  element,
  post,
  tell,
  getAgent,
  getTerminal,
  getCellSize,
}) {
  /** @type {'live' | 'summary'} */
  let mode = 'live';
  let disposed = false;
  let inFlight = false;
  let justOpened = false;
  /** @type {string | null} */
  let expandedId = null;
  /** @type {number | null} */
  let highlightedRow = null;
  let lastSignature = '';
  /** @type {Array<any>} */
  let currentItems = [];
  /** @type {Map<string, any>} */
  const itemById = new Map();
  /** @type {ReturnType<typeof setInterval> | undefined} */
  let pollTimer;
  /** @type {number | undefined} */
  let layoutFrame;
  /** @type {HTMLElement | null} */
  let fallbackMenu = null;

  const summaryEl = element('div', '', 'pane-summary');
  summaryEl.hidden = true;
  const listEl = /** @type {HTMLUListElement} */ (element('ul', '', 'summary-list plain-list'));
  listEl.setAttribute('role', 'list');
  const emptyEl = element('p', '', 'summary-empty');
  emptyEl.hidden = true;
  summaryEl.append(listEl, emptyEl);
  stage.prepend(summaryEl);

  /** @param {boolean} floating */
  function createToggleControl(floating = false) {
    const group = element('div', '', floating ? 'pane-view-toggle pane-view-toggle-floating' : 'pane-view-toggle');
    group.setAttribute('role', 'group');
    group.setAttribute('aria-label', 'Terminal view');
    group.hidden = true;
    const liveBtn = /** @type {HTMLButtonElement} */ (element('button', 'Live', 'pane-view-btn'));
    liveBtn.type = 'button';
    liveBtn.dataset.view = 'live';
    liveBtn.setAttribute('aria-pressed', 'true');
    const summaryBtn = /** @type {HTMLButtonElement} */ (element('button', 'Summary', 'pane-view-btn'));
    summaryBtn.type = 'button';
    summaryBtn.dataset.view = 'summary';
    summaryBtn.setAttribute('aria-pressed', 'false');
    liveBtn.addEventListener('click', (event) => {
      event.stopPropagation();
      setMode('live');
    });
    summaryBtn.addEventListener('click', (event) => {
      event.stopPropagation();
      setMode('summary');
    });
    group.addEventListener('keydown', (event) => {
      if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
      event.preventDefault();
      event.stopPropagation();
      const target = document.activeElement === liveBtn ? summaryBtn : liveBtn;
      target.focus();
    });
    group.append(liveBtn, summaryBtn);
    return group;
  }

  const ownToggle = createToggleControl(false);

  /** @param {HTMLElement} group @param {boolean} visible */
  function paintToggleState(group, visible) {
    group.hidden = !visible;
    const liveBtn = group.querySelector('[data-view="live"]');
    const summaryBtn = group.querySelector('[data-view="summary"]');
    liveBtn?.setAttribute('aria-pressed', String(mode === 'live'));
    summaryBtn?.setAttribute('aria-pressed', String(mode === 'summary'));
  }

  function mountOwnToggle() {
    const header = section.querySelector(':scope > .pane-header');
    if (header) {
      ownToggle.classList.remove('pane-view-toggle-floating');
      const before = header.querySelector(':scope > .context-meter, :scope > .pane-toggle');
      if (before && ownToggle.parentElement !== header) {
        header.insertBefore(ownToggle, before);
      } else if (ownToggle.parentElement !== header) {
        header.append(ownToggle);
      }
    } else if (ownToggle.parentElement !== stage) {
      ownToggle.classList.add('pane-view-toggle-floating');
      stage.append(ownToggle);
    }
  }

  /** @param {boolean} hasAgent */
  function syncGroupHeaderToggle(hasAgent) {
    const groupHeader = section.closest('.pane-group[data-multiple]')?.querySelector(':scope > .pane-header');
    if (!groupHeader) return;
    let shared = /** @type {HTMLElement | null} */ (groupHeader.querySelector(':scope > .pane-view-toggle'));
    if (section.hidden || !hasAgent) {
      if (shared?.dataset.ownerPane === String(pane.id)) shared.remove();
      return;
    }
    if (!shared || shared.dataset.ownerPane !== String(pane.id)) {
      shared?.remove();
      shared = createToggleControl(false);
      shared.dataset.ownerPane = String(pane.id);
      const before = groupHeader.querySelector(':scope > .context-meter, :scope > .pane-toggle');
      if (before) groupHeader.insertBefore(shared, before);
      else groupHeader.append(shared);
    }
    paintToggleState(shared, true);
  }

  function syncThemeTokens() {
    const agent = getAgent();
    summaryEl.dataset.agent = agentColorKey(agent);
    summaryEl.toggleAttribute('data-light-well', isLightWell());
  }

  function syncStageLayout() {
    if (disposed) return;
    if (mode !== 'summary') {
      stage.removeAttribute('data-summary-open');
      stage.style.removeProperty('--summary-strip-height');
      output.style.removeProperty('--summary-shift-y');
      return;
    }
    stage.dataset.summaryOpen = 'true';
    const stageHeight = stage.clientHeight;
    const cellH = getCellSize()?.height || 18;
    const maxStrip = stageHeight > 0 ? Math.max(36, Math.floor(stageHeight * 0.36)) : 96;
    const idealStrip = Math.round(cellH * 5) + 6;
    const stripHeight = stageHeight > 0 ? Math.min(idealStrip, maxStrip) : 96;
    const stripRows = Math.max(2, Math.floor((stripHeight - 4) / cellH));
    stage.style.setProperty('--summary-strip-height', `${stripHeight}px`);

    const term = getTerminal();
    const buf = term?.buffer?.active;
    if (!term || !buf || !stageHeight) {
      output.style.setProperty('--summary-shift-y', '0px');
      return;
    }
    let targetEndRow;
    if (highlightedRow !== null) {
      const vpRow = highlightedRow - buf.viewportY;
      targetEndRow = Math.max(stripRows - 1, Math.min(term.rows - 1, vpRow + 1));
    } else {
      let lastNonEmpty = 0;
      for (let r = term.rows - 1; r >= 0; r -= 1) {
        const text = buf.getLine(buf.viewportY + r)?.translateToString(true) ?? '';
        if (text.trim()) { lastNonEmpty = r; break; }
      }
      const lastActive = Math.max(buf.cursorY ?? 0, lastNonEmpty);
      targetEndRow = Math.max(stripRows - 1, Math.min(term.rows - 1, lastActive));
    }
    const contentBottom = Math.ceil((targetEndRow + 1) * cellH);
    const shiftY = Math.max(0, stageHeight - contentBottom - 4);
    output.style.setProperty('--summary-shift-y', `${shiftY}px`);
  }

  function queueStageLayout() {
    if (layoutFrame !== undefined || disposed) return;
    layoutFrame = requestAnimationFrame(() => {
      layoutFrame = undefined;
      syncStageLayout();
    });
  }

  /** @param {string} bulletId @param {HTMLButtonElement} btn @param {HTMLElement} detailEl */
  function toggleBullet(bulletId, btn, detailEl) {
    const bullet = itemById.get(bulletId);
    if (!bullet) return;
    if (expandedId === bullet.id) {
      expandedId = null;
      highlightedRow = null;
      btn.setAttribute('aria-expanded', 'false');
      detailEl.hidden = true;
      leaf.find?.clear?.();
      getTerminal()?.scrollToBottom?.();
      syncStageLayout();
      return;
    }
    for (const openBtn of listEl.querySelectorAll('.summary-bullet-btn[aria-expanded="true"]')) {
      openBtn.setAttribute('aria-expanded', 'false');
    }
    for (const openDetail of listEl.querySelectorAll('.summary-detail:not([hidden])')) {
      /** @type {HTMLElement} */ (openDetail).hidden = true;
    }
    expandedId = bullet.id;
    btn.setAttribute('aria-expanded', 'true');
    const match = findBulletMatch(leaf.find, bullet);
    const detailText = formatBulletDetail(bullet);
    if (match) {
      leaf.find?.go?.(match);
      highlightedRow = match.row;
      detailEl.textContent = detailText || formatBulletLine(bullet);
      delete detailEl.dataset.missingScrollback;
    } else {
      leaf.find?.clear?.();
      highlightedRow = null;
      detailEl.textContent = detailText
        ? `${detailText}\nNo longer in scrollback.`
        : 'No longer in scrollback.';
      detailEl.dataset.missingScrollback = 'true';
    }
    detailEl.hidden = false;
    syncStageLayout();
  }

  /** @param {any} bullet */
  function goToInSession(bullet) {
    closeFallbackMenu();
    const latest = itemById.get(bullet.id) ?? bullet;
    const match = findBulletMatch(leaf.find, latest);
    if (match) {
      setMode('live');
      leaf.find?.go?.(match);
      getTerminal()?.focus?.();
      return;
    }
    expandedId = latest.id;
    highlightedRow = null;
    const itemEl = listEl.querySelector(`[data-bullet-id="${CSS.escape(latest.id)}"]`);
    const btn = itemEl?.querySelector('.summary-bullet-btn');
    const detailEl = /** @type {HTMLElement | null} */ (itemEl?.querySelector('.summary-detail'));
    if (btn && detailEl) {
      btn.setAttribute('aria-expanded', 'true');
      const detailText = formatBulletDetail(latest);
      detailEl.textContent = detailText
        ? `${detailText}\nNo longer in scrollback.`
        : 'No longer in scrollback.';
      detailEl.dataset.missingScrollback = 'true';
      detailEl.hidden = false;
    }
    tell('No longer in scrollback.');
  }

  /**
   * Update or create a single bullet `<li>` so running steps transition to done/failed in place.
   * @param {HTMLElement | null} existing
   * @param {any} bullet
   */
  function patchItemElement(existing, bullet) {
    let li = existing;
    /** @type {HTMLButtonElement} */
    let btn;
    /** @type {HTMLElement} */
    let lineEl;
    /** @type {HTMLElement} */
    let stateEl;
    /** @type {HTMLElement} */
    let detailEl;

    if (!li) {
      li = element('li', '', 'summary-item');
      li.dataset.bulletId = bullet.id;
      btn = /** @type {HTMLButtonElement} */ (element('button', '', 'summary-bullet-btn'));
      btn.type = 'button';
      const dot = element('span', '●', 'summary-dot');
      dot.setAttribute('aria-hidden', 'true');
      lineEl = element('span', '', 'summary-line');
      stateEl = element('span', '', 'summary-state');
      stateEl.hidden = true;
      btn.append(dot, lineEl, stateEl);
      detailEl = element('pre', '', 'summary-detail');
      detailEl.hidden = true;
      const id = bullet.id;
      btn.addEventListener('click', () => toggleBullet(id, btn, detailEl));
      li.append(btn, detailEl);
    } else {
      btn = /** @type {HTMLButtonElement} */ (li.querySelector('.summary-bullet-btn'));
      lineEl = /** @type {HTMLElement} */ (li.querySelector('.summary-line'));
      stateEl = /** @type {HTMLElement} */ (li.querySelector('.summary-state'));
      detailEl = /** @type {HTMLElement} */ (li.querySelector('.summary-detail'));
    }

    const st = bullet.state ?? '';
    if (st) li.dataset.state = st;
    else delete li.dataset.state;
    if (st === 'running') li.setAttribute('aria-busy', 'true');
    else li.removeAttribute('aria-busy');

    const lineText = formatBulletLine(bullet);
    if (lineEl.textContent !== lineText) lineEl.textContent = lineText;

    if (st === 'running' || st === 'failed') {
      stateEl.textContent = st;
      stateEl.dataset.state = st;
      stateEl.hidden = false;
    } else {
      stateEl.textContent = '';
      delete stateEl.dataset.state;
      stateEl.hidden = true;
    }

    const isExpanded = expandedId === bullet.id;
    btn.setAttribute('aria-expanded', String(isExpanded));
    if (isExpanded) {
      const match = findBulletMatch(leaf.find, bullet);
      const detailText = formatBulletDetail(bullet);
      detailEl.textContent = match
        ? (detailText || lineText)
        : (detailText ? `${detailText}\nNo longer in scrollback.` : 'No longer in scrollback.');
      detailEl.hidden = false;
    } else {
      detailEl.hidden = true;
    }
    return li;
  }

  /** @param {Array<any>} items @param {string} reason */
  function renderItems(items, reason) {
    const signature = `${getAgent() ?? ''}|${reason}|${items.map((b) => `${b.id}\0${b.state ?? ''}\0${b.title}\0${b.detail}\0${b.output ?? ''}`).join('\n')}`;
    if (signature === lastSignature) {
      if (justOpened) {
        justOpened = false;
        summaryEl.scrollTop = summaryEl.scrollHeight;
      }
      return;
    }
    const prevScrollTop = summaryEl.scrollTop;
    const distanceFromBottom = summaryEl.scrollHeight - prevScrollTop - summaryEl.clientHeight;
    const wasNearBottom = justOpened || distanceFromBottom < 36;

    lastSignature = signature;
    currentItems = items;
    itemById.clear();
    summaryEl.dataset.reason = reason;
    syncThemeTokens();

    if (!items.length) {
      listEl.replaceChildren();
      listEl.hidden = true;
      emptyEl.textContent = reason || 'No activity yet.';
      emptyEl.hidden = false;
      justOpened = false;
      return;
    }

    emptyEl.hidden = true;
    emptyEl.textContent = '';
    listEl.hidden = false;

    /** @type {Map<string, HTMLElement>} */
    const existingById = new Map();
    for (const child of listEl.children) {
      const id = /** @type {HTMLElement} */ (child).dataset.bulletId;
      if (id) existingById.set(id, /** @type {HTMLElement} */ (child));
    }

    const wantedIds = new Set(items.map((b) => b.id));
    for (const [id, node] of existingById) {
      if (!wantedIds.has(id)) node.remove();
    }

    /** @type {Element | null} */
    let cursor = listEl.firstElementChild;
    for (const bullet of items) {
      itemById.set(bullet.id, bullet);
      const existing = existingById.get(bullet.id) ?? null;
      const li = patchItemElement(existing, bullet);
      if (li !== cursor) {
        listEl.insertBefore(li, cursor);
      } else {
        cursor = cursor.nextElementSibling;
      }
    }

    if (wasNearBottom) {
      summaryEl.scrollTop = summaryEl.scrollHeight;
    } else {
      summaryEl.scrollTop = prevScrollTop;
    }
    justOpened = false;
  }

  listEl.addEventListener('keydown', (event) => {
    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
    const buttons = [...listEl.querySelectorAll('.summary-bullet-btn')];
    if (!buttons.length) return;
    const idx = buttons.indexOf(/** @type {Element} */ (document.activeElement));
    if (idx === -1) return;
    event.preventDefault();
    const next = event.key === 'ArrowDown'
      ? buttons[Math.min(buttons.length - 1, idx + 1)]
      : buttons[Math.max(0, idx - 1)];
    /** @type {HTMLElement} */ (next)?.focus();
  });

  async function refresh() {
    if (disposed || mode !== 'summary' || !pane.session || inFlight) return;
    const sessionId = pane.session;
    inFlight = true;
    try {
      let feedBullets = [];
      let reason = '';
      try {
        const res = await post('tool.sessionFeed', { id: sessionId });
        if (Array.isArray(res?.bullets)) feedBullets = res.bullets;
        if (typeof res?.reason === 'string') reason = res.reason;
      } catch {}
      if (disposed || mode !== 'summary' || pane.session !== sessionId) return;
      const items = feedBullets.length > 0 ? feedBullets : extractTerminalBullets(getTerminal());
      renderItems(items, reason);
      syncStageLayout();
    } finally {
      inFlight = false;
    }
  }

  function stopPolling() {
    if (pollTimer !== undefined) {
      clearInterval(pollTimer);
      pollTimer = undefined;
    }
  }

  function startPolling() {
    stopPolling();
    if (disposed || mode !== 'summary' || !pane.session || section.hidden) return;
    pollTimer = setInterval(() => { void refresh(); }, POLL_MS);
  }

  /** @param {'live' | 'summary'} nextMode */
  function setMode(nextMode) {
    if (nextMode === 'summary' && !getAgent()) return;
    if (mode === nextMode) return;
    mode = nextMode;
    if (mode === 'summary') {
      justOpened = true;
      highlightedRow = null;
      syncThemeTokens();
      summaryEl.hidden = false;
      syncStageLayout();
      sync();
      void refresh();
      startPolling();
    } else {
      stopPolling();
      closeFallbackMenu();
      highlightedRow = null;
      summaryEl.hidden = true;
      syncStageLayout();
      sync();
      getTerminal()?.focus?.();
    }
  }

  function sync() {
    if (disposed) return;
    mountOwnToggle();
    const hasAgent = Boolean(pane.session && getAgent());
    if (!hasAgent && mode === 'summary') {
      mode = 'live';
      stopPolling();
      highlightedRow = null;
      summaryEl.hidden = true;
      syncStageLayout();
    }
    paintToggleState(ownToggle, hasAgent);
    syncGroupHeaderToggle(hasAgent);
    if (mode === 'summary') {
      syncThemeTokens();
      if (section.hidden) stopPolling();
      else if (!pollTimer) startPolling();
    }
  }

  function reset() {
    stopPolling();
    closeFallbackMenu();
    mode = 'live';
    expandedId = null;
    highlightedRow = null;
    lastSignature = '';
    currentItems = [];
    itemById.clear();
    listEl.replaceChildren();
    emptyEl.hidden = true;
    summaryEl.hidden = true;
    syncStageLayout();
    sync();
  }

  function closeFallbackMenu() {
    if (fallbackMenu) {
      fallbackMenu.remove();
      fallbackMenu = null;
    }
  }

  /** @param {Event} event */
  function bulletFromEvent(event) {
    if (mode !== 'summary') return null;
    const target = event?.target instanceof Element ? event.target : (document.activeElement instanceof Element ? document.activeElement : null);
    const itemEl = target?.closest?.('.summary-item');
    if (!itemEl || !summaryEl.contains(itemEl)) return null;
    const id = itemEl.getAttribute('data-bullet-id');
    return id ? (itemById.get(id) ?? null) : null;
  }

  /** @param {MouseEvent | KeyboardEvent} event @returns {Array<[string, () => any]>} */
  function contextActions(event) {
    const bullet = bulletFromEvent(event);
    if (!bullet) return [];
    return [['Go to in session', () => goToInSession(bullet)]];
  }

  section.addEventListener('contextmenu', (event) => {
    if (event.defaultPrevented) return;
    const actions = contextActions(event);
    if (!actions.length) return;
    event.preventDefault();
    closeFallbackMenu();
    const menu = element('div', '', 'pane-menu');
    menu.style.setProperty('left', `${Math.max(4, event.clientX || 12)}px`);
    menu.style.setProperty('top', `${Math.max(4, event.clientY || 12)}px`);
    for (const [label, action] of actions) {
      const btn = /** @type {HTMLButtonElement} */ (element('button', label));
      btn.type = 'button';
      btn.addEventListener('click', () => {
        closeFallbackMenu();
        action();
      });
      menu.append(btn);
    }
    document.body.append(menu);
    fallbackMenu = menu;
    menu.querySelector('button')?.focus();
  });

  section.addEventListener('keydown', (event) => {
    if (event.defaultPrevented) return;
    if (event.key !== 'ContextMenu' && !(event.shiftKey && event.key === 'F10')) return;
    const actions = contextActions(event);
    if (!actions.length) return;
    event.preventDefault();
    closeFallbackMenu();
    const anchor = document.activeElement instanceof HTMLElement ? document.activeElement.getBoundingClientRect() : section.getBoundingClientRect();
    const menu = element('div', '', 'pane-menu');
    menu.style.setProperty('left', `${Math.max(4, Math.round(anchor.left + 16))}px`);
    menu.style.setProperty('top', `${Math.max(4, Math.round(anchor.bottom + 2))}px`);
    for (const [label, action] of actions) {
      const btn = /** @type {HTMLButtonElement} */ (element('button', label));
      btn.type = 'button';
      btn.addEventListener('click', () => {
        closeFallbackMenu();
        action();
      });
      menu.append(btn);
    }
    document.body.append(menu);
    fallbackMenu = menu;
    menu.querySelector('button')?.focus();
  });

  const onDocPointerDown = (/** @type {PointerEvent} */ event) => {
    if (fallbackMenu && !(event.target instanceof Node && fallbackMenu.contains(event.target))) {
      closeFallbackMenu();
    }
  };
  const onDocKeyDown = (/** @type {KeyboardEvent} */ event) => {
    if (event.key === 'Escape' && fallbackMenu) closeFallbackMenu();
  };
  document.addEventListener('pointerdown', onDocPointerDown, true);
  document.addEventListener('keydown', onDocKeyDown, true);

  output.addEventListener('pointerdown', () => {
    if (mode !== 'summary') return;
    if (highlightedRow !== null) {
      highlightedRow = null;
      getTerminal()?.scrollToBottom?.();
      syncStageLayout();
    }
  });
  output.addEventListener('click', () => {
    if (mode !== 'summary') return;
    const term = getTerminal();
    if (term && !term.hasSelection?.()) term.focus();
  });

  const sectionObserver = new MutationObserver(() => sync());
  sectionObserver.observe(section, { attributes: true, attributeFilter: ['hidden'] });
  const themeObserver = new MutationObserver(() => {
    if (!disposed && mode === 'summary') syncThemeTokens();
  });
  themeObserver.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme', 'style'] });

  leaf.getViewMode = () => mode;
  leaf.setViewMode = setMode;
  queueMicrotask(() => { if (!disposed) sync(); });

  return {
    element: summaryEl,
    sync,
    reset,
    syncLayout: syncStageLayout,
    contextActions,
    onOutput() {
      if (mode !== 'summary') return;
      queueStageLayout();
      void refresh();
    },
    onTerminalInput() {
      if (mode !== 'summary') return;
      if (highlightedRow !== null) {
        highlightedRow = null;
        getTerminal()?.scrollToBottom?.();
      }
      queueStageLayout();
    },
    dispose() {
      disposed = true;
      stopPolling();
      closeFallbackMenu();
      sectionObserver.disconnect();
      themeObserver.disconnect();
      document.removeEventListener('pointerdown', onDocPointerDown, true);
      document.removeEventListener('keydown', onDocKeyDown, true);
      if (layoutFrame !== undefined) cancelAnimationFrame(layoutFrame);
      const groupHeader = section.closest('.pane-group[data-multiple]')?.querySelector(':scope > .pane-header');
      const shared = /** @type {HTMLElement | null} */ (groupHeader?.querySelector(':scope > .pane-view-toggle'));
      if (shared?.dataset.ownerPane === String(pane.id)) shared.remove();
      ownToggle.remove();
    },
  };
}
