import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startWorkspace } from '../src/server.mjs';
import { browserSession, sleep } from '../src/test-browser.mjs';
import { removeTemp } from './remove-temp.mjs';

const MODELS = [['gpt-6.3-astra', 'GPT-6.3-Astra'], ['gpt-6.2-sol', 'GPT-6.2-Sol'], ['gpt-6-luna', 'GPT-6-Luna']].map(([id, label]) => ({ id, label }));

/** The real app with pretend agents: nothing is installed, signed in to or started. */
async function openSetup(t, state) {
  const dir = mkdtempSync(join(tmpdir(), 'jk-setup-screen-'));
  const root = join(dir, 'project');
  mkdirSync(root);
  const typed = [];
  const server = await startWorkspace({
    port: 0, workspaceRoot: root, stateDirectory: join(dir, 'state'),
    adapters: {
      discoverProviders: async () => [{ id: 'codex', label: 'Codex', available: true, installed: true, mode: 'cli', models: MODELS.map((m) => m.id), modelDetails: MODELS }],
      runProvider: async () => ({ ok: true, text: '', exitCode: 0, usage: {} }),
    },
    startTerminal: async (options) => ({ ...options, name: options.terminalName, active: true, transport: 'pipe', format: 'ansi', input: (text) => typed.push([options.terminalName, text]), stop: async () => {}, resize() {} }),
  });
  const browser = await browserSession(join(dir, 'edge'));
  t.after(async () => { await browser.close(); await Promise.race([server.close(), sleep(3000)]); await removeTemp(dir); });
  await browser.cdp('Page.addScriptToEvaluateOnNewDocument', { source: `
    window.agentStates = ${JSON.stringify(state)};
    const labels = { claude: 'Claude Code', codex: 'Codex', 'muse-cli': 'muse.ai' };
    const realFetch = window.fetch;
    window.fetch = async (url, options) => {
      let body = {}; try { body = JSON.parse(options?.body ?? '{}'); } catch {}
      const reply = (result) => new Response(JSON.stringify({ result }), { status: 200, headers: { 'content-type': 'application/json' } });
      switch (body.action) {
        case 'agents.catalog': if (agentStates.offline) return new Response('{}', { status: 500 }); return reply({ entries: Object.entries(labels).map(([id, label]) => ({ id, label, shipped: true, autoInstall: true, installed: Boolean(agentStates[id]), state: agentStates[id] ?? 'not_installed' })) });
        case 'agents.list': return reply({ agents: [] });
        case 'agents.add.start': agentStates[body.catalogId] = 'needs_signin'; return reply({ runId: 'run' });
        case 'agents.add.status': return reply({ status: 'completed' });
        case 'agents.signIn': agentStates[body.id] = 'ready'; return reply({ ok: true, mode: 'browser' });
        case 'tool.herdrVersion': return reply({ version: '1.0.0' });
        case 'tool.skillsInstall': return reply({ results: [] });
        default: return realFetch(url, options);
      }
    };` });
  await browser.cdp('Page.navigate', { url: server.bootstrapUrl });
  const click = (label) => browser.evaluate(`(() => { const found = [...document.querySelectorAll('#guided-setup-dialog button, #team-suggestion button')].find((b) => (b.getAttribute('aria-label') || b.textContent) === ${JSON.stringify(label)}); found?.click(); return Boolean(found); })()`);
  const text = () => browser.evaluate(`document.getElementById('guided-setup-dialog')?.innerText.replace(/\\s+/g, ' ') ?? ''`);
  return { ...browser, root, typed, click, text };
}

test('one subscription: accepting the team opens a pane per job on its own model, and a new sign-in is suggested later', { skip: process.platform !== 'win32' }, async (t) => {
  const app = await openSetup(t, { codex: 'ready' });
  await app.wait(`document.getElementById('guided-setup-title')?.textContent === 'You’re ready'`, 'the suggested team');
  assert.match(await app.text(), /GPT-6\.3-Astra will lead and review, GPT-6\.2-Sol will build and GPT-6-Luna will research, all on your Codex account/);
  assert.ok(await app.click('Change team'));
  assert.match(await app.text(), /Runs on GPT-6-Luna/);
  assert.ok(await app.click('Done changing'));
  assert.ok(await app.click('Start working'));
  await app.wait(`!document.getElementById('guided-setup-dialog')?.open`, 'setup to finish');
  for (let i = 0; i < 40 && app.typed.length < 4; i += 1) await sleep(250);
  const models = Object.fromEntries(app.typed.map(([name, text]) => [name.replace(/^.*-codex-/, ''), /'-m' '([^']+)'/.exec(text)?.[1]]));
  assert.deepEqual(models, { lead: 'gpt-6.3-astra', builder: 'gpt-6.2-sol', reviewer: 'gpt-6.3-astra', explorer: 'gpt-6-luna' });
  assert.match(readFileSync(join(app.root, 'jackalope.toml'), 'utf8'), /orchestrator = "codex"/);
  await app.wait(`['Lead', 'Builder', 'Reviewer', 'Research'].every((job) => document.body.innerText.includes('Codex · ' + job))`, 'each pane named after its job');

  await app.evaluate(`agentStates.claude = 'ready'; window.dispatchEvent(new CustomEvent('jackalope:agents-changed'))`);
  await app.wait(`document.getElementById('team-suggestion')?.innerText.includes('Claude Code is connected')`, 'the new team suggestion');
  assert.doesNotMatch(readFileSync(join(app.root, 'jackalope.toml'), 'utf8'), /claude/, 'nothing changes before the person accepts');
  assert.ok(await app.click('Update my team'));
  await app.wait(`!document.getElementById('team-suggestion')`, 'the suggestion to close');
  assert.match(readFileSync(join(app.root, 'jackalope.toml'), 'utf8'), /orchestrator = "claude"/);
  assert.deepEqual(app.errors, []);
});

test('no agent: install, a glowing Sign in button, then a team', { skip: process.platform !== 'win32' }, async (t) => {
  const app = await openSetup(t, {});
  await app.wait(`document.getElementById('guided-setup-title')?.textContent === 'One thing needed: an agent'`, 'the agent list');
  for (const name of ['Claude Code', 'Codex', 'muse.ai', 'Dot']) assert.ok((await app.text()).includes(name), `${name} is listed`);
  assert.equal(await app.evaluate(`document.querySelectorAll('.setup-glow').length`), 0);
  assert.ok(await app.click('Install Claude Code'));
  await app.wait(`document.querySelector('.setup-glow')?.textContent === 'Sign in'`, 'the glowing sign-in button');
  assert.ok(await app.click('Sign in to Claude Code'));
  await app.wait(`document.getElementById('guided-setup-title')?.textContent === 'You’re ready'`, 'the team after signing in');
  assert.match(await app.text(), /Opus will lead and review, Sonnet will build and Haiku will research/);
  assert.equal(await app.evaluate(`(() => { const d = document.getElementById('guided-setup-dialog'); return d.scrollWidth > d.clientWidth; })()`), false);
  assert.deepEqual(app.errors, []);
});

test('a failed check says so, and Check again finds the agents', { skip: process.platform !== 'win32' }, async (t) => {
  const app = await openSetup(t, { codex: 'ready', offline: true });
  await app.wait(`document.getElementById('guided-setup-title')?.textContent === 'Could not check your agents'`, 'the failed check');
  assert.match(await app.text(), /Jackalope could not check your agents\. Check again/);
  assert.ok(await app.click('Check again'));
  await app.evaluate(`agentStates.offline = false`);
  assert.ok(await app.click('Check again'));
  await app.wait(`document.getElementById('guided-setup-title')?.textContent === 'You’re ready'`, 'the suggested team');
  assert.doesNotMatch(await app.text(), /could not check/);
});
