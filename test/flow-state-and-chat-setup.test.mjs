import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { seedStarterLayouts } from '../src/starter-templates.mjs';
import { removeTemp } from './remove-temp.mjs';

async function withTempDir(prefix, fn) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
  try {
    return await fn(dir);
  } finally {
    await removeTemp(dir);
  }
}

test('sanitized kit/layouts/flow-state.json has no personal data, drive letters, project names, or account ids', async () => {
  const raw = await fs.readFile(new URL('../kit/layouts/flow-state.json', import.meta.url), 'utf8');
  assert.equal(/[A-Za-z]:\\/.test(raw), false, 'Must not contain Windows drive letters like C:\\');
  assert.equal(/C:\\/i.test(raw), false, 'Must not contain C:\\');
  assert.equal(/\bUsers\b/i.test(raw), false, 'Must not contain Users path segment');
  assert.equal(/J\.A\.C\.K\.A\.L\.O\.P\.E|jackalope/i.test(raw), false, 'Must not contain a project name');
  assert.equal(/mux-managed-|browser_profile|account/i.test(raw), false, 'Must not contain account ids or profiles');
  assert.equal(/https?:\/\//i.test(raw), false, 'Must not contain personal URLs');

  const parsed = JSON.parse(raw);
  assert.equal(parsed.name, 'flow-state');
  const kinds = [];
  const visit = (node) => {
    if (!node) return;
    if (Array.isArray(node.children)) node.children.forEach(visit);
    else if (Array.isArray(node.tabs)) node.tabs.forEach(visit);
    else if (node.kind) kinds.push(node.kind);
  };
  visit(parsed.layout);
  assert.ok(kinds.includes('chat'), 'flow-state must include a chat pane');
  assert.ok(kinds.includes('terminal'), 'flow-state must include terminal tabs');
  assert.ok(kinds.includes('files'), 'flow-state must include files pane');
  assert.ok(kinds.includes('editor'), 'flow-state must include editor pane');
  assert.ok(kinds.includes('changes'), 'flow-state must include changes pane');
  assert.ok(kinds.includes('log-editor'), 'flow-state must include log-editor pane');
});

test('seedStarterLayouts applies flow-state once on first launch, never overwrites existing layouts, and skips existing users', async () => {
  // 1. Fresh user: applied once on first launch without writing saved-layouts.json
  await withTempDir('jk-layout-fresh-', async (dir) => {
    const first = seedStarterLayouts({ stateDirectory: dir });
    assert.equal(first.seeded, true);
    assert.equal(first.applyOnFirstLaunch, true);
    assert.ok(first.layout);

    const savedExists = await fs.access(path.join(dir, 'saved-layouts.json')).then(() => true).catch(() => false);
    assert.equal(savedExists, false, 'Built-in starter layouts must not be copied into saved-layouts.json');

    // Second run does not re-seed or re-apply
    const second = seedStarterLayouts({ stateDirectory: dir });
    assert.equal(second.seeded, false);
    assert.equal(second.applyOnFirstLaunch, false);
  });

  // 2. Existing user with layout.json: untouched
  await withTempDir('jk-layout-existing-state-', async (dir) => {
    await fs.writeFile(path.join(dir, 'layout.json'), JSON.stringify({ activeRange: 'r1', ranges: [] }), 'utf8');
    const res = seedStarterLayouts({ stateDirectory: dir });
    assert.equal(res.seeded, false);
    assert.equal(res.applyOnFirstLaunch, false);
  });

  // 3. Existing user with custom saved layout named flow-state: never overwritten
  await withTempDir('jk-layout-existing-saved-', async (dir) => {
    const custom = { schemaVersion: 1, layouts: [{ name: 'flow-state', layout: { id: 'mine', kind: 'editor' } }] };
    await fs.writeFile(path.join(dir, 'saved-layouts.json'), JSON.stringify(custom), 'utf8');
    const res = seedStarterLayouts({ stateDirectory: dir });
    assert.equal(res.seeded, false);
    const after = JSON.parse(await fs.readFile(path.join(dir, 'saved-layouts.json'), 'utf8'));
    assert.deepEqual(after, custom);
  });
});
