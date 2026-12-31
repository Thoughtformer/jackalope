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
const RULE_ONLY_LINE = /^[─━═╌╍┄┅┈┉╭╮╯╰┌┐└┘├┤┬┴┼│┃╔╗╚╝╠╣╦╩╬_\-=~*+.\s]+$/;
const BOX_FRAME_LINE = /^[│┃║]\s*(.*?)\s*[│┃║]$/;
const PROMPT_ONLY_LINE = /^(?:[❯›>$%]+|>>>|\.\.\.|[a-z0-9_.-]{1,28}>|You:|User:|Human:)\s*$/i;
const ACTIVE_INPUT_PROMPT_LINE = /^(?:[❯›>$%]|>>>|[a-z0-9_.-]{1,28}>|You:|User:|Human:)\s+/i;
const SUBMITTED_USER_PROMPT_LINE = /^(?:[❯›]|>>>|You:|User:|Human:|Prompt:)\s+(.+)$/i;
const SHELL_PROMPT_LINE = /^(?:PS\s+[A-Za-z]:\\[^>]*>|[A-Za-z]:\\[^>]*>)\s*.*$/;
const LEADING_SPINNER_RE = /^[⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏◐◓◑◒◴◷◶◵⣾⣽⣻⢿⡿⣟⣯⣷✻✶✸✹✺✢✳∗⏳🔄]+\s*/u;
const TRANSIENT_SPINNER_TEXT_RE = /^(?:thinking|working|generating|processing|loading(?:\s+model)?|connecting|please\s+wait|waiting\s+for\s+response)(?:\.{0,3}|…)?(?:\s*\([^)]*\))?$/i;
const PROGRESS_BAR_LINE_RE = /^(?:\[[=#>-]+\s*\]\s*\d{1,3}%.*|\d{1,3}%\s*\|[█▉▊▋▌▍▎▏░▒▓\s]+\|.*|[█▓▒░]{4,}\s*\d{1,3}%.*)$/;
const TUI_CHROME_FOOTER_RE = /^(?:\?\s+for\s+shortcuts\b.*|.*?\bctrl\+[a-z]\s+to\s+(?:exit|quit|cancel|interrupt|close)\b.*|^(?:esc|q)\s+to\s+(?:cancel|quit|exit|interrupt)\b.*|shift\+tab\s+to\b.*)$/i;
const LEADING_BULLET = /^[●•▪◦◆▸▹►]\s+/;
const UNREADABLE_REASON_RE = /unreadable|could not (?:be )?(?:read|decoded?|parsed?|opened?)|cannot (?:be )?(?:read|decoded?|parsed?|opened?)|unable to (?:read|decode|parse|open)|corrupt(?:ed)?|damaged|malformed|invalid .*record|failed to (?:read|decode|parse|open)|permission denied|access is denied/i;
const MUSE_THINKING_RE = /^(?:[⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏◐◓◑◒◴◷◶◵⣾⣽⣻⢿⡿⣟⣯⣷✻✶✸✹✺✢✳∗⏳🔄*·•]\s*)?(?:Muse\s+is\s+thinking|Thinking)(?:\.{0,3}|…)?(?:\s*\([^)]*\))?\s*$/iu;
const MUSE_REPLY_RE = /^(?:[●•]\s*)?(?:Muse(?:\s+AI)?|MUSE-AI-REPLY)\s*:\s*(.*)$/i;
const MUSE_CHROME_RE = /^(?:muse-cli(?:\.(?:exe|cmd))?\b.*|&\s+['"]?.*muse-cli.*|muse\.ai\s*\(.*\)|welcome\s+to\s+muse\b.*|type\s+(?:\/exit|'exit'|"exit"|quit|ctrl\+c)\b.*|connected\s+(?:to|as)\b.*)$/i;
const MUSE_NON_SPEAKER_RE = /^(?:Muse(?:\s+AI)?|MUSE-AI-REPLY|https?|ftp|file|mailto|Error|Exception|Warning|Info|Note|Tip|Hint|Summary|Result|Output|Usage|Example|Todo|Context|Source|Sources|Ref|References|Step\s+\d+|Phase\s+\d+)$/i;
const MUSE_ERROR_LINE_RE = /^(?:Error|Exception|Authentication\s+(?:error|failed)|Session\s+expired|Connection\s+(?:error|failed)|Failed\s+to\b)\s*:?\s*(.*)$/i;
const POLL_MS = 1000;
const MAX_FALLBACK_LINES = 60;
// Status lines that agent apps keep under their input box.
const STATUS_BAR_RE = /^(?:\[[^\]]+\]\s*\|.*\bused\s+\d+%.*|[▸▶⏵]{1,2}.*\bon\b.*|.*\bfor shortcuts\b.*|.*↓ to manage.*)$/i;
// Welcome art, empty input boxes, notices and footers that an idle agent app leaves on screen.
const IDLE_SCREEN_RE = /[▀▄]{2,}|^┃|^>_ |^[›❯>]\s*(?:Ask \w+ to do anything|Accept-edits mode)|\besc to dismiss\b|^Local\s+ctrl\+|\s·\s[A-Za-z]:\\|^ctx \d+%|Shift\+Tab:|^╰|^╭/;
// Codex dot: `22:36 dot │ text`, continued on `│ text` rows.
const DOT_TURN_RE = /^\s*(\d{1,2}:\d{2})\s+(\S+)\s+│\s?(.*)$/;
const DOT_MORE_RE = /^\s*│\s?(.*)$/;
// muse.ai full screen: `You  ·  11:12 PM` above each message.
const MUSE_HEAD_RE = /^(?:◆\s*)?([^·│]{1,30}?)\s+·\s+(\d{1,2}:\d{2}(?:\s*[AP]M)?)$/;
const MAX_SCAN_PHYSICAL_ROWS = 240;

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
  if (id === 'muse' || id === 'muse-code') return 'theme-0';
  if (id === 'muse-cli' || id === 'ollama') return 'theme-1';
  if (id === 'gemini' || id === 'gemini-cli' || id === 'lmstudio' || id === 'lm-studio') return 'theme-2';
  if (id === 'aider') return 'theme-3';
  let hash = 0;
  for (let i = 0; i < id.length; i += 1) hash = ((hash * 31) + id.charCodeAt(i)) >>> 0;
  return `theme-${hash % 4}`;
}

/**
 * True when `tool.sessionFeed` reported an existing record that could not be read or decoded.
 * @param {unknown} reason
 * @returns {boolean}
 */
export function isUnreadableReason(reason) {
  const text = String(reason ?? '').trim();
  return Boolean(text && UNREADABLE_REASON_RE.test(text));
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

// Plain wording for shell commands: [pattern, finished, in progress]. Unmatched commands stay as written.
const COMMAND_WORDING = [
  [/^(?:node --test|(?:npm|pnpm|yarn)(?: run)? test|pytest|python3? -m pytest|cargo test|go test|(?:npx )?(?:vitest|jest))\b/i, 'Ran the tests', 'Running the tests'],
  [/^git (?:status|diff)\b/i, 'Checked what changed', 'Checking what changed'],
  [/^git (?:log|show|blame)\b/i, 'Looked at the history', 'Looking at the history'],
  [/^git add\b/i, 'Staged changes', 'Staging changes'],
  [/^git commit\b/i, 'Saved a commit', 'Saving a commit'],
  [/^git push\b/i, 'Pushed the work', 'Pushing the work'],
  [/^git (?:pull|fetch)\b/i, 'Got the latest changes', 'Getting the latest changes'],
  [/^git (?:switch|checkout)\b/i, 'Switched branch', 'Switching branch'],
  [/^(?:(?:npm|pnpm|yarn) (?:install|ci|add)|pip3? install|winget install)\b/i, 'Installed packages', 'Installing packages'],
  [/^(?:(?:npm|pnpm|yarn) run build|cargo build|dotnet build)\b|\bbuild\.ps1\b/i, 'Built the project', 'Building the project'],
  [/^(?:npx )?tsc\b/i, 'Checked the types', 'Checking the types'],
  [/^(?:npm|pnpm|yarn) start\b/i, 'Started the app', 'Starting the app'],
  [/^(?:rg|grep|findstr|Select-String)\b/i, 'Searched the files', 'Searching the files'],
  [/^(?:ls|dir|Get-ChildItem)\b/i, 'Listed files', 'Listing files'],
  [/^cat >/i, 'Wrote a file', 'Writing a file'],
  [/^(?:cat|head|tail|type|Get-Content|sed -n)\b/i, 'Looked at a file', 'Looking at a file'],
  [/^(?:rm|del|Remove-Item)\b/i, 'Deleted files', 'Deleting files'],
  [/^(?:mkdir|New-Item)\b/i, 'Created a folder or file', 'Creating a folder or file'],
  [/^(?:curl|Invoke-WebRequest|Invoke-RestMethod)\b/i, 'Fetched from the web', 'Fetching from the web'],
  [/^hc send\b/i, 'Sent a message to a teammate', 'Sending a message to a teammate'],
  [/^hc read\b/i, 'Checked on a teammate', 'Checking on a teammate'],
  [/^hc wait\b/i, 'Waited for a teammate', 'Waiting for a teammate'],
  [/^(?:node|python3?|py|pwsh|bash) (?:-\S+ )*-(?:e|c|-eval|-input-type=\S+)(?:\s|$)|^a script$/i, 'Ran a short script', 'Running a short script'],
];

/** @param {string} outcome */
function plainOutcome(outcome) {
  const passed = /^(\d+) passed$/.exec(outcome);
  if (passed) return passed[1] === '1' ? 'it passed' : `all ${passed[1]} passed`;
  const exit = /^exit (\d+)$/.exec(outcome);
  return exit ? `it failed (error ${exit[1]})` : outcome;
}

/**
 * Reword one action line into plain English by fixed rules. The full command or path stays in the detail.
 * @param {string} line
 * @param {string | null | undefined} state
 */
function plainLine(line, state) {
  const [, body = line, outcome] = /^(.*?)(?: — (\d+ (?:passed|failed)(?:, \d+ (?:passed|failed))?|exit \d+))?$/.exec(line) ?? [];
  let text = body;
  const command = /^(?:Ran|Run) (.+?)(?: \+(\d+) more)?$/.exec(body);
  const file = /^(Read|Reading|Edit|Edited|Editing) (\S*[\\/]\S+)( \(\+\d+ more\))?$/.exec(body);
  if (command?.[1]) {
    const wording = COMMAND_WORDING.find(([pattern]) => /** @type {RegExp} */ (pattern).test(command[1]));
    if (wording) {
      text = String(wording[state === 'done' || state === 'failed' ? 1 : 2]);
      if (command[2]) text += `, plus ${command[2]} more ${command[2] === '1' ? 'step' : 'steps'}`;
    }
  } else if (file) {
    text = `${file[1]} ${file[2].split(/[\\/]/).pop()}${file[3] ?? ''}`;
  }
  return outcome ? `${text}: ${plainOutcome(outcome)}` : text;
}

/**
 * Fold a run of finished file reads into one line.
 * @param {Array<any>} items
 */
export function foldReads(items) {
  /** @type {Array<any>} */
  const folded = [];
  /** @type {Array<{ bullet: any, line: string }>} */
  let run = [];
  const flush = () => {
    if (run.length > 1) {
      const last = run[run.length - 1].bullet;
      folded.push({
        id: `reads-${run[0].bullet.id}`,
        kind: 'read-group',
        title: `Looked through ${run.length} files`,
        detail: run.map((r) => r.line).join('\n'),
        anchor: last.anchor,
        state: 'done',
      });
    } else if (run.length) folded.push(run[0].bullet);
    run = [];
  };
  for (const bullet of items) {
    const line = bullet.kind === 'terminal' ? '' : rawBulletLine(bullet);
    if (bullet.state !== 'failed' && bullet.state !== 'running' && /^Read \S+$/.test(line)) {
      run.push({ bullet, line });
      continue;
    }
    flush();
    folded.push(bullet);
  }
  flush();
  return folded;
}

/**
 * Format one short plain-English action line for a bullet (never raw tool names).
 * @param {{ id?: string, kind?: string, title?: string, detail?: string, output?: string, anchor?: string, state?: 'running' | 'done' | 'failed' | null }} bullet
 * @returns {string}
 */
export function formatBulletLine(bullet) {
  const line = rawBulletLine(bullet);
  if (bullet?.kind === 'terminal' || bullet?.kind === 'prompt') return line;
  return plainLine(line, bullet?.state);
}

/** The line before rewording; terminal scrollback search needs the original command and path.
 * @param {{ id?: string, kind?: string, title?: string, detail?: string, output?: string, anchor?: string, state?: 'running' | 'done' | 'failed' | null }} bullet
 * @returns {string}
 */
function rawBulletLine(bullet) {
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
 * Unwrap `<hc ...>message</hc>` tags when present so pane summaries show only the message text.
 * @param {string} raw
 * @returns {string}
 */
function unwrapHcText(raw) {
  const text = String(raw ?? '');
  const matches = [...text.matchAll(/<hc\b[^>]*>([\s\S]*?)<\/hc>/gi)];
  if (matches.length > 0) {
    return matches.map((m) => m[1].trim()).filter(Boolean).join(' ');
  }
  return text.replace(/<\/?hc\b[^>]*>/gi, '').trim();
}

/**
 * Join wrapped physical xterm rows into logical lines over a bounded tail window.
 * @param {any} terminal
 * @returns {{ lines: Array<{ startRow: number, endRow: number, text: string }>, cursorRow: number }}
 */
function readLogicalTerminalLines(terminal) {
  const buf = terminal?.buffer?.active;
  if (!buf || typeof buf.length !== 'number') return { lines: [], cursorRow: -1 };
  const cursorRow = (buf.baseY ?? 0) + (buf.cursorY ?? 0);
  let start = Math.max(0, buf.length - MAX_SCAN_PHYSICAL_ROWS);
  while (start > 0 && buf.getLine(start)?.isWrapped) start -= 1;
  /** @type {Array<{ startRow: number, endRow: number, text: string }>} */
  const lines = [];
  for (let row = start; row < buf.length; row += 1) {
    const lineObj = buf.getLine(row);
    if (!lineObj) continue;
    const nextWrapped = row + 1 < buf.length && Boolean(buf.getLine(row + 1)?.isWrapped);
    const chunk = lineObj.translateToString(!nextWrapped) ?? '';
    if (row > start && lineObj.isWrapped && lines.length > 0) {
      const prev = lines[lines.length - 1];
      prev.text += chunk;
      prev.endRow = row;
    } else {
      lines.push({ startRow: row, endRow: row, text: chunk });
    }
  }
  return { lines, cursorRow };
}

/** @param {string} raw */
function unboxLine(raw) {
  const trimmed = raw.trim();
  const framed = BOX_FRAME_LINE.exec(trimmed);
  return (framed ? framed[1] : trimmed).trim();
}

/**
 * Parse `muse-cli chat` pane text locally without polling Meta's servers.
 * Recognizes `"Name: text"` / `"You: text"` user turns, multi-line `"Muse: ..."` replies (done),
 * and `"Muse is thinking..."` (running, transitioning to done/failed in place by turn id).
 * @param {Array<{ startRow: number, endRow: number, text: string }>} logicalLines
 * @param {number} cursorRow
 */
function extractMuseCliBullets(logicalLines, cursorRow) {
  /** @type {Array<{ startRow: number, endRow: number, text: string }>} */
  const cleanedLines = [];
  for (const entry of logicalLines) {
    const text = unboxLine(entry.text);
    if (!text || RULE_ONLY_LINE.test(text)) continue;
    if (SHELL_PROMPT_LINE.test(text) || MUSE_CHROME_RE.test(text)) continue;
    cleanedLines.push({ startRow: entry.startRow, endRow: entry.endRow, text });
  }

  /** @type {Array<any>} */
  const bullets = [];
  /** @type {Set<string>} */
  const knownSpeakers = new Set(['you', 'user', 'human']);
  let turnIndex = 0;
  /** @type {{ id: string, lines: string[], anchorRow: number } | null} */
  let openReply = null;
  let sawThinkingForTurn = false;

  const flushOpenReply = () => {
    if (!openReply) return;
    const joined = openReply.lines.join('\n').trim();
    const summary = firstLine(joined) || 'Muse replied';
    bullets.push({
      id: openReply.id,
      kind: 'message',
      title: summary.slice(0, 160),
      detail: (joined || summary).slice(0, 600),
      anchor: summary.slice(0, 120),
      state: 'done',
    });
    openReply = null;
  };

  for (let i = 0; i < cleanedLines.length; i += 1) {
    const { startRow, endRow, text } = cleanedLines[i];
    const onCursor = cursorRow >= startRow && cursorRow <= endRow;

    if (MUSE_THINKING_RE.test(text)) {
      flushOpenReply();
      sawThinkingForTurn = true;
      continue;
    }

    const replyMatch = MUSE_REPLY_RE.exec(text);
    if (replyMatch) {
      flushOpenReply();
      sawThinkingForTurn = false;
      const body = replyMatch[1].trim();
      openReply = {
        id: `muse-reply-${turnIndex}`,
        lines: body ? [body] : [],
        anchorRow: startRow,
      };
      continue;
    }

    // Drop empty waiting prompt (`You:` or `Name:`)
    if (/^(?:You|[A-Za-z][A-Za-z0-9_.' -]{0,30})\s*:\s*$/.test(text)) {
      flushOpenReply();
      continue;
    }

    const speakerMatch = /^([A-Za-z][A-Za-z0-9_.' -]{0,30})\s*:\s+(.+)$/.exec(text);
    if (speakerMatch) {
      const speaker = speakerMatch[1].trim();
      const message = speakerMatch[2].trim();
      const lowerSpeaker = speaker.toLowerCase();
      const validNameShape = /^[A-Za-z][A-Za-z0-9_.'-]*(?:\s+[A-Za-z][A-Za-z0-9_.'-]*){0,3}$/.test(speaker)
        && !MUSE_NON_SPEAKER_RE.test(speaker);
      const nextText = i + 1 < cleanedLines.length ? cleanedLines[i + 1].text : '';
      const followedByMuse = Boolean(nextText && (MUSE_THINKING_RE.test(nextText) || MUSE_REPLY_RE.test(nextText)));
      const isUserTurn = validNameShape && (
        knownSpeakers.has(lowerSpeaker)
        || openReply === null
        || followedByMuse
      );

      if (isUserTurn) {
        flushOpenReply();
        sawThinkingForTurn = false;
        // Skip half-typed prompt still being edited on the active cursor row
        if (onCursor && lowerSpeaker === 'you' && i === cleanedLines.length - 1) continue;
        knownSpeakers.add(lowerSpeaker);
        turnIndex += 1;
        const cleanMsg = unwrapHcText(message);
        const promptLine = firstLine(cleanMsg) || cleanMsg;
        if (promptLine) {
          bullets.push({
            id: `muse-prompt-${turnIndex}`,
            kind: 'prompt',
            title: `Prompt: ${promptLine}`.slice(0, 160),
            detail: `${speaker}: ${cleanMsg}`.slice(0, 600),
            anchor: promptLine.slice(0, 120),
            state: 'done',
          });
        }
        continue;
      }
    }

    if (openReply) {
      openReply.lines.push(text);
      continue;
    }

    if (MUSE_ERROR_LINE_RE.test(text)) {
      sawThinkingForTurn = false;
      const cleanedErr = firstLine(text) || text;
      bullets.push({
        id: `muse-reply-${turnIndex}`,
        kind: 'message',
        title: cleanedErr.slice(0, 160),
        detail: text.slice(0, 600),
        anchor: cleanedErr.slice(0, 120),
        state: 'failed',
      });
      continue;
    }
  }

  flushOpenReply();

  if (sawThinkingForTurn) {
    bullets.push({
      id: `muse-reply-${turnIndex}`,
      kind: 'message',
      title: 'Muse is thinking...',
      detail: 'Muse is thinking...',
      anchor: 'Muse is thinking',
      state: 'running',
    });
  }

  return bullets.slice(-MAX_FALLBACK_LINES);
}

/** @param {Array<{ who: string, time: string, lines: string[], row: number }>} turns */
function turnBullets(turns) {
  const seen = new Map();
  return turns.map((turn) => {
    const text = unwrapHcText(turn.lines.join(' ').replace(/\s+/g, ' ').trim());
    const key = `turn-${turn.who}-${turn.time}-${text.slice(0, 40)}`;
    seen.set(key, (seen.get(key) ?? 0) + 1);
    return {
      id: `${key}#${seen.get(key)}`,
      kind: /^you$/i.test(turn.who) ? 'prompt' : 'terminal',
      title: `${turn.time} ${turn.who}: ${text}`.slice(0, 160),
      detail: text.slice(0, 600),
      anchor: (turn.lines[0] ?? '').trim().slice(0, 120),
      state: null,
    };
  }).filter((bullet) => bullet.detail).slice(-MAX_FALLBACK_LINES);
}

/** @param {Array<{ startRow: number, text: string }>} logicalLines */
function extractDotBullets(logicalLines) {
  /** @type {Array<{ time: string, who: string, lines: string[], row: number }>} */
  const turns = [];
  /** @type {{ time: string, who: string, lines: string[], row: number } | null} */
  let open = null;
  for (const { startRow, text } of logicalLines) {
    const head = DOT_TURN_RE.exec(text);
    if (head) {
      open = { time: head[1], who: head[2], lines: [head[3]], row: startRow };
      turns.push(open);
      continue;
    }
    const more = open && DOT_MORE_RE.exec(text);
    if (!more) open = null;
    else if (!/^Read \d{1,2}:\d{2}$/.test(more[1].trim())) open?.lines.push(more[1]);
  }
  return turnBullets(turns);
}

/**
 * A full-screen app's side menu sits left of a divider; drop it so only the conversation is read.
 * @param {Array<{ startRow: number, endRow: number, text: string }>} logicalLines
 */
function stripSidebar(logicalLines) {
  const columns = new Map();
  for (const { text } of logicalLines) {
    const at = text.indexOf('│');
    if (at > 0) columns.set(at, (columns.get(at) ?? 0) + 1);
  }
  const [divider, rows] = [...columns].sort((a, b) => b[1] - a[1])[0] ?? [-1, 0];
  if (divider < 16 || divider > 60 || rows <= logicalLines.length / 2) return logicalLines;
  return logicalLines.map((line) => (/[│┃]/.test(line.text[divider] ?? '') ? { ...line, text: line.text.slice(divider + 1) } : line));
}

/** @param {Array<{ startRow: number, endRow: number, text: string }>} logicalLines */
function extractMuseScreenBullets(logicalLines) {
  /** @type {Array<{ time: string, who: string, lines: string[], row: number }>} */
  const turns = [];
  /** @type {{ time: string, who: string, lines: string[], row: number } | null} */
  let open = null;
  for (const { startRow, text } of stripSidebar(logicalLines)) {
    const line = text.replace(/[▄▀█▐▌\s]+$/, '').trim();
    const head = MUSE_HEAD_RE.exec(line);
    if (head) {
      open = { who: head[1].trim(), time: head[2], lines: [], row: startRow };
      turns.push(open);
    } else if (line.startsWith('┃') || /^\/ Commands\b|Ctrl\+K\s+Command palette|^Message your\b/.test(line)) open = null;
    else if (open && line && !RULE_ONLY_LINE.test(line)) open.lines.push(line.replace(/^│\s*/, ''));
  }
  return turnBullets(turns);
}

/**
 * Cleaned-up terminal summary for custom CLI agents or any agent without a session record:
 * drops prompts, borders, spinners, progress bars, and shortcut footers without guessing step state.
 * @param {Array<{ startRow: number, endRow: number, text: string }>} logicalLines
 * @param {number} cursorRow
 */
function extractCleanedTerminalBullets(logicalLines, cursorRow) {
  /** @type {Array<any>} */
  const collected = [];
  // The row the last bullet ended on, so an app's own word wrapping does not split a sentence.
  let lastRow = -2;
  for (const { startRow, endRow, text: rawRow } of stripSidebar(logicalLines)) {
    const unboxed = unboxLine(rawRow);
    if (!unboxed || RULE_ONLY_LINE.test(unboxed) || STATUS_BAR_RE.test(unboxed) || IDLE_SCREEN_RE.test(unboxed)) continue;
    if (SHELL_PROMPT_LINE.test(unboxed) || PROMPT_ONLY_LINE.test(unboxed)) continue;
    if (TUI_CHROME_FOOTER_RE.test(unboxed) || PROGRESS_BAR_LINE_RE.test(unboxed)) continue;

    const onCursor = cursorRow >= startRow && cursorRow <= endRow;
    if (onCursor && ACTIVE_INPUT_PROMPT_LINE.test(unboxed)) continue;

    const withoutSpinner = unboxed.replace(LEADING_SPINNER_RE, '').trim();
    if (!withoutSpinner || RULE_ONLY_LINE.test(withoutSpinner) || PROMPT_ONLY_LINE.test(withoutSpinner)) continue;
    if (TRANSIENT_SPINNER_TEXT_RE.test(withoutSpinner) || PROGRESS_BAR_LINE_RE.test(withoutSpinner)) continue;

    const promptMatch = !onCursor ? SUBMITTED_USER_PROMPT_LINE.exec(withoutSpinner) : null;
    if (promptMatch?.[1]) {
      const cleanMsg = unwrapHcText(promptMatch[1]);
      const line = firstLine(cleanMsg);
      if (!line) continue;
      const title = `Prompt: ${line}`.slice(0, 160);
      if (collected.length > 0 && collected[collected.length - 1].title === title) continue;
      collected.push({
        id: `term-${startRow}`,
        kind: 'prompt',
        title,
        detail: cleanMsg.slice(0, 600),
        anchor: line.slice(0, 120),
        state: null,
      });
      continue;
    }

    const cleaned = withoutSpinner.replace(LEADING_BULLET, '').replace(/\s+/g, ' ').trim();
    if (!cleaned || PROMPT_ONLY_LINE.test(cleaned) || TUI_CHROME_FOOTER_RE.test(cleaned)) continue;
    const previous = collected[collected.length - 1];
    if (previous && startRow === lastRow + 1 && /^\s{2,}/.test(rawRow) && !/^\s*[●•▪◦◆◈▸▹►⎿└❯›※-]/.test(rawRow)) {
      previous.detail = `${previous.detail} ${cleaned}`.slice(0, 600);
      previous.title = `${previous.title} ${cleaned}`.slice(0, 160);
      lastRow = endRow;
      continue;
    }
    lastRow = endRow;
    const title = cleaned.slice(0, 160);
    if (previous?.title === title) continue;
    collected.push({
      id: `term-${startRow}`,
      kind: 'terminal',
      title,
      detail: withoutSpinner.slice(0, 600),
      anchor: cleaned.slice(0, 120),
      state: null,
    });
  }
  return collected.slice(-MAX_FALLBACK_LINES);
}

/**
 * Read bounded pane-text summary bullets from xterm buffer when sessionFeed has no record bullets.
 * Uses the dedicated local `muse-cli` parser for `muse-cli`, and a cleaned-up summary (dropping
 * prompts, borders, and spinners without guessing state) for custom or unattached agents.
 * @param {any} terminal
 * @param {{ agent?: string }} [options]
 */
export function extractTerminalBullets(terminal, options = {}) {
  const { lines, cursorRow } = readLogicalTerminalLines(terminal);
  if (!lines.length) return [];
  const agentId = String(options?.agent ?? '').trim().toLowerCase();
  if (agentId === 'muse-cli') {
    const turns = extractMuseScreenBullets(lines);
    return turns.length ? turns : extractMuseCliBullets(lines, cursorRow);
  }
  if (agentId === 'codex') {
    const turns = extractDotBullets(lines);
    if (turns.length) return turns;
  }
  return extractCleanedTerminalBullets(lines, cursorRow);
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
  const line = rawBulletLine(bullet);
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
  const scopeBtn = /** @type {HTMLButtonElement} */ (element('button', '', 'summary-scope'));
  scopeBtn.type = 'button';
  let highlights = globalThis.localStorage?.getItem('jackalope.summaryScope') !== 'all';
  const paintScope = () => {
    scopeBtn.textContent = highlights ? 'Show all' : 'Highlights';
    scopeBtn.title = highlights ? 'Show every step' : 'Show only requests, changes, tests and results';
  };
  paintScope();
  scopeBtn.addEventListener('click', (event) => {
    event.stopPropagation();
    highlights = !highlights;
    globalThis.localStorage?.setItem('jackalope.summaryScope', highlights ? 'highlights' : 'all');
    paintScope();
    justOpened = true;
    void refresh();
  });
  summaryEl.append(scopeBtn, listEl, emptyEl);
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
      summaryEl.style.removeProperty('visibility');
      return;
    }
    stage.dataset.summaryOpen = 'true';
    // A waiting question can be taller than the strip, so the whole terminal shows until it is answered.
    const asking = section.hasAttribute('data-attention');
    summaryEl.style.visibility = asking ? 'hidden' : '';
    if (asking) {
      stage.style.setProperty('--summary-strip-height', `${stage.clientHeight}px`);
      output.style.setProperty('--summary-shift-y', '0px');
      return;
    }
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
      btn.append(dot);
      if (bullet.at) btn.append(element('span', new Date(bullet.at).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }), 'summary-time'));
      btn.append(lineEl, stateEl);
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
      const currentAgent = getAgent();
      try {
        const res = await post('tool.sessionFeed', { id: sessionId, view: highlights ? 'highlights' : undefined });
        if (Array.isArray(res?.bullets)) feedBullets = res.bullets;
        if (typeof res?.reason === 'string') reason = res.reason;
      } catch {}
      if (disposed || mode !== 'summary' || pane.session !== sessionId) return;
      const items = feedBullets.length > 0
        ? feedBullets
        : (isUnreadableReason(reason) ? [] : extractTerminalBullets(getTerminal(), { agent: currentAgent }));
      scopeBtn.hidden = !feedBullets.length;
      renderItems(foldReads(items), reason);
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

  const sectionObserver = new MutationObserver(() => { sync(); queueStageLayout(); });
  sectionObserver.observe(section, { attributes: true, attributeFilter: ['hidden', 'data-attention'] });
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
