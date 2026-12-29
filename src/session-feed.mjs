import { closeSync, fstatSync, openSync, readdirSync, readSync } from 'node:fs';
import { homedir } from 'node:os';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { isValidConversationId } from './agent-registry.mjs';

const MAX_BYTES = 4 * 1024 * 1024;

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

function lines(file) {
  if (!file) return [];
  let fd;
  try {
    fd = openSync(file, 'r');
    const size = fstatSync(fd).size;
    const start = Math.max(0, size - MAX_BYTES);
    const buffer = Buffer.alloc(size - start);
    const count = readSync(fd, buffer, 0, buffer.length, start);
    const parts = buffer.subarray(0, count).toString('utf8').split('\n');
    if (start) parts.shift();
    return parts.flatMap(line => { try { return [JSON.parse(line)]; } catch { return []; } });
  } catch { return []; } finally { if (fd !== undefined) closeSync(fd); }
}

function textOf(value) {
  if (typeof value === 'string') return value;
  if (Array.isArray(value)) return value.map(textOf).filter(Boolean).join('\n');
  if (value && typeof value === 'object') return textOf(value.text ?? value.content ?? value.output ?? '');
  return '';
}

function kindFor(name) {
  if (/^(bash|shell|exec|terminal|run_command|exec_command)/i.test(name)) return 'command';
  if (/edit|write|patch/i.test(name)) return 'edit';
  if (/read|search|grep|glob|list/i.test(name)) return 'read';
  return 'tool';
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

function grokSessionFeed(file, { conversationId, workspace, add }) {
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
    const kv = db.prepare('SELECT rowid, value FROM cursorDiskKV ORDER BY rowid').all();
    for (const row of kv) {
      const text = blobText(row.value).trim();
      if (!text.startsWith('{') || text.length > MAX_BYTES) continue;
      let record;
      try { record = JSON.parse(text); } catch { continue; }
      const role = record.role;
      const id = record.id ?? record.toolCallId ?? row.rowid;
      if (role === 'user') add('prompt', 'Prompt', textOf(record.content), null, id);
      else if (role === 'assistant') {
        const blocks = Array.isArray(record.content) ? record.content : [];
        for (const [i, block] of blocks.entries()) {
          if (block?.type === 'text') add('message', 'Message', textOf(block.text ?? block), null, `${id}-${i}`);
          else if (block?.type === 'tool-call' || block?.type === 'tool_use') {
            const name = block.toolName ?? block.name ?? 'tool';
            const key = block.toolCallId ?? `${id}-${i}`;
            if (seen.has(key)) continue;
            seen.add(key);
            add(kindFor(name), name, typeof block.args === 'string' ? block.args : JSON.stringify(block.args ?? block.input ?? {}), null, key);
          }
        }
      } else if (role === 'tool') {
        const blocks = Array.isArray(record.content) ? record.content : [record];
        for (const [i, block] of blocks.entries()) {
          if (block?.type && block.type !== 'tool-result') continue;
          const key = `${block.toolCallId ?? id}-output`;
          if (seen.has(key)) continue;
          seen.add(key);
          add('tool', 'Tool result', textOf(block.result ?? block.output ?? block), null, key);
        }
      }
    }
    const checkpoints = db.prepare("SELECT key, value FROM ItemTable WHERE key LIKE 'agentHost:checkpoints:%' ORDER BY key").all();
    const latest = new Map();
    for (const row of checkpoints) {
      try {
        const parsed = JSON.parse(blobText(row.value));
        if (typeof parsed.path === 'string' && parsed.path) latest.set(parsed.path, row.key);
      } catch {}
    }
    for (const [filePath, key] of latest) add('edit', 'edit', filePath, null, key);
  } catch {
    return;
  } finally {
    try { db?.close(); } catch {}
  }
}

/** Read a bounded tail of the specified agent's own session record. */
export function sessionFeed(agent, conversationId, { home = homedir(), workspace } = {}) {
  if (!isValidConversationId(conversationId)) return [];
  let file;
  if (agent === 'claude') file = findFile(join(home, '.claude', 'projects'), n => n === `${conversationId}.jsonl`, 1);
  else if (agent === 'codex') file = findFile(join(home, '.codex', 'sessions'), n => n.endsWith(`-${conversationId}.jsonl`), 3);
  else if (agent === 'agy') file = join(home, '.gemini', 'antigravity-cli', 'brain', conversationId, '.system_generated', 'logs', 'transcript.jsonl');
  else if (agent === 'grok') file = join(home, '.grok', 'agent-host', 'sessions', conversationId, 'session.sqlite');
  else return [];
  const bullets = [];
  const add = (kind, title, detail, at, id) => {
    detail = String(detail ?? '').trim().slice(0, 2000);
    if (!detail && !title) return;
    const anchor = (detail || title).split(/\r?\n/).find(s => s.trim())?.trim().slice(0, 120) ?? '';
    bullets.push({ id: String(id ?? bullets.length), kind, title: String(title || kind).slice(0, 120), detail, anchor, at: at ?? null });
  };
  if (agent === 'grok') {
    grokSessionFeed(file, { conversationId, workspace, add });
    return bullets;
  }
  for (const [index, record] of lines(file).entries()) {
    const at = record.timestamp ?? record.time ?? null;
    const id = record.uuid ?? record.id ?? index;
    if (agent === 'claude') {
      const msg = record.message ?? {};
      if (record.type === 'user') {
        const content = Array.isArray(msg.content) ? msg.content.filter(x => x.type === 'text') : msg.content;
        const text = textOf(content); if (text) add('prompt', 'Prompt', text, at, id);
      } else if (record.type === 'assistant') {
        for (const [i, block] of (Array.isArray(msg.content) ? msg.content : []).entries()) {
          if (block.type === 'text') add('message', 'Message', block.text, at, `${id}-${i}`);
          else if (block.type === 'tool_use') add(kindFor(block.name), block.name, typeof block.input === 'string' ? block.input : JSON.stringify(block.input ?? {}), at, block.id ?? `${id}-${i}`);
        }
      }
    } else if (agent === 'codex') {
      const p = record.payload ?? {};
      if (record.type === 'response_item' && p.type === 'message' && p.role === 'user') add('prompt', 'Prompt', textOf(p.content), at, id);
      else if (record.type === 'response_item' && (p.type === 'function_call' || p.type === 'custom_tool_call')) add(kindFor(p.name), p.name, p.arguments ?? p.input ?? '', at, p.call_id ?? id);
      else if (record.type === 'response_item' && (p.type === 'function_call_output' || p.type === 'custom_tool_call_output')) add('tool', 'Tool result', textOf(p.output), at, `${p.call_id ?? id}-output`);
      else if (record.type === 'event_msg' && p.type === 'task_complete' && p.last_agent_message) add('message', 'Message', p.last_agent_message, at, id);
    } else {
      const p = record.payload ?? record;
      const type = record.type ?? p.type;
      if (type === 'USER_INPUT') add('prompt', 'Prompt', textOf(p), at, id);
      else if (type === 'PLANNER_RESPONSE') {
        const message = textOf(p); if (message) add('message', 'Message', message, at, id);
        for (const [i, call] of (p.tool_calls ?? []).entries()) add(kindFor(call.name), call.name, typeof call.args === 'string' ? call.args : JSON.stringify(call.args ?? {}), at, `${id}-${i}`);
      }
      else if (type === 'GENERIC') { const output = textOf(p); if (output) add('tool', 'Tool result', output, at, id); }
    }
  }
  return bullets;
}
