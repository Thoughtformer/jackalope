import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { acquireInstanceLock } from '../src/instance-lock.mjs';
import { removeTempSync } from './remove-temp.mjs';

test('a reused PID is stale, while a live Jackalope lock is respected', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'jk-reused-pid-'));
  t.after(() => removeTempSync(dir));
  const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' });
  t.after(() => child.kill());
  await once(child, 'spawn');
  writeFileSync(join(dir, 'instance.lock'), JSON.stringify({ pid: child.pid, startedAt: '2001-01-01T00:00:00.000Z' }));
  const primary = acquireInstanceLock(dir);
  t.after(() => primary.release());
  assert.equal(primary.primary, true);
  assert.equal(acquireInstanceLock(dir).primary, false);
});
