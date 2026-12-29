import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import {
  JACKALOPE_UPDATE_STEPS,
  SKILL_AGENTS,
  SKILL_PACK_STEPS,
  SKILL_PACKS,
  installSkills,
} from '../src/skill-install.mjs';
import * as skillInstall from '../src/skill-install.mjs';
import { removeTempSync } from './remove-temp.mjs';

// Full commit ids from `git ls-remote <repo> HEAD` on 2026-12-27 (public read only).
const PINNED = {
  mattpocock: 'a4351dd7ce7ab86cc94a183efb05abaccbae2470',
  jackalope: '51c36d2f6d61f4fd6db19611f6828b79ddbc1f07',
  pstack: '3f7f415a493a0d5d42c8a178469f0146e8e7f6a1',
};

const COMMIT = /^[0-9a-f]{40}$/;

function stepText(step) {
  return (step.args ?? []).join(' ');
}

test('skill pack commits are recorded once as full git ids', () => {
  assert.equal(typeof skillInstall.SKILL_PACK_COMMITS, 'object');
  assert.deepEqual(skillInstall.SKILL_PACK_COMMITS, PINNED);
  for (const pack of SKILL_PACKS) {
    assert.match(skillInstall.SKILL_PACK_COMMITS[pack], COMMIT);
  }
});

test('each third-party install names the recorded commit or is marked unpinned', () => {
  for (const pack of SKILL_PACKS) {
    for (const agent of SKILL_AGENTS) {
      for (const step of SKILL_PACK_STEPS[pack][agent]) {
        const text = stepText(step);
        if (step.unpinned) {
          assert.equal(typeof step.unpinned, 'boolean');
          assert.equal(step.unpinned, true);
          assert.doesNotMatch(text, new RegExp(PINNED[pack]));
          continue;
        }
        if (!/github\.com|mattpocock\/skills|Thoughtformer\/jackalope-skills|cursor\/plugins/.test(text)) continue;
        assert.match(text, new RegExp(PINNED[pack]), `${pack}/${agent} must name ${PINNED[pack]}: ${text}`);
      }
    }
  }
});

test('installers that cannot take a commit are marked unpinned and are not faked', () => {
  for (const pack of ['mattpocock', 'jackalope']) {
    for (const step of SKILL_PACK_STEPS[pack].gemini) {
      assert.equal(step.unpinned, true, `${pack}/gemini cannot take a commit`);
    }
  }
  for (const step of SKILL_PACK_STEPS.pstack.agy) {
    assert.equal(step.unpinned, true, 'pstack/agy cannot take a commit for the pstack subfolder');
  }
  for (const agent of ['claude', 'codex', 'grok']) {
    for (const pack of SKILL_PACKS) {
      for (const step of SKILL_PACK_STEPS[pack][agent]) {
        assert.notEqual(step.unpinned, true, `${pack}/${agent} can take a commit`);
      }
    }
  }
  for (const pack of ['mattpocock', 'jackalope']) {
    for (const step of SKILL_PACK_STEPS[pack].agy) {
      assert.equal(step.unpinned, true, `${pack}/agy rejects commit zips, so it must not claim a pin`);
      assert.doesNotMatch(stepText(step), /[0-9a-f]{40}/);
    }
  }
});

test('installSkills runs the pinned commands for agents that can take a commit', async (t) => {
  const homeDir = mkdtempSync(join(tmpdir(), 'jk-pinned-'));
  t.after(() => removeTempSync(homeDir));
  const calls = [];
  await installSkills({
    homeDir,
    resolve: (agent) => ({ command: agent, prefixArgs: [] }),
    run: async (command, args) => {
      calls.push([command, ...args]);
      if (args[1] === 'marketplace') throw new Error('already added');
    },
  });
  const joined = calls.map((row) => row.join(' ')).join('\n');
  assert.match(joined, new RegExp(PINNED.mattpocock));
  assert.match(joined, new RegExp(PINNED.jackalope));
  assert.match(joined, new RegExp(PINNED.pstack));
  assert.match(joined, /mattpocock\/skills@a4351dd7ce7ab86cc94a183efb05abaccbae2470/);
  assert.match(joined, /--ref a4351dd7ce7ab86cc94a183efb05abaccbae2470/);
  assert.match(joined, /Thoughtformer\/jackalope-skills@51c36d2f6d61f4fd6db19611f6828b79ddbc1f07/);
  assert.ok(calls.some((row) => row[0] === 'gemini' && row.includes('--consent')));
});

test('jackalope update steps that fetch a remote name the recorded commit or stay unpinned', () => {
  for (const agent of SKILL_AGENTS) {
    for (const step of JACKALOPE_UPDATE_STEPS[agent]) {
      const text = stepText(step);
      if (step.unpinned) {
        assert.equal(step.unpinned, true);
        continue;
      }
      if (!/github\.com|mattpocock\/skills|Thoughtformer\/jackalope-skills|cursor\/plugins/.test(text)) continue;
      assert.match(text, new RegExp(PINNED.jackalope), `jackalope update/${agent}: ${text}`);
    }
  }
});
