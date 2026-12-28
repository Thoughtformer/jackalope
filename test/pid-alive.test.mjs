import assert from 'node:assert/strict';
import { test } from 'node:test';
import { pidAlive } from '../src/pid-alive.mjs';

test('PID checks reject invalid IDs, accept self and EPERM, and reject dead processes', (t) => {
  const kill = t.mock.method(process, 'kill', (pid) => {
    if (pid === process.pid + 10000) throw Object.assign(new Error('denied'), { code: 'EPERM' });
    throw Object.assign(new Error('dead'), { code: 'ESRCH' });
  });
  for (const pid of [0, -1, null, '1', 1.5]) assert.equal(pidAlive(pid), false);
  assert.equal(pidAlive(process.pid), true);
  assert.equal(kill.mock.callCount(), 0);
  assert.equal(pidAlive(process.pid + 10000), true);
  assert.equal(pidAlive(process.pid + 10001), false);
  assert.equal(kill.mock.callCount(), 2);
});
