import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { acquireInstanceLock } from '../src/instance-lock.mjs';
import { startWorkspace } from '../src/server.mjs';

test('only the first instance on a state directory is primary; stale locks are taken over', () => {
  const dir = mkdtempSync(join(tmpdir(), 'jk-lock-'));
  try {
    const first = acquireInstanceLock(dir);
    assert.equal(first.primary, true);
    // Same live pid already owns it, so a second claim is secondary.
    assert.equal(acquireInstanceLock(dir).primary, false);
    first.release();
    assert.equal(existsSync(join(dir, 'instance.lock')), false);
    writeFileSync(join(dir, 'instance.lock'), JSON.stringify({ pid: 2 ** 22 + 12345 }));
    const taken = acquireInstanceLock(dir);
    assert.equal(taken.primary, true);
    taken.release();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a second instance does not interrupt jobs running in the first', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'jk-two-'));
  const a = await startWorkspace({ port: 0, stateDirectory: dir, workspaceRoot: dir, quotaPollMs: 3_600_000 });
  try {
    const b = await startWorkspace({ port: 0, stateDirectory: dir, workspaceRoot: dir, quotaPollMs: 3_600_000 });
    await b.close();
    assert.equal(existsSync(join(dir, 'instance.lock')), true, 'primary keeps its lock after secondary closes');
  } finally {
    await a.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
