import test from 'node:test';
import assert from 'node:assert/strict';
import { buildTeam, describeAgent, teamJobs, teamPanes, teamSentence } from '../public/team-logic.mjs';
import { recommendTeam } from '../src/project-team.mjs';
import { cleanJob, jobModel, modelLaunchArgs } from '../src/role-policy.mjs';
import { validatePaneLayout } from '../src/pane-layout.mjs';

const CODEX = ['gpt-6.3-astra', 'gpt-6.2-astra', 'gpt-6.2-sol', 'gpt-6-luna'].map((id) => ({ id, label: id.toUpperCase() }));
const NAMES = { codex: 'Codex', claude: 'Claude Code', agy: 'Antigravity', grok: 'Grok Build', 'muse-cli': 'muse.ai', dot: 'Dot' };
const name = (id) => NAMES[id] ?? id;
const recommend = (ids) => ({
  ...recommendTeam(ids),
  models: Object.fromEntries(ids.map((id) => [id, Object.fromEntries(['lead', 'builder', 'reviewer', 'explorer'].map((job) => [job, jobModel(id, job, id === 'codex' ? CODEX : [])]))])),
});
const team = (ready, picks) => buildTeam(ready, recommend(ready.filter((id) => !['muse-cli', 'dot'].includes(id))), picks);
const words = (value, opts) => teamSentence(value, name, opts).map((part) => part.text).join('');

test('one subscription is split over its own models, with Dot and muse.ai as second opinions', () => {
  const one = team(['codex', 'muse-cli', 'dot']);
  assert.equal(words(one), 'GPT-6.3-ASTRA will lead and review, GPT-6.2-SOL will build and GPT-6-LUNA will research, all on your Codex account. muse.ai and Dot can give second opinions.');
  assert.deepEqual(teamPanes(one, { canMessage: true }).map((pane) => [pane.id, pane.job.role, pane.job.model, pane.job.effort]), [
    ['codex', 'lead', 'gpt-6.3-astra', 'high'], ['codex', 'builder', 'gpt-6.2-sol', 'medium'],
    ['codex', 'reviewer', 'gpt-6.3-astra', 'high'], ['codex', 'explorer', 'gpt-6-luna', 'low'],
  ]);
});

test('without herdr-core one subscription gets one pane, and the sentence does not promise more', () => {
  const one = team(['codex']);
  assert.deepEqual(teamPanes(one, { canMessage: false }), [{ id: 'codex', approvalMode: 'ask', job: { model: 'gpt-6.3-astra', effort: 'high' } }]);
  assert.equal(words(one, { canMessage: false }), 'Codex will plan, build and check your work.');
});

test('a second subscription takes over jobs, and nobody reviews their own work', () => {
  const two = team(['codex', 'claude']);
  assert.notEqual(two.builder, two.reviewer);
  assert.deepEqual(new Set([two.lead, two.builder, two.reviewer]), new Set(['codex', 'claude']));
  const three = team(['codex', 'claude', 'grok']);
  assert.equal(new Set([three.lead, three.builder, three.reviewer]).size, 3, 'three subscriptions take the three main jobs');
  const four = team(['codex', 'claude', 'agy', 'grok']);
  assert.equal(new Set([four.lead, four.builder, four.reviewer, four.explorer]).size, 4, 'the spare subscription does the research');
});

test('picked jobs stay while that agent is ready, and move when it is gone', () => {
  assert.equal(team(['codex', 'claude'], { builder: 'claude' }).builder, 'claude');
  assert.notEqual(team(['codex', 'claude'], { builder: 'claude' }).reviewer, 'claude');
  assert.equal(team(['codex'], { builder: 'claude' }).builder, 'codex');
  assert.equal(buildTeam(['muse-cli'], null), null);
  assert.equal(teamJobs(team(['codex']), name).length, 4);
});

test('an installed agent asks for its sign-in', () => {
  assert.equal(describeAgent({ id: 'claude', label: 'Claude Code', shipped: true, state: 'needs_signin', installed: true }, {}).state, 'signin');
  assert.equal(describeAgent({ id: 'claude', label: 'Claude Code', shipped: true, state: 'ready', installed: true }, {}).state, 'ready');
});

test('models become launch arguments, and a saved job is checked before it is used', () => {
  assert.deepEqual(modelLaunchArgs('claude', jobModel('claude', 'builder')), ['--model', 'sonnet', '--effort', 'medium']);
  assert.deepEqual(modelLaunchArgs('codex', { model: 'gpt-6-luna', effort: 'low' }), ['-m', 'gpt-6-luna', '-c', 'model_reasoning_effort=low']);
  assert.deepEqual(modelLaunchArgs('grok', { model: 'x' }), []);
  assert.equal(jobModel('grok', 'lead'), null);
  assert.deepEqual(cleanJob({ role: 'builder', model: 'opus; calc', effort: 'high' }), { role: 'builder' });
  assert.equal(cleanJob({ role: 'boss', model: '--danger' }), null);
  assert.deepEqual(validatePaneLayout({ id: '00000000-0000-4000-8000-000000000001', kind: 'terminal', job: { role: 'lead', model: 'opus', effort: 'high', extra: 1 } }).job, { role: 'lead', model: 'opus', effort: 'high' });
});
