import assert from 'node:assert/strict';
import { test } from 'node:test';
import { defaultKeybindings, findConflict, formatKeyEvent, matchBinding } from '../public/keybindings.mjs';

test('keybindings: formatKeyEvent normalizes combos and ignores bare modifiers', () => {
  assert.equal(formatKeyEvent({ key: 'Control', ctrlKey: true }), null);
  assert.equal(formatKeyEvent({ key: 'Shift', shiftKey: true }), null);
  assert.equal(formatKeyEvent({ key: 't', ctrlKey: true }), 'Ctrl+T');
  assert.equal(formatKeyEvent({ key: ' ', altKey: true }), 'Alt+Space');
  assert.equal(formatKeyEvent({ key: 'Tab', shiftKey: true }), 'Shift+Tab');
  assert.equal(formatKeyEvent({ key: 'f', altKey: true, shiftKey: true }), 'Alt+Shift+F');
});

test('keybindings: findConflict and matchBinding compare case-insensitively', () => {
  assert.equal(findConflict(defaultKeybindings, 'newPane', 'ctrl+t'), 'newTerminal');
  assert.equal(findConflict(defaultKeybindings, 'newTerminal', 'Ctrl+T'), null);
  assert.equal(findConflict(defaultKeybindings, 'newPane', 'Ctrl+Shift+K'), null);
  assert.equal(matchBinding(defaultKeybindings, 'alt+space'), 'openProject');
  assert.equal(matchBinding(defaultKeybindings, 'Ctrl+Shift+Z'), null);
});
