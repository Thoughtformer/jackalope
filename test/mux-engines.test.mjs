import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { parseRoutingToml, selectRoute, launchTask } from '../src/mux/router.mjs';
import { addAccount, listAccounts, capAccount } from '../src/mux/accounts.mjs';
import { removeTemp } from './remove-temp.mjs';

const manifest = { id: 'myagent', providerId: 'my-provider', headless: { enabled: true, verified: true, args: ['--run'], access: { 'workspace-write': ['--write'] }, model: [], resume: [], prompt: 'stdin' } };
const registry = { byId: new Map([['myagent', manifest]]), byProviderId: new Map([['my-provider', manifest]]) };
const envelope = { type: 'Build', goal: 'build feature', own_only: ['src/a.mjs'], acceptance: ['npm test'], stop_when: 'tests pass' };
const routing = parseRoutingToml('[routes]\nBuild = ["myagent:default", "missing:default"]');

test('custom engine routes and runs with its manifest', async () => {
  assert.equal(selectRoute(envelope, routing, { registry }).spec, 'myagent:default');
  let received;
  await launchTask(envelope, { routingConfig: routing, registry, accounts: [], prelaunch: false, writeLedger: false, quotaReader: null, runner: async (options) => { received = options; return { ok: true }; } });
  assert.equal(received.providerId, 'my-provider');
  assert.deepEqual(received.args, ['--run', '--write']);
  const blocked = selectRoute(envelope, parseRoutingToml('[routes]\nBuild = ["missing:default"]'), { registry });
  assert.equal(blocked.status, 'blocked');
  assert.match(blocked.reason, /no executable headless adapter/);
  const overflow = selectRoute(envelope, routing, { registry, cappedEngines: ['myagent'] });
  assert.equal(overflow.spec, 'myagent:default');
  assert.match(overflow.reason, /skipped overflow.*missing/);
});

test('custom account provider and role round-trip and cap', async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'mux-engines-'));
  t.after(() => removeTemp(dir));
  const file = path.join(dir, 'accounts.toml');
  await addAccount(file, { id: 'a', provider: 'myagent', label: 'A', role: 'custom-role', tier: 'paid', surface: 'chat-manual', browser_profile: 'profile' });
  await capAccount(file, 'a', '2099-01-01T00:00:00Z');
  const [account] = await listAccounts(file);
  assert.equal(account.provider, 'myagent');
  assert.equal(account.role, 'custom-role');
  assert.equal(account.capped_until, '2099-01-01T00:00:00Z');
});
