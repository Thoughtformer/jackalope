// @ts-check
// Reads an agent's screen: who wrote each row, and where the text being typed is.

/** @typedef {'user' | 'reply' | 'code' | 'skill' | 'tool' | null} Role */

export const TEXT_ROLES = /** @type {const} */ ([
  ['user', 'Your text'],
  ['reply', 'Agent replies'],
  ['code', 'Code and command output'],
  ['skill', 'Skill calls'],
  ['tool', 'Tool calls'],
]);

// Rules, box edges, status bars and key hints end whatever block was above them.
const CHROME = /^\s*(?:[─━═╌]{6,}|[╭╰┌└][─━]|ctx \d+%|[⏵▶▸]{1,2}\s|\?\s+for shortcuts|← |\[[^\]]+\]\s*\||.*\s·\s[A-Za-z]:|.*\bf2 to view)/;
const USER = /^\s{0,2}(?:│ )?[❯›>]\s+(?!\d+\.\s)\S/;
const MUSE_HEAD = /^\s*(?:◆\s*)?([^·│]{1,30}?)\s+·\s+\d{1,2}:\d{2}(?:\s*[AP]M)?\s*$/;
// Codex dot: `22:36 you │ text`.
const DOT_HEAD = /^\s*\d{1,2}:\d{2}\s+(\S+)\s+│/;
const BULLET = /^\s{0,4}[⏺●•◆]\s+/;
const TOOL_HEAD = /^\s{0,4}[⏺●•◆]\s+(?:[A-Za-z][\w:.-]*\(|(?:Ran|Running|Explored|Exploring|Edited|Editing|Read|Reading|Searched|Searching|Called|Calling|Added|Deleted|Updated|Waited|Viewed|Listed|Wrote|Fetched)\b)/;
const SKILL = /\bSkill\(|SKILL\.md|^\s{0,4}[⏺●•◆]\s+(?:Using|Used|Loaded|Loading)\b.*\bskill\b/i;
const OUTPUT = /^\s*(?:⎿|└)/;
const NUMBERED = /^\s+\d+\s+[+-]?\s/;

/**
 * @param {string[]} rows screen rows, oldest first
 * @returns {Role[]}
 */
export function classifyRows(rows) {
  /** @type {Role} */
  let block = null;
  return rows.map((row) => {
    if (CHROME.test(row)) { block = null; return null; }
    if (!row.trim()) return null;
    const head = MUSE_HEAD.exec(row) ?? DOT_HEAD.exec(row);
    if (head) { block = /^you$/i.test(head[1].trim()) ? 'user' : 'reply'; return block; }
    if (USER.test(row)) { block = 'user'; return 'user'; }
    if (SKILL.test(row) && BULLET.test(row)) { block = 'code'; return 'skill'; }
    if (TOOL_HEAD.test(row)) { block = 'code'; return 'tool'; }
    if (OUTPUT.test(row)) { block = 'code'; return 'code'; }
    if (BULLET.test(row)) { block = 'reply'; return 'reply'; }
    if (NUMBERED.test(row)) return 'code';
    // Text back at the left edge is no longer part of a message you sent.
    if (block === 'user' && !/^\s/.test(row)) block = null;
    return block;
  });
}

const PROMPT = /^(\s*(?:[│┃]\s*)?(?:[❯›>]|┃)(?:\s|$)\s*)/;
const INPUT_END = /^\s*(?:[─━═╌]{6,}|[╭╰┌└][─━])/;

/**
 * The text typed into the agent's input box, or null when there is none on screen.
 * @param {string[]} rows visible rows, with dim placeholder text already blanked
 * @param {number} cursorRow
 * @returns {{ row: number, col: number, endRow: number, endCol: number, count: number } | null}
 */
export function findInput(rows, cursorRow) {
  let row = rows.length - 1;
  while (row >= 0 && !PROMPT.test(rows[row])) row -= 1;
  if (row < 0) return null;
  const col = /** @type {RegExpExecArray} */ (PROMPT.exec(rows[row]))[1].length;
  const boxed = rows.slice(row + 1).some((text) => INPUT_END.test(text));
  let end = row;
  for (let next = row + 1; next < rows.length; next += 1) {
    if (INPUT_END.test(rows[next]) || (!boxed && !rows[next].trim() && next > cursorRow)) break;
    end = next;
  }
  // A prompt higher up can be an old message. It is the input box only if the cursor is in it or a rule tops it.
  if ((cursorRow < row || cursorRow > end) && !INPUT_END.test(rows[row - 1] ?? '')) return null;
  const texts = [];
  let endRow = row;
  let endCol = col;
  for (let at = row; at <= end; at += 1) {
    // A box's right edge is not part of the text.
    const text = rows[at].replace(/\s*[│┃]\s*$/, '').trimEnd();
    const typed = at === row ? text.slice(col) : text.replace(/^\s*[│┃]?\s*/, '');
    texts.push(typed);
    if (typed) { endRow = at; endCol = text.length; }
  }
  const joined = texts.join('\n').trimEnd();
  if (!joined) return null;
  return { row, col, endRow, endCol, count: joined.length };
}

/**
 * Keys that empty an input box: go past the end, then delete everything before it.
 * They come in small groups to send one at a time, because an agent drops keys that arrive in one large burst.
 * A box can scroll, so more may be typed than shows; extra keys on an empty box do nothing.
 * @param {number} count characters showing in the box
 */
export function clearInputKeys(count) {
  const size = Math.min(4000, Math.max(300, count + 20));
  const groups = (/** @type {string} */ key) => Array.from({ length: Math.ceil(size / 100) },
    (_, at) => key.repeat(Math.min(100, size - at * 100)));
  return [...groups('\x1b[C'), ...groups('\x7f')];
}
