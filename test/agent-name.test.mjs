import assert from 'node:assert/strict';
import { test } from 'node:test';
import { dotName, resumeOptions, shownAgentName } from '../public/agent-name.mjs';

test('a saved Dot reopens without resuming the backing coding thread', () => {
  const pane = { startedAgent: 'codex', dot: 'Clever' };
  const conversation = { agentId: 'codex', id: 'thread', approvalMode: 'auto' };
  const expected = { agent: 'codex', dot: true, approvalMode: 'ask' };
  assert.deepEqual(resumeOptions(pane), expected);
  assert.deepEqual(resumeOptions({ ...pane, conversation }), expected);
  assert.deepEqual(resumeOptions({ conversation }), { agent: 'codex', conversationId: 'thread', resumeConversation: true, approvalMode: 'auto' });
  assert.equal(resumeOptions({ startedAgent: 'codex' }), null);
});

test('a dot pane and muse.ai are listed under their own names', () => {
  const screen = ['› Ask Codex to do anything', '  Clever', '  ← for agents · ? for shortcuts · Dot · idle · + react to latest'];
  assert.equal(dotName(screen), 'Clever');
  assert.equal(dotName(['  GPT-6.1 Terra high fast · C:\\p', '  ← for agents · ? for shortcuts']), null);
  assert.equal(dotName(['› Ask Codex to do anything', '  Clever', '  ← for agents · ? for shortcuts · + react to latest']), 'Clever');
  assert.equal(dotName(['17:04 dot │ hello', '  Clever', '  ← for agents · ? for shortcuts']), 'Clever');
  assert.equal(dotName(['Select a model']), undefined);
  const labels = { codex: 'Codex', 'muse-cli': 'muse.ai' };
  assert.equal(shownAgentName({ agent: 'codex', dotName: 'Clever' }, labels), 'Clever');
  assert.equal(shownAgentName({ agent: 'codex', dotName: null }, labels), 'Codex');
  assert.equal(shownAgentName({ agent: 'muse-cli', museName: 'Wren' }, labels), 'Wren');
  assert.equal(shownAgentName({ agent: 'muse-cli' }, labels, 'muse-cli', { muse: 'Wren' }), 'Wren');
  assert.equal(shownAgentName({ agent: 'muse-cli' }, labels), 'muse.ai');
  assert.equal(shownAgentName({ agent: 'codex' }, labels, 'codex', { job: { role: 'builder' } }), 'Codex · Builder');
});
