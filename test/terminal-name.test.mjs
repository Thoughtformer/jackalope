import assert from 'node:assert/strict';
import test from 'node:test';
import { freeTerminalName } from '../src/terminal-backends.mjs';

const holding = (states) => async ([, , name]) => {
  if (!(name in states)) throw new Error('no such terminal');
  return { name, state: states[name] };
};

test('a name held by a live terminal moves on to the next free one', async () => {
  const call = holding({ 'app-claude': 'live', 'app-claude-2': 'live' });
  assert.equal(await freeTerminalName('app-claude', { call }), 'app-claude-3');
});

test('a free or finished name is used as asked', async () => {
  assert.equal(await freeTerminalName('app-codex', { call: holding({}) }), 'app-codex');
  assert.equal(await freeTerminalName('app-codex', { call: holding({ 'app-codex': 'finished' }) }), 'app-codex');
});

test('a suffixed name stays within 32 characters', async () => {
  const long = 'a'.repeat(32);
  assert.equal(await freeTerminalName(long, { call: holding({ [long]: 'live' }) }), `${'a'.repeat(30)}-2`);
});
