import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { loadAllocation } from '../src/allocation-config.mjs';
import { addAccount } from '../src/mux/accounts.mjs';
import { composePacket, importReply, parseChatTemplates } from '../src/mux/handoff.mjs';
import { runCli } from '../src/mux/cli.mjs';
import { removeTemp } from './remove-temp.mjs';

const base = await fs.readFile(new URL('../kit/ALLOCATION.toml', import.meta.url), 'utf8');
const preambles = await fs.readFile(new URL('../kit/CHAT_PREAMBLES.md', import.meta.url), 'utf8');
const templates = parseChatTemplates(preambles);

test('reviewer accounts use mapped role and generic preferences', () => {
  const packet = composePacket('review', { goal: 'Review', own_only: [] }, {}, { provider: 'chatgpt', role: 'reviewer' }, templates, 5000);
  assert.match(packet.text, /^Batch work into single replies/);
  assert.match(packet.text, /Role: reviewer\./);
  assert.throws(() => composePacket('missing', {}, {}, { role: 'missing' }, templates, 5000), /role/);
});

test('custom role selects its mapped account, stores and imports; invalid configurations fail', async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'packet-roles-'));
  t.after(() => removeTemp(dir));
  const kit = path.join(dir, 'kit'); await fs.mkdir(kit);
  await fs.writeFile(path.join(kit, 'CHAT_PREAMBLES.md'), `${preambles}\n## template: my-pitch\n\x60\x60\x60text\nTopic: {{goal}}\n\x60\x60\x60\n`);
  await fs.copyFile(new URL('../kit/ROUTING.md', import.meta.url), path.join(kit, 'ROUTING.md'));
  const allocation = path.join(dir, 'allocation.toml');
  await fs.writeFile(allocation, `${base}\n[packet_roles]\npitch = { template = "my-pitch", account_role = "pitch_er" }\n`);
  const accounts = path.join(dir, 'accounts.toml');
  await addAccount(accounts, { id: 'wrong', provider: 'chatgpt', label: 'Wrong', role: 'pitch', tier: 'free', surface: 'chat-manual', browser_profile: 'one' });
  await addAccount(accounts, { id: 'right', provider: 'chatgpt', label: 'Right', role: 'pitch_er', tier: 'free', surface: 'chat-manual', browser_profile: 'two' });
  const inputs = path.join(dir, 'inputs.json'); await fs.writeFile(inputs, JSON.stringify({ goal: 'A pitch' }));
  const output = [], errors = [];
  const args = ['packet', 'pitch', '--kit-dir', kit, '--allocation', allocation, '--accounts', accounts, '--inputs', inputs, '--project', dir];
  assert.equal(await runCli(args, { stdout: (s) => output.push(s), stderr: (s) => errors.push(s) }), 0);
  assert.match(output[0], /Topic: A pitch/);
  const packetPath = errors.find((s) => s.startsWith('Packet: ')).slice(8);
  assert.match(packetPath, /right\.packet\.md$/);
  assert.equal((await importReply(dir, packetPath, 'Hand off: Investigate the pitch')).offer.goal, 'Investigate the pitch');
  errors.length = 0;
  assert.equal(await runCli([...args, '--account', 'wrong'], { stdout() {}, stderr: (s) => errors.push(s) }), 1);
  assert.match(errors.join(' '), /No available account/);
  errors.length = 0;
  assert.equal(await runCli(['packet', 'unknown', '--kit-dir', kit, '--allocation', allocation], { stdout() {}, stderr: (s) => errors.push(s) }), 1);
  assert.match(errors.join(' '), /Unknown packet role/);
  const customTemplates = parseChatTemplates(await fs.readFile(path.join(kit, 'CHAT_PREAMBLES.md'), 'utf8'));
  for (const value of ['template = "missing"', 'template = "my-pitch", account_role = "Bad Role"']) {
    await fs.writeFile(allocation, `${base}\n[packet_roles]\npitch = { ${value} }\n`);
    assert.throws(() => loadAllocation({ file: allocation, templates: customTemplates }), (e) => e.message.includes(allocation));
  }
});
