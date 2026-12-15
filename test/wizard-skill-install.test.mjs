import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { createControl } from '../src/control.mjs';
import { openStore } from '../src/store.mjs';
import {
  applyWizardPlan,
  countPlannedWizardSteps,
  createInitialWizardState,
  formatFinishTitle,
  normalizeSkillAgentId,
  partitionWizardSkills,
  resolveSkillTargets,
} from '../public/guided-setup-logic.mjs';

test('normalizeSkillAgentId maps catalog helper IDs to canonical skill-library IDs', () => {
  assert.equal(normalizeSkillAgentId('claude-code'), 'claude');
  assert.equal(normalizeSkillAgentId('claude'), 'claude');
  assert.equal(normalizeSkillAgentId('antigravity'), 'agy');
  assert.equal(normalizeSkillAgentId('agy'), 'agy');
  assert.equal(normalizeSkillAgentId('codex'), 'codex');
});

test('wizard with 3 detected agents targets all eligible agents by default, partitions unavailable skills before install, and keeps counts consistent', async () => {
  const helpers = [
    { id: 'claude-code', label: 'Claude Code', state: 'ready', found: true, ready: true },
    { id: 'codex', label: 'Codex', state: 'ready', found: true, ready: true },
    { id: 'antigravity', label: 'Antigravity', state: 'ready', found: true, ready: true },
  ];
  const skillsCatalog = [
    { name: 'caveman', installed: ['claude'], detected: ['claude', 'codex', 'agy'] },
    { name: 'lean-execution', installed: [], detected: ['claude', 'codex', 'agy'] },
    { name: 'already-everywhere', installed: ['claude', 'codex', 'agy'], detected: ['claude', 'codex', 'agy'] },
    { name: 'no-eligible-agent', installed: [], eligible: [], detected: ['claude', 'codex', 'agy'] },
  ];

  // 1. Partition before install: unavailable skills are separated and labeled
  const { installable, unavailable } = partitionWizardSkills(skillsCatalog, helpers, ['claude', 'codex', 'agy']);
  assert.deepEqual(installable.map((s) => s.name), ['caveman', 'lean-execution']);
  assert.deepEqual(installable[0].eligibleAgents, ['codex', 'agy']);
  assert.deepEqual(installable[1].eligibleAgents, ['claude', 'codex', 'agy']);
  assert.deepEqual(unavailable.map((s) => s.name), ['already-everywhere', 'no-eligible-agent']);
  assert.equal(unavailable[0].unavailableReason, 'Already installed for all your agents');
  assert.equal(unavailable[1].unavailableReason, 'Not available for your agents');

  // 2. Plan & execute: only installable skills are counted and queued, with eligible agents preselected
  const state = createInitialWizardState({ helpers, currentThemeId: 'default-dark' });
  state.useSkills = true;
  state.skillsCatalog = skillsCatalog;
  state.detectedSkillAgents = ['claude', 'codex', 'agy'];
  // Even if unavailable skills were somehow in selectedSkills, they must not be counted or fail
  state.selectedSkills = ['caveman', 'lean-execution', 'already-everywhere', 'no-eligible-agent'];

  const planned = countPlannedWizardSteps(state, { splitAgentSteps: false, includeGitInstall: false });
  assert.equal(planned, 2, 'planned count must match only installable skills');

  const installedCalls = [];
  const emittedRows = new Set();
  const summary = await applyWizardPlan(state, {
    addChatProfile: async () => {},
    saveRouting: async () => {},
    saveTheme: async () => {},
    installSkill: async (skillName, targetAgents) => {
      installedCalls.push({ skillName, targetAgents });
      return { ok: true };
    },
    onStepUpdate: (step) => {
      emittedRows.add(step.key);
    },
  });

  assert.deepEqual(installedCalls, [
    { skillName: 'caveman', targetAgents: ['codex', 'agy'] },
    { skillName: 'lean-execution', targetAgents: ['claude', 'codex', 'agy'] },
  ]);
  assert.equal(emittedRows.size, planned, 'heading planned count must match rows actually shown');
  const attention = summary.filter((item) => !item.ok && item.status !== 'skipped');
  assert.equal(attention.length, 0, 'unavailable skills must not count as failures');
  assert.match(formatFinishTitle(attention.length), /all set/i);
});

test('skipped and unrecoverable skill responses do not offer Try again and skipped skills do not block All set', async () => {
  const helpers = [
    { id: 'claude-code', label: 'Claude Code', state: 'ready', found: true, ready: true },
    { id: 'codex', label: 'Codex', state: 'ready', found: true, ready: true },
  ];
  const state = createInitialWizardState({ helpers, currentThemeId: 'default-dark' });
  state.useSkills = true;
  state.selectedSkills = ['already-there', 'cannot-install'];

  const updates = [];
  const summary = await applyWizardPlan(state, {
    addChatProfile: async () => {},
    saveRouting: async () => {},
    saveTheme: async () => {},
    installSkill: async (skillName) => {
      if (skillName === 'already-there') {
        return { ok: true, skipped: true, message: 'Already installed for all your agents.' };
      }
      return {
        ok: false,
        unrecoverable: true,
        chooseAgents: true,
        message: 'No eligible agents are available for this skill.',
      };
    },
    onStepUpdate: (step) => updates.push(step),
  });

  const skippedItem = summary.find((s) => s.key === 'skill-already-there');
  assert.equal(skippedItem.status, 'skipped');
  assert.equal(skippedItem.ok, true);

  const failedItem = summary.find((s) => s.key === 'skill-cannot-install');
  assert.equal(failedItem.status, 'failed');
  assert.equal(failedItem.unrecoverable, true);
  assert.equal(failedItem.chooseAgents, true);
  assert.equal(failedItem.retry, undefined, 'unrecoverable skill error must not attach a useless retry handler');

  // Skipping the remaining item yields 0 attention items ("All set")
  failedItem.ok = true;
  failedItem.status = 'skipped';
  const attention = summary.filter((item) => !item.ok && item.status !== 'skipped');
  assert.equal(attention.length, 0);
  assert.match(formatFinishTitle(attention.length), /all set/i);
});

test('control skills.libraryInstall accepts catalog aliases (claude-code, antigravity) alongside codex in temp dir', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'jackalope-wizard-skills-'));
  const priorProfile = process.env.USERPROFILE;
  process.env.USERPROFILE = root;
  const base = openStore(':memory:');
  const control = createControl({ root, stateDirectory: root, base, adapters: {} });
  t.after(async () => {
    await control.close();
    base.close();
    if (priorProfile === undefined) delete process.env.USERPROFILE;
    else process.env.USERPROFILE = priorProfile;
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  });

  writeFileSync(join(root, 'layout.json'), JSON.stringify({ ranges: [{ id: 'r1', root }] }));
  mkdirSync(join(root, '.claude', 'skills'), { recursive: true });
  mkdirSync(join(root, '.codex', 'skills'), { recursive: true });
  mkdirSync(join(root, '.gemini', 'antigravity-cli', 'skills'), { recursive: true });
  mkdirSync(join(root, 'skills', 'caveman'), { recursive: true });
  writeFileSync(join(root, 'skills', 'caveman', 'SKILL.md'), '# Caveman skill\n');

  const lib = await control.handle('skills.library', {
    rangeId: 'r1',
    running: ['claude-code', 'codex', 'antigravity'],
  });
  assert.ok(lib.detected.includes('claude'));
  assert.ok(lib.detected.includes('codex'));
  assert.ok(lib.detected.includes('agy'));

  const resolved = resolveSkillTargets(
    lib.skills.find((s) => s.name === 'caveman'),
    [],
    lib.detected,
  );
  assert.equal(resolved.available, true);
  assert.ok(resolved.eligibleAgents.includes('claude'));
  assert.ok(resolved.eligibleAgents.includes('codex'));
  assert.ok(resolved.eligibleAgents.includes('agy'));

  await control.handle('skills.libraryInstall', {
    rangeId: 'r1',
    running: ['claude-code', 'codex', 'antigravity'],
    name: 'caveman',
    agents: ['claude-code', 'codex', 'antigravity'],
  });

  assert.equal(readFileSync(join(root, '.claude', 'skills', 'caveman', 'SKILL.md'), 'utf8'), '# Caveman skill\n');
  assert.equal(readFileSync(join(root, '.codex', 'skills', 'caveman', 'SKILL.md'), 'utf8'), '# Caveman skill\n');
  assert.equal(readFileSync(join(root, '.agents', 'skills', 'caveman', 'SKILL.md'), 'utf8'), '# Caveman skill\n');
});
