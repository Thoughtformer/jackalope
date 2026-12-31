import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { isValidConversationId } from './agent-registry.mjs';
import { ownershipScan, pidInTree, ownedFiles } from './codex-lock.mjs';
import { windows } from './workbench-common.mjs';
import { pidAlive } from './pid-alive.mjs';

function workspaceMatches(workspaceUris, projectRoot) {
  if (typeof projectRoot !== 'string' || !projectRoot) return false;
  let uris;
  try { uris = JSON.parse(workspaceUris); } catch { return false; }
  if (!Array.isArray(uris)) return false;
  const want = pathToFileURL(resolve(projectRoot)).href.replace(/\/+$/, '').toLowerCase();
  return uris.some((uri) => String(uri ?? '').replace(/\/+$/, '').toLowerCase() === want);
}

async function liveCandidates(candidates, shellPid, scan, verify) {
  if (verify) {
    const matches = [];
    for (const candidate of candidates) {
      if (await verify({ file: candidate.file, conversationId: candidate.id, shellPid }) === true) matches.push(candidate);
    }
    return matches;
  }
  const live = new Set(await ownedFiles(candidates.map(c => c.file), shellPid, scan));
  return candidates.filter(c => live.has(c.file));
}

/**
 * Attach an Antigravity conversation to a pane only when the summary row is this
 * workspace and a live process in the pane's tree holds that conversation db.
 * Zero or more than one match is not attached.
 */
export async function resolveAgyConversation({
  projectRoot,
  shellPid,
  home = homedir(),
  verifyLiveProcess,
  since,
  scan = ownershipScan(),
} = {}) {
  if (typeof projectRoot !== 'string' || !projectRoot) return null;
  if (!Number.isSafeInteger(shellPid) || shellPid <= 0) return null;
  if (!verifyLiveProcess && !pidAlive(shellPid)) return null;
  const indexPath = join(home, '.gemini', 'antigravity-cli', 'conversation_summaries.db');
  if (!existsSync(indexPath)) return null;
  // Limit live checks: skip files untouched since the pane opened.
  const stale = (id) => since > 0 && !(statSync(join(home, '.gemini', 'antigravity-cli', 'conversations', `${id}.db`), { throwIfNoEntry: false })?.mtimeMs >= since - 15000);
  let db;
  try {
    db = new DatabaseSync(indexPath, { readOnly: true });
    const rows = db.prepare('SELECT conversation_id, workspace_uris FROM conversation_summaries').all();
    const candidates = [];
    for (const row of rows) {
      const id = row.conversation_id;
      if (!isValidConversationId(id) || !workspaceMatches(row.workspace_uris, projectRoot) || stale(id)) continue;
      candidates.push({ id, file: join(home, '.gemini', 'antigravity-cli', 'conversations', id + '.db') });
    }
    const matches = await liveCandidates(candidates, shellPid, scan, verifyLiveProcess);
    return matches.length === 1 ? matches[0].id : null;
  } catch {
    return null;
  } finally {
    try { db?.close(); } catch {}
  }
}

// Never associate a record with a pane unless its live process holds that file.
export async function resolveRecordConversation({ agent, projectRoot, shellPid, home = homedir(), scan = ownershipScan(), verifyLiveProcess } = {}) {
  if (!projectRoot || !Number.isSafeInteger(shellPid) || shellPid <= 0) return null;
  if (!verifyLiveProcess && !pidAlive(shellPid)) return null;
  const candidates = [];
  const samePath = (a, b) => resolve(a.replace(/^\\\\\?\\/, '')).toLowerCase() === resolve(b).toLowerCase();
  let db;
  try {
    if (agent === 'muse') {
      db = new DatabaseSync(join(home, '.local', 'share', 'muse', 'session-index.db'), { readOnly: true });
      for (const row of db.prepare('SELECT session_id, workspace_root, session_log_path FROM sessions').all()) {
        if (scan.signal.aborted) return null;
        if (isValidConversationId(row.session_id) && typeof row.workspace_root === 'string' && typeof row.session_log_path === 'string' && samePath(row.workspace_root, projectRoot)) {
          candidates.push({ id: row.session_id, file: row.session_log_path });
        }
      }
    } else if (agent === 'gemini' || agent === 'gemini-cli') {
      const tmp = join(home, '.gemini', 'tmp');
      let slug;
      try {
        const projects = JSON.parse(readFileSync(join(home, '.gemini', 'projects.json'), 'utf8')).projects;
        slug = Object.entries(projects).find(([root]) => samePath(root, projectRoot))?.[1];
      } catch {}
      const hash = createHash('sha256').update(resolve(projectRoot)).digest('hex');
      for (const dir of new Set([hash, slug].filter((v) => typeof v === 'string' && /^[a-zA-Z0-9_-]+$/.test(v)))) {
        const chats = join(tmp, dir, 'chats');
        let names;
        try { names = readdirSync(chats); } catch { continue; }
        for (const name of names) {
          if (!/^session-.*\.json$/.test(name)) continue;
          const file = join(chats, name);
          if (scan.signal.aborted) return null;
          candidates.push({ file, hash });
        }
      }
    }
    const matches = await liveCandidates(candidates, shellPid, scan, verifyLiveProcess);
    if (matches.length !== 1) return null;
    if (agent === 'muse') return matches[0];
    const { file, hash } = matches[0];
    const record = JSON.parse(readFileSync(file, 'utf8'));
    return isValidConversationId(record.sessionId) && record.projectHash === hash ? { id: record.sessionId, file } : null;
  } catch { return null; } finally { try { db?.close(); } catch {} }
}

// Claude Code notes each running session in ~/.claude/sessions/<pid>.json. A pane whose conversation
// Jackalope did not choose itself (a reattached terminal, or `claude` typed by hand) is matched to it.
export async function resolveClaudeConversation({ projectRoot, shellPid, home = homedir(), scan = ownershipScan(), parents } = {}) {
  if (!projectRoot || !Number.isSafeInteger(shellPid) || shellPid <= 0) return null;
  const directory = join(home, '.claude', 'sessions');
  const here = resolve(projectRoot).toLowerCase();
  const candidates = [];
  try {
    for (const name of readdirSync(directory)) {
      if (!name.endsWith('.json')) continue;
      try {
        const record = JSON.parse(readFileSync(join(directory, name), 'utf8'));
        if (isValidConversationId(record.sessionId) && typeof record.cwd === 'string' && resolve(record.cwd).toLowerCase() === here) candidates.push(record);
      } catch {}
    }
    if (!candidates.length) return null;
    const table = parents ?? (windows ? await scan.parents() : null);
    if (!table) return null;
    const matches = candidates.filter((record) => table.has(record.pid) && pidInTree(record.pid, shellPid, table));
    return matches.length === 1 ? matches[0].sessionId : null;
  } catch { return null; }
}
