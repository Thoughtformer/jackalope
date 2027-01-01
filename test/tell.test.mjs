import assert from 'node:assert/strict';
import { test } from 'node:test';
import { isUnsent, runTell } from '../src/tell.mjs';
import { mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';

/** A pretend hc: `states` are what each look at the pane returns, the last one repeating. */
function fakeHc({ states, screen = '› Ask anything', before = '› Ask anything\n\n  model · folder', ended = { reason: 'status', status: 'idle' } }) {
  const calls = [];
  let looks = 0;
  return {
    calls,
    sent: () => calls.filter(([name]) => name === 'send').length,
    async run(argv) {
      calls.push(argv);
      if (argv[0] === 'get') {
        const [state, turn] = states[Math.min(looks, states.length - 1)];
        looks += 1;
        return JSON.stringify({ state: 'live', status: state && { state }, turn });
      }
      if (argv[0] === 'read') return JSON.stringify({ text: calls.some(([name]) => name === 'send') ? screen : before });
      if (argv[0] === 'wait') return JSON.stringify(ended);
      return '{}';
    },
  };
}

async function tell(argv, runHc) {
  let clock = 0;
  let output = '';
  const code = await runTell(argv, {
    runHc, write: (text) => { output += text; }, now: () => clock, sleep: async (ms) => { clock += ms; },
  });
  return { code, output };
}

test('long and multiline messages share one complete file, while 500 characters stay inline', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'tell-108-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  for (const message of ['x'.repeat(500), 'y'.repeat(501), 'one\ntwo']) {
    const hc = fakeHc({ states: [['working', 1]] });
    let output = '';
    assert.equal(await runTell(['a,b', message, '--cwd', dir], { runHc: hc.run, write: s => output += s }), 0, output);
    const sent = hc.calls.filter(([action]) => action === 'send');
    assert.equal(sent.length, 2);
    assert.equal(sent[0][2], sent[1][2]);
    if (message.length === 500) assert.equal(sent[0][2], message);
    else {
      const path = sent[0][2].match(/read (.+\.md) and do what it says/i)?.[1];
      assert.ok(path, sent[0][2]);
      assert.equal(readFileSync(path, 'utf8'), message);
    }
  }
  assert.equal(readdirSync(join(dir, '.agent', 'messages')).length, 2);
});

test('no eligible target and unwritable messages path send nothing', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'tell-108-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const blocked = fakeHc({ states: [['blocked', 1]] });
  assert.equal(await runTell(['a', 'x'.repeat(501), '--cwd', dir], { runHc: blocked.run, write() {} }), 1);
  assert.throws(() => readdirSync(join(dir, '.agent', 'messages')), { code: 'ENOENT' });
  mkdirSync(join(dir, '.agent'));
  writeFileSync(join(dir, '.agent', 'messages'), 'not a directory');
  const ready = fakeHc({ states: [['working', 1]] });
  assert.equal(await runTell(['a', 'x'.repeat(501), '--cwd', dir], { runHc: ready.run, write() {} }), 1);
  assert.equal(ready.sent(), 0);
});

test('cleanup removes only old generated messages', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'tell-108-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const hc = fakeHc({ states: [['working', 1]] });
  const run = () => runTell(['a', 'x'.repeat(501), '--cwd', dir], { runHc: hc.run, write() {} });
  assert.equal(await run(), 0);
  const folder = join(dir, '.agent', 'messages');
  const old = join(folder, readdirSync(folder)[0]);
  const other = join(folder, 'notes.md');
  writeFileSync(other, 'keep');
  const age = new Date(Date.now() - 8 * 86400000);
  utimesSync(old, age, age);
  utimesSync(other, age, age);
  assert.equal(await run(), 0);
  assert.throws(() => readFileSync(old), { code: 'ENOENT' });
  assert.equal(readFileSync(other, 'utf8'), 'keep');
});

test('a message file is excluded in a git project', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'tell-108-git-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  for (const part of ['objects', 'refs/heads', 'info']) mkdirSync(join(dir, '.git', part), { recursive: true });
  writeFileSync(join(dir, '.git', 'HEAD'), 'ref: refs/heads/main\n');
  writeFileSync(join(dir, '.git', 'config'), '[core]\nrepositoryformatversion = 0\n');
  // The same project reached by another name, as with a linked folder or a short Windows path, and a folder inside it.
  const linked = `${dir}-link`;
  symlinkSync(dir, linked, 'junction');
  t.after(() => rmSync(linked, { force: true, recursive: true }));
  mkdirSync(join(dir, 'inner'));
  for (const folder of [linked, join(linked, 'inner')]) {
    const hc = fakeHc({ states: [['working', 1]] });
    let output = '';
    assert.equal(await runTell(['a', 'x'.repeat(501), '--cwd', folder], { runHc: hc.run, write: text => output += text }), 0, output);
    const name = readdirSync(join(folder, '.agent', 'messages'))[0];
    assert.equal(execFileSync('git', ['-C', folder, 'check-ignore', '.agent/messages/' + name], { encoding: 'utf8' }).trim(), '.agent/messages/' + name);
  }
});

test('a draft replacing a footer line is never submitted', () => {
  const before = '› Ask anything\n\nmodel · folder';
  assert.equal(isUnsent('› <hc from="t1">hello</hc>\n\nprivate draft', 'hello', before), false);
  assert.equal(isUnsent('› <hc from="t1">hello</hc>\n\nfold', 'hello', before), false);
  assert.equal(isUnsent('› <hc from="t1">hello</hc>\n\nmodel · folder', 'hello', before), true);
  assert.equal(isUnsent('› <hc from="t1">hello</hc>\n\n7 warnings · f2', 'hello', '› Ask\n\n? for shortcuts   7 warnings · f2'), true);
});

test('sends once and reports the start as soon as the agent works', async () => {
  const hc = fakeHc({ states: [['idle', 4], ['idle', 4], ['working', 4]] });
  const { code, output } = await tell(['codex', 'build it'], hc.run);
  assert.equal(code, 0);
  assert.match(output, /codex: started/);
  assert.deepEqual(hc.calls.filter(([name]) => name === 'send'), [['send', 'codex', 'build it', '--json']]);
});

test('a turn that ends between two looks still counts as started', async () => {
  const hc = fakeHc({ states: [['idle', 4], ['idle', 5]] });
  assert.match((await tell(['codex', 'hi'], hc.run)).output, /codex: started/);
});

test('sends nothing to a pane with an open prompt, an open menu or no agent', async () => {
  for (const [setup, expected] of [
    [{ states: [['blocked', 1]] }, /needs-you/],
    [{ states: [['idle', 1]], before: '› 1. Astra\n  2. Sol\n  enter select · esc back' }, /needs-you/],
    [{ states: [[null, 0]] }, /not-sent/],
  ]) {
    const hc = fakeHc(setup);
    const { code, output } = await tell(['codex', 'hi'], hc.run);
    assert.equal(code, 1);
    assert.match(output, expected);
    assert.equal(hc.sent(), 0);
  }
});

test('an answer that mentions a key is not mistaken for a menu', async () => {
  const hc = fakeHc({ states: [['idle', 1], ['working', 1]], before: 'Press enter to continue the installer.\n\n› Ask anything\n  model · folder\n  ? for shortcuts' });
  assert.match((await tell(['codex', 'hi'], hc.run)).output, /codex: started/);
});

test('reports an agent that never starts, without sending again', async () => {
  const hc = fakeHc({ states: [['idle', 4]], screen: '› build it\n\n› Ask anything' });
  const { code, output } = await tell(['codex', 'build it'], hc.run);
  assert.equal(code, 1);
  assert.match(output, /not-started[\s\S]*› Ask anything/);
  assert.equal(hc.sent(), 1);
  assert.equal(hc.calls.some(([name]) => name === 'keys'), false);
});

const UNSENT = '› <hc from="t1 lead">build\n  it</hc>\n\n  model · folder';

test('presses Enter once when the agent left the message unsent', async () => {
  const hc = fakeHc({ states: [['idle', 4]], screen: UNSENT });
  const stuck = await tell(['codex', 'build it'], hc.run);
  assert.match(stuck.output, /not-started/);
  assert.deepEqual(hc.calls.filter(([name]) => name === 'keys'), [['keys', 'codex', 'enter', '--json']]);
  assert.equal(hc.sent(), 1);

  let working = false;
  const freed = fakeHc({ states: [['idle', 4]], screen: UNSENT });
  const { output } = await tell(['codex', 'build it'], async (argv) => {
    if (argv[0] === 'keys') working = true;
    return argv[0] === 'get' && working ? JSON.stringify({ state: 'live', status: { state: 'working' }, turn: 4 }) : freed.run(argv);
  });
  assert.match(output, /codex: started/);
});

test('only our own text in the last input box counts as unsent', () => {
  assert.equal(isUnsent(UNSENT, 'build it'), true);
  assert.equal(isUnsent('│ > <hc from="t1 lead">build it</hc> │', 'build it'), true);
  assert.equal(isUnsent('› [Pasted Content 2100 chars]', 'x'.repeat(2048)), false);
  assert.equal(isUnsent(`${UNSENT}\n\n› Ask anything`, 'build it'), false);
  for (const draft of ['a draft', 'please build it', 'mine <hc from="t1">build it</hc>', '<hc from="t1">build it</hc> and more', '<hc from="t1">do not build it</hc>', '[Pasted Content 9000 chars]', '[Pasted text #1 +9 lines]', '<hc from="t1">build it</hc>\n  and more', '<hc from="t1">build it</hc>\n\n  and more']) {
    assert.equal(isUnsent(`› ${draft}\n\n  model · folder`, 'build it', '› Ask\n\n  model · folder'), false, draft);
  }
  assert.equal(isUnsent('› 1. Yes, proceed (y)\n  2. No\n  Press enter to confirm or esc to cancel', 'build it'), false);
  assert.equal(isUnsent(`${UNSENT}\n› 1. Yes\n  Press enter to confirm`, 'build it'), false);
  assert.equal(isUnsent(`${UNSENT}\n  Would you like to run this?\n  Press enter to confirm`, 'build it'), false);
});

test('a prompt that stops the send is reported as not delivered', async () => {
  const hc = fakeHc({ states: [['idle', 4], ['blocked', 4]] });
  const { output } = await tell(['codex', 'hi'], async (argv) => {
    if (argv[0] === 'send') throw new Error('blocked');
    return hc.run(argv);
  });
  assert.match(output, /needs-you.*not delivered/);
});

test('--wait on a busy agent does not report its current job as the answer', async () => {
  const hc = fakeHc({ states: [['working', 1]] });
  const { output } = await tell(['codex', 'hi', '--wait'], hc.run);
  assert.match(output, /codex: queued/);
  assert.equal(hc.calls.some(([name]) => name === 'wait'), false);
});

test('a wrapped short message is recognised in full', () => {
  assert.equal(isUnsent('› <hc from="t1">read the\n  whole message</hc>', 'read the whole message'), true);
});

test('sends nothing on top of a message that is still waiting, but does after an answer', async () => {
  const stuck = fakeHc({ states: [['idle', 4]], before: UNSENT });
  assert.match((await tell(['codex', 'next'], stuck.run)).output, /not-sent\. An earlier message/);
  assert.equal(stuck.sent(), 0);
  const stacked = fakeHc({ states: [['idle', 4]], before: `${UNSENT}\n  <hc from="t1">a\n  b\n  c\n  d</hc>` });
  assert.match((await tell(['codex', 'next'], stacked.run)).output, /not-sent/);
  const answered = fakeHc({ states: [['idle', 4], ['working', 4]], before: `${UNSENT}\n\n• one\n  two\n  three` });
  assert.match((await tell(['codex', 'next'], answered.run)).output, /codex: started/);
});

test('a long paste that was in the box before the send is never submitted', async () => {
  const hc = fakeHc({ states: [['idle', 4]], before: '› [Pasted Content 2100 chars]\n\n  model · folder', screen: '› [Pasted Content 2100 chars]\n\n  model · folder' });
  await tell(['codex', 'x'.repeat(2048)], hc.run);
  assert.equal(hc.calls.some(([name]) => name === 'keys'), false);
});

test('a send that fails is reported', async () => {
  const hc = fakeHc({ states: [['idle', 4]] });
  const { code, output } = await tell(['codex', 'hi'], async (argv) => {
    if (argv[0] === 'send') throw new Error('hc stopped');
    return hc.run(argv);
  });
  assert.equal(code, 1);
  assert.match(output, /codex: error\. hc stopped/);
});

test('a prompt that opens after the send goes to the user', async () => {
  const hc = fakeHc({ states: [['idle', 4], ['blocked', 5]], screen: 'Would you like to run this?' });
  const { code, output } = await tell(['codex', 'push'], hc.run);
  assert.equal(code, 1);
  assert.match(output, /needs-you[\s\S]*Would you like to run this\?/);
  assert.equal(hc.calls.some(([name]) => name === 'keys'), false);
});

test('--wait returns the answer, or says it is still working or needs the user', async () => {
  const states = [['idle', 4], ['working', 4]];
  const done = await tell(['codex', 'hi', '--wait'], fakeHc({ states, screen: 'The answer' }).run);
  assert.equal(done.code, 0);
  assert.match(done.output, /finished[\s\S]*The answer/);
  const late = await tell(['codex', 'hi', '--wait', '--timeout', '5'], fakeHc({ states, ended: { reason: 'timeout', status: 'working' } }).run);
  assert.match(late.output, /still-working/);
  const asks = await tell(['--wait', 'codex', 'hi'], fakeHc({ states, ended: { reason: 'status', status: 'blocked' } }).run);
  assert.match(asks.output, /needs-you/);
});

test('messages several agents, and a closed pane does not stop the others', async () => {
  const hc = fakeHc({ states: [['working', 1]] });
  const { code, output } = await tell(['codex,grok', 'hi'], async (argv) => {
    if (argv[1] === 'grok') throw Object.assign(new Error('failed'), { stdout: '{"error":{"kind":"not_found"}}' });
    return hc.run(argv);
  });
  assert.equal(code, 1);
  assert.match(output, /codex: queued/);
  assert.match(output, /grok: missing\. NEEDS PANE: grok/);
});

test('explains wrong use and sends nothing', async () => {
  for (const argv of [[], ['codex'], ['codex', 'two', 'words'], ['codex', 'hi', '--timeout', 'soon']]) {
    const hc = fakeHc({ states: [['idle', 1]] });
    const { code, output } = await tell(argv, hc.run);
    assert.equal(code, 1);
    assert.match(output, /Usage: jackalope tell/);
    assert.equal(hc.calls.length, 0);
  }
});
