import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, unlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import test from 'node:test';
import { createWorkbench } from '../src/workbench.mjs';
import { removeTemp } from './remove-temp.mjs';

const rangeId = '11111111-1111-4111-8111-111111111111';
const paneA = '22222222-2222-4222-8222-222222222222';
const paneB = '33333333-3333-4333-8333-333333333333';

async function fixture(t) {
  const temp = resolve(tmpdir());
  const directory = await mkdtemp(join(temp, 'jackalope-save-recovery-'));
  const root = join(directory, 'workspace');
  const stateDirectory = join(root, '.jackalope');
  await mkdir(root);
  let workbench = createWorkbench({ root, stateDirectory });
  t.after(async () => {
    await workbench.close();
    if (dirname(directory) === temp && /^jackalope-save-recovery-[a-z0-9]+$/i.test(basename(directory))) {
      await removeTemp(directory);
    }
  });
  return {
    root,
    stateDirectory,
    run: (action, input) => workbench.handle(action, input),
    async restart() {
      await workbench.close();
      workbench = createWorkbench({ root, stateDirectory });
    },
  };
}

function layoutNames(result) {
  return (result.layouts ?? []).filter((entry) => !entry.builtIn).map((entry) => entry.name);
}

test('saved layouts recovered from a corrupt file survive two restarts and a new save', async (t) => {
  const session = await fixture(t);
  await session.run('tool.savedLayoutSave', { name: 'one', layout: { id: paneA, kind: 'empty' } });
  await session.run('tool.savedLayoutSave', { name: 'two', layout: { id: paneB, kind: 'files' } });
  await writeFile(join(session.stateDirectory, 'saved-layouts.json'), '{corrupt json', 'utf8');

  await session.restart();
  const first = await session.run('tool.savedLayoutsList');
  const recovered = layoutNames(first);
  assert.ok(recovered.includes('one'));
  assert.match(String(first.notice ?? ''), /backup/i);

  await session.restart();
  const second = await session.run('tool.savedLayoutsList');
  assert.deepEqual(layoutNames(second), recovered);

  await session.run('tool.savedLayoutSave', { name: 'three', layout: { id: paneA, kind: 'empty' } });
  const afterSave = layoutNames(await session.run('tool.savedLayoutsList'));
  for (const name of recovered) assert.ok(afterSave.includes(name));
  assert.ok(afterSave.includes('three'));
});

test('a missing saved-layouts file falls back to the backup', async (t) => {
  const session = await fixture(t);
  await session.run('tool.savedLayoutSave', { name: 'one', layout: { id: paneA, kind: 'empty' } });
  await session.run('tool.savedLayoutSave', { name: 'two', layout: { id: paneB, kind: 'files' } });
  await unlink(join(session.stateDirectory, 'saved-layouts.json'));

  await session.restart();
  const listed = await session.run('tool.savedLayoutsList');
  assert.ok(layoutNames(listed).includes('one'));
  assert.match(String(listed.notice ?? ''), /backup/i);

  await session.restart();
  assert.ok(layoutNames(await session.run('tool.savedLayoutsList')).includes('one'));
});

async function saveLayout(session, paneId, kind) {
  await session.run('tool.rangeSave', { id: rangeId, name: 'Test' });
  await session.run('state.save', {
    state: { activeRange: rangeId, ranges: [{ id: rangeId, layout: { id: paneId, kind } }] },
  });
}

test('parseable but invalid layout.json falls back to backup or default', async (t) => {
  const session = await fixture(t);
  await saveLayout(session, paneA, 'empty');
  await saveLayout(session, paneB, 'files');
  const layoutFile = join(session.stateDirectory, 'layout.json');
  const backup = JSON.parse(await readFile(layoutFile + '.bak', 'utf8'));

  await writeFile(layoutFile, JSON.stringify({
    schemaVersion: 1,
    activeRange: rangeId,
    ranges: [{ id: rangeId, name: 'Test', root: session.root, layout: { id: paneA, kind: 'not-a-pane' } }],
  }), 'utf8');
  await session.restart();
  const unknownKind = await session.run('state.load');
  assert.equal(unknownKind.ranges[0].layout.kind, backup.ranges[0].layout.kind);
  assert.match(String(unknownKind.notice ?? ''), /backup/i);

  await saveLayout(session, paneA, 'empty');
  await saveLayout(session, paneB, 'files');
  await writeFile(layoutFile, '{}', 'utf8');
  await session.restart();
  const emptyObject = await session.run('state.load');
  assert.equal(emptyObject.ranges[0].layout.kind, 'empty');
  assert.match(String(emptyObject.notice ?? ''), /backup/i);

  await unlink(layoutFile);
  await unlink(layoutFile + '.bak').catch(() => {});
  await writeFile(layoutFile, '{}', 'utf8');
  await session.restart();
  const fallback = await session.run('state.load');
  assert.equal(fallback, null);
});
