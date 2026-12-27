import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { run, redact, writerProblem } from '../kit/skill-suite/skills/almanac/almanac.mjs';

test('a lesson needs evidence, then the user, before it is adopted', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'jk-almanac-'));
  const saved = { ...process.env };
  delete process.env.HC_TERMINAL_ID;
  process.env.JACKALOPE_ALMANAC = join(root, 'library');
  t.after(() => { process.env.HC_TERMINAL_ID = saved.HC_TERMINAL_ID; delete process.env.JACKALOPE_ALMANAC; if (!saved.HC_TERMINAL_ID) delete process.env.HC_TERMINAL_ID; rmSync(root, { recursive: true, force: true, maxRetries: 5 }); });
  const one = join(root, 'alpha');
  const two = join(root, 'beta');
  mkdirSync(one);
  mkdirSync(two);
  run(['init', join(root, 'library'), '--no-pointer'], one);
  const see = (cwd, evidence) => run(['observe', '--lesson', 'Try the real thing', '--area', 'verification', '--effect', 'improved', '--rule', 'Run the real app before saying done.', '--what', 'found a bug', '--evidence', evidence], cwd);
  see(one, 'commit a1');
  assert.throws(() => run(['propose', 'try-the-real-thing'], one), /needs 3 sightings/);
  assert.throws(() => run(['adopt', 'try-the-real-thing', '--approved', 'yes'], one), /Only a proposed/);
  assert.match(see(two, 'commit b2'), /enough to propose/);
  run(['propose', 'try-the-real-thing'], one);
  assert.throws(() => run(['adopt', 'try-the-real-thing'], one), /--approved is required/);
  run(['adopt', 'try-the-real-thing', '--approved', 'yes, keep that'], one);
  run(['brief'], two);
  assert.match(readFileSync(join(two, '.agent', 'almanac.md'), 'utf8'), /Do: Run the real app/);
  assert.throws(() => run(['observe', '--lesson', 'x', '--area', 'nonsense', '--effect', 'improved', '--rule', 'r', '--what', 'w', '--evidence', 'e'], one), /--area/);
});

test('secrets and personal folders are removed, and only the orchestrator writes', (t) => {
  const text = redact('password: hunter22 mail a.b@example.com at C:\\Users\\sam\\x token ghp_abcdefghijklmnop');
  assert.doesNotMatch(text, /hunter22|example\.com|sam\\|ghp_abc/);
  const root = mkdtempSync(join(tmpdir(), 'jk-almanac-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  writeFileSync(join(root, 'jackalope.toml'), '[team]\norchestrator = "codex"\n');
  const ask = (agent) => writerProblem({ env: { HC_TERMINAL_ID: 't1' }, cwd: root, terminals: [{ address: 't1', agent }] });
  assert.equal(ask('codex'), null);
  assert.match(ask('claude-code'), /Only the orchestrator \(codex\)/);
});
