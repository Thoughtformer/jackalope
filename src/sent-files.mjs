// Files an agent made on its own computer in the cloud. The chat shows only a name, so the file itself
// has to be found on this PC or fetched before it can be opened.
import { lstatSync, readdirSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { launch, resolveProviderCommand } from './providers.mjs';
import { fault } from './workbench-common.mjs';

// Only documents open with a click. Anything that could run is shown in its folder instead.
const DOCUMENT = /\.(?:pdf|docx?|xlsx?|pptx?|odt|ods|odp|rtf|txt|md|csv|tsv|json|log|png|jpe?g|gif|webp|bmp|mp[34]|webm|wav|html?)$/i;
export const opensDirectly = (path) => DOCUMENT.test(path);

// Terminals wrap long names, so spacing is not compared.
const plain = (name) => String(name).replace(/\s+/g, '').toLowerCase();
const museFolder = (home) => join(home, 'Downloads', 'muse');

function filesIn(folder) {
  try {
    return readdirSync(folder, { withFileTypes: true }).filter((entry) => entry.isFile()).map((entry) => join(folder, entry.name));
  } catch { return []; }
}

/** The newest copy already on this PC: Downloads, Muse's downloads, or what the ChatGPT app saved when it showed the file. */
export function findSavedFile(name, { home = homedir(), temp = tmpdir() } = {}) {
  let previews = [];
  try { previews = readdirSync(temp).filter((entry) => entry.startsWith('codex-file-preview-')).map((entry) => join(temp, entry)); } catch {}
  const wanted = plain(name);
  return [museFolder(home), join(home, 'Downloads'), ...previews].flatMap(filesIn)
    .filter((path) => plain(path.slice(Math.max(path.lastIndexOf('\\'), path.lastIndexOf('/')) + 1)) === wanted)
    .map((path) => ({ path, time: lstatSync(path).mtimeMs }))
    .sort((a, b) => b.time - a.time)[0]?.path ?? null;
}

async function runMuse(args) {
  const resolved = resolveProviderCommand('muse-cli');
  if (!resolved.command) throw fault(404, 'muse-cli is not installed, so this file cannot be fetched.');
  const lines = [];
  const result = await launch(resolved.command, [...resolved.prefixArgs, ...args], { timeout: 300_000, onLine: (line) => lines.push(line) });
  let rows;
  try { rows = JSON.parse(lines.join('\n')); } catch {}
  if (!Array.isArray(rows)) throw fault(502, result.reason || 'Muse did not answer. Check that you are signed in, then try again.');
  return rows;
}

/** Downloads a file Muse sent, by the name its chat shows, into the folder Muse's own app uses. */
export async function fetchMuseFile(name, { home = homedir(), run = runMuse } = {}) {
  const wanted = plain(name);
  const rows = await run(['files', '--limit', '200']);
  const base = (path) => { const last = String(path).split('?')[0].split('/').pop(); try { return decodeURIComponent(last); } catch { return last; } };
  const match = rows.filter((row) => typeof row?.path === 'string' && /^sandbox:\/\//.test(row.path) && [row.label, base(row.path)].some((label) => label && plain(label) === wanted))
    .sort((a, b) => (b.seq ?? 0) - (a.seq ?? 0))[0];
  if (!match) throw fault(404, `"${name}" is not in Muse's last 200 messages. Ask Muse to send it again.`);
  const [saved] = await run(['download', match.path, '-o', museFolder(home)]);
  if (!saved?.file) throw fault(502, `Muse could not send the file: ${saved?.error ?? 'no reason given'}`);
  return saved.file;
}

/** A file an agent sent, as a path on this PC. Muse's are fetched; Dot's open only when the ChatGPT app has put a copy on this PC. */
export async function sentFilePath(name, agent, options = {}) {
  if (typeof name !== 'string' || !name.trim() || name.length > 255 || /[\\/\x00-\x1f\x7f]/.test(name)) throw fault(400, 'Choose a valid file name.');
  if (agent === 'muse-cli') return fetchMuseFile(name.trim(), options);
  const saved = findSavedFile(name, options);
  if (!saved) throw fault(404, `"${name.trim()}" is still on Dot's computer.`);
  return saved;
}
