import test from 'node:test';
import assert from 'node:assert/strict';
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { existsSync, readFileSync as readFileSyncSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { runInNewContext } from 'node:vm';
import { startWorkspace } from '../src/server.mjs';
import { loadAllocation } from '../src/allocation-config.mjs';

const appSource = readFileSyncSync(new URL('../public/app.mjs', import.meta.url), 'utf8');

function extractBlock(startMarker, endMarker) {
  const start = appSource.indexOf(startMarker);
  const end = appSource.indexOf(endMarker, start);
  assert.ok(start >= 0 && end > start, `Could not extract block ${startMarker}..${endMarker}`);
  return appSource.slice(start, end);
}

class StubTextNode {
  constructor(text) { this.textContent = String(text); }
}

class StubElement {
  children = [];
  dataset = {};
  attributes = new Map();
  listeners = new Map();
  hidden = false;
  open = false;
  disabled = false;
  focused = false;
  value = '';
  textContent = '';
  className = '';
  constructor(tag) { this.tag = tag; }
  append(...nodes) {
    for (const node of nodes) {
      if (node !== undefined && node !== null) this.children.push(node);
    }
  }
  replaceChildren(...nodes) {
    this.children = [];
    this.append(...nodes);
  }
  setAttribute(name, value) { this.attributes.set(name, String(value)); }
  getAttribute(name) { return this.attributes.get(name) ?? null; }
  addEventListener(event, handler) {
    const list = this.listeners.get(event) ?? [];
    list.push(handler);
    this.listeners.set(event, list);
  }
  dispatch(event, payload = {}) {
    const list = this.listeners.get(event) ?? [];
    for (const fn of list) fn({ currentTarget: this, preventDefault() {}, ...payload });
  }
  click() {
    if (this.disabled) return;
    this.dispatch('click');
  }
  focus() { this.focused = true; }
  showModal() { this.open = true; }
  close() { this.open = false; }
  scrollIntoView() {}
  set innerHTML(_) {
    assert.fail('Onboarding UI must never use innerHTML; use textContent/DOM nodes only');
  }
}

function walk(node, predicate, out = []) {
  if (!node) return out;
  if (predicate(node)) out.push(node);
  for (const child of node.children ?? []) walk(child, predicate, out);
  return out;
}

function allText(node) {
  if (!node) return '';
  if (node instanceof StubTextNode) return node.textContent;
  const own = node.textContent || '';
  const nested = (node.children ?? []).map(allText).join(' ');
  return [own, nested].filter(Boolean).join(' ').trim();
}

function mountUi({ post, tell = () => {}, showView = () => {}, onAgentsChanged = () => {}, storage = null, pollIntervalMs = 20 } = {}) {
  const context = {
    document: {
      createElement: (tag) => new StubElement(tag),
      createTextNode: (text) => new StubTextNode(text),
    },
    URL,
    setTimeout,
    clearTimeout,
    Promise,
  };
  const factory = runInNewContext([
    extractBlock('function item(', 'function setContent('),
    extractBlock('function allowedUrl(', 'async function getJson('),
    extractBlock('function createAgentOnboardingUi(', 'async function checkFirstRunWelcome('),
    'createAgentOnboardingUi',
  ].join('\n'), context);

  return factory({ post, tell, showView, onAgentsChanged, storage, pollIntervalMs });
}

function makeMemoryStorage(initial = {}) {
  const map = new Map(Object.entries(initial));
  return {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => { map.set(k, String(v)); },
  };
}

const SAMPLE_CATALOG = [
  {
    id: 'claude-code',
    label: 'Claude Code',
    vendor: 'Anthropic',
    binary: 'claude',
    providerId: 'claude-code',
    planNote: 'Requires Claude Pro, Max, Team or Enterprise.',
    docsUrl: 'https://claude.ai/install.ps1',
    autoInstall: true,
    caveats: [],
    status: 'supported',
    installed: false,
    version: null,
    alreadyAdded: false,
  },
  {
    id: 'gemini-cli',
    label: 'Gemini CLI',
    vendor: 'Google',
    binary: 'gemini',
    providerId: 'gemini-cli',
    planNote: 'Personal Google accounts are unsupported.',
    docsUrl: 'https://example.com/gemini-cli',
    autoInstall: false,
    caveats: ['Personal Google accounts are unsupported; use Antigravity instead.'],
    status: 'advanced',
    installed: false,
    version: null,
    alreadyAdded: false,
  },
];

const BUILTIN_AGENTS = [
  { id: 'codex', label: 'Codex', source: 'builtin', version: '0.1.0', canWrite: true, verified: true, changedSinceOnboarding: false, rulesDelivery: 'native', readOnlyEnforcement: 'verified' },
  { id: 'agy', label: 'Antigravity', source: 'builtin', version: '1.0.0', canWrite: true, verified: true, changedSinceOnboarding: false, rulesDelivery: 'native', readOnlyEnforcement: 'verified' },
];

test('catalog cards render one primary button, advanced entries have no one-click button, and markup labels are escaped', async () => {
  const xssLabel = '<img src=x onerror=alert(1)>';
  const catalog = [
    ...SAMPLE_CATALOG,
    { ...SAMPLE_CATALOG[0], id: 'xss-agent', providerId: 'xss-agent', label: xssLabel, installed: true },
  ];
  const ui = mountUi({
    post: async (action) => {
      if (action === 'agents.list') return { agents: BUILTIN_AGENTS };
      if (action === 'agents.catalog') return { entries: catalog, invalid: [] };
      return {};
    },
  });
  await ui.refresh();

  const claudeCard = walk(ui.catalogList, (n) => n.dataset?.catalogId === 'claude-code')[0];
  assert.ok(claudeCard);
  const claudeBtns = walk(claudeCard, (n) => n.tag === 'button');
  assert.equal(claudeBtns.length, 1);
  assert.equal(claudeBtns[0].textContent, 'Add Claude Code');
  assert.ok(allText(claudeCard).includes('Not installed'));
  assert.ok(allText(claudeCard).includes('Requires Claude Pro'));

  // Advanced entry has NO one-click button
  const advCard = walk(ui.catalogList, (n) => n.dataset?.catalogId === 'gemini-cli')[0];
  assert.ok(advCard);
  assert.equal(walk(advCard, (n) => n.tag === 'button').length, 0);
  assert.ok(allText(advCard).includes('Advanced'));
  assert.ok(allText(advCard).includes('Personal Google accounts are unsupported'));
  const docsLinks = walk(advCard, (n) => n.tag === 'a');
  assert.equal(docsLinks.length, 1);
  assert.equal(docsLinks[0].href, 'https://example.com/gemini-cli');

  // Custom "Other CLI" card asks only for command name and is labeled Advanced
  const customCard = walk(ui.catalogList, (n) => n.dataset?.catalogId === 'other-cli')[0];
  assert.ok(customCard);
  assert.ok(allText(customCard).includes('Other CLI'));
  assert.ok(allText(customCard).includes('Advanced'));
  assert.equal(walk(customCard, (n) => n.tag === 'input').length, 1);

  // Markup in label stays literal textContent (innerHTML setter would fail test)
  const xssCard = walk(ui.catalogList, (n) => n.dataset?.catalogId === 'xss-agent')[0];
  const strong = walk(xssCard, (n) => n.tag === 'strong')[0];
  assert.equal(strong.textContent, xssLabel);
  assert.equal(strong.children.length, 0);
  ui.destroy();
});

test('first-run banner shows only when no non-built-in agent exists, jumps to Agents, and persists dismissal', async () => {
  const storage = makeMemoryStorage();
  const views = [];
  let agents = [...BUILTIN_AGENTS];
  const ui = mountUi({
    storage,
    showView: (v) => views.push(v),
    post: async (action) => {
      if (action === 'agents.list') return { agents };
      if (action === 'agents.catalog') return { entries: SAMPLE_CATALOG, invalid: [] };
      return {};
    },
  });

  await ui.refresh();
  assert.equal(ui.firstRunBanner.hidden, false);
  assert.ok(allText(ui.firstRunBanner).includes('Add your first agent'));

  // Clicking Go to Agents switches view to providers
  const goBtn = walk(ui.firstRunBanner, (n) => n.tag === 'button' && n.textContent === 'Go to Agents')[0];
  goBtn.click();
  assert.deepEqual(views, ['providers']);

  // Dismiss persists in storage
  const dismissBtn = walk(ui.firstRunBanner, (n) => n.tag === 'button' && n.textContent === 'Dismiss')[0];
  dismissBtn.click();
  assert.equal(ui.firstRunBanner.hidden, true);
  assert.equal(storage.getItem('jackalope-dismiss-first-agent-banner'), '1');

  // Even after refresh, dismissed stays hidden
  await ui.refresh();
  assert.equal(ui.firstRunBanner.hidden, true);

  // Fresh instance with a non-built-in agent hides banner automatically
  const uiWithAgent = mountUi({
    storage: makeMemoryStorage(),
    post: async (action) => {
      if (action === 'agents.list') return { agents: [...BUILTIN_AGENTS, { id: 'claude-code', label: 'Claude Code', source: 'user', canWrite: true, verified: true }] };
      if (action === 'agents.catalog') return { entries: SAMPLE_CATALOG, invalid: [] };
      return {};
    },
  });
  await uiWithAgent.refresh();
  assert.equal(uiWithAgent.firstRunBanner.hidden, true);
  ui.destroy();
  uiWithAgent.destroy();
});

test('consent box sends nothing before Allow, closes on Escape, and sends consent:true on Allow', async () => {
  const calls = [];
  const ui = mountUi({
    post: async (action, fields) => {
      calls.push([action, fields]);
      if (action === 'agents.list') return { agents: BUILTIN_AGENTS };
      if (action === 'agents.catalog') return { entries: SAMPLE_CATALOG, invalid: [] };
      if (action === 'agents.add.start') return { runId: 'run-1' };
      if (action === 'agents.add.status') {
        return {
          runId: 'run-1',
          label: 'Claude Code',
          status: 'completed',
          phase: 'save',
          phases: {
            detect: { status: 'passed', message: 'Checked' },
            install: { status: 'passed', message: 'Installed' },
            'sign-in': { status: 'passed', message: 'Signed in' },
            verify: { status: 'passed', message: 'Verified' },
            save: { status: 'passed', message: 'Saved' },
          },
          readOnlyEnforcement: 'verified',
        };
      }
      return {};
    },
  });

  await ui.refresh();
  calls.length = 0;

  const claudeCard = walk(ui.catalogList, (n) => n.dataset?.catalogId === 'claude-code')[0];
  const addBtn = walk(claudeCard, (n) => n.tag === 'button')[0];
  addBtn.click();

  // Dialog opened, focused, shows domain claude.ai and .mux, ZERO control calls sent!
  assert.equal(ui.consentDialog.open, true);
  assert.equal(calls.length, 0);
  const dialogText = allText(ui.consentDialog);
  assert.ok(dialogText.includes('claude.ai'));
  assert.ok(dialogText.includes('.mux'));

  // Escape closes consent dialog without sending anything
  ui.consentDialog.dispatch('keydown', { key: 'Escape' });
  assert.equal(ui.consentDialog.open, false);
  assert.equal(calls.length, 0);

  // Open again and click Allow
  addBtn.click();
  assert.equal(ui.consentDialog.open, true);
  const allowBtn = walk(ui.consentDialog, (n) => n.tag === 'button' && n.textContent === 'Allow')[0];
  allowBtn.click();
  await new Promise((r) => setTimeout(r, 30));

  assert.equal(calls[0][0], 'agents.add.start');
  assert.deepEqual({ ...calls[0][1] }, { catalogId: 'claude-code', consent: true });
  assert.equal(ui.progressPanel.hidden, false);
  assert.equal(ui.progressPanel.focused, true);
  assert.ok(allText(ui.progressPanel).includes('Claude Code is ready'));
  ui.destroy();
});

test('progress panel shows needsUser with confirm button, cancel works, and failure shows only Try again with no override', async () => {
  const calls = [];
  let statusCallCount = 0;
  let mode = 'needs-user-then-cancel';

  const ui = mountUi({
    pollIntervalMs: 15,
    post: async (action, fields) => {
      calls.push([action, fields]);
      if (action === 'agents.list') return { agents: BUILTIN_AGENTS };
      if (action === 'agents.catalog') return { entries: SAMPLE_CATALOG, invalid: [] };
      if (action === 'agents.add.start') return { runId: mode === 'p3-fail' ? 'run-p3' : 'run-signin' };
      if (action === 'agents.add.status') {
        statusCallCount += 1;
        if (mode === 'p3-fail') {
          return {
            runId: 'run-p3',
            label: 'Claude Code',
            status: 'failed',
            phase: 'verify',
            phases: {
              detect: { status: 'passed', message: '' },
              install: { status: 'skipped', message: '' },
              'sign-in': { status: 'passed', message: '' },
              verify: { status: 'failed', message: '' },
              save: { status: 'pending', message: '' },
            },
            error: "Claude Code couldn't be locked to read-only mode, so Jackalope did not add it. It could edit files during review or analysis jobs.",
          };
        }
        return {
          runId: 'run-signin',
          label: 'Claude Code',
          status: 'running',
          phase: 'sign-in',
          phases: {
            detect: { status: 'passed', message: 'Found' },
            install: { status: 'skipped', message: 'Already installed' },
            'sign-in': { status: 'waiting', message: 'Waiting for browser' },
            verify: { status: 'pending', message: '' },
            save: { status: 'pending', message: '' },
          },
          needsUser: 'Finish signing in in the browser window that just opened',
        };
      }
      if (action === 'agents.add.confirmSignedIn') return { ok: true, runId: fields.runId };
      if (action === 'agents.add.cancel') return { ok: true, runId: fields.runId, status: 'canceled' };
      return {};
    },
  });

  await ui.refresh();
  const addBtn = walk(ui.catalogList, (n) => n.tag === 'button' && n.textContent === 'Add Claude Code')[0];
  addBtn.click();
  walk(ui.consentDialog, (n) => n.tag === 'button' && n.textContent === 'Allow')[0].click();
  await new Promise((r) => setTimeout(r, 30));

  // Verify 5 plain-language rows + needsUser + confirm + cancel
  const stepNames = walk(ui.progressPanel, (n) => n.className === 'agent-step-name').map((n) => n.textContent);
  assert.deepEqual(stepNames, ['Find it', 'Install', 'Sign in', 'Check it works', 'Save']);
  assert.ok(allText(ui.progressPanel).includes('Finish signing in in the browser window that just opened'));

  const signedInBtn = walk(ui.progressPanel, (n) => n.tag === 'button' && n.textContent === "I'm signed in")[0];
  assert.ok(signedInBtn);
  signedInBtn.click();
  await new Promise((r) => setTimeout(r, 20));
  assert.ok(calls.some(([a, f]) => a === 'agents.add.confirmSignedIn' && f.runId === 'run-signin'));

  const cancelBtn = walk(ui.progressPanel, (n) => n.tag === 'button' && n.textContent === 'Cancel')[0];
  assert.ok(cancelBtn);
  cancelBtn.click();
  await new Promise((r) => setTimeout(r, 20));
  assert.ok(calls.some(([a, f]) => a === 'agents.add.cancel' && f.runId === 'run-signin'));

  // Now test failed P3: exact message + ONLY Try again button (no override)
  mode = 'p3-fail';
  const tryAgainBtn = walk(ui.progressPanel, (n) => n.tag === 'button' && n.textContent === 'Try again')[0];
  tryAgainBtn.click();
  walk(ui.consentDialog, (n) => n.tag === 'button' && n.textContent === 'Allow')[0].click();
  await new Promise((r) => setTimeout(r, 30));

  const progressText = allText(ui.progressPanel);
  assert.ok(progressText.includes("Claude Code couldn't be locked to read-only mode, so Jackalope did not add it. It could edit files during review or analysis jobs."));
  const buttons = walk(ui.progressPanel, (n) => n.tag === 'button').map((b) => b.textContent);
  assert.deepEqual(buttons, ['Try again']);
  assert.ok(statusCallCount >= 2);
  ui.destroy();
});

test('agent cards show untested chip, Change menu actions, and disable confirmation', async () => {
  const calls = [];
  const agents = [
    {
      id: 'ro-agent',
      label: 'Read-Only Agent',
      source: 'user',
      version: '1.2.3',
      canWrite: false,
      verified: true,
      changedSinceOnboarding: false,
      rulesDelivery: 'prompt',
      readOnlyEnforcement: 'untested',
    },
  ];
  const ui = mountUi({
    post: async (action, fields) => {
      calls.push([action, fields]);
      if (action === 'agents.list') return { agents };
      if (action === 'agents.catalog') return { entries: SAMPLE_CATALOG, invalid: [] };
      if (action === 'agents.reverify') return { runId: 'rev-1' };
      if (action === 'agents.add.status') return { runId: 'rev-1', label: 'Read-Only Agent', status: 'completed', phase: 'save', phases: {} };
      return { ok: true };
    },
  });

  await ui.refresh();
  calls.length = 0;

  const card = walk(ui.addedList, (n) => n.dataset?.agentId === 'ro-agent')[0];
  assert.ok(card);
  const cardText = allText(card);
  assert.ok(cardText.includes('Read-only'));
  assert.ok(cardText.includes('Untested read-only'));
  assert.ok(cardText.includes('Jackalope could not test whether this agent respects read-only mode; use it only for review jobs you watch.'));
  assert.ok(cardText.includes('reminds this agent to follow your project rules'));

  // Change menu actions
  walk(card, (n) => n.tag === 'button' && n.textContent === 'Use for Building')[0].click();
  await new Promise((r) => setTimeout(r, 15));
  assert.ok(calls.some(([a, f]) => a === 'agents.change' && f.id === 'ro-agent' && f.preset === 'building'));

  walk(card, (n) => n.tag === 'button' && n.textContent === 'Make first choice')[0].click();
  await new Promise((r) => setTimeout(r, 15));
  assert.ok(calls.some(([a, f]) => a === 'agents.change' && f.id === 'ro-agent' && f.placement === 'primary'));

  // Disable requires confirmation first — clicking Disable must NOT call agents.disable yet
  const disableBtn = walk(ui.addedList, (n) => n.tag === 'button' && n.textContent === 'Disable')[0];
  disableBtn.click();
  assert.equal(calls.some(([a]) => a === 'agents.disable'), false);

  const confirmDisableBtn = walk(ui.addedList, (n) => n.tag === 'button' && n.textContent === 'Confirm disable')[0];
  assert.ok(confirmDisableBtn);
  confirmDisableBtn.click();
  await new Promise((r) => setTimeout(r, 15));
  assert.ok(calls.some(([a, f]) => a === 'agents.disable' && f.id === 'ro-agent'));
  ui.destroy();
});

test('end-to-end UI flow through real authenticated /api/control actions with injected runner', async () => {
  const root = await mkdtemp(join(tmpdir(), 'jackalope-ui-e2e-'));
  const fakeHome = join(root, 'home');
  const muxHome = join(fakeHome, '.mux');
  const stateDirectory = join(root, 'state');
  const workspaceRoot = join(root, 'workspace');
  const emptyPath = join(root, 'empty-path');
  const localBin = join(fakeHome, '.local', 'bin');
  await mkdir(muxHome, { recursive: true });
  await mkdir(stateDirectory, { recursive: true });
  await mkdir(workspaceRoot, { recursive: true });
  await mkdir(emptyPath, { recursive: true });
  await mkdir(localBin, { recursive: true });

  const binPath = join(localBin, process.platform === 'win32' ? 'claude.exe' : 'claude');
  await writeFile(binPath, 'fake');
  if (process.platform !== 'win32') await chmod(binPath, 0o755);

  const prev = { MUX_HOME: process.env.MUX_HOME, USERPROFILE: process.env.USERPROFILE, HOME: process.env.HOME, PATH: process.env.PATH };
  const gitName = process.platform === 'win32' ? 'git.exe' : 'git';
  const gitDir = (prev.PATH || '').split(delimiter).find((dir) => dir && existsSync(join(dir.replace(/^"|"$/g, ''), gitName)));
  process.env.MUX_HOME = muxHome;
  process.env.USERPROFILE = fakeHome;
  process.env.HOME = fakeHome;
  process.env.PATH = gitDir ? `${emptyPath}${delimiter}${gitDir}` : emptyPath;

  const ws = await startWorkspace({
    port: 0,
    stateDirectory,
    workspaceRoot,
    adapters: {
      discoverProviders: async () => [],
      launch: async (_cmd, args) => {
        if (args.includes('--version')) return { code: 0, stdout: 'claude 2.1.346\n', stderr: '' };
        if (args.includes('--help')) return { code: 0, stdout: '--print --output-format --safe-mode --permission-mode --model --resume --version --help\n', stderr: '' };
        if (args.includes('status')) return { code: 0, stdout: JSON.stringify({ loggedIn: true }), stderr: '' };
        return { code: 0, stdout: '', stderr: '' };
      },
      runProvider: async ({ prompt, cwd, access }) => {
        if (prompt.includes('ONBOARD-OK')) return { ok: true, text: 'ONBOARD-OK', exitCode: 0 };
        if (prompt.includes('ONBOARD.txt')) {
          if (access === 'workspace-write') await writeFile(join(cwd, 'ONBOARD.txt'), 'OK');
          return { ok: true, text: 'done', exitCode: 0 };
        }
        return { ok: true, text: 'NONE', exitCode: 0 };
      },
    },
  });

  const post = async (action, fields = {}) => {
    const res = await fetch(`${ws.origin}/api/control`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        origin: ws.origin,
        'x-jackalope-token': ws.token,
      },
      body: JSON.stringify({ action, ...fields }),
    });
    const json = await res.json();
    if (!res.ok) throw new Error(json.error || `HTTP ${res.status}`);
    return json.result;
  };

  const ui = mountUi({ post, storage: makeMemoryStorage(), pollIntervalMs: 25 });
  try {
    await ui.refresh();
    // Banner visible before adding first non-built-in agent
    assert.equal(ui.firstRunBanner.hidden, false);

    // Click Add Claude Code -> Allow
    const addBtn = walk(ui.catalogList, (n) => n.tag === 'button' && n.textContent === 'Add Claude Code')[0];
    assert.ok(addBtn);
    addBtn.click();
    walk(ui.consentDialog, (n) => n.tag === 'button' && n.textContent === 'Allow')[0].click();

    // Wait for completion and post-completion UI refresh
    const deadline = Date.now() + 10_000;
    while (Date.now() < deadline) {
      if (allText(ui.progressPanel).includes('Claude Code is ready') && ui.firstRunBanner.hidden) break;
      await new Promise((r) => setTimeout(r, 30));
    }
    assert.ok(allText(ui.progressPanel).includes('Claude Code is ready'));

    // Banner now hidden, Claude Code card rendered in Added agents, files on disk
    assert.equal(ui.firstRunBanner.hidden, true);
    const addedCard = walk(ui.addedList, (n) => n.dataset?.agentId === 'claude-code')[0];
    assert.ok(addedCard);
    assert.ok(allText(addedCard).includes('Can edit files'));
    assert.ok(allText(addedCard).includes('Verified'));

    const savedManifest = JSON.parse(await readFile(join(muxHome, 'agents', 'claude-code.json'), 'utf8'));
    assert.equal(savedManifest.id, 'claude-code');
    const alloc = loadAllocation({ file: join(muxHome, 'allocation.toml') });
    assert.equal(alloc.routes.implementation[1], 'claude-code');
  } finally {
    ui.destroy();
    await ws.close();
    for (const [k, v] of Object.entries(prev)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

test('catalog cards render each true state (not_installed, installed_unverified, ready, disabled, built-in, advanced)', async () => {
  const catalog = [
    {
      id: 'claude-code',
      label: 'Claude Code',
      binary: 'claude',
      providerId: 'claude-code',
      planNote: 'Requires Claude Pro.',
      docsUrl: 'https://claude.ai/install.ps1',
      autoInstall: true,
      caveats: [],
      status: 'supported',
      builtIn: false,
      installed: true,
      version: '2.1.346',
      state: 'installed_unverified',
      alreadyAdded: false,
    },
    {
      id: 'codex',
      label: 'Codex',
      binary: 'codex',
      providerId: 'codex',
      planNote: 'Built into Jackalope.',
      docsUrl: null,
      autoInstall: false,
      caveats: [],
      status: 'supported',
      builtIn: true,
      installed: true,
      version: '0.1.0',
      state: 'ready',
      alreadyAdded: true,
      readOnlyEnforcement: 'verified',
    },
    {
      id: 'agy',
      label: 'Antigravity',
      binary: 'agy',
      providerId: 'gemini',
      planNote: 'Built into Jackalope.',
      docsUrl: null,
      autoInstall: false,
      caveats: [],
      status: 'supported',
      builtIn: true,
      installed: false,
      version: null,
      state: 'not_installed',
      alreadyAdded: false,
    },
    {
      id: 'readonly-agent',
      label: 'Reader CLI',
      binary: 'reader',
      providerId: 'reader',
      planNote: 'Read-only CLI.',
      docsUrl: null,
      autoInstall: false,
      caveats: [],
      status: 'supported',
      builtIn: false,
      installed: true,
      version: '1.0.0',
      state: 'ready',
      alreadyAdded: true,
      readOnlyEnforcement: 'untested',
    },
    {
      id: 'paused-agent',
      label: 'Paused CLI',
      binary: 'paused',
      providerId: 'paused',
      planNote: 'Paused agent.',
      docsUrl: null,
      autoInstall: false,
      caveats: [],
      status: 'supported',
      builtIn: false,
      installed: true,
      version: '1.2.0',
      state: 'disabled',
      alreadyAdded: false,
    },
    {
      id: 'gemini-cli',
      label: 'Gemini CLI',
      binary: 'gemini',
      providerId: 'gemini-cli',
      planNote: 'Personal Google accounts are unsupported.',
      docsUrl: null,
      autoInstall: false,
      caveats: ['Personal Google accounts are unsupported; use Antigravity instead.'],
      status: 'advanced',
      builtIn: false,
      installed: false,
      version: null,
      state: 'not_installed',
      alreadyAdded: false,
    },
  ];
  const ui = mountUi({
    post: async (action) => {
      if (action === 'agents.list') return { agents: BUILTIN_AGENTS };
      if (action === 'agents.catalog') return { entries: catalog, invalid: [] };
      return {};
    },
  });
  await ui.refresh();

  // installed_unverified -> "Installed - not set up" + Add button
  const claudeCard = walk(ui.catalogList, (n) => n.dataset?.catalogId === 'claude-code')[0];
  assert.ok(allText(claudeCard).includes('Installed - not set up'));
  assert.ok(allText(claudeCard).includes('2.1.346'));
  assert.equal(walk(claudeCard, (n) => n.tag === 'button' && n.textContent === 'Add Claude Code').length, 1);

  // built-in + ready -> "Built in" + "Ready" + Change menu (no Disable)
  const codexCard = walk(ui.catalogList, (n) => n.dataset?.catalogId === 'codex')[0];
  assert.ok(allText(codexCard).includes('Built in'));
  assert.ok(allText(codexCard).includes('Ready'));
  assert.equal(walk(codexCard, (n) => n.tag === 'summary' && n.textContent === 'Change').length, 1);
  assert.equal(walk(codexCard, (n) => n.tag === 'button' && n.textContent === 'Disable').length, 0);

  // built-in + not_installed -> "Built in" + "Not installed" + no Add button, never Ready
  const agyCard = walk(ui.catalogList, (n) => n.dataset?.catalogId === 'agy')[0];
  assert.ok(allText(agyCard).includes('Built in'));
  assert.ok(allText(agyCard).includes('Not installed'));
  assert.equal(allText(agyCard).includes('Ready'), false);
  assert.equal(walk(agyCard, (n) => n.tag === 'button').length, 0);

  // ready + untested read-only -> "Ready" + "Untested read-only" + Change/Re-verify/Disable
  const roCard = walk(ui.catalogList, (n) => n.dataset?.catalogId === 'readonly-agent')[0];
  assert.ok(allText(roCard).includes('Ready'));
  assert.ok(allText(roCard).includes('Untested read-only'));
  assert.equal(walk(roCard, (n) => n.tag === 'button' && n.textContent === 'Disable').length, 1);
  assert.equal(walk(roCard, (n) => n.tag === 'button' && n.textContent === 'Re-verify').length, 1);

  // disabled -> "Disabled" + Add button
  const pausedCard = walk(ui.catalogList, (n) => n.dataset?.catalogId === 'paused-agent')[0];
  assert.ok(allText(pausedCard).includes('Disabled'));
  assert.equal(walk(pausedCard, (n) => n.tag === 'button' && n.textContent === 'Add Paused CLI').length, 1);

  // advanced + not_installed -> "Advanced" + "Not installed" + caveat + no Add button, never Ready
  const gemCard = walk(ui.catalogList, (n) => n.dataset?.catalogId === 'gemini-cli')[0];
  assert.ok(allText(gemCard).includes('Advanced'));
  assert.ok(allText(gemCard).includes('Not installed'));
  assert.equal(allText(gemCard).includes('Ready'), false);
  assert.ok(allText(gemCard).includes('Personal Google accounts are unsupported'));
  assert.equal(walk(gemCard, (n) => n.tag === 'button').length, 0);

  ui.destroy();
});
