import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { randomUUID } from 'node:crypto';
import { mkdir, readdir, stat, unlink, writeFile } from 'node:fs/promises';
import { join, relative, resolve } from 'node:path';
import { updateGitExclude } from './mux/kit.mjs';
import { hcExecutable } from './model-check.mjs';

const execFileAsync = promisify(execFile);
const START_MS = 15000;
const POLL_MS = 200;
const UNSENT_MS = 1000;
// hc holds a message for up to a minute while a person is typing in that pane.
const SEND_MS = 90000;
const MENU = /press enter to|enter (?:to )?(?:select|confirm)|esc (?:to )?(?:back|cancel|go back)|\(y\/n\)/i;
const USAGE = 'Usage: jackalope tell <terminal>[,<terminal>...] "<message>" [--cwd <folder>] [--wait] [--timeout <seconds>]';

async function defaultRunHc(argv, timeout = 6000) {
  const { stdout } = await execFileAsync(hcExecutable(), argv, {
    timeout, maxBuffer: 4_000_000, windowsHide: true, encoding: 'utf8',
  });
  return stdout;
}

function parseArgs(argv) {
  const options = { wait: false, timeout: 100 };
  const words = [];
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === '--wait') options.wait = true;
    else if (argv[i] === '--timeout') options.timeout = Number(argv[i += 1]);
    else if (argv[i] === '--cwd') options.cwd = argv[i += 1];
    else words.push(argv[i]);
  }
  const targets = [...new Set((words[0] ?? '').split(',').map((name) => name.trim()).filter(Boolean))];
  const message = words[1];
  if (words.length !== 2 || !targets.length || !message?.trim() || !(options.timeout > 0) || (argv.includes('--cwd') && !options.cwd)) return null;
  return { ...options, targets, message };
}

function lastLines(text, count) {
  return String(text).trimEnd().split(/\r?\n/).slice(-count).join('\n');
}

const squash = (text) => text.replace(/[\s│┃|]+/g, '');

/** The last input box on screen, and how many lines of text sit below the message in it. */
function inputBox(screen) {
  const lines = String(screen).split(/\r?\n/);
  const start = lines.findLastIndex((line) => /^[\s│┃|]*[›❯>](?:\s|$)/.test(line));
  if (start < 0) return null;
  let text = '';
  let end = start;
  for (; end < lines.length; end += 1) {
    text += squash(lines[end]);
    if (/<\/hc>$|\[PastedContent\d+chars\]$/.test(text)) break;
  }
  const found = end < lines.length;
  const below = lines.slice((found ? end : start) + 1).filter((line) => /[^\s│┃|─━╭╮╰╯╌-]/.test(line));
  return { text: found ? text : '', below };
}

/**
 * True when the last input box on screen holds our message and nothing else. hc wraps
 * each message in an <hc> tag, so a person's draft before, after or instead of it never matches.
 * `before` is the screen before the send: more lines under the box than then means someone typed.
 */
export function isUnsent(screen, message, before = null) {
  const box = inputBox(screen);
  if (!box?.text || MENU.test(box.below.join('\n'))) return false;
  if (before !== null) {
    // A footer may lose part of a line, but a few letters could be a person's draft.
    const original = (inputBox(before)?.below ?? []).map(squash);
    if (box.below.map(squash).some((line) => !original.some((old) => old === line || (line.length >= 12 && old.includes(line))))) return false;
  }
  return /^[›❯>]<hcfrom=/.test(box.text) && box.text.endsWith(`>${squash(message)}</hc>`);
}

async function tellOne(target, { wait, timeout }, { runHc, sleep, now, messageFor }) {
  const look = async () => JSON.parse(await runHc(['get', target, '--json']));
  const screen = async (count) => lastLines(await readScreen(runHc, target), count);
  const needsYou = async () => ({ result: 'needs-you', detail: 'It is waiting for an answer from the user. Do not answer it yourself.', screen: await screen(15) });

  let before;
  try {
    before = await look();
  } catch (error) {
    if (!/not_found|no terminal/i.test(`${error?.stdout ?? ''}${error?.stderr ?? ''}${error?.message ?? ''}`)) throw error;
    return { result: 'missing', detail: `NEEDS PANE: ${target}` };
  }
  const state = before.status?.state;
  if (before.state !== 'live' || !state) return { result: 'not-sent', detail: 'No agent is running in this pane.' };
  if (state === 'blocked') return { ...(await needsYou()), sent: false };
  const shown = await readScreen(runHc, target);
  const footer = shown.split('\n').filter((line) => line.trim()).slice(-3).join('\n');
  if (state !== 'working' && MENU.test(footer)) {
    return { result: 'needs-you', sent: false, detail: 'A menu or question is open in this pane. Ask the user to close it.', screen: lastLines(shown, 15) };
  }
  // An answer below the last message means it was read; nothing but the footer means it is still waiting.
  const waiting = inputBox(shown);
  if (state !== 'working' && waiting?.text && (waiting.below.length <= 3 || waiting.below.some((line) => line.includes('<hc from=')))) {
    return { result: 'not-sent', sent: false, detail: 'An earlier message is still unsent in its input box. Ask the user to send or clear it.', screen: lastLines(shown, 15) };
  }

  const message = await messageFor();

  // Watch while hc sends: some agents swallow the Enter that follows a paste, and the text just sits there.
  let deadline = Infinity;
  let failure;
  const sending = runHc(['send', target, message, '--json'], SEND_MS).then(() => { deadline = now() + START_MS; }, (error) => { failure = error; });

  try {
    return await confirm();
  } catch (error) {
    await sending;
    throw error;
  }

  async function confirm() {
    let started = state === 'working' ? 'queued' : '';
    let unsentSince = 0;
    let pressed = false;
    while (!started || deadline === Infinity) {
      const seen = await look();
      const blocked = seen.status?.state === 'blocked';
      if (failure && blocked) return { ...(await needsYou()), detail: 'It is waiting for an answer from the user, so the message was not delivered. Do not answer it yourself.', sent: false };
      if (failure) throw failure;
      if (blocked && deadline < Infinity) return { ...(await needsYou()), sent: true };
      if (seen.status?.state === 'working' || seen.turn > before.turn) started ||= 'started';
      else if (blocked) { /* let the send settle first */ } else if (now() >= deadline) {
        return { result: 'not-started', sent: true, detail: 'Sent, but it has not started. Tell the user; do not send it twice.', screen: await screen(15) };
      } else if (!pressed && isUnsent(await readScreen(runHc, target), message, shown)) {
        unsentSince ||= now();
        if (now() - unsentSince >= UNSENT_MS && ['idle', 'done'].includes((await look()).status?.state)
          && isUnsent(await readScreen(runHc, target), message, shown)) {
          pressed = true;
          await runHc(['keys', target, 'enter', '--json']);
        }
      } else unsentSince = 0;
      await sleep(POLL_MS);
    }
    if (started === 'queued') return { result: started, sent: true, detail: 'It was already working, so this waits its turn.' };
    if (!wait) return { result: started, sent: true };

    const ended = JSON.parse(await runHc(['wait', target, '--timeout', String(timeout), '--json'], timeout * 1000 + 10000));
    if (ended.status === 'blocked') return { ...(await needsYou()), sent: true };
    if (ended.reason === 'timeout') return { result: 'still-working', sent: true, detail: `Still working after ${timeout} s. Wait again with: hc wait ${target}` };
    return { result: 'finished', sent: true, screen: await screen(40) };
  }
}

async function readScreen(runHc, target) {
  const raw = await runHc(['read', target, '--json']);
  try {
    const parsed = JSON.parse(raw);
    return typeof parsed === 'string' ? parsed : parsed.text ?? parsed.screen ?? raw;
  } catch {
    return raw;
  }
}

/**
 * Hand a message to one or more agents in a single step: check the pane, send,
 * and confirm the agent started. Presses Enter once if the message is still unsent
 * in the input box; never answers a prompt or a menu.
 * @returns {Promise<number>} 0 when every agent has the message and started
 */
export async function runTell(argv, {
  write = (text) => process.stdout.write(text),
  runHc = defaultRunHc,
  sleep = (ms) => new Promise((done) => { setTimeout(done, ms); }),
  now = Date.now,
} = {}) {
  const options = parseArgs(argv);
  if (!options) {
    write(`${USAGE}\n`);
    return 1;
  }
  let prepared;
  const messageFor = () => prepared ??= prepareMessage(options.message, options.cwd);
  const results = await Promise.all(options.targets.map(async (target) => {
    try {
      return { target, ...(await tellOne(target, options, { runHc, sleep, now, messageFor })) };
    } catch (error) {
      return { target, result: 'error', detail: `${lastLines(error?.message ?? error, 1)} The message may have been sent; check with: hc read ${target}` };
    }
  }));
  for (const { target, result, detail, screen } of results) {
    write(`${target}: ${result}${detail ? `. ${detail}` : ''}\n${screen ? `${screen}\n` : ''}`);
  }
  return results.every(({ result }) => ['started', 'queued', 'finished', 'still-working'].includes(result)) ? 0 : 1;
}

async function prepareMessage(message, cwd = process.cwd()) {
  const folder = resolve(cwd);
  const directory = join(folder, '.agent', 'messages');
  if (message.length > 500 || /[\r\n]/.test(message)) {
    let root;
    try {
      root = (await execFileAsync('git', ['-C', folder, 'rev-parse', '--show-toplevel'], { windowsHide: true, encoding: 'utf8' })).stdout.trim();
    } catch (error) {
      if (error.code !== 128) throw error;
    }
    if (root) {
      const nested = relative(root, folder).replaceAll('\\', '/');
      const pattern = `/${nested ? nested + '/' : ''}.agent/`;
      const exclusion = await updateGitExclude(root, { patterns: [pattern], confirm: true });
      if (!exclusion.updated && exclusion.reason !== 'already-present') throw new Error('Could not exclude message files from Git.');
    }
    await mkdir(directory, { recursive: true });
  }
  try {
    for (const name of await readdir(directory)) {
      if (!/^tell-[0-9a-f-]{36}\.md$/.test(name)) continue;
      const path = join(directory, name);
      if ((await stat(path)).mtimeMs < Date.now() - 7 * 86400000) await unlink(path);
    }
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
  if (message.length <= 500 && !/[\r\n]/.test(message)) return message;
  const path = join(directory, `tell-${randomUUID()}.md`);
  await writeFile(path, message, { encoding: 'utf8', flag: 'wx' });
  // Forward slashes: some agents show "\\." as an escaped dot and lose the backslash.
  return `Read ${path.replaceAll('\\', '/')} and do what it says.`;
}
