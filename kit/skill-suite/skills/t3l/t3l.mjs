#!/usr/bin/env node
// t3l ("toe the line"): tell every agent in this project to carry on. Plan by default; --go acts.
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

export const MESSAGE = 'Toe the line: carry on where you left off. Check your last task file in .agent/tasks and your result files in .agent/results, finish anything unfinished, then reply done. If nothing is unfinished, reply idle.';
const grokExe = join(homedir(), '.grok', 'bin', 'grok.exe');
export const RESUME = {
  claude: 'claude --continue',
  codex: 'codex resume --last',
  agy: 'agy --continue',
  grok: existsSync(grokExe) ? `& "${grokExe}" --permission-mode default --continue` : 'grok --permission-mode default --continue',
};
const IDS = { 'claude-code': 'claude', claude: 'claude', codex: 'codex', antigravity: 'agy', agy: 'agy', grok: 'grok' };
// Anything that a keystroke could answer on the user's behalf.
const PROMPT = /yes, proceed|do you want to|would you like to|do you trust|approve|\(y\/n\)|\[y\/n\]|don't ask again|MODEL CHANGE:[\s\S]*\(yes\/no\)/i;
const LIMIT = /quota limit reached|hit your usage limit|usage limit reached/i;
const tail = (screen, n = 15) => screen.split('\n').filter((l) => l.trim()).slice(-n).join('\n');

/** One action per agent. `known` remembers which pane held which agent, for panes now back at a shell. */
export function plan(terminals, { cwd, self, known = {}, screens = {} }) {
  const same = (a) => resolve(String(a ?? '')).toLowerCase() === resolve(cwd).toLowerCase();
  const actions = [];
  for (const t of terminals.filter((x) => same(x.cwd) && x.address !== self && (x.state ?? 'live') === 'live')) {
    const running = IDS[String(t.agent ?? '').toLowerCase()];
    const agent = running ?? known[t.name] ?? IDS[String(t.name ?? '').match(/-(claude-code|claude|codex|agy|grok)$/)?.[1]];
    if (!agent) continue;
    const screen = tail(screens[t.address] ?? '');
    const base = { agent, address: t.address, name: t.name };
    if (!running) actions.push({ ...base, do: 'resume', text: RESUME[agent] });
    else if (LIMIT.test(screen)) actions.push({ ...base, do: 'skip', why: 'out of usage; answer its dialog or wait for the reset' });
    else if (t.status === 'blocked' || PROMPT.test(tail(screen, 8))) actions.push({ ...base, do: 'skip', why: 'waiting at a prompt that only you should answer' });
    else if (t.status === 'working') actions.push({ ...base, do: 'skip', why: 'already working' });
    else actions.push({ ...base, do: 'continue', text: MESSAGE });
  }
  // One action per agent: prefer a running pane over a leftover shell.
  const best = new Map();
  for (const a of actions) if (!best.has(a.agent) || best.get(a.agent).do === 'resume') best.set(a.agent, a);
  return [...best.values()];
}

const hc = (...args) => execFileSync('hc', args, { encoding: 'utf8', windowsHide: true, timeout: 60000 });
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
const read = (address) => { try { return hc('read', address); } catch { return ''; } };
const list = () => JSON.parse(hc('ls')).terminals;

async function main(argv) {
  const cwd = process.cwd();
  const stateFile = join(cwd, '.agent', 't3l.json');
  let known = {};
  try { known = JSON.parse(readFileSync(stateFile, 'utf8')); } catch {}
  const gather = () => {
    const terminals = list();
    for (const t of terminals) if (IDS[t.agent] && t.name && resolve(t.cwd) === resolve(cwd)) known[t.name] = IDS[t.agent];
    const screens = Object.fromEntries(terminals.filter((t) => t.cwd && resolve(t.cwd) === resolve(cwd)).map((t) => [t.address, read(t.address)]));
    return plan(terminals, { cwd, self: process.env.HC_TERMINAL_ID, known, screens });
  };
  let actions = gather();
  mkdirSync(join(cwd, '.agent'), { recursive: true });
  writeFileSync(stateFile, JSON.stringify(known, null, 2));
  const found = new Set(actions.map((a) => a.agent));
  for (const name of new Set(Object.values(known))) if (!found.has(name) && name !== 'claude') console.log(`NEEDS PANE: ${name}`);
  for (const a of actions) console.log(`${a.agent} (${a.name}): ${a.do}${a.why ? ` - ${a.why}` : a.do === 'resume' ? ` - ${a.text}` : ''}`);
  if (!argv.includes('--go')) return console.log('Plan only. Run with --go to act.');

  const resumed = actions.filter((a) => a.do === 'resume');
  for (const a of resumed) hc('send', a.address, a.text);
  if (resumed.length) {
    await sleep(20000);
    // Look again before typing anything: a resumed agent may be asking for trust or permission.
    actions = gather().filter((a) => resumed.some((r) => r.address === a.address) || a.do === 'continue');
  }
  for (const a of actions) {
    if (a.do !== 'continue') { if (a.do !== 'resume') console.log(`${a.agent}: ${a.do} - ${a.why}`); else console.log(`${a.agent}: did not start; check its pane`); continue; }
    const sent = hc('send', a.address, a.text);
    console.log(`${a.agent}: ${/"started":false/.test(sent) ? 'typed but NOT submitted; check its pane' : 'continuing'}`);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  main(process.argv.slice(2)).catch((error) => { console.error(error.message); process.exitCode = 1; });
}
