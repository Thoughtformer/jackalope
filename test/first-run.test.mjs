import assert from 'node:assert/strict';
import test from 'node:test';

test('setup lists agents only the registry knows, without listing one twice', async () => {
  const { createAppSetup } = await import('../public/app-setup.mjs');
  const { setupActions } = createAppSetup(/** @type {any} */ ({
    $: () => null,
    post: async (action) => (action === 'agents.list'
      ? { agents: [{ id: 'grok', label: 'Grok Build', state: 'installed' }, { id: 'claude', label: 'Claude' }] }
      : { entries: [{ id: 'claude-code', label: 'Claude Code', state: 'installed' }] }),
  }));
  const helpers = await setupActions.loadHelpers();
  assert.deepEqual(helpers.map((entry) => entry.label), ['Grok Build', 'Claude Code']);
});
