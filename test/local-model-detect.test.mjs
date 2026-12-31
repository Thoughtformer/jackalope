import assert from 'node:assert/strict';
import { test } from 'node:test';
import { handleAgents } from '../src/control-agents.mjs';

test('a local model that runs through Codex counts as installed only when its own app is there', async () => {
  const list = async (present) => {
    const { agents } = await handleAgents('agents.list', {}, {
      reloadAgentsAndAllocation() {}, agentCapabilities: () => ({}), discoveredProviders: [],
      agentRegistry: { listPublic: () => [{ id: 'ollama', providerId: 'ollama', binary: 'codex', requires: 'ollama', source: 'builtin' }] },
      detectBinaryVersion: async (binary) => ({ installed: present.includes(binary), version: null }),
    });
    return agents[0].installed;
  };
  assert.equal(await list(['codex']), false);
  assert.equal(await list(['ollama']), false);
  assert.equal(await list(['codex', 'ollama']), true);
});
