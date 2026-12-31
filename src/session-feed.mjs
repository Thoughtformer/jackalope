import { closeSync, fstatSync, openSync, readdirSync, readSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { isValidConversationId } from './agent-registry.mjs';

const MAX_BYTES = 4 * 1024 * 1024;
const MAX_BULLETS = 200;
const MAX_CACHE_ENTRIES = 64;
const GROK_ROW_WINDOW = 800;

const EXPLICIT_FAILURE_RE = /^(?:Exit code:\s*[1-9]\d*|Process exited with code\s+[1-9]\d*|Command exited with code\s+[1-9]\d*|Encountered error in tool execution:|ℹ\s+fail\s+[1-9]\d*|✖\s+failing tests:|FAIL\s+\S)/im;
const NOISE_TOOL_RE = /^(?:todo_?(?:write|read|list|update)s?|update_?(?:todos?|steps|plan|tasks?|task_list)|task_?(?:create|update|list|get|output|boundary|status)|manage_?tasks?|bash_?output|kill_?shell|schedule(?:_?wakeup)?|wait(?:_for_[a-z0-9_]+)?|sleep|poll(?:_[a-z0-9_]+)?)$/i;
const NOISE_CMD_RE = /^(?:sleep|start-sleep|timeout(?:\.exe)?\s+\/t|(?:node\s+\S*jackalope\.mjs\s+)?hc(?:\.exe)?\s+wait)\b/i;
const NOISE_DESC_RE = /^(?:wait(?:ing)?(?:\s+for\b|\s+\d|\s*$)|poll(?:ing)?\s+(?:output|task|background|status|log)s?\b)/i;

const RAW_COMMAND_TOOLS = /^(?:bash|shell|shell_command|exec|terminal|run_command|exec_command|write_stdin)$/i;
const RAW_READ_TOOLS = /^(?:read|read_file|view_file|view_file_outline|view_code_item)$/i;
const RAW_EDIT_TOOLS = /^(?:edit|multi_?edit|edit_file|write|write_file|create_file|replace_file_content|multi_replace_file_content|str_replace_editor|delete_file|notebook_?edit|patch|apply_patch)$/i;
const RAW_SEARCH_TOOLS = /^(?:grep|grep_search|ripgrep|search)$/i;
const RAW_LIST_TOOLS = /^(?:glob|find|find_by_name|list|list_dir|ls)$/i;
const RAW_TASK_TOOLS = /^(?:task|agent|invoke_subagent|subagent)$/i;
const RAW_WEB_TOOLS = /^(?:webfetch|web_fetch|search_web|web_search)$/i;

/** @type {Map<string, string>} */
const filePathCache = new Map();
/** @type {Map<string, { sig: string, bullets: Array<any> }>} */
const feedResultCache = new Map();

function statSig(filePath) {
  try {
    const st = statSync(filePath);
    return `${st.size}:${st.mtimeMs}`;
  } catch {
    return '';
  }
}

function feedSignature(file, isSqlite = false) {
  const main = statSig(file);
  if (!main) return null;
  if (!isSqlite) return main;
  return `${main}|${statSig(`${file}-wal`)}|${statSig(`${file}-shm`)}`;
}

function rememberCache(key, value) {
  if (feedResultCache.has(key)) feedResultCache.delete(key);
  feedResultCache.set(key, value);
  while (feedResultCache.size > MAX_CACHE_ENTRIES) {
    const oldest = feedResultCache.keys().next().value;
    if (oldest === undefined) break;
    feedResultCache.delete(oldest);
  }
}

function findFile(directory, match, depth) {
  let entries;
  try { entries = readdirSync(directory, { withFileTypes: true }); } catch { return null; }
  entries.sort((a, b) => b.name.localeCompare(a.name, 'en', { numeric: true }));
  for (const entry of entries) {
    if (entry.isFile() && match(entry.name)) return join(directory, entry.name);
    if (entry.isDirectory() && depth > 0) {
      const found = findFile(join(directory, entry.name), match, depth - 1);
      if (found) return found;
    }
  }
  return null;
}

function resolveSessionFile(agent, conversationId, home) {
  const key = `${agent}\0${home}\0${conversationId}`;
  const cached = filePathCache.get(key);
  if (cached && statSig(cached)) return cached;
  filePathCache.delete(key);
  let file = null;
  if (agent === 'claude') file = findFile(join(home, '.claude', 'projects'), (n) => n === `${conversationId}.jsonl`, 1);
  else if (agent === 'codex') file = findFile(join(home, '.codex', 'sessions'), (n) => n.endsWith(`-${conversationId}.jsonl`), 3);
  else if (agent === 'agy') file = join(home, '.gemini', 'antigravity-cli', 'brain', conversationId, '.system_generated', 'logs', 'transcript.jsonl');
  else if (agent === 'grok') file = join(home, '.grok', 'agent-host', 'sessions', conversationId, 'session.sqlite');
  if (file && statSig(file)) {
    if (filePathCache.size >= 256) filePathCache.clear();
    filePathCache.set(key, file);
  }
  return file;
}

function readTail(file) {
  if (!file) return '';
  let fd;
  try {
    fd = openSync(file, 'r');
    const size = fstatSync(fd).size;
    const start = Math.max(0, size - MAX_BYTES);
    const buffer = Buffer.alloc(size - start);
    const count = readSync(fd, buffer, 0, buffer.length, start);
    const parts = buffer.subarray(0, count).toString('utf8').split('\n');
    if (start) parts.shift();
    return parts.join('\n');
  } catch { return ''; } finally { if (fd !== undefined) closeSync(fd); }
}

function lines(file) {
  return readTail(file).split('\n').flatMap((line) => { try { return [JSON.parse(line)]; } catch { return []; } });
}

function textOf(value) {
  if (typeof value === 'string') return value;
  if (Array.isArray(value)) return value.map(textOf).filter(Boolean).join('\n');
  if (value && typeof value === 'object') return textOf(value.text ?? value.content ?? value.output ?? '');
  return '';
}

function kindFor(name) {
  if (RAW_COMMAND_TOOLS.test(name)) return 'command';
  if (RAW_TASK_TOOLS.test(name)) return 'task';
  if (/edit|write|patch|create_file|replace_file|delete_file|notebook/i.test(name)) return 'edit';
  if (/read|view_file|view_code|search|grep|ripgrep|glob|find|list|^ls$/i.test(name)) return 'read';
  return 'tool';
}

/**
 * Strip harness/system wrappers and keep only genuine user or `<hc>` message text.
 */
export function cleanUserPrompt(raw, { isMeta = false } = {}) {
  if (isMeta) return '';
  let text = String(raw ?? '');
  if (!text.trim()) return '';

  text = text
    .replace(/(?:The following is a <SYSTEM_MESSAGE>[^\r\n]*\r?\n\s*)?<SYSTEM_MESSAGE\b[^>]*>[\s\S]*?(?:<\/SYSTEM_MESSAGE>|$)/gi, '')
    .replace(/<ADDITIONAL_METADATA\b[^>]*>[\s\S]*?(?:<\/ADDITIONAL_METADATA>|$)/gi, '')
    .replace(/<USER_SETTINGS_CHANGE\b[^>]*>[\s\S]*?(?:<\/USER_SETTINGS_CHANGE>|$)/gi, '')
    .replace(/<system-reminder\b[^>]*>[\s\S]*?(?:<\/system-reminder>|$)/gi, '')
    .replace(/<task-notification\b[^>]*>[\s\S]*?(?:<\/task-notification>|$)/gi, '')
    .replace(/<local-command-[a-z0-9_-]+\b[^>]*>[\s\S]*?(?:<\/local-command-[a-z0-9_-]+>|$)/gi, '')
    .replace(/<command-(?:name|message|args|stdout|stderr)\b[^>]*>[\s\S]*?(?:<\/command-(?:name|message|args|stdout|stderr)>|$)/gi, '')
    .replace(/<environment_context\b[^>]*>[\s\S]*?(?:<\/environment_context>|$)/gi, '')
    .replace(/<user_instructions\b[^>]*>[\s\S]*?(?:<\/user_instructions>|$)/gi, '')
    .replace(/<permissions\b[^>]*>[\s\S]*?(?:<\/permissions(?:\s+instructions)?>|$)/gi, '')
    .replace(/<collaboration_mode\b[^>]*>[\s\S]*?(?:<\/collaboration_mode>|$)/gi, '')
    .replace(/<instructions\b[^>]*>[\s\S]*?(?:<\/instructions>|$)/gi, '')
    .replace(/<user_shell_command\b[^>]*>[\s\S]*?(?:<\/user_shell_command>|$)/gi, '')
    .replace(/<turn_aborted\b[^>]*>[\s\S]*?(?:<\/turn_aborted>|$)/gi, '')
    .replace(/^#\s*AGENTS\.md instructions[^\r\n]*\r?\n?/gim, '');

  const reqMatches = [...text.matchAll(/<USER_REQUEST\b[^>]*>([\s\S]*?)<\/USER_REQUEST>/gi)];
  if (reqMatches.length > 0) {
    text = reqMatches.map((m) => m[1]).join('\n');
  } else {
    text = text.replace(/<\/?USER_REQUEST\b[^>]*>/gi, '');
  }

  // Unwrap <hc ...>...</hc> wrappers, keeping only the inner message text.
  const hcMatches = [...text.matchAll(/<hc\b[^>]*>([\s\S]*?)<\/hc>/gi)];
  if (hcMatches.length > 0) {
    text = hcMatches.map((m) => m[1].trim()).filter(Boolean).join('\n');
  } else {
    text = text.replace(/<\/?hc\b[^>]*>/gi, '');
  }

  text = text.trim();
  if (!text) return '';
  if (/^\[Request interrupted by user[^\]]*\]$/i.test(text)) return '';
  if (/^<(?:task-notification|system-reminder|local-command-|command-|environment_context|user_instructions)\b/i.test(text)) return '';
  return text;
}

/** Decode JSON-quoted or double-backslash-escaped strings (such as Agy paths). */
function unescapeJsonFragment(fragment) {
  return String(fragment ?? '').replace(/\\(["\\/bfnrt]|u[0-9a-fA-F]{4})/g, (_m, seq) => {
    if (seq[0] === 'u') return String.fromCharCode(parseInt(seq.slice(1), 16));
    return ({ '"': '"', '\\': '\\', '/': '/', b: '\b', f: '\f', n: '\n', r: '\r', t: '\t' })[seq] ?? seq;
  });
}

export function decodeEscapedString(value) {
  let s = String(value ?? '').trim();
  for (let i = 0; i < 2; i += 1) {
    if (s.length >= 2 && s.startsWith('"') && s.endsWith('"')) {
      try {
        const parsed = JSON.parse(s);
        if (typeof parsed === 'string') { s = parsed.trim(); continue; }
      } catch {
        s = unescapeJsonFragment(s.slice(1, -1)).trim();
        continue;
      }
    }
    break;
  }
  s = s.replace(/^["'`]+|["'`]+$/g, '');
  if (/\\\\/.test(s)) s = unescapeJsonFragment(s);
  s = s.replace(/^file:\/\/\/(?=[A-Za-z]:)/i, '').trim();
  return s;
}

/** Convert an absolute or escaped path into a clean forward-slash path relative to `workspace`. */
export function formatWorkspacePath(rawPath, workspace) {
  const decoded = decodeEscapedString(rawPath);
  if (!decoded) return '';
  const looksWinAbs = /^[A-Za-z]:[\\/]/.test(decoded);
  const looksPosixAbs = decoded.startsWith('/') && !decoded.startsWith('//');
  if (workspace && (looksWinAbs || looksPosixAbs)) {
    const normTarget = decoded.replace(/\\/g, '/').replace(/\/+$/, '');
    const normRoot = decodeEscapedString(workspace).replace(/\\/g, '/').replace(/\/+$/, '');
    const cmpTarget = process.platform === 'win32' || /^[A-Za-z]:/.test(normRoot) ? normTarget.toLowerCase() : normTarget;
    const cmpRoot = process.platform === 'win32' || /^[A-Za-z]:/.test(normRoot) ? normRoot.toLowerCase() : normRoot;
    if (cmpTarget === cmpRoot) return '.';
    if (cmpTarget.startsWith(`${cmpRoot}/`)) {
      return normTarget.slice(normRoot.length + 1);
    }
  }
  if (!looksWinAbs && !looksPosixAbs) {
    return decoded.replace(/\\/g, '/').replace(/^\.\//, '');
  }
  return decoded.replace(/\\/g, '/');
}

function relativizePathsInText(text, workspace) {
  let out = String(text ?? '');
  if (!out || !workspace) return out;
  const rootClean = decodeEscapedString(workspace).replace(/\\/g, '/').replace(/\/+$/, '');
  if (!rootClean) return out;
  const escapedVariants = [
    rootClean,
    rootClean.replace(/\//g, '\\'),
    rootClean.replace(/\//g, '\\\\'),
  ];
  for (const variant of escapedVariants) {
    const esc = variant.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const re = new RegExp(`["']?${esc}(?:[/\\\\]+([^"'\\s;)|&]+))?["']?`, 'gi');
    out = out.replace(re, (_m, sub) => (sub ? String(sub).replace(/\\\\+/g, '/').replace(/\\/g, '/') : '.'));
  }
  return out;
}

function parseToolArgs(raw) {
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) return raw;
  let text = String(raw ?? '').trim();
  if (!text) return null;
  for (let i = 0; i < 2; i += 1) {
    if (text.startsWith('{') || (text.startsWith('"') && text.endsWith('"'))) {
      try {
        const parsed = JSON.parse(text);
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return parsed;
        if (typeof parsed === 'string') { text = parsed.trim(); continue; }
      } catch {}
    }
    break;
  }
  if (text.startsWith('{')) {
    /** @type {Record<string, string>} */
    const partial = {};
    const fieldRe = /"([A-Za-z_][A-Za-z0-9_]*)"\s*:\s*"((?:\\.|[^"\\])*)"?/g;
    for (const m of text.matchAll(fieldRe)) {
      if (!(m[1] in partial)) partial[m[1]] = unescapeJsonFragment(m[2]);
    }
    if (Object.keys(partial).length > 0) return partial;
  }
  return null;
}

function singleLineText(raw) {
  for (const part of String(raw ?? '').split(/\r?\n/)) {
    const t = part.trim();
    if (!t || /^```/.test(t) || /^[─━═╌╍┄┅┈┉╭╮╯╰┌┐└┘├┤┬┴┼│┃_\-=~\s]+$/.test(t)) continue;
    const cleaned = t
      .replace(/^[●•]\s+/, '')
      .replace(/^#{1,6}\s+/, '')
      .replace(/\*\*([^*]+)\*\*/g, '$1')
      .replace(/\s+/g, ' ')
      .trim();
    if (cleaned) return cleaned;
  }
  return '';
}

function unwrapOuterQuotes(s) {
  const t = s.trim();
  if (t.length >= 2 && ((t.startsWith('"') && t.endsWith('"')) || (t.startsWith("'") && t.endsWith("'")))) {
    const q = t[0];
    const inner = t.slice(1, -1);
    return q === '"' ? inner.replace(/\\"/g, '"').replace(/\\\\/g, '\\') : inner.replace(/''/g, "'");
  }
  return t;
}

/** Pull inner `cmd` strings out of a Codex `tools.exec_command({cmd:"..."})` wrapper. */
export function extractExecCommandCmds(raw) {
  const text = String(raw ?? '');
  const cmds = [];
  const re = /tools\.exec_command\(\s*\{[\s\S]*?\bcmd\s*:\s*(["'])((?:\\.|(?!\1).)*)\1/g;
  for (const m of text.matchAll(re)) cmds.push(unescapeJsonFragment(m[2]));
  return cmds;
}

function isCodexExecWrapper(text) {
  const s = String(text ?? '').trim();
  return /tools\.(?:exec_command|apply_patch)\s*\(/.test(s)
    || /^const\s+patch\s*=/.test(s)
    || /^const\s+r\s*=\s*await\s+Promise\.allSettled\s*\(/.test(s);
}

function describeCodexExecWrapper(raw, state, workspace, outcome) {
  const text = String(raw ?? '');
  if (!isCodexExecWrapper(text)) return null;
  const cmds = extractExecCommandCmds(text);
  if (cmds.length) {
    const summaries = cmds.map((cmd) => summarizeCommandTarget(cmd, workspace) || singleLineText(cmd)).filter(Boolean);
    const first = summaries[0] || singleLineText(cmds[0]);
    const extra = summaries.length > 1 ? ` +${summaries.length - 1} more` : '';
    const verb = state === 'done' || state === 'failed' ? 'Ran' : 'Run';
    let title = `${verb} ${first}${extra}`;
    if (outcome && !title.includes(outcome)) title = `${title} — ${outcome}`;
    return {
      title: title.slice(0, 140),
      baseDetail: summaries.join('\n') || first,
      anchor: first.slice(0, 120),
      kind: 'command',
    };
  }
  const files = extractPatchFiles(text, workspace);
  if (files.length) {
    const verb = state === 'running' ? 'Editing' : state === 'done' ? 'Edited' : 'Edit';
    const target = files.length > 1 ? `${files[0]} (+${files.length - 1} more)` : files[0];
    return {
      title: `${verb} ${target}`.slice(0, 140),
      baseDetail: files.join('\n'),
      anchor: files[0].slice(0, 120),
      kind: 'edit',
    };
  }
  const verb = state === 'done' || state === 'failed' ? 'Ran' : 'Run';
  let title = `${verb} a script`;
  if (outcome && !title.includes(outcome)) title = `${title} — ${outcome}`;
  return { title, baseDetail: 'script', anchor: 'script', kind: 'command' };
}

/** Unwrap Codex array commands and shell wrappers (`bash -lc`, `pwsh -Command`, `cmd /c`, leading `cd`/`Set-Location`). */
export function unwrapShellCommand(rawCommand) {
  let cmd = '';
  if (Array.isArray(rawCommand)) {
    const parts = rawCommand.map((x) => String(x ?? ''));
    if (parts.length >= 2) {
      const bin = basename(parts[0].replace(/\\/g, '/')).toLowerCase();
      if (/^(?:bash|sh|zsh|pwsh|powershell|cmd)(?:\.exe)?$/.test(bin)) {
        const flagIdx = parts.findIndex((p) => /^(?:-(?:lc|c|command)|\/[cC])$/i.test(p));
        if (flagIdx !== -1 && flagIdx + 1 < parts.length) {
          cmd = parts.slice(flagIdx + 1).join(' ');
        } else {
          cmd = parts[parts.length - 1];
        }
      } else {
        cmd = parts.join(' ');
      }
    } else {
      cmd = parts[0] ?? '';
    }
  } else {
    cmd = String(rawCommand ?? '');
  }

  for (let depth = 0; depth < 3; depth += 1) {
    cmd = cmd.trim();
    const match = /^(?:["']?[^\s"']*[/\\])?(?:bash|sh|zsh|pwsh|powershell|cmd)(?:\.exe)?["']?\s+(?:(?:-(?:NoLogo|NoProfile|NonInteractive|Sta|Mta|WindowStyle\s+\S+|ExecutionPolicy\s+\S+)|\/[dD])\s+)*(?:-(?:lc|c|Command)|\/[cC])\s+([\s\S]+)$/i.exec(cmd);
    if (!match?.[1]) break;
    cmd = unwrapOuterQuotes(match[1]);
  }

  // Strip leading directory-change or PowerShell boilerplate statements (across `;`, `&&`, or newlines).
  let prev = '';
  while (cmd !== prev) {
    prev = cmd;
    cmd = cmd
      .trim()
      .replace(/^\$ErrorActionPreference\s*=\s*['"][^'"]+['"]\s*(?:;|\r?\n)+\s*/i, '')
      .replace(/^(?:cd|pushd)\s+(?:\/d\s+)?(?:"[^"]+"|'[^']+'|[^\r\n;&]+)\s*(?:&&|;|\r?\n)+\s*/i, '')
      .replace(/^Set-Location\s+(?:-(?:Path|LiteralPath)\s+)?(?:"[^"]+"|'[^']+'|[^\r\n;]+)\s*(?:;|\r?\n)+\s*/i, '');
  }
  return cmd.trim();
}

/**
 * Extract only program + target from a shell command, stripping heredocs and inline script bodies.
 */
export function summarizeCommandTarget(rawCommand, workspace) {
  let unwrapped = unwrapShellCommand(rawCommand);
  if (!unwrapped) return '';

  // Handle PowerShell here-strings (`@' ... '@ | node` or `@" ... "@ | Set-Content file`).
  if (/^@['"]/.test(unwrapped)) {
    const afterHere = unwrapped.replace(/^@'[\s\S]*?'@\s*|^@"[\s\S]*?"@\s*/, '').trim();
    if (afterHere.startsWith('|')) {
      unwrapped = afterHere.slice(1).trim();
    } else {
      return 'pwsh script';
    }
  }

  // Check if line 1 pipes a heredoc into an interpreter (e.g. `cat <<'EOF' | node`).
  const firstRawLine = unwrapped.split(/\r?\n/, 1)[0] ?? '';
  const heredocPipe = /<<-?\s*['"]?[A-Za-z0-9_-]+['"]?[^|\r\n]*\|\s*([A-Za-z0-9_./\\-]+)/.exec(firstRawLine);
  if (heredocPipe?.[1]) {
    const prog = basename(heredocPipe[1].replace(/\\/g, '/')).replace(/\.exe$/i, '');
    return prog;
  }

  const beforeHeredoc = unwrapped.split(/<<-?\s*['"]?[A-Za-z0-9_-]+['"]?/)[0]?.trim() ?? '';
  const candidate = beforeHeredoc || firstRawLine.trim();
  if (!candidate) return '';

  // Inline script evaluation (`node -e "..."`, `python -c "..."`, `pwsh -EncodedCommand ...`).
  const inlineEval = /^(?:["']?([^\s"']+?)["']?)\s+(?:[^\r\n]*?\s)?(-e|--eval|-c|-EncodedCommand|-enc)(?=\s|$)/i.exec(candidate);
  if (inlineEval?.[1]) {
    const prog = basename(inlineEval[1].replace(/\\/g, '/')).replace(/\.exe$/i, '');
    if (/^(?:node|python3?|py|pwsh|powershell|ruby|perl|php|bash|sh|zsh)$/i.test(prog)) {
      return `${prog} ${inlineEval[2].toLowerCase().startsWith('-enc') ? '-EncodedCommand' : inlineEval[2]}`;
    }
  }

  // Redirection writes (`cat >> file`, `cat > file`).
  const catRedir = /^cat\s*(>>?)\s*([^\s;&|]+)/i.exec(candidate);
  if (catRedir) {
    return `cat ${catRedir[1]} ${formatWorkspacePath(catRedir[2], workspace)}`;
  }

  const firstStmtLine = candidate.split(/\r?\n/).map((s) => s.trim()).find(Boolean) ?? '';
  // Take first non-trivial command in a chain (`&&`, `;`), stripping leading env assignments.
  let stmt = firstStmtLine.split(/\s*(?:&&|\|\||;)\s*/)[0]?.trim() ?? firstStmtLine;
  while (/^[A-Za-z_][A-Za-z0-9_]*=(?:"[^"]*"|'[^']*'|\S*)\s+/.test(stmt)) {
    stmt = stmt.replace(/^[A-Za-z_][A-Za-z0-9_]*=(?:"[^"]*"|'[^']*'|\S*)\s+/, '').trim();
  }
  // If piped (`cmd1 | cmd2`), keep only the primary left command before formatting pipes like `| ForEach-Object`.
  stmt = stmt.split(/\s*\|\s*/)[0]?.trim() ?? stmt;
  // Strip trailing output redirections (`2>&1`, `>/dev/null`).
  stmt = stmt.replace(/\s+(?:\d*>>?\s*(?:\/dev\/null|\$null)|2>&1)\s*$/i, '').trim();
  stmt = relativizePathsInText(stmt, workspace);

  const tokens = stmt.match(/(?:"[^"]*"|'[^']*'|\S+)/g) ?? [];
  if (!tokens.length) return '';

  let prog = decodeEscapedString(tokens[0]);
  if (/^[A-Za-z]:[\\/]/.test(prog) || prog.startsWith('/')) {
    const relProg = formatWorkspacePath(prog, workspace);
    prog = (relProg.startsWith('/') || /^[A-Za-z]:/.test(relProg))
      ? basename(relProg).replace(/\.exe$/i, '')
      : relProg;
  } else {
    prog = prog.replace(/\.exe$/i, '');
  }

  const kept = [prog];
  for (let i = 1; i < tokens.length && kept.length < 6; i += 1) {
    let tok = tokens[i];
    if (/^[{[(]/.test(tok) && tok.length > 24) break;
    if (!tok.startsWith('-')) {
      const cleaned = formatWorkspacePath(tok, workspace);
      tok = /\s/.test(cleaned) ? `"${cleaned}"` : cleaned;
    }
    kept.push(tok);
    if (kept.join(' ').length >= 76) break;
  }
  return kept.join(' ').slice(0, 96).trim();
}

function summarizeOutcome(rawOutput) {
  const text = String(rawOutput ?? '').trim();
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

function isNoiseStep(toolName, argsObj, rawArgs) {
  const name = String(toolName ?? '').trim();
  if (NOISE_TOOL_RE.test(name)) return true;
  if (/^write_stdin$/i.test(name)) {
    const chars = argsObj?.chars ?? '';
    if (typeof chars === 'string' && chars === '') return true;
  }
  if (RAW_COMMAND_TOOLS.test(name)) {
    const desc = String(argsObj?.description ?? argsObj?.toolSummary ?? argsObj?.toolAction ?? '').trim();
    if (desc && NOISE_DESC_RE.test(desc)) return true;
    const rawCmd = argsObj?.command ?? argsObj?.cmd ?? argsObj?.CommandLine ?? (typeof rawArgs === 'string' ? rawArgs : '');
    const unwrapped = unwrapShellCommand(rawCmd);
    if (NOISE_CMD_RE.test(unwrapped)) return true;
  }
  return false;
}

function humanizeToolName(rawName) {
  const stripped = String(rawName ?? '')
    .replace(/^mcp__[^_]+__/, '')
    .replace(/([a-z])([A-Z])/g, '$1 $2')
    .replace(/[_-]+/g, ' ')
    .trim();
  if (!stripped) return 'Action';
  return stripped[0].toUpperCase() + stripped.slice(1).toLowerCase();
}

function extractPatchFiles(rawText, workspace) {
  const matches = [...String(rawText ?? '').matchAll(/\*\*\*\s+(?:Update|Add|Delete)\s+File:\s*([^\r\n]+)/gi)];
  const files = matches.map((m) => formatWorkspacePath(m[1].split(/\\n|\n/)[0], workspace)).filter(Boolean);
  return [...new Set(files)];
}

function describeToolStep(toolName, rawArgs, state, workspace, outcome = '') {
  const name = String(toolName ?? '').trim();
  const args = parseToolArgs(rawArgs);
  const rawText = typeof rawArgs === 'string' ? rawArgs.trim() : '';

  if (RAW_COMMAND_TOOLS.test(name)) {
    const ownDesc = singleLineText(
      relativizePathsInText(args?.description ?? args?.toolSummary ?? args?.toolAction ?? '', workspace),
    );
    const rawCmd = args?.command ?? args?.cmd ?? args?.CommandLine ?? args?.chars ?? args?.input ?? (!rawText.startsWith('{') ? rawText : '');
    const wrapper = describeCodexExecWrapper(rawCmd, state, workspace, outcome);
    if (wrapper) return wrapper;
    const cmdSummary = summarizeCommandTarget(rawCmd, workspace);
    let title;
    if (ownDesc) {
      title = ownDesc;
    } else {
      const verb = state === 'done' || state === 'failed' ? 'Ran' : 'Run';
      title = cmdSummary ? `${verb} ${cmdSummary}` : `${verb} shell command`;
    }
    if (outcome && !title.includes(outcome)) title = `${title} — ${outcome}`;
    const unwrapped = relativizePathsInText(
      unwrapShellCommand(rawCmd).split(/<<-?\s*['"]?[A-Za-z0-9_-]+['"]?/)[0]?.trim() ?? '',
      workspace,
    ).slice(0, 240);
    const anchor = (cmdSummary || ownDesc).slice(0, 120);
    return { title: title.slice(0, 140), baseDetail: unwrapped || ownDesc, anchor };
  }

  const rawPath = args?.file_path ?? args?.filePath ?? args?.Path ?? args?.path ?? args?.target_file ?? '';
  const patchFiles = !rawPath ? extractPatchFiles(rawText, workspace) : [];
  const relPath = rawPath
    ? formatWorkspacePath(rawPath, workspace)
    : (patchFiles.length > 1 ? `${patchFiles[0]} (+${patchFiles.length - 1} more)` : (patchFiles[0] ?? ''));

  if (RAW_EDIT_TOOLS.test(name)) {
    const fallbackPath = !relPath && rawText && !rawText.startsWith('{') ? formatWorkspacePath(singleLineText(rawText), workspace) : '';
    const target = relPath || fallbackPath;
    const verb = state === 'running' ? 'Editing' : state === 'done' ? 'Edited' : 'Edit';
    const title = target ? `${verb} ${target}` : `${verb} file`;
    const anchor = (patchFiles[0] || target || title).slice(0, 120);
    return { title: title.slice(0, 140), baseDetail: patchFiles.length > 1 ? patchFiles.join('\n') : (target || title), anchor };
  }

  if (RAW_READ_TOOLS.test(name)) {
    const fallbackPath = !relPath && rawText && !rawText.startsWith('{') ? formatWorkspacePath(singleLineText(rawText), workspace) : '';
    const target = relPath || fallbackPath;
    const verb = state === 'running' ? 'Reading' : 'Read';
    const title = target ? `${verb} ${target}` : `${verb} file`;
    return { title: title.slice(0, 140), baseDetail: target || title, anchor: (target || title).slice(0, 120) };
  }

  if (RAW_SEARCH_TOOLS.test(name)) {
    const query = singleLineText(decodeEscapedString(args?.pattern ?? args?.query ?? args?.Query ?? ''));
    const scopePath = relPath ? ` in ${relPath}` : '';
    const verb = state === 'running' ? 'Searching' : state === 'done' ? 'Searched' : 'Search';
    const title = query ? `${verb} for "${query}"${scopePath}` : `${verb}${scopePath || ' files'}`;
    return { title: title.slice(0, 140), baseDetail: title, anchor: (query || relPath || title).slice(0, 120) };
  }

  if (RAW_LIST_TOOLS.test(name)) {
    const target = relPath || singleLineText(decodeEscapedString(args?.pattern ?? args?.glob ?? ''));
    const verb = state === 'running' ? 'Listing' : state === 'done' ? 'Listed' : 'List';
    const title = target ? `${verb} ${target}` : `${verb} files`;
    return { title: title.slice(0, 140), baseDetail: target || title, anchor: (target || title).slice(0, 120) };
  }

  if (RAW_TASK_TOOLS.test(name)) {
    const brief = singleLineText(args?.description ?? args?.Role ?? args?.Prompt ?? args?.prompt ?? '');
    const prefix = state === 'done' ? 'Completed task' : 'Task';
    const title = brief ? `${prefix}: ${brief}` : prefix;
    return { title: title.slice(0, 140), baseDetail: brief || title, anchor: (brief || title).slice(0, 120) };
  }

  if (RAW_WEB_TOOLS.test(name)) {
    const target = singleLineText(decodeEscapedString(args?.url ?? args?.Url ?? args?.query ?? args?.Query ?? ''));
    const verb = state === 'running' ? 'Fetching' : state === 'done' ? 'Fetched' : 'Fetch';
    const title = target ? `${verb} ${target}` : `${verb} web source`;
    return { title: title.slice(0, 140), baseDetail: target || title, anchor: (target || title).slice(0, 120) };
  }

  const target = relPath || singleLineText(decodeEscapedString(args?.query ?? args?.description ?? args?.name ?? ''));
  const label = humanizeToolName(name);
  let title = target ? `${label} ${target}` : label;
  if (outcome && !title.includes(outcome)) title = `${title} — ${outcome}`;
  return { title: title.slice(0, 140), baseDetail: target || title, anchor: (target || title).slice(0, 120) };
}

function unwrapOutputText(raw) {
  const text = String(raw ?? '').trim();
  if (!text.startsWith('{')) return { text, exitCode: null, hasErrorField: false };
  try {
    const parsed = JSON.parse(text);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      const exitCode = typeof parsed.metadata?.exit_code === 'number'
        ? parsed.metadata.exit_code
        : (typeof parsed.exitCode === 'number' ? parsed.exitCode : null);
      const hasErrorField = Boolean(parsed.error || parsed.is_error);
      const inner = typeof parsed.output === 'string'
        ? parsed.output
        : (typeof parsed.error === 'string' ? parsed.error : text);
      return { text: inner, exitCode, hasErrorField };
    }
  } catch {}
  return { text, exitCode: null, hasErrorField: false };
}

function outcomeState(rawOutput, explicitError = false) {
  if (explicitError) return 'failed';
  const { text, exitCode, hasErrorField } = unwrapOutputText(rawOutput);
  if (hasErrorField) return 'failed';
  if (exitCode !== null) return exitCode === 0 ? 'done' : 'failed';
  if (EXPLICIT_FAILURE_RE.test(text)) return 'failed';
  return 'done';
}

function blobText(value) {
  if (typeof value === 'string') return value;
  if (value instanceof Uint8Array) return Buffer.from(value).toString('utf8');
  if (Buffer.isBuffer(value)) return value.toString('utf8');
  return '';
}

function pathInside(file, root) {
  if (typeof file !== 'string' || typeof root !== 'string' || !file || !root) return false;
  const rel = relative(resolve(root), resolve(file));
  return rel === '' || (!rel.startsWith(`..${sep}`) && rel !== '..' && !isAbsolute(rel));
}

function grokBelongsToWorkspace(db, workspace) {
  if (!workspace) return true;
  const rows = db.prepare("SELECT value FROM ItemTable WHERE key LIKE 'agentHost:checkpoints:%'").all();
  const paths = [];
  for (const row of rows) {
    try {
      const parsed = JSON.parse(blobText(row.value));
      if (typeof parsed.path === 'string' && parsed.path) paths.push(parsed.path);
    } catch {}
  }
  if (!paths.length) return true;
  return paths.some((file) => pathInside(file, workspace));
}

const TEST_OUTCOME_RE = /(\d+ (?:passed|failed)(?:, \d+ (?:passed|failed))?)$/;
const SHIPPED_RE = /\bgit (?:commit|push|tag|merge)\b|\bgh (?:pr|release) (?:create|merge)\b/;

// One request at a time: what was asked, what changed, how the tests went, what failed, what came of it.
function highlightTurn(turn) {
  const steps = turn.filter((e) => e.kind !== 'prompt' && e.kind !== 'message');
  const files = (e) => e._baseDetail.split('\n').map((f) => f.split(/[\\/]/).pop());
  const edits = steps.filter((e) => e.kind === 'edit' && e.state !== 'failed' && e.state !== 'running');
  const tests = steps.filter((e) => TEST_OUTCOME_RE.test(e.title));
  const shipped = steps.filter((e) => e.kind === 'command' && SHIPPED_RE.test(e._baseDetail ?? ''));
  const failed = steps.filter((e) => e.state === 'failed' && e.kind !== 'read' && !tests.includes(e));
  const line = (from, id, title, detail, state) => ({ id: `${id}-${from.id}`, kind: 'terminal', title: title.slice(0, 140), detail: detail.slice(0, 500), anchor: from.anchor, state, at: from.at });
  const out = turn.filter((e) => e.kind === 'prompt');
  if (edits.length) {
    const names = [...new Set(edits.flatMap(files))];
    out.push(line(edits.at(-1), 'changed', `Changed: ${names.slice(0, 4).join(', ')}${names.length > 4 ? ` (+${names.length - 4} more)` : ''}`, names.join('\n'), 'done'));
  }
  // The latest run of each test command: every one still failing, and always the last one.
  const latest = [...new Map(tests.map((e) => [e._baseDetail, e])).values()];
  const broken = (e) => e.state === 'failed' || /\b[1-9]\d* failed/.test(e.title);
  for (const test of latest.filter((e) => broken(e) || e === tests.at(-1))) {
    const count = TEST_OUTCOME_RE.exec(test.title)[1];
    const note = test.state === 'failed' && !/\b[1-9]\d* failed/.test(count) ? ' (command failed)' : '';
    out.push(line(test, 'tests', `Tests: ${count}${note}`, test.detail, broken(test) ? 'failed' : 'done'));
  }
  out.push(...shipped);
  if (failed.length) out.push(line(failed.at(-1), 'failed', `${failed.length} step${failed.length > 1 ? 's' : ''} failed`, failed.map((e) => e.title).join('\n'), 'failed'));
  const result = turn.findLast((e) => e.kind === 'message');
  if (result) out.push(result);
  const running = turn.findLast((e) => e.state === 'running' && e.kind !== 'prompt');
  if (running && !out.includes(running)) out.push(running);
  return out;
}

function highlightEntries(entries) {
  const turns = [[]];
  for (const entry of entries) {
    if (entry.kind === 'prompt') turns.push([]);
    turns.at(-1).push(entry);
  }
  return turns.flatMap(highlightTurn);
}

function makeFeedBuilder(workspace, view) {
  /** @type {Array<any>} */
  const entries = [];
  // Time of the record being read; each entry it adds is stamped with it.
  let at;
  const push = (item) => entries.push(at ? Object.assign(item, { at }) : item);

  function addPrompt(text, id, state) {
    const cleaned = cleanUserPrompt(text);
    if (!cleaned) return null;
    const line = singleLineText(cleaned);
    if (!line) return null;
    const item = {
      id: String(id ?? entries.length),
      kind: 'prompt',
      title: (state === 'running' ? `Task: ${line}` : `Prompt: ${line}`).slice(0, 140),
      detail: cleaned.slice(0, 500),
      anchor: line.slice(0, 120),
      state: state ?? null,
    };
    push(item);
    return item;
  }

  function addMessage(text, id, state = 'done') {
    const raw = String(text ?? '').trim();
    if (!raw) return null;
    const line = singleLineText(relativizePathsInText(raw, workspace));
    if (!line) return null;
    const item = {
      id: String(id ?? entries.length),
      kind: 'message',
      title: line.slice(0, 140),
      detail: relativizePathsInText(raw, workspace).slice(0, 500),
      anchor: line.slice(0, 120),
      state,
    };
    push(item);
    return item;
  }

  function addToolCall(toolName, rawArgs, id, state) {
    const argsObj = parseToolArgs(rawArgs);
    if (isNoiseStep(toolName, argsObj, rawArgs)) {
      return { skipped: true, id: String(id ?? '') };
    }
    const desc = describeToolStep(toolName, rawArgs, state, workspace);
    const kind = desc.kind ?? kindFor(toolName);
    const item = {
      id: String(id ?? entries.length),
      kind,
      title: desc.title,
      detail: desc.baseDetail.slice(0, 400),
      anchor: desc.anchor,
      state: state ?? null,
      _toolName: toolName,
      _rawArgs: rawArgs,
      _baseDetail: desc.baseDetail,
    };
    push(item);
    return item;
  }

  function completeStep(step, rawOutput, state) {
    if (!step || step.skipped) return;
    step.state = state;
    const { text } = unwrapOutputText(rawOutput);
    const trimmed = relativizePathsInText(String(text ?? '').trim(), workspace);
    const outcome = summarizeOutcome(trimmed);
    if (step._toolName !== undefined) {
      const desc = describeToolStep(step._toolName, step._rawArgs, state, workspace, outcome);
      step.title = desc.title;
      if (desc.kind) step.kind = desc.kind;
      if (!step.anchor) step.anchor = desc.anchor;
    }
    if (trimmed) {
      const snippet = trimmed.length > 360 ? trimmed.slice(-360) : trimmed;
      if (step.kind === 'edit') {
        step.detail = outcome ? `${step._baseDetail}\n${outcome}` : step._baseDetail.slice(0, 300);
      } else {
        step.detail = step._baseDetail && snippet !== step._baseDetail
          ? `${step._baseDetail.slice(0, 220)}\n${snippet}`
          : snippet;
      }
      if (!step.anchor) {
        const outLine = singleLineText(trimmed);
        if (outLine) step.anchor = outLine.slice(0, 120);
      }
    }
  }

  function addOrphanResult(rawOutput, id, state) {
    const { text } = unwrapOutputText(rawOutput);
    const trimmed = relativizePathsInText(String(text ?? '').trim(), workspace);
    if (!trimmed) return null;
    const line = summarizeOutcome(trimmed) || singleLineText(trimmed);
    if (!line) return null;
    const item = {
      id: String(id ?? entries.length),
      kind: 'tool',
      title: line.slice(0, 140),
      detail: trimmed.slice(0, 450),
      anchor: singleLineText(trimmed).slice(0, 120),
      state,
    };
    push(item);
    return item;
  }

  function finalize() {
    for (const item of entries) {
      if (item._toolName !== undefined && item.state !== 'running' && item.state !== 'done' && item.state !== 'failed') {
        const desc = describeToolStep(item._toolName, item._rawArgs, null, workspace);
        item.title = desc.title;
      }
    }
    return (view === 'highlights' ? highlightEntries(entries) : entries).slice(-MAX_BULLETS).map((item) => {
      /** @type {Record<string, any>} */
      const out = {
        id: item.id,
        kind: item.kind,
        title: item.title,
        detail: item.detail,
        anchor: item.anchor,
      };
      if (item.state) out.state = item.state;
      if (item.at) out.at = item.at;
      return out;
    });
  }

  return { entries, addPrompt, addMessage, addToolCall, completeStep, addOrphanResult, finalize, stamp: (time) => { at = time; } };
}

function grokSessionFeed(file, { conversationId, workspace, builder }) {
  let db;
  try {
    db = new DatabaseSync(file, { readOnly: true });
    const manifest = db.prepare('SELECT value FROM ItemTable WHERE key = ?').get('agentHost:sessionManifest');
    if (manifest) {
      try {
        const parsed = JSON.parse(blobText(manifest.value));
        if (parsed.sessionId && parsed.sessionId !== conversationId) return;
      } catch {}
    }
    if (!grokBelongsToWorkspace(db, workspace)) return;
    const seen = new Set();
    const byCallId = new Map();
    let pendingTurnSteps = [];
    let openPrompt = null;
    const kv = db.prepare(
      'SELECT rowid, value FROM (SELECT rowid, value FROM cursorDiskKV WHERE length(value) <= ? ORDER BY rowid DESC LIMIT ?) ORDER BY rowid ASC',
    ).all(MAX_BYTES, GROK_ROW_WINDOW);
    const records = [];
    for (const row of kv) {
      const text = blobText(row.value).trim();
      if (!text.startsWith('{')) continue;
      try { records.push({ rowid: row.rowid, record: JSON.parse(text) }); } catch {}
    }
    for (const [idx, { rowid, record }] of records.entries()) {
      const isLast = idx === records.length - 1;
      const role = record.role;
      const id = record.id ?? record.toolCallId ?? rowid;
      if (role === 'user') {
        const prompt = builder.addPrompt(textOf(record.content), id, isLast ? 'running' : 'done');
        if (prompt) {
          for (const s of pendingTurnSteps) if (s.state === 'running') s.state = null;
          pendingTurnSteps = [];
          if (openPrompt?.state === 'running') openPrompt.state = 'done';
          openPrompt = prompt;
        }
      } else if (role === 'assistant') {
        if (openPrompt?.state === 'running') openPrompt.state = 'done';
        for (const s of pendingTurnSteps) if (s.state === 'running') s.state = null;
        pendingTurnSteps = [];
        const blocks = Array.isArray(record.content) ? record.content : [];
        for (const [i, block] of blocks.entries()) {
          if (block?.type === 'text') {
            builder.addMessage(textOf(block.text ?? block), `${id}-${i}`, 'done');
          } else if (block?.type === 'tool-call' || block?.type === 'tool_use') {
            const name = block.toolName ?? block.name ?? 'tool';
            const key = String(block.toolCallId ?? `${id}-${i}`);
            if (seen.has(key)) continue;
            seen.add(key);
            const hasTextAfter = blocks.slice(i + 1).some((b) => b?.type === 'text' && textOf(b.text ?? b).trim());
            const step = builder.addToolCall(
              name,
              block.args ?? block.input ?? {},
              key,
              isLast && !hasTextAfter ? 'running' : null,
            );
            if (step) {
              byCallId.set(key, step);
              if (!step.skipped) pendingTurnSteps.push(step);
            }
          }
        }
      } else if (role === 'tool') {
        if (openPrompt?.state === 'running') openPrompt.state = 'done';
        const blocks = Array.isArray(record.content) ? record.content : [record];
        for (const block of blocks) {
          if (block?.type && block.type !== 'tool-result') continue;
          const callKey = String(block.toolCallId ?? id);
          const resultKey = `${callKey}-output`;
          if (seen.has(resultKey)) continue;
          seen.add(resultKey);
          const outText = textOf(block.result ?? block.output ?? block);
          const st = outcomeState(outText, Boolean(block.isError || block.is_error));
          const step = byCallId.get(callKey);
          if (step) {
            builder.completeStep(step, outText, st);
            pendingTurnSteps = pendingTurnSteps.filter((s) => s !== step);
          } else if (outText) {
            builder.addOrphanResult(outText, resultKey, st);
          }
        }
      }
    }
    const editedRelPaths = new Set(
      builder.entries.filter((b) => b.kind === 'edit').map((b) => b.detail),
    );
    const checkpoints = db.prepare("SELECT key, value FROM ItemTable WHERE key LIKE 'agentHost:checkpoints:%' ORDER BY key").all();
    const latest = new Map();
    for (const row of checkpoints) {
      try {
        const parsed = JSON.parse(blobText(row.value));
        if (typeof parsed.path === 'string' && parsed.path) {
          latest.set(formatWorkspacePath(parsed.path, workspace), row.key);
        }
      } catch {}
    }
    for (const [relPath, key] of latest) {
      if (relPath && !editedRelPaths.has(relPath)) {
        builder.addToolCall('edit', { path: relPath }, key, 'done');
      }
    }
  } catch {
    return;
  } finally {
    try { db?.close(); } catch {}
  }
}

/**
 * Read a bounded, cached tail (newest 200 bullets) of the specified agent's own session record.
 */
export function sessionFeed(agent, conversationId, { home = homedir(), workspace, recordFile, view } = {}) {
  if (agent === 'aider') {
    if (!workspace) return [];
    const file = join(workspace, '.aider.chat.history.md');
    const sig = feedSignature(file);
    if (!sig) return [];
    const key = `aider\0${file}`;
    const hit = feedResultCache.get(key);
    if (hit?.sig === sig) return hit.bullets;
    const builder = makeFeedBuilder(workspace, view);
    const sections = readTail(file).split(/^#### /m);
    for (const [i, section] of sections.entries()) {
      if (!i) continue;
      const newline = section.indexOf('\n');
      const prompt = newline < 0 ? section : section.slice(0, newline);
      const answer = newline < 0 ? '' : section.slice(newline + 1).trim();
      builder.addPrompt(prompt, `${i}-prompt`, answer ? 'done' : null);
      if (answer) builder.addMessage(answer, `${i}-answer`, 'done');
    }
    const result = builder.finalize();
    rememberCache(key, { sig, bullets: result });
    return result;
  }
  if (!isValidConversationId(conversationId)) return [];
  if (!['claude', 'codex', 'agy', 'grok', 'muse', 'gemini', 'gemini-cli'].includes(agent)) return [];

  const file = recordFile ?? resolveSessionFile(agent, conversationId, home);
  if (!file) return [];

  const isSqlite = agent === 'grok';
  const sig = feedSignature(file, isSqlite);
  if (!sig) return [];

  const workspaceKey = workspace ? resolve(workspace) : '';
  const cacheKey = `${agent}\0${file}\0${workspaceKey}\0${view ?? ''}`;
  const hit = feedResultCache.get(cacheKey);
  if (hit && hit.sig === sig) {
    return hit.bullets;
  }

  const builder = makeFeedBuilder(workspace, view);
  if (agent === 'muse' || agent === 'gemini' || agent === 'gemini-cli') {
    if (agent === 'muse') {
      let prompt;
      for (const [i, record] of lines(file).entries()) {
        const event = record.payload_type === 'runtime.session' && record.payload?.kind === 'run' ? record.payload.event : null;
        if (event?.kind === 'started') prompt = builder.addPrompt(event.prompt, `muse-${i}`, 'running');
        else if (event?.kind === 'assistant_message_committed') builder.addMessage(event.text, `muse-${i}`, 'done');
        else if (event?.kind === 'terminal' && prompt) {
          prompt.state = event.terminal === 'completed' ? 'done' : 'failed';
          prompt = null;
        }
      }
    } else {
      try {
        const record = JSON.parse(readTail(file));
        for (const [i, message] of (record.messages ?? []).entries()) {
          const id = `gemini-${i}`;
          if (message.type === 'user') builder.addPrompt(textOf(message.content), id, 'done');
          if (message.type === 'gemini') {
            if (message.content) builder.addMessage(textOf(message.content), id, 'done');
            for (const [n, tool] of (message.toolCalls ?? []).entries()) {
              const state = tool.status === 'error' || tool.status === 'cancelled' ? 'failed' : tool.status === 'success' ? 'done' : 'running';
              const step = builder.addToolCall(tool.name, tool.args, `${id}-${n}`, state);
              if (step && state !== 'running') builder.completeStep(step, textOf(tool.result), state);
            }
          }
        }
      } catch {}
    }
    const result = builder.finalize();
    rememberCache(cacheKey, { sig, bullets: result });
    return result;
  }
  if (agent === 'grok') {
    grokSessionFeed(file, { conversationId, workspace, builder });
    const result = builder.finalize();
    rememberCache(cacheKey, { sig, bullets: result });
    return result;
  }

  const records = lines(file);
  const byCallId = new Map();
  let pendingBatch = [];
  let openPrompt = null;

  for (const [index, record] of records.entries()) {
    builder.stamp(record.timestamp ?? record.created_at);
    const isLastRecord = index === records.length - 1;
    const id = record.uuid ?? record.id ?? index;
    if (agent === 'claude') {
      if (record.isMeta === true) continue;
      const msg = record.message ?? {};
      const queued = record.type === 'attachment' && record.attachment?.type === 'queued_command' && record.attachment.commandMode === 'prompt';
      if (queued) {
        // Sent while the agent was busy; still one of the person's requests.
        builder.addPrompt(textOf(record.attachment.prompt), id, 'done');
      } else if (record.type === 'user') {
        const blocks = Array.isArray(msg.content) ? msg.content : null;
        const toolResults = blocks ? blocks.filter((x) => x?.type === 'tool_result') : [];
        for (const tr of toolResults) {
          if (openPrompt?.state === 'running') openPrompt.state = 'done';
          const callId = String(tr.tool_use_id ?? '');
          const outText = textOf(tr.content);
          const st = outcomeState(outText, Boolean(tr.is_error || record.toolUseResult?.is_error));
          const step = byCallId.get(callId);
          if (step) {
            builder.completeStep(step, outText, st);
            pendingBatch = pendingBatch.filter((s) => s !== step);
          } else if (outText) {
            builder.addOrphanResult(outText, `${id}-result`, st);
          }
        }
        const content = blocks ? blocks.filter((x) => x?.type === 'text') : msg.content;
        const rawText = textOf(content);
        if (rawText) {
          const prompt = builder.addPrompt(rawText, id, isLastRecord && !toolResults.length ? 'running' : 'done');
          if (prompt) {
            for (const s of pendingBatch) if (!s.skipped && s.state === 'running') s.state = null;
            pendingBatch = [];
            if (openPrompt?.state === 'running') openPrompt.state = 'done';
            openPrompt = prompt;
          }
        }
      } else if (record.type === 'assistant') {
        if (openPrompt?.state === 'running') openPrompt.state = 'done';
        for (const s of pendingBatch) if (!s.skipped && s.state === 'running') s.state = null;
        pendingBatch = [];
        const blocks = Array.isArray(msg.content) ? msg.content : [];
        for (const [i, block] of blocks.entries()) {
          if (block?.type === 'text') {
            if (String(block.text ?? '').trim()) builder.addMessage(block.text, `${id}-${i}`, 'done');
          } else if (block?.type === 'tool_use') {
            const callId = String(block.id ?? `${id}-${i}`);
            const hasTextAfter = blocks.slice(i + 1).some((b) => b?.type === 'text' && String(b.text ?? '').trim());
            const step = builder.addToolCall(
              block.name,
              block.input ?? {},
              callId,
              isLastRecord && !hasTextAfter ? 'running' : null,
            );
            if (step) {
              byCallId.set(callId, step);
              pendingBatch.push(step);
            }
          }
        }
      }
    } else if (agent === 'codex') {
      const p = record.payload ?? {};
      if (record.type === 'response_item' && p.type === 'message' && p.role === 'user') {
        const prompt = builder.addPrompt(textOf(p.content), id, isLastRecord ? 'running' : 'done');
        if (prompt) {
          for (const s of pendingBatch) if (!s.skipped && s.state === 'running') s.state = null;
          pendingBatch = [];
          if (openPrompt?.state === 'running') openPrompt.state = 'done';
          openPrompt = prompt;
        }
      } else if (record.type === 'response_item' && (p.type === 'function_call' || p.type === 'custom_tool_call')) {
        if (openPrompt?.state === 'running') openPrompt.state = 'done';
        const callId = String(p.call_id ?? id);
        const step = builder.addToolCall(p.name, p.arguments ?? p.input ?? '', callId, 'running');
        if (step) {
          byCallId.set(callId, step);
          pendingBatch.push(step);
        }
      } else if (record.type === 'response_item' && (p.type === 'function_call_output' || p.type === 'custom_tool_call_output')) {
        if (openPrompt?.state === 'running') openPrompt.state = 'done';
        const callId = String(p.call_id ?? id);
        const outText = textOf(p.output);
        const st = outcomeState(outText, Boolean(p.is_error || p.error));
        const step = byCallId.get(callId);
        if (step) {
          builder.completeStep(step, outText, st);
          pendingBatch = pendingBatch.filter((s) => s !== step);
        } else if (outText) {
          builder.addOrphanResult(outText, `${callId}-output`, st);
        }
      } else if (record.type === 'event_msg' && p.type === 'task_complete') {
        if (openPrompt?.state === 'running') openPrompt.state = 'done';
        for (const s of pendingBatch) if (!s.skipped && s.state === 'running') s.state = null;
        pendingBatch = [];
        if (p.last_agent_message) builder.addMessage(p.last_agent_message, id, 'done');
      } else if (record.type === 'event_msg' && (p.type === 'turn_aborted' || p.type === 'error')) {
        const terminalState = p.type === 'error' ? 'failed' : null;
        if (openPrompt?.state === 'running') openPrompt.state = terminalState;
        for (const s of pendingBatch) if (!s.skipped && s.state === 'running') s.state = terminalState;
        pendingBatch = [];
      }
    } else {
      const p = record.payload ?? record;
      const type = record.type ?? p.type;
      if (type === 'USER_INPUT') {
        const prompt = builder.addPrompt(textOf(p), id, isLastRecord ? 'running' : 'done');
        if (prompt) {
          for (const s of pendingBatch) if (!s.skipped && s.state === 'running') s.state = null;
          pendingBatch = [];
          if (openPrompt?.state === 'running') openPrompt.state = 'done';
          openPrompt = prompt;
        }
      } else if (type === 'PLANNER_RESPONSE') {
        if (openPrompt?.state === 'running') openPrompt.state = 'done';
        for (const s of pendingBatch) if (!s.skipped && s.state === 'running') s.state = null;
        pendingBatch = [];
        const message = textOf(p);
        if (message) builder.addMessage(message, id, 'done');
        for (const [i, call] of (p.tool_calls ?? []).entries()) {
          const callId = String(call.id ?? `${id}-${i}`);
          const mergedArgs = call.toolSummary || call.toolAction
            ? { ...(parseToolArgs(call.args) ?? {}), toolSummary: call.toolSummary ?? call.toolAction }
            : (call.args ?? {});
          const step = builder.addToolCall(call.name, mergedArgs, callId, 'running');
          if (step) {
            pendingBatch.push(step);
            if (call.id) byCallId.set(String(call.id), step);
          }
        }
      } else if (type === 'GENERIC' || type === 'TOOL_RESPONSE') {
        if (openPrompt?.state === 'running') openPrompt.state = 'done';
        const outText = textOf(p);
        const st = outcomeState(outText, Boolean(p.is_error || p.error || record.error));
        const targetId = p.tool_call_id ?? p.call_id ?? null;
        let step = targetId ? byCallId.get(String(targetId)) : null;
        if (!step && pendingBatch.length) step = pendingBatch.shift();
        else if (step) pendingBatch = pendingBatch.filter((s) => s !== step);
        if (step) builder.completeStep(step, outText, st);
        else if (outText) builder.addOrphanResult(outText, id, st);
      }
    }
  }

  const result = builder.finalize();
  rememberCache(cacheKey, { sig, bullets: result });
  return result;
}
