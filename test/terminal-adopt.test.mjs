import assert from 'node:assert/strict';
import test from 'node:test';
import { findAdoptableTerminal, validatePaneLayout } from '../src/workbench.mjs';

const root = process.platform === 'win32' ? 'C:\\Projects\\Demo' : '/projects/demo';
const record = (over = {}) => ({ address: 't9', name: 'jk-abc123', state: 'live', cwd: root, labels: { jk_owner: '4242' }, ...over });
const find = (rec, { alive = () => false, folder = root, ref = 'jk-abc123', self = 7 } = {}) =>
  findAdoptableTerminal(ref, folder, { call: async () => { if (rec instanceof Error) throw rec; return rec; }, alive, self });

test('a live terminal left by a dead Jackalope window in the same folder can be reattached', async () => {
  assert.equal((await find(record()))?.address, 't9');
  if (process.platform === 'win32') assert.ok(await find(record({ cwd: root.toLowerCase() })), 'Windows folder names ignore case');
});

test('terminals are never taken from a live owner, another folder, or a non-Jackalope origin', async () => {
  assert.equal(await find(record(), { alive: () => true }), null, 'owner still running');
  assert.equal(await find(record({ labels: {} })), null, 'not started by Jackalope (no owner label)');
  assert.equal(await find(record({ labels: { jk_owner: 'abc' } })), null, 'unreadable owner');
  assert.equal(await find(record({ labels: { jk_owner: '7' } })), null, 'already ours');
  assert.equal(await find(record({ state: 'finished' })), null, 'ended terminal');
  assert.equal(await find(record({ cwd: `${root}-other` })), null, 'different folder');
  assert.equal(await find(record({ name: 't77' }), { ref: 't9' }), null, 'a reference that matches an address, not a name');
  assert.equal(await find(new Error('no such terminal')), null, 'lookup failure');
  assert.equal(await find(record(), { ref: '../x' }), null, 'invalid reference');
});

test('the layout keeps a valid terminal reference and drops an invalid one', () => {
  const id = (n) => `${String(n).repeat(8)}-1111-1111-1111-111111111111`;
  const kept = validatePaneLayout({ id: id(1), kind: 'terminal', terminalRef: 'jk-abc123' });
  assert.equal(kept.terminalRef, 'jk-abc123');
  const dropped = validatePaneLayout({ id: id(2), kind: 'terminal', terminalRef: 'Bad Name!' });
  assert.equal('terminalRef' in dropped, false);
});
