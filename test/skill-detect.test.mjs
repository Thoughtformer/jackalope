import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { detectedSkillAgents, normalizeSkillAgent } from '../src/skill-detect.mjs';
import { detectedSkillAgents as controlExport } from '../src/control.mjs';
import { removeTempSync } from './remove-temp.mjs';

test('detects running agents, skill directories, and PATH commands without duplicates', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'jk-skill-detect-'));
  const original = { USERPROFILE: process.env.USERPROFILE, PATH: process.env.PATH, PATHEXT: process.env.PATHEXT };
  t.after(() => {
    for (const [key, value] of Object.entries(original)) {
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
    removeTempSync(root);
  });
  const home = join(root, 'home');
  const bin = join(root, 'bin');
  mkdirSync(join(home, '.claude', 'skills'), { recursive: true });
  mkdirSync(join(root, '.agents', 'skills'), { recursive: true });
  mkdirSync(bin);
  writeFileSync(join(bin, process.platform === 'win32' ? 'gemini.CMD' : 'gemini'), '');
  process.env.USERPROFILE = home;
  process.env.PATH = bin;
  process.env.PATHEXT = '.CMD';
  const agents = detectedSkillAgents(root, ['custom', 'claude', 'custom']);
  assert.deepEqual(agents, ['custom', 'claude', 'codex', 'grok', 'gemini', 'agy']);
  assert.equal(controlExport, detectedSkillAgents);
  assert.equal(normalizeSkillAgent(' Claude-Code '), 'claude');
  assert.equal(normalizeSkillAgent('Antigravity'), 'agy');
});
