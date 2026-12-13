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

/**
 * Resolve the active agent identity for a terminal pane.
 *
 * A pane keeps the identity of the agent the user (or Jackalope) started in it
 * until the terminal returns to a shell prompt. Output from `hc ls`, `hc read`,
 * or delegation commands mentioning other agents must never rename the pane.
 *
 * @param {{
 *   currentAgent?: string,
 *   startedAgent?: string,
 *   agentHint?: string,
 *   rows: string[],
 *   agentBanners: Record<string, RegExp>,
 * }} input
 * @returns {{ agent: string | undefined, shellPrompt: boolean, clearHint: boolean, clearStarted: boolean }}
 */
export function resolvePaneAgent({ currentAgent, startedAgent, agentHint, rows, agentBanners }) {
  const last = [...rows].reverse().find((row) => row.trim()) ?? '';
  const shellPrompt = isShellPromptLine(last);
  if (shellPrompt) {
    return { agent: undefined, shellPrompt: true, clearHint: true, clearStarted: true };
  }

  // Once a pane has an established agent (either explicitly started or previously detected),
  // keep that identity until the session returns to a shell prompt.
  const locked = startedAgent || currentAgent;
  if (locked) {
    return { agent: locked, shellPrompt: false, clearHint: true, clearStarted: false };
  }

  if (agentHint) {
    return { agent: agentHint, shellPrompt: false, clearHint: false, clearStarted: false };
  }

  // Only scan banners when no agent identity has been established yet.
  for (const row of rows) {
    for (const [agent, pattern] of Object.entries(agentBanners)) {
      if (pattern.test(row)) {
        return { agent, shellPrompt: false, clearHint: true, clearStarted: false };
      }
    }
  }

  return { agent: undefined, shellPrompt: false, clearHint: false, clearStarted: false };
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

/**
 * Check whether terminal prompt text matches generic or agent-specific needs-you patterns.
 * @param {string} text
 * @param {{ attentionPattern?: RegExp | null, agentPatterns?: Array<RegExp | string> }} [options]
 * @returns {boolean}
 */
export function matchesNeedsYouPrompt(text, { attentionPattern = null, agentPatterns = [] } = {}) {
  if (typeof text !== 'string' || !text.trim()) return false;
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
