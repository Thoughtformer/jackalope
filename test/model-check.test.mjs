import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { runModelCheck } from '../src/model-check.mjs';
import { removeTempSync } from './remove-temp.mjs';

function tmp(t) {
  const dir = mkdtempSync(join(tmpdir(), 'jackalope-model-check-'));
  t.after(() => removeTempSync(dir));
  return dir;
}

async function check(argv, options = {}) {
  let output = '';
  const code = await runModelCheck(argv, {
    cwd: options.cwd ?? process.cwd(),
    env: options.env ?? {},
    runHc: options.runHc ?? (async () => { throw new Error('hc should not run'); }),
    write: (text) => { output += text; },
  });
  return { code, output };
}

test('keeps the current model when it is already the comparable best, and never exits non-zero', async () => {
  const { code, output } = await check(['--task', 'implementation', '--agent', 'codex', '--current', 'GPT-6.2 Sol']);
  assert.equal(code, 0);
  assert.match(output, /Detected model: GPT-6\.2 Sol/);
  assert.match(output, /Verdict: keep/);
  assert.doesNotMatch(output, /suggest switching/);
  assert.doesNotMatch(output, /MODEL CHANGE:/);
});

test('suggests a better model with scores and costs, and says to ask the user', async () => {
  const { code, output } = await check(['model', 'check', '--task', 'fix', '--agent', 'codex', '--current', 'GPT-6.1 Terra']);
  assert.equal(code, 0);
  assert.match(output, /Verdict: suggest switching to openai\/gpt-6\.2-sol/);
  assert.match(output, /53\.33/);
  assert.match(output, /61\.52/);
  assert.match(output, /\$874\.44/);
  assert.match(output, /\$349\.16/);
  assert.match(output, /Ask the user before switching/);
  assert.match(output, /End your reply with exactly this one line and stop until the user answers:/);
  assert.match(output, /Reply line, with no indent: "MODEL CHANGE: GPT-6\.1 Terra -> openai\/gpt-6\.2-sol\? benchmark 53\.33 -> 61\.52, cost \$874\.44 -> \$349\.16 \(yes\/no\)"/);
  assert.doesNotMatch(output, /^[^\w\n]{0,6}MODEL CHANGE:/m);
  assert.doesNotMatch(output, /will improve|better results/i);
});

test('a stronger costlier model is suggested only after a failure or for security and architecture', async () => {
  const ordinary = await check(['--task', 'implementation', '--agent', 'codex', '--current', 'GPT-6.2 Sol']);
  assert.match(ordinary.output, /Verdict: keep/);
  const failed = await check(['--task', 'implementation', '--agent', 'codex', '--current', 'GPT-6.2 Sol', '--failed']);
  assert.match(failed.output, /Verdict: suggest switching to openai\/gpt-6\.3-astra/);
  assert.match(failed.output, /\$1653\.02/);
  assert.match(failed.output, /Ask the user before switching/);
  const security = await check(['--task', 'security', '--agent', 'codex', '--current', 'GPT-6.2 Sol']);
  assert.match(security.output, /Verdict: suggest switching to openai\/gpt-6\.3-astra/);
});

test('a cheaper model is suggested only with --simple, and the saving and risk are stated', async () => {
  const held = await check(['--task', 'build', '--agent', 'claude', '--current', 'kimi-k3.1-pro']);
  assert.match(held.output, /Verdict: keep/);
  const simple = await check(['--task', 'build', '--agent', 'claude', '--current', 'kimi-k3.1-pro', '--simple']);
  assert.match(simple.output, /Verdict: suggest switching to openrouter\/deepseek\/deepseek-v4\.1-flash-1214/);
  assert.match(simple.output, /Saving: \$1017\.97/);
  assert.match(simple.output, /Risk: benchmark score 59\.7/);
  assert.match(simple.output, /Ask the user before switching/);
});

test('unknown models and non-building tasks print no comparable data', async () => {
  const unknown = await check(['--task', 'implementation', '--agent', 'codex', '--current', 'mystery-model']);
  assert.equal(unknown.code, 0);
  assert.match(unknown.output, /Detected model: mystery-model/);
  assert.match(unknown.output, /Verdict: no comparable data/);
  const review = await check(['--task', 'review', '--agent', 'codex', '--current', 'GPT-6.2 Sol']);
  assert.match(review.output, /Verdict: no benchmark for this kind of task; keep/);
});

test('reads the calling terminal when --current is omitted, and says when the model is unknown', async () => {
  const runHc = async (argv) => {
    if (argv[0] === 'ls') {
      return JSON.stringify({ terminals: [{ address: 't9', name: 'demo-codex', agent: 'codex' }] });
    }
    if (argv[0] === 'read') return JSON.stringify({ text: 'earlier line\nready  GPT-6.1 Terra\n' });
    throw new Error(argv.join(' '));
  };
  const found = await check(['--task', 'implementation'], { env: { HC_TERMINAL_ID: 't9' }, runHc });
  assert.match(found.output, /Detected model: openai\/gpt-6\.1-terra/);
  assert.match(found.output, /Verdict: suggest switching to openai\/gpt-6\.2-sol/);
  assert.match(found.output, /Reply line, with no indent: "MODEL CHANGE: openai\/gpt-6\.1-terra -> openai\/gpt-6\.2-sol\? /);

  const other = await check(['--task', 'implementation', '--terminal', 'demo-codex', '--current', 'GPT-6.1 Terra'], {
    runHc: async (argv) => (argv[0] === 'ls'
      ? JSON.stringify({ terminals: [{ address: 't9', name: 'demo-codex', agent: 'codex' }] })
      : JSON.stringify({ text: 'ready\n' })),
  });
  assert.match(other.output, /Reply line, with no indent: "MODEL CHANGE: codex GPT-6\.1 Terra -> openai\/gpt-6\.2-sol\? /);

  const blank = await check(['--task', 'implementation', '--terminal', 'demo-codex'], {
    runHc: async (argv) => (argv[0] === 'ls'
      ? JSON.stringify({ terminals: [{ address: 't9', name: 'demo-codex', agent: 'codex' }] })
      : JSON.stringify({ text: 'no model banner here\n' })),
  });
  assert.match(blank.output, /Model unknown/);
  assert.match(blank.output, /Verdict: no comparable data/);
});

test('detects Gemini family banners and reports a Grok banner with no comparable data', async () => {
  const screen = (agent, name, text) => async (argv) => (argv[0] === 'ls'
    ? JSON.stringify({ terminals: [{ address: 't2', name, agent }] })
    : JSON.stringify({ text }));
  for (const [banner, model] of [
    ['Gemini Carbon · medium', 'gemini/gemini-4-carbon'],
    ['Gemini Neon · high', 'gemini/gemini-4-neon'],
    ['Gemini Hydrogen · medium', 'gemini/gemini-4-hydrogen'],
    ['Gemini Argon · low', 'gemini/gemini-4-argon'],
  ]) {
    const found = await check(['--task', 'implementation', '--terminal', 'j-a-c-k-a-l-o-p-e-agy'], {
      runHc: screen('antigravity', 'j-a-c-k-a-l-o-p-e-agy', `working\n${banner}\n`),
    });
    assert.match(found.output, new RegExp(`Detected model: ${model.replaceAll('/', '\\/')}`), banner);
    assert.doesNotMatch(found.output, /Model unknown/, banner);
  }

  const grok = await check(['--task', 'implementation', '--terminal', 'jk-grok'], {
    runHc: screen('grok', 'jk-grok', 'working\nGrok 4.7 (high)\n'),
  });
  assert.match(grok.output, /Detected model: Grok 4\.7/);
  assert.match(grok.output, /Verdict: no comparable data/);
  assert.doesNotMatch(grok.output, /Model unknown/);
});

test('status-bar detection ignores ordinary words, stray numbers, and full agent paths', async () => {
  const screen = (agent, text) => async (argv) => (argv[0] === 'ls'
    ? JSON.stringify({ terminals: [{ address: 't1', agent }] })
    : JSON.stringify({ text }));
  const large = await check(['--task', 'build', '--terminal', 't1'], {
    runHc: screen('claude-code', '[Opus 4.6] | 5h used 12%\nReviewing a large file before editing\n'),
  });
  assert.doesNotMatch(large.output, /mistral-large/);
  assert.match(large.output, /Detected model: Opus 4\.6|Model unknown/);

  const mini = await check(['--task', 'build', '--terminal', 't1'], {
    runHc: screen('codex', 'ready\nplease keep the mini change small\n'),
  });
  assert.doesNotMatch(mini.output, /gpt-5\.4-mini/);

  const carbon = await check(['--task', 'implementation', '--terminal', 't1'], {
    runHc: screen('C:\\Users\\AS\\AppData\\Local\\agy.exe', '1 shell · accept-edits · Gemini Carbon · medium\n'),
  });
  assert.match(carbon.output, /Detected model: gemini\/gemini-4-carbon/);
});

test('claude is not told to switch to a non-Anthropic model unless the current model is from elsewhere', async () => {
  const native = await check(['--task', 'build', '--agent', 'claude', '--current', 'Claude Haiku 5.5']);
  assert.doesNotMatch(native.output, /openrouter\//);
  const elsewhere = await check(['--task', 'build', '--agent', 'claude', '--current', 'kimi-k3.1-pro', '--simple']);
  assert.match(elsewhere.output, /Verdict: suggest switching to openrouter\/deepseek\/deepseek-v4\.1-flash-1214/);
});

test('modelSuggestions false keeps silent; a missing field stays on; hc failure is unavailable and exits 0', async (t) => {
  const dir = tmp(t);
  writeFileSync(join(dir, 'jackalope.toml'), 'agents = ["codex"]\nmodel_suggestions = false\n');
  const { loadProjectProfile } = await import('../src/project-profile.mjs');
  const off = await check(['--task', 'implementation', '--agent', 'codex', '--current', 'GPT-6.1 Terra'], { cwd: dir });
  assert.equal(off.code, 0);
  if (loadProjectProfile(dir).modelSuggestions === false) assert.equal(off.output, '');
  else assert.match(off.output, /Verdict: suggest switching/);

  const onDir = tmp(t);
  writeFileSync(join(onDir, 'jackalope.toml'), 'agents = ["codex"]\n');
  const on = await check(['--task', 'implementation', '--agent', 'codex', '--current', 'GPT-6.2 Sol'], { cwd: onDir });
  assert.match(on.output, /Verdict: keep/);

  const broken = await check(['--task', 'implementation'], {
    env: { HC_TERMINAL_ID: 't9' },
    runHc: async () => { throw new Error('hc missing'); },
  });
  assert.equal(broken.code, 0);
  assert.equal(broken.output.trim(), 'model check unavailable');
});
