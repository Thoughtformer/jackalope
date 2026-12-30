import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import test from 'node:test';
import { createWorkbench, redactExportedScrollback, stripTerminalEscapes, validateExternalUrl } from '../src/workbench.mjs';
import { extractImagePaths, extractTerminalFileCandidate, extractTerminalUrlCandidate, joinWrappedTerminalRows, normalizeTerminalCandidate, normalizeTerminalUrl } from '../public/terminal-media.mjs';

import { removeTemp } from './remove-temp.mjs';

test('terminal image paths preserve literal percent signs and handle malformed URI text', () => {
  const paths = extractImagePaths('C:\\photos\\100%.png\nfile:///C:/bad%xx.png\nC:\\broken\ud800.png');
  assert.ok(paths.includes('C:\\photos\\100%.png'));
  assert.ok(paths.includes('file:///C:/bad%xx.png'));
  assert.ok(paths.every(path => encodeURIComponent(path)));
  assert.equal(normalizeTerminalCandidate('C:\\photos\\100%.png'), 'C:\\photos\\100%.png');
  assert.equal(normalizeTerminalCandidate('file:///C:/bad%xx.png'), null);
  assert.equal(normalizeTerminalCandidate('file:///C:/my%20photo.png'), 'C:/my photo.png');
});
async function fixture(t) {
  const temp = resolve(tmpdir());
  const directory = await mkdtemp(join(temp, 'jackalope-workbench-'));
  const root = join(directory, 'workspace');
  const stateDirectory = join(root, '.jackalope');
  await mkdir(root);
  const workbench = createWorkbench({ root, stateDirectory });
  t.after(async () => {
    await workbench.close();
    if (dirname(directory) === temp && /^jackalope-workbench-[a-z0-9]+$/i.test(basename(directory))) {
      await removeTemp(directory);
    }
  });
  return { directory, root, run: workbench.handle };
}

async function eventual(read, accept, message) {
  const start = Date.now();
  while (Date.now() - start < 10000) {
    const result = await read();
    if (accept(result)) return result;
    await delay(80);
  }
  assert.fail(message);
}

test('scoped explorer, text editor and binary upload keep outside locations protected', async (t) => {
  const { directory, root, run } = await fixture(t);
  await mkdir(join(root, 'docs'));
  await writeFile(join(root, '.env'), 'workspace secret fixture');
  await writeFile(join(directory, 'outside.txt'), 'outside fixture');
  const outsideFolder = join(directory, 'outside');
  await mkdir(outsideFolder);
  await writeFile(join(outsideFolder, 'outside.txt'), 'outside fixture');
  await symlink(outsideFolder, join(root, 'junction'), 'junction');
  assert.deepEqual((await run('tool.files')).entries, [{ name: 'docs', path: 'docs', kind: 'directory' }]);
  assert.deepEqual(await run('tool.write', { path: 'docs/note.txt', text: 'café · 日本語' }), { path: 'docs/note.txt' });
  assert.deepEqual(await run('tool.read', { path: 'docs/note.txt' }), { path: 'docs/note.txt', text: 'café · 日本語' });
  assert.deepEqual(await run('tool.write', { path: 'docs/note.txt', text: 'updated' }), { path: 'docs/note.txt' });
  assert.equal((await run('tool.read', { path: 'docs/note.txt' })).text, 'updated');

  const upload = { path: 'docs', name: 'drop.png', data: Buffer.from([137, 0, 45]).toString('base64') };
  assert.deepEqual(await run('tool.upload', upload), { path: 'docs/drop.png' });
  await assert.rejects(run('tool.upload', upload), { statusCode: 409 });
  await assert.rejects(run('tool.read', { path: 'docs/drop.png' }), { statusCode: 415 });
  for (const path of ['../outside.txt', 'junction/outside.txt', '.env', 'docs/note.txt:stream', 'NUL.txt']) {
    await assert.rejects(run('tool.read', { path }), { statusCode: 403 });
  }
  await assert.rejects(run('tool.read', { path: join(directory, 'outside.txt') }), { statusCode: 400 });
  assert.equal((await run('tool.integration', { kind: 'git' })).ok, true);
  await assert.rejects(run('tool.integration', { kind: 'git', operation: 'push' }), { statusCode: 403 });
  await assert.rejects(run('tool.integration', { kind: 'cloudflare', operation: 'deploy' }), { statusCode: 403 });
});

test('the terminal runs PowerShell or the local shell, retains output and stops its own session', { timeout: 15000 }, async (t) => {
  const { run } = await fixture(t);
  const terminal = await run('tool.terminalStart');
  assert.ok(['herdr', 'pipe'].includes(terminal.transport));
  if (process.env.JACKALOPE_REQUIRE_HERDR === '1') assert.equal(terminal.transport, 'herdr');
  const marker = 'WORK' + 'BENCH-TERMINAL-OK';
  const command = process.platform === 'win32' ? "Write-Output ('WORK' + 'BENCH-TERMINAL-OK')" : "printf '%s%s\n' WORK BENCH-TERMINAL-OK";
  await run('tool.terminalInput', { id: terminal.id, text: command, submit: true });
  const output = await eventual(
    () => run('tool.terminalRead', { id: terminal.id }),
    ({ output }) => output.includes(marker), `no terminal output over ${terminal.transport}`);
  assert.equal(output.active, true);
  assert.ok(['idle', 'working', 'blocked'].includes(output.state));
  const tail = await run('tool.terminalRead', { id: terminal.id, offset: output.nextOffset });
  assert.deepEqual(
    { output: tail.output, nextOffset: tail.nextOffset, truncated: tail.truncated, active: tail.active, format: tail.format, state: tail.state },
    { output: '', nextOffset: output.nextOffset, truncated: false, active: true, format: terminal.format, state: output.state },
  );
  if (terminal.transport === 'herdr') {
    assert.deepEqual(await run('tool.terminalResize', { id: terminal.id, cols: 90, rows: 24 }), { cols: 90, rows: 24 });
    await run('tool.terminalKeys', { id: terminal.id, keys: ['enter'] });
  }
  assert.deepEqual(await run('tool.terminalStop', { id: terminal.id }), { stopped: true });
  await assert.rejects(run('tool.terminalRead', { id: terminal.id }), { statusCode: 404 });
});

test('static preview confines files and sends a reload event when edits land', { timeout: 15000 }, async (t) => {
  const { run, root } = await fixture(t);
  await mkdir(join(root, 'site'));
  await run('tool.write', { path: 'site/index.html', text: '<body><h1>Version one</h1><link rel="stylesheet" href="/theme.css"></body>' });
  await run('tool.write', { path: 'site/theme.css', text: 'h1{color:green}' });
  await writeFile(join(root, 'site', '.env'), 'hidden fixture');
  const preview = await run('tool.previewStart', { path: 'site' });
  const rootUrl = new URL(preview.url);
  assert.equal(rootUrl.hostname, '127.0.0.1');
  const page = await fetch(preview.url);
  assert.match(page.headers.get('content-security-policy'), /default-src 'none'/);
  assert.ok(page.headers.get('content-security-policy').includes(rootUrl.origin));
  assert.match(await page.text(), /Version one.*jackalope_preview_reload/);
  assert.equal(await (await fetch(new URL('theme.css', preview.url))).text(), 'h1{color:green}');
  assert.equal((await fetch(new URL('.env', preview.url))).status, 403);
  assert.equal((await fetch(new URL('api/control', preview.url))).status, 404);
  assert.equal((await fetch(preview.url, { method: 'POST' })).status, 403);

  const updates = await fetch(new URL('__jackalope_preview_updates', preview.url));
  const reader = updates.body.getReader();
  const decoder = new TextDecoder();
  assert.match(decoder.decode((await reader.read()).value), /connected/);
  await run('tool.write', { path: 'site/index.html', text: '<h1>Version two</h1>' });
  assert.match(decoder.decode((await reader.read()).value), /reload/);
  await reader.cancel();
  assert.match(await (await fetch(preview.url)).text(), /Version two/);
  assert.deepEqual(await run('tool.previewStop', { id: preview.id }), { stopped: true });
  await assert.rejects(fetch(preview.url));
});

test('trusted Node module preview returns responses, reloads changes and surfaces runtime evidence', { timeout: 15000 }, async (t) => {
  const { run } = await fixture(t);
  const path = 'preview.mjs';
  const script = (version) => `export default (request) => {
    console.log('render ${version}');
    return new Response(new URL(request.url).pathname + ': ${version}');
  };`;
  await run('tool.write', { path, text: script('first') });
  await assert.rejects(run('tool.previewStart', { path, mode: 'node' }), { statusCode: 400 });
  const preview = await run('tool.previewStart', { path, mode: 'node', trusted: true });
  const endpoint = new URL('example/route', preview.url);
  assert.equal(await (await fetch(endpoint)).text(), '/example/route: first');
  await run('tool.write', { path, text: script('second') });
  await eventual(async () => (await fetch(endpoint)).text(), (output) => output === '/example/route: second', 'Node preview did not reload');
  await eventual(() => run('tool.previewRead', { id: preview.id }), ({ output }) => output.includes('render second'), 'missing Node preview logs');
});

test('concurrent terminals stay isolated and detect blocked and done states', { timeout: 20000 }, async (t) => {
  const { run } = await fixture(t);
  const first = await run('tool.terminalStart');
  const second = await run('tool.terminalStart');
  assert.equal(first.state, 'idle');
  assert.equal(second.state, 'idle');
  const firstCmd = process.platform === 'win32' ? "Write-Output ('FIRST' + '-TERM-ONLY')" : "printf '%s%s\\n' FIRST -TERM-ONLY";
  const secondCmd = process.platform === 'win32' ? "Write-Output ('SECOND' + '-TERM-ONLY')" : "printf '%s%s\\n' SECOND -TERM-ONLY";
  await run('tool.terminalInput', { id: first.id, text: firstCmd, submit: true });
  await run('tool.terminalInput', { id: second.id, text: secondCmd, submit: true });
  const firstOut = await eventual(() => run('tool.terminalRead', { id: first.id }), ({ output }) => output.includes('FIRST-TERM-ONLY'), 'missing first terminal output');
  const secondOut = await eventual(() => run('tool.terminalRead', { id: second.id }), ({ output }) => output.includes('SECOND-TERM-ONLY'), 'missing second terminal output');
  assert.ok(!firstOut.output.includes('SECOND-TERM-ONLY'));
  assert.ok(!secondOut.output.includes('FIRST-TERM-ONLY'));

  const promptCmd = process.platform === 'win32'
    ? "[Console]::Out.Write('Confirm value: '); [Console]::Out.Flush(); $null = [Console]::In.ReadLine()"
    : "printf 'Confirm value: '; read _v";
  await run('tool.terminalInput', { id: first.id, text: promptCmd, submit: true });
  const blocked = await eventual(() => run('tool.terminalRead', { id: first.id }), (state) => state.state === 'blocked', 'terminal did not report blocked state');
  assert.equal(blocked.state, 'blocked');
  await run('tool.terminalInput', { id: first.id, text: 'ok', submit: true });
  await run('tool.terminalInput', { id: first.id, text: 'exit', submit: true });
  const done = await eventual(() => run('tool.terminalRead', { id: first.id }), (state) => state.state === 'done', 'terminal did not report done state');
  assert.equal(done.active, false);
  await run('tool.terminalStop', { id: first.id });
  await run('tool.terminalStop', { id: second.id });
});

test('headless Edge verifies a button in the owned workspace preview', { timeout: 30000 }, async (t) => {
  if (process.platform !== 'win32') return t.skip('Edge verification is for Windows.');
  const { run } = await fixture(t);
  await run('tool.write', {
    path: 'check.html',
    text: '<button id="run">Run</button><p id="status">Waiting</p><script>run.onclick = () => statusNode.textContent = "Verified"; const statusNode = document.getElementById("status");</script>',
  });
  const { id } = await run('tool.previewStart', { path: 'check.html' });
  const result = await run('tool.browserCheck', { id, selector: '#status', expected: 'Verified', clickSelector: '#run' });
  assert.equal(result.passed, true, JSON.stringify(result));
  assert.equal(result.browserErrors, 0);
  assert.match(result.sha256, /^[a-f0-9]{64}$/);
});

test('saved layouts write schemaVersion + .bak and recover cleanly from corrupt JSON', async (t) => {
  const { run, root } = await fixture(t);
  await run('tool.savedLayoutSave', { name: 'first', layout: { id: 'p1', kind: 'empty' } });
  await run('tool.savedLayoutSave', { name: 'second', layout: { id: 'p2', kind: 'files' } });
  const savedFile = join(root, '.jackalope', 'saved-layouts.json');
  const parsed = JSON.parse(await readFile(savedFile, 'utf8'));
  assert.equal(parsed.schemaVersion, 1);
  assert.equal(parsed.layouts.length, 2);
  // Corrupt the primary file; readSaved should quarantine it and fall back to .bak
  await writeFile(savedFile, '{corrupt json', 'utf8');
  const recovered = await run('tool.savedLayoutsList');
  assert.equal(recovered.layouts.length, 1);
  assert.equal(recovered.layouts[0].name, 'first');
});

test('terminal filename extractor parses paths, bare names, quotes, and rejects URLs or versions', () => {
  const line1 = 'Edited src/workbench.mjs:42:10 and package.json (Antigravity CLI 1.5.25)';
  assert.equal(extractTerminalFileCandidate(line1, line1.indexOf('workbench')), 'src/workbench.mjs');
  assert.equal(extractTerminalFileCandidate(line1, line1.indexOf('package')), 'package.json');
  assert.equal(extractTerminalFileCandidate(line1, line1.indexOf('1.5.25')), null);
  assert.equal(extractTerminalFileCandidate(line1, line1.indexOf('Edited')), null);

  const line2 = 'Saved "C:\\Projects\\open sorts\\my file.py" and see https://example.com/app.js';
  assert.equal(extractTerminalFileCandidate(line2, line2.indexOf('my file')), 'C:\\Projects\\open sorts\\my file.py');
  assert.equal(extractTerminalFileCandidate(line2, line2.indexOf('example.com')), null);

  // Quoted-span parity: text between two separate quoted strings must not be treated as quoted.
  const line3 = '"a" see readme.md "b"';
  assert.equal(extractTerminalFileCandidate(line3, line3.indexOf('readme')), 'readme.md');

  assert.equal(normalizeTerminalCandidate('file:///C:/Projects/open-sorts/app.mjs#L10-L20'), 'C:/Projects/open-sorts/app.mjs');
  assert.equal(normalizeTerminalCandidate('Makefile'), 'Makefile');

  const urlLine = 'Server ready at http://127.0.0.1:8787/app?x=1 and (https://en.wikipedia.org/wiki/Foo_(bar)).';
  assert.equal(extractTerminalUrlCandidate(urlLine, urlLine.indexOf('8787')), 'http://127.0.0.1:8787/app?x=1');
  assert.equal(extractTerminalUrlCandidate(urlLine, urlLine.indexOf('wikipedia')), 'https://en.wikipedia.org/wiki/Foo_(bar)');
  assert.equal(extractTerminalUrlCandidate(urlLine, urlLine.indexOf('Server')), null);
  assert.equal(normalizeTerminalUrl('javascript:alert(1)'), null);
  assert.equal(normalizeTerminalUrl('file:///C:/Windows/win.ini'), null);
  assert.equal(normalizeTerminalUrl('https://user:pass@example.com/'), null);
});

test('joinWrappedTerminalRows joins hard-wrapped 2 and 3+ row URLs from any row and preserves negative and soft-wrap cases', () => {
  const classifyAt = (rows, row, col, cols = 80) => {
    const loc = joinWrappedTerminalRows(rows, row, col, cols);
    const url = loc ? extractTerminalUrlCandidate(loc.line, loc.col) : null;
    const file = !url && loc ? extractTerminalFileCandidate(loc.line, loc.col) : null;
    return { url, file };
  };

  // 2-row hard-wrapped URL (row 2 "  31a/" previously misclassified as Explorer file path).
  const twoRow = [
    '  See https://github.com/Thoughtformer/jackalope/pull/78/commits/0123456789ab',
    '  31a/',
  ];
  const twoRowExpected = 'https://github.com/Thoughtformer/jackalope/pull/78/commits/0123456789ab31a/';
  assert.deepEqual(classifyAt(twoRow, 0, twoRow[0].indexOf('github')), { url: twoRowExpected, file: null });
  assert.deepEqual(classifyAt(twoRow, 1, twoRow[1].indexOf('31a')), { url: twoRowExpected, file: null });
  assert.deepEqual(classifyAt(twoRow, 1, 0), { url: null, file: null });
  assert.deepEqual(classifyAt(twoRow, 0, 79), { url: null, file: null });

  // 3-row hard-wrapped URL: click on row 1, middle row, and last row (plus trailing file on last row).
  const threeRow = [
    '  https://example.com/org/jackalope/actions/runs/12345678901234567890/job/9876',
    '  5432109876543210/step/12/logs/artifact-download-token-0123456789abcdef012345',
    '  6789abcdef/31a/ and edit public/pane-terminal.mjs',
    '  afterward',
  ];
  const threeRowExpected = 'https://example.com/org/jackalope/actions/runs/12345678901234567890/job/98765432109876543210/step/12/logs/artifact-download-token-0123456789abcdef0123456789abcdef/31a/';
  assert.deepEqual(classifyAt(threeRow, 0, threeRow[0].indexOf('example.com')), { url: threeRowExpected, file: null });
  assert.deepEqual(classifyAt(threeRow, 1, threeRow[1].indexOf('step/12')), { url: threeRowExpected, file: null });
  assert.deepEqual(classifyAt(threeRow, 2, threeRow[2].indexOf('31a/')), { url: threeRowExpected, file: null });
  assert.deepEqual(classifyAt(threeRow, 2, threeRow[2].indexOf('pane-terminal')), { url: null, file: 'public/pane-terminal.mjs' });

  // Negative: short URL followed by an indented word is not joined.
  const shortUrlRows = [
    '  https://example.com/docs',
    '  overview',
  ];
  assert.deepEqual(classifyAt(shortUrlRows, 0, shortUrlRows[0].indexOf('example.com')), { url: 'https://example.com/docs', file: null });
  assert.deepEqual(classifyAt(shortUrlRows, 1, shortUrlRows[1].indexOf('overview')), { url: null, file: null });
  const wideShortRows = [
    '  For configuration details and defaults, please consult https://example.com',
    '  overview',
  ];
  assert.deepEqual(classifyAt(wideShortRows, 0, wideShortRows[0].indexOf('example.com'), 120), { url: 'https://example.com/', file: null });
  assert.deepEqual(classifyAt(wideShortRows, 1, wideShortRows[1].indexOf('overview'), 120), { url: null, file: null });

  // A long URL that stops well short of the right edge is not wrapped.
  const longShortOfEdge = ['  https://github.com/Thoughtformer/jackalope/pull/79/files', '  public/app.mjs'];
  assert.deepEqual(classifyAt(longShortOfEdge, 1, 6, 160), { url: null, file: 'public/app.mjs' });

  // Negative: a file path row under unrelated text is still a file.
  const fileUnderProse = [
    '  Updated terminal right-click handling across the active workbench modules in',
    '  public/pane-terminal.mjs',
  ];
  assert.deepEqual(classifyAt(fileUnderProse, 1, fileUnderProse[1].indexOf('pane-terminal')), { url: null, file: 'public/pane-terminal.mjs' });

  // Negative: two separate URLs on two rows stay separate.
  const twoSeparateUrls = [
    '  https://github.com/Thoughtformer/jackalope/actions/runs/11111111111111111111',
    '  https://github.com/Thoughtformer/jackalope/actions/runs/22222222222222222222',
  ];
  assert.deepEqual(classifyAt(twoSeparateUrls, 0, 10), {
    url: 'https://github.com/Thoughtformer/jackalope/actions/runs/11111111111111111111',
    file: null,
  });
  assert.deepEqual(classifyAt(twoSeparateUrls, 1, 10), {
    url: 'https://github.com/Thoughtformer/jackalope/actions/runs/22222222222222222222',
    file: null,
  });

  // Soft-wrapped lines (isWrapped: true) keep working for both URLs and spaced paths.
  const softUrlRows = [
    { text: 'Visit https://example.com/soft-wrapped/', isWrapped: false },
    { text: 'middle-part/', isWrapped: true },
    { text: 'index.html', isWrapped: true },
  ];
  const softExpected = 'https://example.com/soft-wrapped/middle-part/index.html';
  assert.deepEqual(classifyAt(softUrlRows, 0, 10), { url: softExpected, file: null });
  assert.deepEqual(classifyAt(softUrlRows, 1, 3), { url: softExpected, file: null });
  assert.deepEqual(classifyAt(softUrlRows, 2, 2), { url: softExpected, file: null });

  const softPathRows = [
    { text: 'Saved "C:\\Projects\\open ', isWrapped: false },
    { text: 'sorts\\my file.py"', isWrapped: true },
  ];
  assert.deepEqual(classifyAt(softPathRows, 1, 8), { url: null, file: 'C:\\Projects\\open sorts\\my file.py' });
});

test('validateExternalUrl and tool.resolveTerminalFile enforce strict URL and Range boundaries', async (t) => {
  assert.equal(validateExternalUrl('https://example.com/path?q=1'), 'https://example.com/path?q=1');
  assert.equal(validateExternalUrl('http://localhost:3000'), 'http://localhost:3000/');
  for (const bad of [
    '', 'javascript:alert(1)', 'file:///C:/Windows/win.ini', 'ms-msdt:/id',
    'https://user:pass@example.com/', 'https://example.com/a b', 'https://example.com/\x00',
    'https://example.com/' + 'a'.repeat(2050),
  ]) {
    assert.throws(() => validateExternalUrl(bad), { statusCode: 400 });
  }
  const { run, root } = await fixture(t);
  await mkdir(join(root, 'sub'), { recursive: true });
  await run('tool.write', { path: 'sub/hello.mjs', text: 'export const x = 1;\n' });
  const resolved = await run('tool.resolveTerminalFile', { path: 'hello.mjs' });
  assert.equal(resolved.display, 'sub/hello.mjs');
  assert.equal(resolved.fullPath, join(root, 'sub', 'hello.mjs'));
  await assert.rejects(run('tool.resolveTerminalFile', { path: 'C:\\Windows\\win.ini' }), { statusCode: 403 });
  await assert.rejects(run('tool.resolveTerminalFile', { path: 'missing.mjs' }), { statusCode: 404 });
});

test('stripTerminalEscapes and tool.terminalExport strip all escapes and redact PEM + ANSI-split secrets', async (t) => {
  assert.equal(stripTerminalEscapes('\x1b[32mhello\x1b[0m\t\nworld'), 'hello\t\nworld');
  assert.equal(stripTerminalEscapes('\x1b]52;c;QUFB\x07\x1bP1+r\x1b\\\x9d0;t\x9c\x1b]0;unterminatedok'), '');
  const reassembled = stripTerminalEscapes('\x1b\x1b[6n]52;c;QUFB\x07safe');
  assert.ok(!reassembled.includes('\x1b'));

  const pem = '-----BEGIN RSA PRIVATE KEY-----\nMIIEowIBAAKCAQEAtest1234567890\n-----END RSA PRIVATE KEY-----';
  const ansiSecret = '\x1b[31msk-proj-\x1b[32mABCDEFGHIJKLMNOPQRSTUVWX\x1b[0m';
  const exported = redactExportedScrollback(`ok\n${ansiSecret}\n${pem}\ndone`);
  assert.ok(!exported.text.includes('ABCDEFGHIJKLMNOPQRSTUVWX'));
  assert.ok(!exported.text.includes('MIIEowIBAAKCAQEAtest1234567890'));
  assert.ok(exported.redactions >= 2);

  const { run } = await fixture(t);
  const term = await run('tool.terminalStart');
  const cmd = process.platform === 'win32'
    ? "Write-Output ('sk-proj-' + 'ZZZZZZZZZZZZZZZZZZZZZZZZ'); Write-Output ('EXPORT-' + 'OK')"
    : "printf 'sk-proj-ZZZZZZZZZZZZZZZZZZZZZZZZ\\nEXPORT-OK\\n'";
  await run('tool.terminalInput', { id: term.id, text: cmd, submit: true });
  await eventual(
    () => run('tool.terminalRead', { id: term.id }),
    ({ output }) => output.includes('EXPORT-OK'),
    'missing export marker',
  );
  const res = await run('tool.terminalExport', { id: term.id });
  assert.ok(res.text.includes('EXPORT-OK'));
  assert.ok(!res.text.includes('sk-proj-ZZZZZZZZZZZZZZZZZZZZZZZZ'));
  assert.ok(res.redactions >= 1);
  await run('tool.terminalStop', { id: term.id });
});

test('tool.openExplorer with fromTerminal resolves relative, bare, and in-Range absolute paths safely', async (t) => {
  if (process.platform !== 'win32') return t.skip('native fullPath return check is Windows-specific.');
  const { run, root } = await fixture(t);
  await mkdir(join(root, 'nested', 'deep'), { recursive: true });
  await run('tool.write', { path: 'nested/deep/target.mjs', text: 'export const ok = true;\n' });
  await writeFile(join(root, '.env'), 'SECRET=1');

  const byRel = await run('tool.openExplorer', { path: './nested/deep/target.mjs:1:5', select: true, native: true, fromTerminal: true });
  assert.equal(byRel.path, 'nested/deep/target.mjs');
  assert.equal(byRel.select, true);

  const byBare = await run('tool.openExplorer', { path: 'target.mjs', select: true, native: true, fromTerminal: true });
  assert.equal(byBare.path, 'nested/deep/target.mjs');

  const byAbs = await run('tool.openExplorer', { path: join(root, 'nested', 'deep', 'target.mjs'), select: true, native: true, fromTerminal: true });
  assert.equal(byAbs.path, 'nested/deep/target.mjs');

  await assert.rejects(run('tool.openExplorer', { path: 'C:\\Windows\\System32\\cmd.exe', native: true, fromTerminal: true }), { statusCode: 403 });
  await assert.rejects(run('tool.openExplorer', { path: '\\\\?\\C:\\Windows\\win.ini', native: true, fromTerminal: true }), { statusCode: 403 });
  await assert.rejects(run('tool.openExplorer', { path: '..\\..\\Windows\\win.ini', native: true, fromTerminal: true }), { statusCode: 403 });
  await assert.rejects(run('tool.openExplorer', { path: 'C:foo.txt', native: true, fromTerminal: true }), { statusCode: 403 });
  await assert.rejects(run('tool.openExplorer', { path: 'nested/deep/target.mjs::$DATA', native: true, fromTerminal: true }), { statusCode: 403 });
  await assert.rejects(run('tool.openExplorer', { path: '.git.', native: true, fromTerminal: true }), { statusCode: 403 });
  await assert.rejects(run('tool.openExplorer', { path: 'CON.txt', native: true, fromTerminal: true }), { statusCode: 403 });
  await assert.rejects(run('tool.openExplorer', { path: 'target.mjs\x00', native: true, fromTerminal: true }), { statusCode: 400 });
  await assert.rejects(run('tool.openExplorer', { path: '.env', native: true, fromTerminal: true }), { statusCode: 403 });
  await assert.rejects(run('tool.openExplorer', { path: 'does-not-exist.mjs', native: true, fromTerminal: true }), { statusCode: 404 });
});
