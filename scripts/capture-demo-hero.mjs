// The showcase picture: invented projects, four simulated agents working, usage under each. Nothing real is read.
import { writeFileSync } from 'node:fs';
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { startWorkspace } from '../src/server.mjs';
import { browserSession, sleep } from '../src/test-browser.mjs';

const OUT = resolve(process.argv[2] ?? 'docs/assets/showcase');
const PROJECTS = ['orchard-notes', 'tidepool-atlas', 'lantern-post', 'quarry-mapper', 'fernwell-budget', 'kite-scheduler', 'mosslight-reader', 'harbor-recipes'];
const ESC = '\x1b';
const paint = (code, text) => `${ESC}[${code}m${text}${ESC}[0m`;
const SCRIPTS = {
  claude: ['Claude Code', '38;5;209', ['Read src/tides/forecast.mjs', 'Edit src/tides/forecast.mjs  +24 -6', 'Run node --test test/forecast.test.mjs', '12 passed', 'Plan: cache the station list, then retry once']],
  codex: ['OpenAI Codex', '38;5;81', ['Searching for "stationId"', 'Updated src/map/layers.mjs', 'npm test  48 passed', 'Tightening the empty-state copy', 'Checking the diff']],
  agy: ['Antigravity', '38;5;149', ['Explored 6 files', 'Drafting the legend component', 'Screenshot at 1280x720', 'Contrast check passed', 'Writing result']],
  grok: ['Grok Build', '38;5;183', ['Fetch release notes', 'Comparing two tide data sources', 'Cited 4 sources', 'Summary ready for review', 'Waiting for the next task']],
};

const step = (id, title, detail, state = 'done', output) => ({ id, kind: title === 'Message' ? 'message' : 'command', title, detail, state, output });
const SUMMARIES = {
  claude: [step('c1', 'Read', 'src/tides/forecast.mjs'), step('c2', 'Edit', 'src/tides/forecast.mjs'), step('c3', 'Bash', 'node --test test/forecast.test.mjs', 'done', '12 passed'), step('c4', 'Message', 'Cached the station list and added one retry on timeout'), step('c5', 'Bash', 'node --test test/stations.test.mjs', 'running')],
  agy: [step('a1', 'list_dir', 'public/chart'), step('a2', 'edit_file', 'public/chart/legend.mjs'), step('a3', 'Message', 'Contrast check passed in dark and light themes'), step('a4', 'write_file', 'docs/legend.md', 'running')],
  codex: [step('x1', 'grep_search', 'stationId'), step('x2', 'edit_file', 'src/map/layers.mjs'), step('x3', 'exec_command', 'npm test', 'done', '48 passed'), step('x4', 'Message', 'Map pins now stay put when you zoom')],
  grok: [step('g1', 'web_fetch', 'tide data release notes'), step('g2', 'Read', 'docs/data-sources.md'), step('g3', 'Message', 'Compared two tide data sources and cited four'), step('g4', 'Message', 'Summary ready for review')],
};

// A neutral folder, so no user name appears in the picture.
await mkdir('C:/Users/Public/jackalope-demo', { recursive: true });
const home = await mkdtemp('C:/Users/Public/jackalope-demo/hero-');
const folders = [];
for (const name of PROJECTS) {
  const folder = join(home, 'projects', name);
  await mkdir(folder, { recursive: true });
  await writeFile(join(folder, 'README.md'), `# ${name}\n\nAn invented project for screenshots.\n`);
  folders.push(folder);
}

const timers = [];
let next = 0;
const order = ['claude', 'codex', 'agy', 'grok'];
// Invented context figures, written where a real agent's status line would write them.
const context = { claude: [34, 68000], codex: [52, 141000], agy: [21, 214000], grok: [47, 120000] };
const startTerminal = async ({ log, agentId, args, env }) => {
  const agent = SCRIPTS[agentId] ? agentId : order[next++ % order.length];
  const [name, color, lines] = SCRIPTS[agent];
  log.append(`${paint(`1;${color}`, `● ${name}`)}  ${paint('2', 'tidepool-atlas')}\r\n\r\n`);
  let at = 0;
  const step = () => log.append(`${paint(color, '●')} ${lines[at++ % lines.length]}\r\n`);
  for (let i = 0; i < 9; i += 1) step();
  timers.push(setInterval(step, 900));
  const report = (text) => {
    const file = /JACKALOPE_CONTEXT_FILE='([^']+)'/.exec(text)?.[1];
    if (file) writeFileSync(file, JSON.stringify({ percent: context[agent][0], tokens: context[agent][1] }));
  };
  report([...(args ?? []), ''].join(' '));
  return { transport: 'herdr', format: 'ansi', active: true, log, identity: Promise.resolve(null), input: report, resize() {}, stop() {} };
};

const terminal = (n) => ({ id: `00000000-0000-4000-8000-00000000000${n}`, kind: 'terminal', autoStart: true, startedAgent: order[n - 1], label: SCRIPTS[order[n - 1]][0] });
const quad = { direction: 'right', ratio: 50, children: [
  { direction: 'below', ratio: 50, children: [terminal(1), terminal(3)] },
  { direction: 'below', ratio: 50, children: [terminal(2), terminal(4)] },
] };
// Seeded before the app starts, so the page's own saving cannot overwrite it.
const ranges = folders.map((folder, index) => ({
  id: `20000000-0000-4000-8000-00000000000${index}`, name: PROJECTS[index], root: folder,
  layout: index === 1 ? quad : { id: `10000000-0000-4000-8000-00000000000${index}`, kind: 'files' },
}));
await mkdir(join(home, 'state'), { recursive: true });
await writeFile(join(home, 'state', 'layout.json'), JSON.stringify({ schemaVersion: 1, activeRange: ranges[1].id, ranges }));

const hours = (n) => new Date(Date.now() + n * 3_600_000).toISOString();
const figures = { 'claude-code': [72, 58], codex: [41, 66], gemini: [88, 79], grok: [null, 57] };
const labels = { 'claude-code': 'Claude Code', codex: 'Codex', gemini: 'Antigravity', grok: 'Grok Build' };
// Edge is already running; from here on the app sees only this empty home, never real accounts or usage.
const browser = await browserSession(join(home, 'edge'));
process.env.HOME = join(home, 'profile');
process.env.USERPROFILE = join(home, 'profile');
await mkdir(process.env.HOME, { recursive: true });
const runtime = await startWorkspace({
  port: 0, homeDir: join(home, 'profile'), workspaceRoot: folders[1], stateDirectory: join(home, 'state'), startTerminal, quotaPollMs: 1000,
  adapters: {
    discoverProviders: async () => Object.keys(figures).map((id) => ({ id, label: labels[id], mode: 'cli', available: true, installed: true, version: 'demo', models: [], modelDetails: [], plan: null })),
    readProviderQuota: async (id) => {
      const [day, week] = figures[id] ?? [null, null];
      const windows = [[day, 300, 3], [week, 10080, 80]].filter(([left]) => left !== null)
        .map(([left, minutes, resets]) => ({ id: `${id}-${minutes}`, group: id, label: id, durationMinutes: minutes, remainingPercent: left, resetAt: hours(resets) }));
      return { providerId: id, status: 'known', remainingPercent: Math.min(...windows.map((w) => w.remainingPercent)), limitReached: false, windows, checkedAt: new Date().toISOString() };
    },
    runProvider: async () => ({ ok: true, text: '', exitCode: 0, usage: {} }),
  },
});

const { cdp, evaluate, wait } = browser;
const call = (action, input = {}) => evaluate(`fetch('/api/control',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(${JSON.stringify({ action, ...input })})}).then(r=>r.json())`);
try {
  await cdp('Emulation.setDeviceMetricsOverride', { width: 1600, height: 900, deviceScaleFactor: 1, mobile: false });
  await cdp('Page.navigate', { url: runtime.bootstrapUrl });
  await wait('document.getElementById("first-run-dialog")?.open === true', 'first run');
  await evaluate('localStorage.setItem("jackalope-setup-choice","completed");localStorage.setItem("jackalope-next-step-dismissed","1")');
  for (const id of Object.keys(figures)) await call('preference.save', { preferences: { usageSettings: { [id]: { showUnderAgent: true } } } });
  await cdp('Page.reload', {});
  await sleep(5_000);
  // The panes start as plain shells; name the agent in each start request so the pane and Dogies show it.
  await evaluate(`(() => { const send = window.fetch; window.fetch = (url, init) => {
    if (init?.body && String(init.body).includes('"tool.terminalStart"')) init = { ...init, body: JSON.stringify({ ...JSON.parse(init.body), agent: window.demoAgent }) };
    else return send(url, init);
    const agent = window.demoAgent;
    return send(url, init).then(async (response) => { const data = await response.clone().json(); (window.demoSessions ??= {})[data?.result?.id ?? data?.id] = agent; return response; }); }; })()`);
  // Buttons are in screen order: left column top and bottom, then the right column.
  const startButtons = '[...document.querySelectorAll("button")].filter((b) => b.textContent.trim() === "Start shell" && b.offsetParent)';
  for (const [i, agent] of ['claude', 'agy', 'codex', 'grok'].entries()) {
    await evaluate(`window.demoAgent = "${agent}"; ${startButtons}[0]?.click()`);
    await wait(`${startButtons}.length === ${3 - i}`, `${agent} pane started`);
    await sleep(500);
  }
  await evaluate('[...document.querySelectorAll("button")].find((b) => b.textContent.trim() === "No thanks")?.click()');
  await sleep(9_000);
  console.log(JSON.stringify((await call('state.load')).error ?? null), await evaluate('fetch("/api/control").then(r=>r.json()).then(s=>JSON.stringify((s.usage||[]).map(u=>[u.providerId,u.remaining,u.status])))'));
  const shot = async (name) => writeFile(join(OUT, `${name}.png`), Buffer.from((await cdp('Page.captureScreenshot', {})).data, 'base64'));
  await mkdir(OUT, { recursive: true });
  await shot('hero-control-room');
  // The same four panes switched to Summary, fed invented records in place of real session files.
  await evaluate(`(() => {
    const feeds = ${JSON.stringify(SUMMARIES)};
    const send = window.fetch;
    window.fetch = (url, init) => {
      const body = String(init?.body ?? '');
      if (!body.includes('"tool.sessionFeed"')) return send(url, init);
      const bullets = feeds[window.demoSessions?.[JSON.parse(body).id]] ?? [];
      return Promise.resolve(new Response(JSON.stringify({ result: { bullets, reason: null } }), { headers: { 'Content-Type': 'application/json' } }));
    };
  })()`);
  await evaluate(`document.querySelectorAll('.pane-view-btn[data-view=summary]').forEach((button) => button.click())`);
  await sleep(2_500);
  await shot('summary-view');
  await evaluate(`document.querySelectorAll('.pane-view-btn[data-view=live]').forEach((button) => button.click())`);
  for (const id of ['tokyo-night', 'green-crt', 'field-notebook']) {
    await evaluate(`(() => { const list = [...document.querySelectorAll('select')].find((s) => s.querySelector('option[value="${id}"]')); list.value = '${id}'; list.dispatchEvent(new Event('change')); })()`);
    await sleep(2_500);
    await shot(`theme-${id}`);
  }
  console.log(await evaluate('JSON.stringify({ranges:document.querySelectorAll("#range-list > *").length, terminals:document.querySelectorAll(".workbench-pane[data-kind=terminal]").length, dogies:document.getElementById("dogie-list").textContent.slice(0,300)})'));
} finally {
  for (const timer of timers) clearInterval(timer);
  await browser.close();
  await runtime.close();
}
process.exit(0);
