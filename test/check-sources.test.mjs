import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { checkSources, run } from '../scripts/check-sources.mjs';
import { removeTemp } from './remove-temp.mjs';

async function fixture(value, action) {
  const dir = await mkdtemp(join(tmpdir(), 'quote-check-'));
  try { const path = join(dir, 'data.json'); await writeFile(path, JSON.stringify(value)); return await action(path); }
  finally { await removeTemp(dir); }
}

test('finds nested quotes in HTML and fetches each URL once', async () => {
  await fixture({ nested: [{ url: 'https://example.com', quote: '“A small & useful” discovery' }, { url: 'https://example.com', quote: 'another result' }] }, async (path) => {
    let calls = 0;
    const report = await checkSources([path], { fetch: async () => { calls++; return { ok: true, text: async () => '<p>"A <b>small &amp; useful</b>" discovery</p><p>Another result</p>' }; } });
    assert.equal(report.found, 2); assert.equal(calls, 1);
  });
});

test('reports missing quotes and returns failure', async () => {
  await fixture({ url: 'https://example.com', quote: 'absent' }, async (path) => {
    const lines = [];
    const code = await run([path], { fetch: async () => ({ ok: true, text: async () => 'different text' }), write: (line) => lines.push(line) });
    assert.equal(code, 1); assert.match(lines[0], /missing: 1/); assert.match(lines[1], /^missing:/);
  });
});

test('non-https and failed fetches are unreachable without requesting non-https', async () => {
  await fixture([{ url: 'http://example.com', quote: 'x' }, { url: 'https://example.com', quote: 'x' }], async (path) => {
    const calls = [];
    const report = await checkSources([path], { fetch: async (url) => { calls.push(url); throw new Error('offline'); } });
    assert.deepEqual(calls, ['https://example.com']); assert.equal(report.unreachable, 2);
  });
});

test('a file without quoted entries fails', async () => {
  await fixture({ url: 'https://example.com' }, async (path) => {
    assert.equal(await run([path], { write() {} }), 1);
  });
});

test('follows HTTPS redirects and rejects a redirect to HTTP', async () => {
  await fixture([{ url: 'https://example.com/old', quote: 'moved text' }, { url: 'https://example.com/insecure', quote: 'x' }], async (path) => {
    const calls = [];
    const report = await checkSources([path], { fetch: async (url, options) => {
      calls.push(url);
      assert.equal(options.redirect, 'manual');
      if (url.endsWith('/old')) return { status: 301, headers: new Headers({ location: '/new' }) };
      if (url.endsWith('/insecure')) return { status: 302, headers: new Headers({ location: 'http://example.com/new' }) };
      return { status: 200, ok: true, url, text: async () => 'moved text' };
    } });
    assert.equal(report.found, 1);
    assert.equal(report.unreachable, 1);
    assert.deepEqual(calls.sort(), ['https://example.com/insecure', 'https://example.com/new', 'https://example.com/old'].sort());
  });
});
