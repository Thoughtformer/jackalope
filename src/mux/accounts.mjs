import fs from 'node:fs/promises';
import path from 'node:path';
import { parseRoutingToml, readAccountsSafe } from './router.mjs';
import { defaultAgentRegistry } from '../agent-registry.mjs';
import { loadAllocation } from '../allocation-config.mjs';

export { readAccountsSafe as listAccounts };

const fileLocks = new Map();

const LOCK_STALE_MS = 15_000;
const LOCK_WAIT_MS = 8_000;

function pidAlive(pid) {
  try { process.kill(pid, 0); return true; } catch (error) { return error.code === 'EPERM'; }
}

// Two Jackalope windows are separate processes, so the in-process queue below is not enough:
// a read-modify-write from each could silently drop the other's change. An exclusive lock file
// serializes them, and a lock left behind by a crashed process is detected and removed.
export async function withProcessLock(file, fn, { staleMs = LOCK_STALE_MS, waitMs = LOCK_WAIT_MS } = {}) {
  const lockFile = `${file}.lock`;
  await fs.mkdir(path.dirname(file), { recursive: true });
  const deadline = Date.now() + waitMs;
  for (;;) {
    try {
      const handle = await fs.open(lockFile, 'wx');
      try { await handle.writeFile(JSON.stringify({ pid: process.pid, at: Date.now() })); } finally { await handle.close(); }
      break;
    } catch (error) {
      // Windows reports a lock file that another process is still deleting as EPERM/EACCES/EBUSY rather than
      // EEXIST. That is contention too: wait and try again instead of failing the caller.
      if (!['EEXIST', 'EPERM', 'EACCES', 'EBUSY'].includes(error.code)) throw error;
      if (error.code !== 'EEXIST') {
        if (Date.now() > deadline) throw new Error('Another Jackalope window is updating accounts. Try again in a moment.');
        await new Promise((resolve) => setTimeout(resolve, 25));
        continue;
      }
      let holder = null;
      try { holder = JSON.parse(await fs.readFile(lockFile, 'utf8')); } catch { /* being written, or unreadable */ }
      let age = Date.now() - (holder?.at ?? 0);
      if (!holder) { try { age = Date.now() - (await fs.stat(lockFile)).mtimeMs; } catch { continue; } }
      if (age > staleMs || (holder?.pid && holder.pid !== process.pid && !pidAlive(holder.pid))) {
        await fs.rm(lockFile, { force: true });
        continue;
      }
      if (Date.now() > deadline) throw new Error('Another Jackalope window is updating accounts. Try again in a moment.');
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
  }
  try { return await fn(); } finally { await releaseLock(lockFile); }
}

// A reader holding the file open can make the delete fail briefly on Windows; retry before giving up.
async function releaseLock(lockFile) {
  for (let attempt = 0; ; attempt += 1) {
    try { await fs.rm(lockFile, { force: true }); return; } catch (error) {
      if (attempt >= 20 || !['EPERM', 'EACCES', 'EBUSY'].includes(error.code)) throw error;
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
  }
}

function withFileLock(file, fn) {
  const key = path.resolve(file).toLowerCase();
  const prev = fileLocks.get(key) ?? Promise.resolve();
  const locked = () => withProcessLock(file, fn);
  const next = prev.then(locked, locked);
  const tail = next.then(() => { if (fileLocks.get(key) === tail) fileLocks.delete(key); }, () => { if (fileLocks.get(key) === tail) fileLocks.delete(key); });
  fileLocks.set(key, tail);
  return next;
}

async function writeAccountsAtomic(file, content) {
  await fs.mkdir(path.dirname(file), { recursive: true });
  try { await fs.copyFile(file, file + '.bak'); } catch {}
  const temp = `${file}.${process.pid}.${Math.random().toString(36).slice(2, 8)}.tmp`;
  const fh = await fs.open(temp, 'w');
  try {
    await fh.writeFile(content, 'utf8');
    await fh.sync();
  } finally {
    await fh.close();
  }
  try { await fs.rename(temp, file); } catch (error) { await fs.rm(temp, { force: true }); throw error; }
}

export function addAccount(file, account) {
  return withFileLock(file, async () => {
  const { id, provider, label, role, tier, surface, browser_profile, browser, color } = account;
  if (!/^[\w-]+$/.test(id ?? '') || !label ||
      !/^[a-z0-9][a-z0-9-]{0,47}$/.test(provider ?? '') ||
      (role !== undefined && !/^[a-z][a-z0-9_-]{0,31}$/.test(role)) ||
      (surface === 'chat-manual' && !role) ||
      !['free', 'paid'].includes(tier) ||
      (browser !== undefined && !['brave', 'chrome', 'edge', 'embedded'].includes(browser)) ||
      (color !== undefined && !['', 'amber', 'blue', 'green', 'pink', 'violet'].includes(color)) ||
      !['chat-manual', 'agent', 'api'].includes(surface) ||
      (surface === 'chat-manual' && !browser_profile)) {
    throw new Error('Provide a valid id, provider, label, role, tier, surface, and browser profile for chat accounts');
  }
  if ((await readAccountsSafe(file)).some((entry) => entry.id === id)) {
    throw new Error(`Account already exists: ${id}`);
  }
  const fields = { id, provider, label, role, tier, surface, browser_profile, browser, color, capped_until: '' };
  const lines = Object.entries(fields).filter(([, value]) => value !== undefined)
    .map(([key, value]) => `${key} = ${JSON.stringify(value)}`);
  let prior = '';
  try { prior = await fs.readFile(file, 'utf8'); } catch (err) { if (err.code !== 'ENOENT') throw err; }
  await writeAccountsAtomic(file, prior + `\n[[account]]\n${lines.join('\n')}\n`);
  let known = defaultAgentRegistry.byId.has(provider);
  try {
    const allocation = loadAllocation();
    known ||= [...allocation.subscriptions, ...allocation.surfaces].some((entry) => entry.id === provider);
  } catch { /* An account can still be added if allocation config is unavailable. */ }
  return known ? null : `Warning: provider "${provider}" is not a known agent, subscription, or surface id.`;
  });
}

export function setAccountFields(file, id, fields) {
  return withFileLock(file, async () => {
  if ((fields.color !== undefined && !['', 'amber', 'blue', 'green', 'pink', 'violet'].includes(fields.color)) ||
      (fields.tier !== undefined && !['free', 'paid'].includes(fields.tier))) throw new Error('Invalid account settings');
  const content = await fs.readFile(file, 'utf8');
  const blocks = content.split(/(?=^[ \t]*\[\[account\]\])/m);
  const index = blocks.findIndex((block) => {
    const account = parseRoutingToml(block).account?.[0];
    return account?.id === id && account.surface === 'chat-manual';
  });
  if (index < 0) return false;
  for (const key of ['color', 'tier']) {
    if (fields[key] === undefined) continue;
    const assignment = `${key} = ${JSON.stringify(fields[key])}`;
    const line = new RegExp(`^([ \\t]*)${key}[ \\t]*=[ \\t]*(?:"(?:\\\\.|[^"\\\\])*"|'[^']*')`, 'm');
    blocks[index] = line.test(blocks[index])
      ? blocks[index].replace(line, (_, indent) => indent + assignment)
      : blocks[index].replace(/^(\s*\[\[account\]\][^\r\n]*)(\r?\n)/, (_, heading, newline) => heading + newline + assignment + newline);
  }
  await writeAccountsAtomic(file, blocks.join(''));
  return true;
  });
}

export function capAccount(file, id, until) {
  return withFileLock(file, async () => {
  if (!/^\d{4}-\d{2}-\d{2}T.*(?:Z|[+-]\d{2}:\d{2})$/.test(until ?? '') ||
      !Number.isFinite(Date.parse(until))) {
    throw new Error('Provide an ISO timestamp with a time zone');
  }
  const content = await fs.readFile(file, 'utf8');
  const blocks = content.split(/(?=^[ \t]*\[\[account\]\])/m);
  const index = blocks.findIndex((block) => parseRoutingToml(block).account?.[0]?.id === id);
  if (index < 0) throw new Error(`Unknown account: ${id}`);
  const assignment = `capped_until = ${JSON.stringify(until)}`;
  const capLine = /^([ \t]*)capped_until[ \t]*=[ \t]*"[^"]*"/m;
  const block = blocks[index];
  blocks[index] = capLine.test(block)
    ? block.replace(capLine, (_, indent) => indent + assignment)
    : block.replace(/^(\s*\[\[account\]\][^\r\n]*)(\r?\n)/, (_, heading, newline) =>
      heading + newline + assignment + newline);
  await writeAccountsAtomic(file, blocks.join(''));
  });
}

export function removeAccount(file, id) {
  return withFileLock(file, async () => {
  const content = await fs.readFile(file, 'utf8');
  const blocks = content.split(/(?=^[ \t]*\[\[account\]\])/m);
  const index = blocks.findIndex((block) => {
    const account = parseRoutingToml(block).account?.[0];
    return account?.id === id && account.surface === 'chat-manual';
  });
  if (index < 0) return false;
  blocks.splice(index, 1);
  await writeAccountsAtomic(file, blocks.join(''));
  return true;
  });
}

export function renameAccount(file, id, name) {
  return withFileLock(file, async () => {
  const label = typeof name === 'string' ? name.trim() : '';
  if (!label || label.length > 80 || /[\r\n\x00-\x1f]/.test(label)) throw new Error('Enter a name of 1 to 80 characters.');
  const content = await fs.readFile(file, 'utf8');
  const blocks = content.split(/(?=^[ \t]*\[\[account\]\])/m);
  const index = blocks.findIndex((block) => {
    const account = parseRoutingToml(block).account?.[0];
    return account?.id === id && account.surface === 'chat-manual';
  });
  if (index < 0) return false;
  const assignment = `label = ${JSON.stringify(label)}`;
  const labelLine = /^([ \t]*)label[ \t]*=[ \t]*(?:"(?:\\.|[^"\\])*"|'[^']*')/m;
  const block = blocks[index];
  blocks[index] = labelLine.test(block)
    ? block.replace(labelLine, (_, indent) => indent + assignment)
    : block.replace(/^(\s*\[\[account\]\][^\r\n]*)(\r?\n)/, (_, heading, newline) =>
      heading + newline + assignment + newline);
  await writeAccountsAtomic(file, blocks.join(''));
  return true;
  });
}
