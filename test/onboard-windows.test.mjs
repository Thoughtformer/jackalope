import test from 'node:test';
import assert from 'node:assert/strict';
import { checkOnboardingIdentity } from '../src/onboard.mjs';
import { loadTrustedRegistry } from '../src/agent-registry.mjs';
import { getProviderLauncher, launch } from '../src/providers.mjs';

test('protected identities and trusted collisions are checked without spawning', () => {
  const agents = loadTrustedRegistry().agents;
  for (const value of ['codex', 'agy', 'gemini']) {
    assert.throws(() => checkOnboardingIdentity({ id: value, providerId: 'example', force: true, agents }), /cannot be taken over/);
    assert.throws(() => checkOnboardingIdentity({ id: 'example', providerId: value, force: true, agents }), /cannot be taken over/);
  }
  assert.throws(() => checkOnboardingIdentity({ id: 'claude', providerId: 'example', agents }), /already exists/);
  assert.doesNotThrow(() => checkOnboardingIdentity({ id: 'claude', providerId: 'example', force: true, agents }));
});

test('provider launcher getter exposes the launch binding without spawning', () => {
  // This guards the export binding, not runtime wiring.
  assert.equal(getProviderLauncher(), launch);
});
