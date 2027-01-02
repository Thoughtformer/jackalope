import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { findDocumentLinks, sentFileAtRow } from '../public/terminal-media.mjs';
import { fetchMuseFile, findSavedFile, opensDirectly, sentFilePath } from '../src/sent-files.mjs';
import { removeTempSync } from './remove-temp.mjs';

test('a file Dot sent is read without the chat frame, the paperclip or a leftover character', () => {
  const rows = ['  17:44 dot │ Please review both.', '            │ 📎 Ann_Lee_Resume(20270101-234346).pdf', '            ▏ 📎c Cover letter (1).pdf', '            │', '            │ 📎 A very long report name that', '            │ wraps over.docx', '› Ask Codex to do anything'];
  assert.equal(sentFileAtRow(rows, 0), null);
  assert.equal(sentFileAtRow(rows, 1), 'Ann_Lee_Resume(20270101-234346).pdf');
  assert.equal(sentFileAtRow(rows, 2), 'Cover letter (1).pdf');
  assert.equal(sentFileAtRow(rows, 3), null);
  assert.equal(sentFileAtRow(rows, 4), 'A very long report name that wraps over.docx');
  assert.equal(sentFileAtRow(rows, 6), null);
});

test('a file Muse sent is found from its title or its Download line', () => {
  const rows = ['  Here is the index.', '', '  ┃   FILE  Overnight research', '  ┃         index', '  ┃         2.2 KB  ·  ↓ Download', '', '  FILE names are listed below'];
  for (const row of [2, 3, 4]) assert.equal(sentFileAtRow(rows, row), 'Overnight research index');
  for (const row of [0, 1, 5, 6]) assert.equal(sentFileAtRow(rows, row), null);
});

test('links in a line are addresses and real file names, not ordinary words', () => {
  const found = (line) => findDocumentLinks(line).map((link) => link.value);
  assert.deepEqual(found('Saved C:\\Users\\Ann Lee\\My notes\\plan v2.pdf and docs/GUIDE.md:42, see https://example.com/a.pdf.'),
    ['https://example.com/a.pdf', 'C:\\Users\\Ann Lee\\My notes\\plan v2.pdf', 'docs/GUIDE.md']);
  assert.deepEqual(found('file:///C:/My%20files/a.png'), ['C:/My files/a.png']);
  assert.deepEqual(found('and/or 1/3 v1.2.3 e.g. done. 50% (ok)'), []);
  const line = '  see (report.docx)';
  const [link] = findDocumentLinks(line);
  assert.equal(line.slice(link.start, link.end), 'report.docx');
});

test('the newest saved copy is found, and only documents open directly', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'sent-files-')); t.after(() => removeTempSync(root));
  const home = join(root, 'home'), temp = join(root, 'temp');
  const put = (folder, name, time) => { mkdirSync(folder, { recursive: true }); const path = join(folder, name); writeFileSync(path, name); utimesSync(path, time, time); return path; };
  put(join(home, 'Downloads'), 'Plan (1).pdf', 1000);
  const newest = put(join(temp, 'codex-file-preview-abc'), 'Plan (1).pdf', 2000);
  put(join(temp, 'something-else'), 'Plan (1).pdf', 3000);
  assert.equal(findSavedFile('plan(1).pdf', { home, temp }), newest);
  assert.equal(findSavedFile('Plan (2).pdf', { home, temp }), null);
  for (const name of ['a.pdf', 'b.DOCX', 'c.md', 'd.html']) assert.equal(opensDirectly(name), true, name);
  for (const name of ['a.exe', 'a.pdf.lnk', 'a.bat', 'a.ps1', 'a.js', 'a.docm', 'a']) assert.equal(opensDirectly(name), false, name);
});

test('a Muse file is fetched by its title, newest first, and a missing one says so', async () => {
  const calls = [];
  const run = async (args) => {
    calls.push(args);
    return args[0] === 'download' ? [{ file: 'C:\\saved.md' }]
      : [{ seq: 1, label: 'Index', path: 'sandbox://workspace/old.md' }, { seq: 9, label: 'Index', path: 'sandbox://workspace/new.md' }, { seq: 10, label: 'Index', path: '--force' }];
  };
  assert.equal(await fetchMuseFile('index', { home: 'H', run }), 'C:\\saved.md');
  assert.deepEqual(calls[1], ['download', 'sandbox://workspace/new.md', '-o', join('H', 'Downloads', 'muse')]);
  assert.equal(await sentFilePath('new.md', 'muse-cli', { home: 'H', run }), 'C:\\saved.md');
  await assert.rejects(fetchMuseFile('Other', { run }), { statusCode: 404 });
  await assert.rejects(fetchMuseFile('Index', { run: async (args) => (args[0] === 'files' ? [{ seq: 1, label: 'Index', path: 'sandbox://a' }] : [{ error: 'gone' }]) }), /gone/);
  for (const bad of ['', '..\\a.pdf', 'a/b.pdf', 'a\nb.pdf', 'x'.repeat(300)]) await assert.rejects(sentFilePath(bad, 'codex'), { statusCode: 400 });
});
