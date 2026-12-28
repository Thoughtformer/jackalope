import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

function normalize(value) {
  const entities = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };
  return value.replace(/<\/?(?:p|div|br|li|h[1-6]|tr|td|th|section|article|blockquote)\b[^>]*>/gi, ' ').replace(/<[^>]*>/g, '')
    .replace(/&(#x[\da-f]+|#\d+|amp|lt|gt|quot|apos|nbsp);/gi, (match, entity) => {
      if (entity[0] === '#') {
        const hex = entity[1].toLowerCase() === 'x';
        const code = Number.parseInt(entity.slice(hex ? 2 : 1), hex ? 16 : 10);
        return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : match;
      }
      return entities[entity.toLowerCase()];
    })
    .replace(/[‘’‚‛]/g, "'").replace(/[“”„‟]/g, '"')
    .replace(/[*_~`]+/g, '').replace(/\s+/g, ' ').trim().toLowerCase();
}

function collect(value, entries, file) {
  if (!value || typeof value !== 'object') return;
  if (!Array.isArray(value) && typeof value.url === 'string' && typeof value.quote === 'string') entries.push({ file, url: value.url, quote: value.quote });
  for (const child of Object.values(value)) collect(child, entries, file);
}

export async function checkSources(files, { fetch: fetchPage = globalThis.fetch } = {}) {
  const entries = [];
  for (const file of files) collect(JSON.parse(await readFile(file, 'utf8')), entries, file);
  const pages = new Map();
  for (const { url } of entries) {
    if (pages.has(url)) continue;
    pages.set(url, (async () => {
      try {
        let current = url;
        const signal = AbortSignal.timeout(20000);
        for (let redirects = 0; redirects <= 10; redirects++) {
          if (new URL(current).protocol !== 'https:') return null;
          const response = await fetchPage(current, { signal, redirect: 'manual' });
          if ([301, 302, 303, 307, 308].includes(response.status)) {
            const location = response.headers.get('location');
            if (!location || redirects === 10) return null;
            current = new URL(location, current).href;
            continue;
          }
          if (!response.ok || (response.url && new URL(response.url).protocol !== 'https:')) return null;
          return normalize(await response.text());
        }
        return null;
      } catch { return null; }
    })());
  }
  const results = await Promise.all(entries.map(async (entry) => {
    const page = await pages.get(entry.url);
    return { ...entry, status: page === null ? 'unreachable' : page.includes(normalize(entry.quote)) ? 'found' : 'missing' };
  }));
  return { results, found: results.filter((r) => r.status === 'found').length, missing: results.filter((r) => r.status === 'missing').length, unreachable: results.filter((r) => r.status === 'unreachable').length };
}

export async function run(files, { fetch, write = console.log } = {}) {
  const report = await checkSources(files, { fetch: fetch ?? globalThis.fetch });
  write(`Found: ${report.found}; missing: ${report.missing}; unreachable: ${report.unreachable}`);
  for (const result of report.results) if (result.status !== 'found') write(`${result.status}: ${result.file}: ${result.url} — ${result.quote}`);
  return report.results.length && !report.missing && !report.unreachable ? 0 : 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try { process.exitCode = await run(process.argv.slice(2)); }
  catch (error) { console.error(error.message); process.exitCode = 1; }
}
