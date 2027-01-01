import { execFile } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { promisify } from 'node:util';
import { loadProjectProfile } from './project-profile.mjs';
import { recommendModel } from './recommend.mjs';

const execFileAsync = promisify(execFile);
const SCORES = JSON.parse(readFileSync(new URL('./model-scores.json', import.meta.url), 'utf8'));
const BENCHMARK_AGENT_IDS = new Map([
  ['claude', 'claude-code'],
  ['agy', 'antigravity-cli'],
  ['antigravity', 'antigravity-cli'],
]);
const BUILDING_KINDS = new Set(['implementation', 'fix', 'testing', 'scaffold', 'build']);
const DEMANDING_KINDS = new Set(['security', 'architecture']);
const LAST_LINES = 40;

export function hcExecutable() {
  if (process.platform === 'win32' && process.env.LOCALAPPDATA) {
    const installed = join(process.env.LOCALAPPDATA, 'Programs', 'herdr-core', 'hc.exe');
    if (existsSync(installed)) return installed;
  }
  return process.platform === 'win32' ? 'hc.exe' : 'hc';
}

async function defaultRunHc(argv) {
  const { stdout } = await execFileAsync(hcExecutable(), argv, {
    timeout: 6000, maxBuffer: 512000, windowsHide: true, encoding: 'utf8',
  });
  return stdout;
}

function parseArgs(argv) {
  const flags = { simple: false, failed: false };
  const args = [...(argv ?? [])];
  while (args[0] === 'model' || args[0] === 'check') args.shift();
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (arg === '--simple') flags.simple = true;
    else if (arg === '--failed') flags.failed = true;
    else if (arg === '--task' || arg === '--agent' || arg === '--current' || arg === '--terminal') {
      const value = args[i + 1];
      if (!value || value.startsWith('--')) throw new Error(`missing ${arg}`);
      flags[arg.slice(2)] = value;
      i += 1;
    }
  }
  return flags;
}

function words(text) {
  return String(text ?? '').toLowerCase().match(/[a-z0-9]+/g) ?? [];
}

function containsWords(haystack, needle) {
  if (!needle.length || needle.length > haystack.length) return false;
  for (let i = 0; i <= haystack.length - needle.length; i += 1) {
    if (needle.every((word, offset) => haystack[i + offset] === word)) return true;
  }
  return false;
}

function modelNeedles(model) {
  const tail = model.split('/').at(-1);
  const tailWords = words(tail);
  const needles = [words(model), tailWords];
  for (let i = 1; i < tailWords.length - 1; i += 1) {
    const suffix = tailWords.slice(i);
    if (suffix.some((word) => /[a-z]/.test(word)) && suffix.some((word) => /\d/.test(word))) needles.push(suffix);
  }
  return needles;
}

function familyOf(model) {
  return words(model.split('/').at(-1)).filter((word) => /[a-z]/.test(word)).at(-1) ?? '';
}

function versionsOf(model) {
  return words(model.split('/').at(-1)).filter((word) => /^\d+$/.test(word));
}

const BRANDS = new Set(['claude', 'opus', 'sonnet', 'haiku', 'gpt', 'gemini', 'grok', 'codex', 'anthropic', 'openai', 'mistral']);
const AGENT_PREFIX = { claude: 'anthropic/', 'claude-code': 'anthropic/', codex: 'openai/', agy: 'gemini/', antigravity: 'gemini/', 'antigravity-cli': 'gemini/' };
const AGENT_ALIASES = { 'claude-code': 'claude', antigravity: 'agy', 'antigravity-cli': 'agy', 'gemini-cli': 'gemini' };

function canonicalAgent(raw) {
  const base = basename(String(raw ?? '').replace(/\\/g, '/')).toLowerCase().replace(/\.(?:exe|cmd|bat)$/i, '');
  return AGENT_ALIASES[base] ?? base;
}

function nearToken(lineWords, index) {
  return lineWords.some((word, other) => other !== index && Math.abs(other - index) <= 2 && (BRANDS.has(word) || /^\d+$/.test(word)));
}

function familyHits(lineWords, models) {
  const hits = [];
  for (const model of models) {
    const family = familyOf(model);
    const index = lineWords.indexOf(family);
    if (!family || family.length < 4 || index < 0 || !nearToken(lineWords, index)) continue;
    const nearbyVersions = lineWords.filter((word, other) => /^\d+$/.test(word) && Math.abs(other - index) <= 2);
    const versions = versionsOf(model);
    if (versions.length && nearbyVersions.length && !versions.every((version) => nearbyVersions.includes(version))) continue;
    hits.push(model);
  }
  const unique = [];
  for (const model of hits) {
    const family = familyOf(model);
    const sameFamily = hits.filter((other) => familyOf(other) === family);
    if (sameFamily.length === 1) unique.push(model);
  }
  return unique;
}

function selectableModels(agent, current, models) {
  const prefix = AGENT_PREFIX[agent];
  if (!prefix) return models;
  const currentNative = models.some((model) => model.startsWith(prefix) && (
    model.toLowerCase() === String(current).toLowerCase()
    || containsWords(words(model.split('/').at(-1)), words(current))
    || containsWords(words(current), words(model.split('/').at(-1)))
  ));
  return currentNative ? models.filter((model) => model.startsWith(prefix)) : models;
}

function detectBanner(text) {
  const lines = String(text ?? '').replace(/\r\n/g, '\n').split('\n').slice(-LAST_LINES);
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    const match = lines[i].match(/\bGrok\s+\d+(?:\.\d+)?\b/i);
    if (match) return match[0].replace(/\s+/g, ' ');
  }
  return null;
}

function detectModel(text, agent, scores) {
  const benchmark = BENCHMARK_AGENT_IDS.get(agent) ?? agent;
  const models = [...new Set(scores.results.filter((row) => row.agent === benchmark && row.model).map((row) => row.model))];
  const lines = String(text ?? '').replace(/\r\n/g, '\n').split('\n').slice(-LAST_LINES);
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    const line = lines[i].trim();
    if (!line || /^[>\s]*$/.test(line)) continue;
    const lineWords = words(line);
    if (!lineWords.some((word) => BRANDS.has(word) || /^\d+$/.test(word))) continue;
    const hits = models.filter((model) => modelNeedles(model).some((needle) => containsWords(lineWords, needle)));
    if (hits.length === 1) return hits[0];
    if (hits.length > 1) {
      hits.sort((a, b) => b.length - a.length);
      if (hits[0].length !== hits[1].length) return hits[0];
      continue;
    }
    const families = familyHits(lineWords, models);
    if (families.length === 1) return families[0];
    const banner = line.match(/\b(?:Opus|Sonnet|Haiku|GPT|Gemini|Grok|Claude)\s+\d+(?:\.\d+)?\b/i);
    if (banner) return banner[0].replace(/\s+/g, ' ');
  }
  return models.length ? null : detectBanner(text);
}

function readText(raw) {
  const text = String(raw ?? '');
  try {
    const parsed = JSON.parse(text);
    if (parsed && typeof parsed.text === 'string') return parsed.text;
  } catch {}
  return text;
}

function findTerminal(list, ref) {
  const terminals = Array.isArray(list) ? list : list?.terminals;
  if (!Array.isArray(terminals) || !ref) return null;
  return terminals.find((row) => row?.address === ref || row?.name === ref || row?.id === ref) ?? null;
}

function money(value) {
  return `$${Number(value).toFixed(2)}`;
}

function evidenceLine(label, result) {
  return `${label} scored ${result.score} ± ${result.margin} at ${result.effort ?? 'unspecified'} effort with an API cost of ${money(result.costUsd)}`;
}

function suggestionsOff(cwd) {
  const profile = loadProjectProfile(cwd);
  return profile?.modelSuggestions === false;
}

/**
 * Advise on the model for one task. Never switches a model. Errors stay non-fatal.
 * @returns {Promise<number>} exit code, always 0
 */
export async function runModelCheck(argv, { cwd = process.cwd(), write = (text) => process.stdout.write(text), env = process.env, runHc = defaultRunHc } = {}) {
  const say = (text) => write(text.endsWith('\n') ? text : `${text}\n`);
  try {
    if (suggestionsOff(cwd)) return 0;
    const flags = parseArgs(argv);
    if (!flags.task) throw new Error('missing --task');

    let agent = flags.agent ? String(flags.agent).trim().toLowerCase() : '';
    let current = flags.current ? String(flags.current).trim() : '';
    const terminalRef = flags.terminal || env.HC_TERMINAL_ID || '';

    if ((!agent || !current) && terminalRef) {
      const listed = JSON.parse(await runHc(['ls']));
      const terminal = findTerminal(listed, terminalRef);
      if (!agent) agent = canonicalAgent(terminal?.agent);
      if (!current) {
        const screen = readText(await runHc(['read', terminal?.name || terminal?.address || terminalRef, '--json', '--lines', '20']));
        current = detectModel(screen, agent, SCORES) ?? '';
      }
    }

    if (current) say(`Detected model: ${current}`);
    else say('Model unknown.');

    const taskKind = String(flags.task).trim().toLowerCase();
    const demanding = Boolean(flags.failed) || DEMANDING_KINDS.has(taskKind);
    const compareKind = BUILDING_KINDS.has(taskKind) ? taskKind : (demanding ? 'implementation' : taskKind);
    const benchmark = BENCHMARK_AGENT_IDS.get(agent) ?? agent;
    const available = selectableModels(agent, current, [...new Set(SCORES.results.filter((row) => row.agent === benchmark && row.model).map((row) => row.model))]);
    let choice = agent && current
      ? recommendModel({ agent, current, available, taskKind: compareKind, demanding }, SCORES)
      : null;
    if (choice?.direction === 'down' && !flags.simple) choice = null;

    if (!choice) {
      const known = Boolean(current) && SCORES.results.some((row) => row.agent === benchmark && row.model && (
        row.model.toLowerCase() === current.toLowerCase()
        || containsWords(words(row.model.split('/').at(-1)), words(current))
        || containsWords(words(current), words(row.model.split('/').at(-1)))
      ));
      const comparableKind = BUILDING_KINDS.has(taskKind) || demanding;
      if (known && !comparableKind) say('Verdict: no benchmark for this kind of task; keep');
      else say(known && comparableKind ? 'Verdict: keep' : 'Verdict: no comparable data');
      return 0;
    }

    say(`Verdict: suggest switching to ${choice.model}`);
    say(evidenceLine(current, choice.current));
    say(evidenceLine(choice.model, choice.proposed));
    if (choice.direction === 'down' || (flags.simple && choice.proposed.costUsd < choice.current.costUsd)) {
      say(`Saving: ${money(choice.current.costUsd - choice.proposed.costUsd)} API cost on the benchmark.`);
      say(`Risk: benchmark score ${choice.current.score} ± ${choice.current.margin} versus ${choice.proposed.score} ± ${choice.proposed.margin}.`);
    }
    say('Ask the user before switching.');
    const who = flags.terminal && agent ? `${agent} ` : '';
    const reason = `benchmark ${choice.current.score} -> ${choice.proposed.score}, cost ${money(choice.current.costUsd)} -> ${money(choice.proposed.costUsd)}`;
    say('End your reply with exactly this one line and stop until the user answers:');
    say(`Reply line, with no indent: "MODEL CHANGE: ${who}${current} -> ${choice.model}? ${reason} (yes/no)"`);
    return 0;
  } catch {
    say('model check unavailable');
    return 0;
  }
}
