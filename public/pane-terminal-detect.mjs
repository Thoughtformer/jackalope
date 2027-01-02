// @ts-check

/**
 * Pure terminal pane agent-identity, needs-you, and NEEDS PANE detection helpers.
 * Shared by public/pane-terminal.mjs and unit tests.
 */

/**
 * @param {string} line
 * @returns {boolean}
 */
export function isShellPromptLine(line) {
  return /^PS .*?>\s*$/i.test(line) || /^[A-Z]:\\.*>\s*$/i.test(line);
}

/** @param {{rows:number, buffer:{active:{baseY:number, getLine:(index:number)=>{translateToString:(trim:boolean)=>string}|undefined}}}} terminal */
export function liveRows(terminal) {
  const buffer = terminal.buffer.active;
  const count = Math.min(40, terminal.rows);
  return Array.from({ length: count }, (_, row) =>
    buffer.getLine(buffer.baseY + terminal.rows - count + row)?.translateToString(true) ?? '');
}

const COMMAND_AGENT_RE = /^(codex|claude|gemini|agy|grok|muse-cli|muse)(?:\.exe|\.cmd)?(?=\s|$)/i;

/**
 * Anchor a banner regex to the start of a trimmed terminal row so roster or
 * log text mentioning an agent name mid-line cannot match.
 * @param {RegExp} pattern
 * @returns {RegExp}
 */
function anchorToRowStart(pattern) {
  const source = pattern.source.startsWith('^') ? pattern.source : `^(?:${pattern.source})`;
  const flags = pattern.flags.replace(/[gy]/g, '');
  return new RegExp(source, flags);
}

/**
 * Extract an agent-name hint from a submitted command line only when no agent
 * identity is already established for the pane.
 *
 * @param {string} command
 * @param {{ currentAgent?: string, startedAgent?: string }} [state]
 * @returns {string | undefined}
 */
export function detectCommandAgentHint(command, { currentAgent, startedAgent } = {}) {
  if (currentAgent || startedAgent) return undefined;
  if (typeof command !== 'string') return undefined;
  return command.trimStart().match(COMMAND_AGENT_RE)?.[1]?.toLowerCase();
}

/**
 * Resolve the active agent identity for a terminal pane.
 *
 * A pane keeps the identity of the agent the user (or Jackalope) started in it
 * until the terminal returns to a shell prompt on consecutive polls with no
 * banner for the current agent. Output from `hc ls`, `hc read`, roster text,
 * or delegation commands mentioning other agents must never rename the pane.
 *
 * @param {{
 *   currentAgent?: string,
 *   startedAgent?: string,
 *   agentHint?: string,
 *   rows: string[],
 *   agentBanners: Record<string, RegExp>,
 *   consecutiveShellPrompts?: number,
 *   requiredShellPrompts?: number,
 * }} input
 * @returns {{ agent: string | undefined, shellPrompt: boolean, clearHint: boolean, clearStarted: boolean, consecutiveShellPrompts: number }}
 */
export function resolvePaneAgent({
  currentAgent,
  startedAgent,
  agentHint,
  rows,
  agentBanners,
  consecutiveShellPrompts = 0,
  requiredShellPrompts = 2,
}) {
  const last = [...rows].reverse().find((row) => row.trim()) ?? '';
  const hasShellPrompt = isShellPromptLine(last);

  // Once a pane has an established agent (either explicitly started or previously detected),
  // keep that identity until a shell prompt appears as the last row on consecutive polls
  // with no banner for the current agent visible.
  const locked = startedAgent || currentAgent;
  if (locked) {
    const lockedBanner = agentBanners[locked];
    const hasCurrentBanner = Boolean(
      lockedBanner && rows.some((row) => anchorToRowStart(lockedBanner).test(row.trimStart())),
    );
    if (hasShellPrompt && !hasCurrentBanner) {
      const nextCount = consecutiveShellPrompts + 1;
      if (nextCount >= requiredShellPrompts) {
        return {
          agent: undefined,
          shellPrompt: true,
          clearHint: true,
          clearStarted: true,
          consecutiveShellPrompts: nextCount,
        };
      }
      return {
        agent: locked,
        shellPrompt: false,
        clearHint: true,
        clearStarted: false,
        consecutiveShellPrompts: nextCount,
      };
    }
    return {
      agent: locked,
      shellPrompt: false,
      clearHint: true,
      clearStarted: false,
      consecutiveShellPrompts: 0,
    };
  }

  if (hasShellPrompt) {
    return {
      agent: undefined,
      shellPrompt: true,
      clearHint: true,
      clearStarted: true,
      consecutiveShellPrompts: consecutiveShellPrompts + 1,
    };
  }

  if (agentHint) {
    return {
      agent: agentHint,
      shellPrompt: false,
      clearHint: false,
      clearStarted: false,
      consecutiveShellPrompts: 0,
    };
  }

  // Only scan row-start-anchored banners when no agent identity has been established yet.
  for (const row of rows) {
    const trimmed = row.trimStart();
    if (!trimmed) continue;
    for (const [agent, pattern] of Object.entries(agentBanners)) {
      if (anchorToRowStart(pattern).test(trimmed)) {
        return {
          agent,
          shellPrompt: false,
          clearHint: true,
          clearStarted: false,
          consecutiveShellPrompts: 0,
        };
      }
    }
  }

  return {
    agent: undefined,
    shellPrompt: false,
    clearHint: false,
    clearStarted: false,
    consecutiveShellPrompts: 0,
  };
}

const NEEDS_PANE_RE = /^\s*NEEDS PANE:\s*([a-z0-9][a-z0-9-]{0,47})\s*$/i;

/**
 * Detect the fixed delegation protocol marker line `NEEDS PANE: <agent>`.
 * @param {string[]} rows
 * @returns {string | null}
 */
export function detectNeedsPaneMarker(rows) {
  for (let i = rows.length - 1; i >= 0; i -= 1) {
    const match = NEEDS_PANE_RE.exec(rows[i] ?? '');
    if (match) return match[1].toLowerCase();
  }
  return null;
}

/** @type {RegExp[]} */
export const DEFAULT_NEEDS_YOU_PATTERNS = [
  // Jackalope's model-switch question, at the start of a row (TUI bullets allowed), any agent.
  /^[^\w\n]{0,6}MODEL CHANGE:[^\n]*(?:\n[^\n]*){0,5}?\(yes\/no\)/m,
];

/** @type {Record<string, RegExp[]>} */
export const AGENT_NEEDS_YOU_PATTERNS = {
  claude: [
    /do you want to proceed\?/i,
    /do you want to make this edit\?/i,
    /do you trust the files in this folder\?/i,
    /is this a project you created or one you trust\?/i,
  ],
  'claude-code': [
    /do you want to proceed\?/i,
    /do you want to make this edit\?/i,
    /do you trust the files in this folder\?/i,
    /is this a project you created or one you trust\?/i,
  ],
  grok: [
    /allow this (?:edit|change|command|action|call)\?/i,
    /approve this (?:edit|change|command|action|call)\?/i,
    /do you want to (?:apply|allow|approve) /i,
    /permission required/i,
  ],
  codex: [
    /would you like to (?:run the following command|make the following edits)\?/i,
    /do you trust the contents of this directory\?/i,
    /approve (?:this )?(?:command|patch|edit|action)\?/i,
  ],
  agy: [
    /do you trust this workspace\?/i,
    /approve tool call:/i,
    /allow this command\?/i,
  ],
  gemini: [
    /do you trust this (?:folder|workspace|directory)\?/i,
    /allow execution of/i,
  ],
};

/**
 * Check whether terminal prompt text matches built-in approval/feedback prompts,
 * per-agent prompts, or manifest-supplied needsYouPatterns.
 * @param {string} text
 * @param {{ agent?: string, attentionPattern?: RegExp | null, agentPatterns?: Array<RegExp | string> }} [options]
 * @returns {boolean}
 */
const MODEL_CHANGE_RE = /^[^\w\n]{0,6}MODEL CHANGE:[^\n]*(?:\n[^\n]*){0,5}?\(yes\/no\)/m;

/** @param {string} text @returns {string} */
export function extractModelChangePrompt(text) {
  const match = MODEL_CHANGE_RE.exec(String(text ?? ''));
  return match ? match[0].replace(/\s+/g, ' ').trim() : '';
}

/** An answered MODEL CHANGE stays quiet until a different question appears. @param {string} text @param {string} [answered] */
export function modelChangeStillOpen(text, answered) {
  const current = extractModelChangePrompt(text);
  if (!current) return false;
  return current !== String(answered ?? '').replace(/\s+/g, ' ').trim();
}

/** @param {string} text */
export function stripModelChangePrompt(text) {
  return String(text ?? '').replace(MODEL_CHANGE_RE, '');
}

/**
 * @param {string} text
 * @param {{ agent?: string, attentionPattern?: RegExp | null, agentPatterns?: RegExp[] }} [options]
 */
export function matchesNeedsYouPrompt(text, { agent, attentionPattern = null, agentPatterns = [] } = {}) {
  if (typeof text !== 'string' || !text.trim()) return false;
  for (const pattern of DEFAULT_NEEDS_YOU_PATTERNS) {
    if (pattern.test(text)) return true;
  }
  if (agent && Object.hasOwn(AGENT_NEEDS_YOU_PATTERNS, agent)) {
    for (const pattern of AGENT_NEEDS_YOU_PATTERNS[agent]) {
      if (pattern.test(text)) return true;
    }
  }
  if (attentionPattern && attentionPattern.test(text)) return true;
  for (const entry of agentPatterns) {
    if (!entry) continue;
    try {
      const regex = entry instanceof RegExp ? entry : new RegExp(entry, 'i');
      if (regex.test(text)) return true;
    } catch {
      // Ignore invalid regex strings defensively.
    }
  }
  return false;
}

/**
 * Stable id for the current needs-you episode so an answered prompt stays quiet
 * until the question (or a working stretch) changes.
 * @param {{ hostState?: string | null, fallbackNeedsYou?: boolean, modelChangeOpen?: boolean, tail?: string }} input
 */
export function attentionPromptKey({ hostState = null, fallbackNeedsYou = false, modelChangeOpen = false, tail = '' } = {}) {
  // Words only: a marker on another choice or a running clock does not make it another question.
  const body = String(tail ?? '').replace(/\b\d+(?:\.\d+)?\s?(?:ms|[smh])\b|\b\d+(?::\d\d)+\b/g, ' ').replace(/[^\p{L}\p{N}]+/gu, ' ').trim().slice(-400);
  if (hostState === 'blocked') return `blocked:${body}`;
  if (modelChangeOpen) return `change:${body}`;
  if (fallbackNeedsYou || (hostState == null && body)) return `need:${body}`;
  return body;
}

/** The host can keep saying "blocked" for a moment after an answer, while the screen already changes. */
export const ANSWER_SETTLE_MS = 2500;
/** On a busy PC that lasts longer, so with no question to be seen the light waits longer too. */
export const ANSWER_QUIET_MS = 8000;

/**
 * How the person last used the prompt, while that still matters.
 * @param {{ kind: 'answer' | 'move' | null, at: number }} touch
 * @param {{ now: number, asking?: boolean }} options `asking`: a known kind of question is on the screen.
 */
export function recentTouch(touch, { now, asking = false }) {
  const limit = touch.kind === 'answer' && !asking ? ANSWER_QUIET_MS : ANSWER_SETTLE_MS;
  return now - touch.at < limit ? touch.kind : null;
}

/**
 * What input to an open prompt means: an answer, moving about in it, or a report the terminal sends by itself.
 * @param {string} data
 * @returns {'answer' | 'move' | 'report'}
 */
export function promptInputKind(data) {
  if (/^\x1b(?:\[[?>]?[\d;]*[IOcRn]$|[\]P])/.test(data)) return 'report';
  return /[\r\n]/.test(data) || /^(?:[ynap\d]|\x1b)$/i.test(data) ? 'answer' : 'move';
}

/**
 * Host `hc get` status.state is the main glow signal.
 * Regex is only used when the host reports no status, or for MODEL CHANGE when done.
 * Attention is on only while a prompt is pending; it clears as soon as the host or the screen stops showing one.
 * A new promptKey after acknowledge starts a fresh glow even if host stayed blocked.
 * @param {{
 *   hostState?: string | null,
 *   fallbackNeedsYou?: boolean,
 *   modelChangeOpen?: boolean,
 *   processing?: boolean,
 *   promptKey?: string,
 *   touched?: 'answer' | 'move' | null,
 *   previous?: { attention?: boolean, seen?: boolean, acknowledgedKey?: string },
 * }} input `touched` is how the person just used the prompt, see recentTouch.
 */
export function nextAttentionState({
  hostState = null,
  fallbackNeedsYou = false,
  modelChangeOpen = false,
  processing = false,
  promptKey = '',
  touched = null,
  previous = {},
} = {}) {
  const prev = {
    attention: Boolean(previous.attention),
    seen: Boolean(previous.seen),
    acknowledgedKey: String(previous.acknowledgedKey ?? ''),
  };
  if (hostState === 'working' || (hostState == null && processing)) {
    return { attention: false, seen: false, acknowledgedKey: '' };
  }
  const wants = hostState === 'blocked'
    || (hostState == null && (fallbackNeedsYou || modelChangeOpen))
    || (hostState === 'done' && modelChangeOpen);
  const sameEpisode = Boolean(promptKey) && promptKey === prev.acknowledgedKey;
  if (wants) {
    // Never light up again while it is being answered. Moving about only redraws the same question, so that
    // counts as seen; after an answer, whatever is still asked once the screen settles is a new question.
    if (touched) return { ...prev, acknowledgedKey: touched === 'move' && prev.seen ? promptKey : prev.acknowledgedKey };
    if (sameEpisode) return { attention: true, seen: true, acknowledgedKey: promptKey };
    if (prev.seen && !promptKey && !prev.acknowledgedKey) {
      return { attention: true, seen: true, acknowledgedKey: '' };
    }
    return { attention: true, seen: false, acknowledgedKey: prev.acknowledgedKey };
  }
  return { attention: false, seen: prev.seen, acknowledgedKey: prev.acknowledgedKey };
}

/**
 * Moving glow follows needs-you only; a red context meter must not set it.
 * @param {{ agent?: string | null, attention?: boolean, hostStatus?: { state?: string } } | null | undefined} state
 */
export function paneNeedsAttentionGlow(state) {
  // Only agents report "blocked", so it counts even when the pane's agent was not recognized (started by a script, say).
  return Boolean(state?.attention && (state.agent || state.hostStatus?.state === 'blocked'));
}

export const DEFAULT_STALL_THRESHOLD_MS = 90_000;
export const DEFAULT_STALL_AFTER_NUDGE_MS = 60_000;

/**
 * Decide whether a silent agent terminal pane needs a nudge or is stalled.
 *
 * @param {{
 *   now: number,
 *   lastOutputAt: number,
 *   hasApprovalPrompt: boolean,
 *   taskOpen: boolean,
 *   nudgedAt: number,
 *   thresholdMs?: number,
 *   stalledAfterNudgeMs?: number,
 * }} input
 * @returns {'none' | 'nudge' | 'stalled'}
 */
export function stallDecision({
  now,
  lastOutputAt,
  hasApprovalPrompt,
  taskOpen,
  nudgedAt,
  thresholdMs = DEFAULT_STALL_THRESHOLD_MS,
  stalledAfterNudgeMs = DEFAULT_STALL_AFTER_NUDGE_MS,
}) {
  if (hasApprovalPrompt || !taskOpen) return 'none';
  if (!Number.isFinite(now) || !Number.isFinite(lastOutputAt) || lastOutputAt <= 0) return 'none';
  if (nudgedAt && nudgedAt > lastOutputAt) {
    return now - nudgedAt >= stalledAfterNudgeMs ? 'stalled' : 'none';
  }
  if (now - lastOutputAt >= thresholdMs) return 'nudge';
  return 'none';
}

export const BUSY_STREAK_MS = 2000;
export const BUSY_GAP_MS = 1500;
export const BUSY_INDICATOR_FRESH_MS = 3000;
export const REALERT_QUIET_MS = 30_000;

/**
 * Extend or restart the run of back-to-back output. A lone redraw (resize, focus, status line) never becomes a run.
 * @param {{ start: number, last: number }} streak
 * @param {number} outputAt
 */
export function nextOutputStreak(streak, outputAt) {
  if (!(outputAt > streak.last)) return streak;
  return { start: outputAt - streak.last > BUSY_GAP_MS ? outputAt : streak.start, last: outputAt };
}

/**
 * Processing means fresh output plus a busy indicator, or output sustained long enough to be real work.
 * An indicator left on a silent screen does not count.
 * @param {{ now: number, streak: { start: number, last: number }, indicator: boolean }} input
 */
export function isAgentProcessing({ now, streak, indicator }) {
  if (!streak.last) return false;
  const quiet = now - streak.last;
  if (indicator) return quiet < BUSY_INDICATOR_FRESH_MS;
  return quiet < BUSY_GAP_MS && streak.last - streak.start >= BUSY_STREAK_MS;
}

/**
 * A prompt that flickers out and back during a redraw must not flash again.
 * @param {{ now: number, alertedAt: number, lastInputAt: number }} input
 */
export function shouldAlertNeedsYou({ now, alertedAt, lastInputAt }) {
  return !alertedAt || lastInputAt > alertedAt || now - alertedAt >= REALERT_QUIET_MS;
}
