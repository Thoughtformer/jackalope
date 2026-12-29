import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { inspectProjectSetup, runProjectSetup } from '../src/project-setup.mjs';
import { removeTempSync } from './remove-temp.mjs';

async function withTempDir(fn) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jk-setup-'));
  try {
    return await fn(dir);
  } finally {
    removeTempSync(dir);
  }
}

test('runProjectSetup refuses without consent:true and writes nothing', async () => {
  await withTempDir(async (dir) => {
    await assert.rejects(
      () => runProjectSetup(dir, { consent: false }),
      /consent/i,
    );
    assert.equal(fs.existsSync(path.join(dir, 'AGENTS.md')), false);
    assert.equal(fs.existsSync(path.join(dir, '.agent')), false);
  });
});

test('runProjectSetup preserves existing AGENTS.md by appending marked section and is idempotent', async () => {
  await withTempDir(async (dir) => {
    const existing = '# My Existing Rules\n\nKeep these custom rules intact.\n';
    fs.writeFileSync(path.join(dir, 'AGENTS.md'), existing, 'utf8');

    const before = await inspectProjectSetup(dir);
    assert.equal(before.setUp, false);

    const first = await runProjectSetup(dir, { consent: true });
    assert.equal(first.setUp, true);
    assert.equal(first.files.find((f) => f.file === 'AGENTS.md')?.action, 'appended');

    const afterFirst = fs.readFileSync(path.join(dir, 'AGENTS.md'), 'utf8');
    assert.ok(afterFirst.includes('Keep these custom rules intact.'));
    assert.ok(afterFirst.includes('<!-- mux:managed v1 -->'));
    assert.ok(afterFirst.includes('NEEDS PANE: <agent>'));
    assert.ok(afterFirst.includes('counts as planned'));
    assert.ok(!afterFirst.includes('docs/TEAM.md'), 'project-init AGENTS.md must be self-contained');
    assert.ok(!afterFirst.includes('hc run --bg') || afterFirst.includes('NEVER start hidden background sessions with `hc run --bg`'));

    // Repeat run is idempotent
    const second = await runProjectSetup(dir, { consent: true });
    assert.equal(second.setUp, true);
    assert.equal(second.files.find((f) => f.file === 'AGENTS.md')?.action, 'skipped');
    const afterSecond = fs.readFileSync(path.join(dir, 'AGENTS.md'), 'utf8');
    assert.equal(afterSecond, afterFirst);
  });
});
