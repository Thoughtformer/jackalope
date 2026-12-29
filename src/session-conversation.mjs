import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { isValidConversationId } from './agent-registry.mjs';
import { verifyCodexLockOwner } from './codex-lock.mjs';
import { pidAlive } from './pid-alive.mjs';

function workspaceMatches(workspaceUris, projectRoot) {
  if (typeof projectRoot !== 'string' || !projectRoot) return false;
  let uris;
  try { uris = JSON.parse(workspaceUris); } catch { return false; }
  if (!Array.isArray(uris)) return false;
  const want = pathToFileURL(resolve(projectRoot)).href.replace(/\/+$/, '').toLowerCase();
  return uris.some((uri) => String(uri ?? '').replace(/\/+$/, '').toLowerCase() === want);
}

/**
 * Attach an Antigravity conversation to a pane only when the summary row is this
 * workspace and a live process in the pane's tree holds that conversation db.
 * Zero or more than one match is not attached.
 */
export function resolveAgyConversation({
  projectRoot,
  shellPid,
  home = homedir(),
  verifyLiveProcess,
} = {}) {
  if (typeof projectRoot !== 'string' || !projectRoot) return null;
  if (!Number.isSafeInteger(shellPid) || shellPid <= 0) return null;
  if (!verifyLiveProcess && !pidAlive(shellPid)) return null;
  const indexPath = join(home, '.gemini', 'antigravity-cli', 'conversation_summaries.db');
  if (!existsSync(indexPath)) return null;
  const verify = verifyLiveProcess ?? (({ conversationId, shellPid: pid }) => verifyCodexLockOwner({
    shellPid: pid,
    lockPath: join(home, '.gemini', 'antigravity-cli', 'conversations', `${conversationId}.db`),
  }));
  let db;
  try {
    db = new DatabaseSync(indexPath, { readOnly: true });
    const rows = db.prepare('SELECT conversation_id, workspace_uris FROM conversation_summaries').all();
    const matches = [];
    for (const row of rows) {
      const id = row.conversation_id;
      if (!isValidConversationId(id) || !workspaceMatches(row.workspace_uris, projectRoot)) continue;
      if (verify({ conversationId: id, shellPid }) !== true) continue;
      matches.push(id);
      if (matches.length > 1) return null;
    }
    return matches.length === 1 ? matches[0] : null;
  } catch {
    return null;
  } finally {
    try { db?.close(); } catch {}
  }
}
