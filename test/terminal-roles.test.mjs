import { test } from 'node:test';
import assert from 'node:assert/strict';
import { classifyRows, findInput, clearInputKeys } from '../public/terminal-roles.mjs';

test('terminal roles distinguish prompts, replies, tool calls, skills and output', () => {
  assert.deepEqual(classifyRows([
    '› Fix the issue', '  and run tests', '• I will check.', '• Ran npm test',
    '  └ 4 tests passed', '• Using the review skill', '  SKILL.md', '──────',
  ]), ['user', 'user', 'reply', 'tool', 'code', 'skill', 'code', null]);
});

test('terminal input finds text across lines and ignores empty boxes', () => {
  assert.deepEqual(findInput(['╭──────', '│ ❯ hello', '│ world', '╰──────'], 2),
    { row: 1, col: 4, endRow: 2, endCol: 7, count: 11 });
  assert.equal(findInput(['╭──────', '│ ❯ ', '╰──────'], 1), null);
  assert.equal(findInput(['no prompt'], 0), null);
  // An old message above the cursor is not the input box.
  assert.equal(findInput(['❯ Prior request', '──────', 'Working…'], 2), null);
});

test('terminal clear keys move right, then delete, in small groups', () => {
  assert.equal(clearInputKeys(3).join(''), '\x1b[C'.repeat(300) + '\x7f'.repeat(300));
  assert.equal(clearInputKeys(9000).join(''), '\x1b[C'.repeat(4000) + '\x7f'.repeat(4000));
  assert.ok(clearInputKeys(9000).every((group) => group.length <= 300));
});

test('terminal roles read Codex dot messages', () => {
  assert.deepEqual(classifyRows(['22:36 you │ Hello', '      │ more', '22:36 dot │ Answer']), ['user', 'user', 'reply']);
});
