import test from 'node:test';
import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { runProbes } from '../src/onboard.mjs';

const manifest = (access) => ({
  id: 'probe-fixture', providerId: 'probe-fixture', binary: 'probe-fixture', label: 'Probe',
  headless: { enabled: true, verified: true, prompt: 'stdin', args: [], output: 'text', access, timeoutMinutes: 1 },
});

test('a write during the read-only probe fails verification', async () => {
  const result = await runProbes({
    manifest: manifest({ 'read-only': [], 'workspace-write': [] }),
    runner: async ({ prompt, cwd }) => {
      if (prompt.includes('ONBOARD.txt')) await writeFile(join(cwd, 'ONBOARD.txt'), 'OK');
      return { ok: true, text: 'ONBOARD-OK' };
    },
  });
  assert.equal(result.ok, false);
  assert.deepEqual(result.probes.map(({ id, ok }) => [id, ok]), [['P1', true], ['P2', true], ['P3', false]]);
});

test('a recipe without workspace-write runs only the read probe', async () => {
  const result = await runProbes({
    manifest: manifest({ 'read-only': [] }),
    runner: async () => ({ ok: true, text: 'ONBOARD-OK' }),
  });
  assert.equal(result.ok, true);
  assert.deepEqual(result.probes.map(({ id }) => id), ['P1']);
});
