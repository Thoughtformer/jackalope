import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

export function isDocsOnlyPath(filePath) {
  const normalized = String(filePath || '').trim().replace(/\\/g, '/').replace(/^\.\//, '');
  if (!normalized) return false;
  if (normalized.startsWith('docs/')) return true;
  if (/\.md$/i.test(normalized)) return true;
  return false;
}

export function needsFullCi(changedFiles) {
  const list = Array.isArray(changedFiles)
    ? changedFiles.map((f) => String(f || '').trim()).filter(Boolean)
    : [];
  if (list.length === 0) return true;
  return list.some((file) => !isDocsOnlyPath(file));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const args = process.argv.slice(2);
  let files = args;
  if (files.length === 0 && !process.stdin.isTTY) {
    files = readFileSync(0, 'utf8').split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  }
  const code = needsFullCi(files);
  process.stdout.write(`code=${code}\n`);
}
