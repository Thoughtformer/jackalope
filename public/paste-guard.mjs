// @ts-check

const RISKY_PATTERNS = [
  { label: 'Piped remote download to shell', regex: /\b(?:curl|wget)\b[^\r\n|]*\|\s*(?:sh|bash|zsh|pwsh|powershell|iex|invoke-expression)\b/i },
  { label: 'Dynamic code execution (Invoke-Expression / iex)', regex: /(?:^|[\s;|&(])(?:iex|invoke-expression)\b/i },
  { label: 'Recursive force delete (rm -rf)', regex: /\brm\s+(?:-[a-z]*r[a-z]*f|-[a-z]*f[a-z]*r|-[a-z]*r\s+-[a-z]*f|-[a-z]*f\s+-[a-z]*r)\b/i },
  { label: 'Recursive force delete (Remove-Item -Recurse -Force)', regex: /\bremove-item\b[^\r\n]*(?:-recurse\b[^\r\n]*-force\b|-force\b[^\r\n]*-recurse\b)/i },
  { label: 'Recursive delete (del /s)', regex: /\bdel\b[^\r\n]*\/s\b/i },
  { label: 'Disk format command', regex: /(?:^|[\s;|&])format\s+[a-z]:/i },
  { label: 'Force git push', regex: /\bgit\s+push\b[^\r\n]*(?:--force(?:-with-lease)?|\s-f(?:\s|$))/i },
  { label: 'Hard git reset', regex: /\bgit\s+reset\b[^\r\n]*--hard\b/i },
];

export const DEFAULT_LINE_THRESHOLD = 6;

/**
 * CLI launch flags that disable or bypass agent permission checks.
 * Note: modes toggled interactively inside an agent's TUI after launch cannot be detected here.
 */
export const PERMISSION_BYPASS_FLAGS = Object.freeze([
  '--dangerously-skip-permissions',
  '--allow-dangerously-skip-permissions',
  '--dangerously-bypass-approvals-and-sandbox',
  '--disable-approval',
  '--disable-sandbox',
  '--yolo',
  '--full-auto',
  '--skip-trust',
]);

/**
 * Pure check whether a shell command line contains a permission-bypass launch flag.
 * @param {string} command
 * @returns {boolean}
 */
export function hasPermissionBypassFlag(command) {
  if (typeof command !== 'string' || !command) return false;
  if (/(?:^|\s)--approval-mode(?:=|\s+)['"]?never['"]?(?=\s|$)/i.test(command)) return true;
  const tokens = command.trim().split(/\s+/);
  return tokens.some((tok) => {
    const flag = tok.replace(/^['"]+|['"]+$/g, '').split('=')[0].toLowerCase();
    return PERMISSION_BYPASS_FLAGS.includes(flag);
  });
}

/** @returns {boolean} */
export function showPermissionBypassBadge() {
  return localStorage.getItem('jackalope-show-permission-bypass-badge') !== 'false';
}

/**
 * Pure analysis of pasted terminal text.
 * Never returns or echoes secret values — only kind labels and reason strings.
 * @param {string} text
 * @param {{
 *   hasAgent?: boolean,
 *   lineThreshold?: number,
 *   secretKinds?: string[],
 *   warnSecrets?: boolean,
 *   warnRisky?: boolean,
 * }} [opts]
 * @returns {{ secrets: string[], risky: string[], lines: number }}
 */
export function analyzePaste(text, {
  hasAgent = false,
  lineThreshold = DEFAULT_LINE_THRESHOLD,
  secretKinds = [],
  warnSecrets = true,
  warnRisky = true,
} = {}) {
  if (typeof text !== 'string' || !text) return { secrets: [], risky: [], lines: 0 };
  const lines = text.split(/\r\n|\r|\n/).length;
  const secrets = warnSecrets ? [...new Set(secretKinds.filter((k) => typeof k === 'string' && k))] : [];
  /** @type {string[]} */
  const risky = [];
  if (warnRisky) {
    for (const rule of RISKY_PATTERNS) {
      if (rule.regex.test(text)) risky.push(rule.label);
    }
    const threshold = Number.isFinite(lineThreshold) && lineThreshold >= 2 ? Math.floor(lineThreshold) : DEFAULT_LINE_THRESHOLD;
    if (!hasAgent && lines > threshold) {
      risky.push(`Multi-line paste (${lines} lines into a shell)`);
    }
  }
  return { secrets, risky, lines };
}

/** @returns {{ warnSecrets: boolean, warnRisky: boolean, lineThreshold: number }} */
export function readPasteGuardSettings() {
  const warnSecrets = localStorage.getItem('jackalope-warn-secret-paste') !== 'false';
  const warnRisky = localStorage.getItem('jackalope-warn-risky-paste') !== 'false';
  const rawThreshold = Number(localStorage.getItem('jackalope-risky-paste-lines'));
  const lineThreshold = Number.isInteger(rawThreshold) && rawThreshold >= 2 && rawThreshold <= 100
    ? rawThreshold
    : DEFAULT_LINE_THRESHOLD;
  return { warnSecrets, warnRisky, lineThreshold };
}

/** @type {HTMLDialogElement | undefined} */
let pasteGuardDialog;

/**
 * Show an in-app confirmation modal for secret or risky pastes.
 * Never displays any secret text — only secret kinds and risk reasons via textContent.
 * @param {{ secrets: string[], risky: string[], lines: number }} analysis
 * @returns {Promise<boolean>}
 */
export function confirmRiskyPaste({ secrets, risky }) {
  return new Promise((resolve) => {
    if (!pasteGuardDialog) {
      pasteGuardDialog = document.createElement('dialog');
      pasteGuardDialog.className = 'routing-prompt paste-guard-dialog';
      document.body.append(pasteGuardDialog);
    }
    const dialog = pasteGuardDialog;
    dialog.replaceChildren();
    const title = document.createElement('h3');
    title.textContent = secrets.length ? 'Potential secret detected in paste' : 'Confirm risky terminal paste';
    const list = document.createElement('ul');
    list.className = 'paste-guard-reasons';
    for (const kind of secrets) {
      const li = document.createElement('li');
      li.textContent = `Secret detected (${kind}) — value hidden`;
      list.append(li);
    }
    for (const reason of risky) {
      const li = document.createElement('li');
      li.textContent = reason;
      list.append(li);
    }
    const actions = document.createElement('div');
    actions.className = 'row';
    /** @param {boolean} ok */
    const finish = (ok) => {
      if (dialog.open) dialog.close();
      resolve(ok);
    };
    const pasteBtn = document.createElement('button');
    pasteBtn.type = 'button';
    pasteBtn.textContent = 'Paste anyway';
    pasteBtn.addEventListener('click', () => finish(true));
    const cancelBtn = document.createElement('button');
    cancelBtn.type = 'button';
    cancelBtn.className = 'primary';
    cancelBtn.textContent = 'Cancel';
    cancelBtn.addEventListener('click', () => finish(false));
    actions.append(pasteBtn, cancelBtn);
    dialog.append(title, list, actions);
    dialog.oncancel = (event) => { event.preventDefault(); finish(false); };
    dialog.showModal();
    cancelBtn.focus();
  });
}
