import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { addAccount, capAccount, listAccounts } from '../src/mux/accounts.mjs';
import { composePacket, importReply, parseChatTemplates, storePacket } from '../src/mux/handoff.mjs';
import { removeTemp } from './remove-temp.mjs';

const templates = parseChatTemplates(await fs.readFile(new URL('../kit/CHAT_PREAMBLES.md', import.meta.url), 'utf8'));
const reviewer = { provider: 'claude', role: 'reviewer' };
const scout = { provider: 'grok', role: 'scout' };
const task = { goal: 'Check the router', own_only: ['src/**'] };

async function projectFixture(t) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'mux-handoff-'));
  t.after(() => removeTemp(dir));
  return dir;
}

test('reads all role and provider templates from the kit', () => {
  assert.deepEqual([...templates.keys()], [
    'claude-preferences', 'generic-preferences', 'claude-review', 'claude-writing', 'grok-preferences',
    'grok-scout', 'gemini-chat-preferences', 'gemini-chat-request',
  ]);
  assert.match(templates.get('claude-review'), /{{acceptance_output}}/);
});

test('packet filters diff and logs before enforcing the size cap', () => {
  const diff = [
    'diff --git a/src/route.mjs b/src/route.mjs',
    '--- a/src/route.mjs',
    '+++ b/src/route.mjs',
    '+owned change',
    'diff --git a/secret.txt b/secret.txt',
    '--- a/secret.txt',
    '+++ b/secret.txt',
    '+outside scope',
  ].join('\n');
  const packet = composePacket('review', task, {
    diff, context: 'x'.repeat(2_000), acceptance_output: 'ok 1 routine\nnot ok 2 broken',
  }, reviewer, templates, 1_100);
  assert.equal(packet.text.length, 1_100);
  assert.match(packet.warning, /1100/);
  assert.match(packet.text, /owned change/);
  assert.match(packet.text, /not ok 2 broken/);
  assert.doesNotMatch(packet.text, /secret|outside scope|ok 1 routine/);
  const success = composePacket('review', task, {
    acceptance_passed: true, acceptance_output: 'ok 1 routine\n# pass 1\n# fail 0',
  }, reviewer, templates, 1_100);
  assert.match(success.text, /# pass 1\n# fail 0/);
  assert.doesNotMatch(success.text, /routine/);
});

test('imports review and scout replies and offers scoped follow-up envelopes', async (t) => {
  const project = await projectFixture(t);
  const taskId = 'parent-task';
  const reviewPacket = await storePacket(project, taskId, 'reviewer',
    composePacket('review', task, {}, reviewer, templates, 1_100).text);
  const scoutPacket = await storePacket(project, taskId, 'scout',
    composePacket('scout', task, {}, scout, templates, 1_100).text);
  assert.match(scoutPacket, /2-scout\.packet\.md$/);
  const review = await importReply(project, reviewPacket, '- Fix `src/router.mjs:12`\nfix first');
  assert.equal(review.offer.parent, taskId);
  assert.equal(review.offer.type, 'Fix');
  assert.deepEqual(review.offer.own_only, ['src/router.mjs']);
  assert.equal(review.offer.prior_report, review.replyPath);
  assert.match(review.needsHuman.join('\n'), /acceptance/i);
  assert.equal(await fs.readFile(reviewPacket.replace('.packet.md', '.status'), 'utf8'), 'replied');
  const scoutReply = await importReply(project, scoutPacket, 'Research notes\nHand off: Check the routing evidence');
  assert.equal(scoutReply.offer.type, 'Explore');
  assert.equal(scoutReply.offer.goal, 'Check the routing evidence');
  assert.deepEqual(scoutReply.needsHuman, []);
  await assert.rejects(fs.access(path.join(project, '.agent', 'tasks')));
});

test('adds and caps individual accounts with browser profiles', async (t) => {
  const file = path.join(await projectFixture(t), 'accounts.toml');
  for (const id of ['first', 'second']) {
    await addAccount(file, {
      ...reviewer, id, label: id, tier: 'free', surface: 'chat-manual', browser_profile: id,
    });
  }
  await capAccount(file, 'second', '2026-12-01T00:00:00Z');
  const accounts = await listAccounts(file);
  assert.equal(accounts[0].capped_until, '');
  assert.equal(accounts[1].capped_until, '2026-12-01T00:00:00Z');
  assert.equal(accounts[1].browser_profile, 'second');
});

test('quarantines corrupt accounts.toml and recovers from .bak', async (t) => {
  const dir = await projectFixture(t);
  const file = path.join(dir, 'accounts.toml');
  await addAccount(file, {
    ...reviewer, id: 'first', label: 'first', tier: 'free', surface: 'chat-manual', browser_profile: 'first',
  });
  await addAccount(file, {
    ...reviewer, id: 'second', label: 'second', tier: 'free', surface: 'chat-manual', browser_profile: 'second',
  });
  await fs.writeFile(file, '[[account]]\nid = "unclosed\n', 'utf8');
  const recovered = await listAccounts(file);
  assert.equal(recovered.length, 1);
  assert.equal(recovered[0].id, 'first');
  const entries = await fs.readdir(dir);
  assert.ok(entries.some((name) => name.startsWith('accounts.toml.corrupt-')));
});

test('readAccountsSafe does not quarantine non-parse I/O errors such as EISDIR', async (t) => {
  const dir = await projectFixture(t);
  const badPath = path.join(dir, 'accounts.toml');
  await fs.mkdir(badPath);
  await assert.rejects(() => listAccounts(badPath));
  const entries = await fs.readdir(dir);
  assert.deepEqual(entries, ['accounts.toml']);
});
