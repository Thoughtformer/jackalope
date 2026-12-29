import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { acpRequest, defaultAgentRegistry, loadAgentRegistry, validateAgentManifest } from '../src/agent-registry.mjs';
import { removeTempSync } from './remove-temp.mjs';

test('default agent registry loads built-in manifests and resolves binaries, exit commands, and resume patterns', () => {
  for (const id of ['codex', 'claude', 'gemini', 'agy', 'grok', 'muse', 'muse-cli', 'aider']) {
    assert.ok(defaultAgentRegistry.byId.has(id), `missing built-in agent ${id}`);
  }
  assert.equal(defaultAgentRegistry.binaryFor('codex'), 'codex');
  assert.equal(defaultAgentRegistry.binaryFor('gemini'), 'agy');
  assert.equal(defaultAgentRegistry.binaryFor('muse'), 'muse');
  assert.equal(defaultAgentRegistry.binaryFor('muse-cli'), 'muse-cli');
  assert.equal(defaultAgentRegistry.exitCommands.gemini, '/quit');
  assert.equal(defaultAgentRegistry.exitCommands.aider, '/exit');
  assert.equal(defaultAgentRegistry.providerIdFor('agy'), 'gemini');
  assert.equal(defaultAgentRegistry.matchesResume('codex resume abc-123'), true);
  assert.equal(defaultAgentRegistry.matchesResume('claude --resume sess_9'), true);
  assert.equal(defaultAgentRegistry.matchesResume('muse resume 1564c8e1-f595-4cf0-baad-27c76da9d2c9'), true);
  assert.equal(defaultAgentRegistry.matchesResume('muse resume a;whoami'), false);
  assert.equal(defaultAgentRegistry.matchesResume('codex resume abc\nrm -rf /'), false);
  assert.equal(defaultAgentRegistry.matchesResume('claude --resume a;whoami'), false);
  assert.equal(defaultAgentRegistry.matchesResume('claude --resume `id`'), false);
  assert.equal(defaultAgentRegistry.matchesResume('codex resume a&calc'), false);
  assert.equal(defaultAgentRegistry.matchesResume('rm -rf /'), false);
});

test('user agent directory adds custom ACP agents and safely ignores malformed files', (t) => {
  const userDir = mkdtempSync(join(tmpdir(), 'jackalope-agents-'));
  t.after(() => removeTempSync(userDir));

  writeFileSync(join(userDir, 'goose.json'), JSON.stringify({
    id: 'goose',
    label: 'Goose',
    protocol: 'acp',
    binary: 'goose',
    launchArgs: ['acp'],
    exitCommand: '/exit',
    resumePattern: '^goose session --name [a-z0-9-]+$',
  }), 'utf8');
  writeFileSync(join(userDir, 'broken.json'), '{ invalid json', 'utf8');

  const registry = loadAgentRegistry({ userDir });
  assert.equal(registry.byId.get('goose')?.protocol, 'acp');
  assert.equal(registry.binaryFor('goose'), 'goose');
  assert.equal(registry.matchesResume('goose session --name sprint-1'), true);
  assert.throws(() => validateAgentManifest({ id: 'bad id!', label: 'Bad' }), /Invalid agent id/);

  const rpc = JSON.parse(acpRequest('initialize', { protocolVersion: 1 }, 7));
  assert.equal(rpc.jsonrpc, '2.0');
  assert.equal(rpc.id, 7);
  assert.equal(rpc.method, 'initialize');
});
