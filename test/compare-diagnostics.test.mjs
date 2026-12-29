import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { initVersionHistory } from '../src/git-workspace.mjs';
import { createRaceManager } from '../src/race.mjs';
import { removeTempSync } from './remove-temp.mjs';

async function compare(t, adapters) {
  const root = mkdtempSync(join(tmpdir(), 'jackalope-compare-diagnostics-'));
  const manager = createRaceManager({
    root,
    stateDirectory: join(root, '.jackalope'),
    runContender: ({ contender }) => adapters[contender.id](),
  });
  t.after(() => {
    manager.close();
    removeTempSync(root);
  });
  initVersionHistory(root);
  const race = await manager.start({
    prompt: 'Fix add.mjs so the tests pass',
    contenders: Object.keys(adapters).map((id) => ({ id })),
  });
  assert.deepEqual(manager.list(), [race]);
  return race.contenders;
}

test('Compare keeps the reply and run diagnostics when an agent makes no edits', async (t) => {
  const reply = '<script>alert(1)</script> I made no edits.';
  const [contender, silent] = await compare(t, {
    replied: () => ({ ok: true, exitCode: 0, durationMs: 42, text: reply, needsInput: false, quotaLimited: false }),
    silent: () => ({ ok: true }),
  });
  assert.equal(contender.status, 'completed');
  assert.equal(contender.diff, '');
  assert.equal(contender.hasChanges, false);
  assert.deepEqual(contender.diagnostics, {
    ok: true, exitCode: 0, durationMs: 42, text: reply, error: null, needsInput: false, quotaLimited: false,
  });
  assert.deepEqual(silent.diagnostics, {
    ok: true, exitCode: null, durationMs: null, text: null, error: null, needsInput: null, quotaLimited: null,
  });
});

test('Compare keeps input and quota flags and captures a thrown adapter error', async (t) => {
  const [waiting, limited, thrown] = await compare(t, {
    waiting: () => ({ ok: false, needsInput: true }),
    limited: () => ({ ok: false, quotaLimited: true }),
    thrown: () => { throw new Error('Adapter stopped'); },
  });
  assert.equal(waiting.diagnostics.needsInput, true);
  assert.equal(limited.diagnostics.quotaLimited, true);
  assert.equal(thrown.status, 'failed');
  assert.equal(thrown.error, 'Adapter stopped');
  assert.deepEqual(thrown.diagnostics, {
    ok: false, exitCode: null, durationMs: null, text: null, error: 'Adapter stopped', needsInput: null, quotaLimited: null,
  });
});

test('Compare redacts provider diagnostics before capping and returning them', async (t) => {
  const google = 'ya29.' + 'a'.repeat(32);
  const opaque = 'A1b2C3d4E5'.repeat(5);
  const error = google + ' ' + 'blocked '.repeat(100);
  const [contender, thrown] = await compare(t, {
    replied: () => ({ ok: false, text: google + ' ' + opaque + ' ' + 'reply '.repeat(1000), error }),
    thrown: () => { throw new Error(error); },
  });
  assert.equal(contender.diagnostics.text.length, 4000);
  assert.ok(contender.diagnostics.text.startsWith('[credential removed] [credential removed] '));
  for (const entry of [contender, thrown]) {
    assert.equal(entry.diagnostics.error.length, 500);
    assert.ok(entry.diagnostics.error.startsWith('[credential removed] '));
    assert.equal(entry.error, entry.diagnostics.error);
  }
});

test('Compare renders no-diff replies in Agent output using the text-only element helper', () => {
  const pane = readFileSync(new URL('../public/pane-race.mjs', import.meta.url), 'utf8');
  const tools = readFileSync(new URL('../public/ui-tools.mjs', import.meta.url), 'utf8');
  assert.match(pane, /if \(!c\.diff && diagnostics\?\.text\) \{\s+col\.append\(element\('p', 'Agent finished without editing files; open Agent output to see its reply\.'/);
  assert.match(pane, /element\('details'\)[\s\S]*element\('summary', 'Agent output'[\s\S]*element\('pre', diagnostics\?\.text[\s\S]*col\.append\(output\)/);
  assert.match(tools, /function element\(tag, text, className\) \{\s+const node = document\.createElement\(tag\);\s+if \(text\) node\.textContent = text;/);
});
