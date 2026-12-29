import test from 'node:test';
import assert from 'node:assert/strict';
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { existsSync, readFileSync as readFileSyncSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { runInNewContext } from 'node:vm';
import { startWorkspace } from '../src/server.mjs';
import { loadAllocation } from '../src/allocation-config.mjs';

const domSource = readFileSyncSync(new URL('../public/app-dom.mjs', import.meta.url), 'utf8');
const onboardingSource = readFileSyncSync(new URL('../public/app-onboarding-ui.mjs', import.meta.url), 'utf8');

function extractBlock(source, startMarker, endMarker) {
  const start = source.indexOf(startMarker);
  const end = source.indexOf(endMarker, start);
  assert.ok(start >= 0 && end > start, `Could not extract block ${startMarker}..${endMarker}`);
  return source.slice(start, end);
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
  contains(target) {
    if (target === this) return true;
    for (const child of this.children ?? []) {
      if (child === target || (typeof child.contains === 'function' && child.contains(target))) return true;
    }
    return false;
  }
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
  const docListeners = new Map();
  const doc = {
    createElement: (tag) => new StubElement(tag),
    createTextNode: (text) => new StubTextNode(text),
    addEventListener(event, fn) {
      const list = docListeners.get(event) ?? [];
      list.push(fn);
      docListeners.set(event, list);
    },
    removeEventListener(event, fn) {
      const list = docListeners.get(event);
      if (!list) return;
      docListeners.set(event, list.filter((item) => item !== fn));
    },
    dispatch(event, payload = {}) {
      for (const fn of [...(docListeners.get(event) ?? [])]) {
        fn({ preventDefault() {}, ...payload });
      }
    },
  };
  const context = {
    document: doc,
    URL,
    setTimeout,
    clearTimeout,
    Promise,
  };
  const factory = runInNewContext([
    extractBlock(domSource, 'function item(', 'function setContent('),
    extractBlock(domSource, 'function allowedUrl(', 'export {'),
    extractBlock(onboardingSource, 'function createAgentOnboardingUi(', 'export {'),
    'createAgentOnboardingUi',
  ].join('\n'), context);

  return { ...factory({ post, tell, showView, onAgentsChanged, storage, pollIntervalMs }), doc };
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

test('catalog rows render one primary button, advanced entries live in collapsed More agents with no one-click button, and markup labels are escaped', async () => {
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

  const claudeRow = walk(ui.catalogList, (n) => n.dataset?.catalogId === 'claude-code')[0];
  assert.ok(claudeRow);
  const claudePrimaryBtns = walk(claudeRow, (n) => n.tag === 'button' && n.className === 'primary');
  assert.equal(claudePrimaryBtns.length, 1);
  assert.equal(claudePrimaryBtns[0].textContent, 'Install');
  assert.ok(allText(claudeRow).includes('Not installed'));
  assert.ok(allText(claudeRow).includes('Requires Claude Pro'));

  // More agents disclosure is collapsed by default and holds advanced entries + Other CLI
  assert.equal(ui.moreDisclosure.open, false);
  const advRow = walk(ui.moreList, (n) => n.dataset?.catalogId === 'gemini-cli')[0];
  assert.ok(advRow);
  assert.equal(walk(advRow, (n) => n.tag === 'button' && n.className === 'primary').length, 0);
  assert.equal(allText(advRow).includes('Ready'), false);
  assert.ok(allText(advRow).includes('Personal Google accounts are unsupported'));
  const docsLinks = walk(advRow, (n) => n.tag === 'a');
  assert.equal(docsLinks.length, 1);
  assert.equal(docsLinks[0].href, 'https://example.com/gemini-cli');

  // Custom "Other CLI" row lives inside More agents, asks only for command name, and keeps Advanced label
  const customRow = walk(ui.moreList, (n) => n.dataset?.catalogId === 'other-cli')[0];
  assert.ok(customRow);
  assert.ok(allText(customRow).includes('Other CLI'));
  assert.ok(allText(customRow).includes('Advanced'));
  assert.equal(walk(customRow, (n) => n.tag === 'input').length, 1);

  // Markup in label stays literal textContent (innerHTML setter would fail test)
  const xssRow = walk(ui.catalogList, (n) => n.dataset?.catalogId === 'xss-agent')[0];
  const strong = walk(xssRow, (n) => n.tag === 'strong')[0];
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
  const addBtn = walk(claudeCard, (n) => n.tag === 'button' && n.className === 'primary')[0];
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
  const addBtn = walk(ui.catalogList, (n) => n.tag === 'button' && n.textContent === 'Install')[0];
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

test('agent rows show untested read-only note, action menu items, and disable confirmation', async () => {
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

  const row = walk(ui.addedList, (n) => n.dataset?.agentId === 'ro-agent')[0];
  assert.ok(row);
  const rowText = allText(row);
  assert.ok(rowText.includes('Read-only'));
  assert.ok(rowText.includes('read-only check untested'));
  assert.ok(rowText.includes('Signed in'));
  assert.equal(rowText.includes('Verified'), false);

  // Open "..." menu and test actions
  const menuBtn = walk(row, (n) => n.tag === 'button' && n.textContent === '...')[0];
  assert.ok(menuBtn);
  menuBtn.click();

  const freshRow1 = walk(ui.addedList, (n) => n.dataset?.agentId === 'ro-agent')[0];
  walk(freshRow1, (n) => n.tag === 'button' && n.textContent === 'Use for Building')[0].click();
  await new Promise((r) => setTimeout(r, 15));
  assert.ok(calls.some(([a, f]) => a === 'agents.change' && f.id === 'ro-agent' && f.preset === 'building'));

  const freshRow2 = walk(ui.addedList, (n) => n.dataset?.agentId === 'ro-agent')[0];
  walk(freshRow2, (n) => n.tag === 'button' && n.textContent === 'Make first choice')[0].click();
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

    // Click Set up on Claude Code (binary is pre-installed in temp dir) -> Allow
    const claudeRow = walk(ui.catalogList, (n) => n.dataset?.catalogId === 'claude-code')[0];
    assert.ok(claudeRow);
    const setupBtn = walk(claudeRow, (n) => n.tag === 'button' && n.textContent === 'Set up')[0];
    assert.ok(setupBtn);
    setupBtn.click();
    walk(ui.consentDialog, (n) => n.tag === 'button' && n.textContent === 'Allow')[0].click();

    // Wait for completion and post-completion UI refresh
    const deadline = Date.now() + 10_000;
    while (Date.now() < deadline) {
      if (allText(ui.progressPanel).includes('Claude Code is ready') && ui.firstRunBanner.hidden) break;
      await new Promise((r) => setTimeout(r, 30));
    }
    assert.ok(allText(ui.progressPanel).includes('Claude Code is ready'));

    // Banner now hidden, Claude Code row rendered in Your agents (and removed from Add an agent), files on disk
    assert.equal(ui.firstRunBanner.hidden, true);
    const addedRow = walk(ui.addedList, (n) => n.dataset?.agentId === 'claude-code')[0];
    assert.ok(addedRow);
    assert.ok(allText(addedRow).includes('Can edit files'));
    assert.ok(allText(addedRow).includes('Signed in'));
    assert.equal(allText(addedRow).includes('Verified'), false);
    assert.equal(walk(ui.catalogList, (n) => n.dataset?.catalogId === 'claude-code').length, 0);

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

  // installed_unverified -> in Add an agent with "Installed - not set up" + "Set up" button
  const claudeRow = walk(ui.catalogList, (n) => n.dataset?.catalogId === 'claude-code')[0];
  assert.ok(claudeRow);
  assert.ok(allText(claudeRow).includes('Installed - not set up'));
  assert.ok(allText(claudeRow).includes('2.1.346'));
  assert.equal(walk(claudeRow, (n) => n.tag === 'button' && n.textContent === 'Set up').length, 1);

  // built-in + ready -> in Your agents ONLY (never duplicated in Add an agent), Ready + "..." menu (no Disable)
  const codexRow = walk(ui.addedList, (n) => n.dataset?.catalogId === 'codex')[0];
  assert.ok(codexRow);
  assert.equal(walk(ui.catalogList, (n) => n.dataset?.catalogId === 'codex').length, 0);
  assert.ok(allText(codexRow).includes('Signed in'));
  assert.equal(walk(codexRow, (n) => n.tag === 'button' && n.textContent === '...').length, 1);
  assert.equal(walk(codexRow, (n) => n.tag === 'button' && n.textContent === 'Disable').length, 0);

  // built-in + not_installed -> in Add an agent ONLY as "Not installed", never Ready, no primary button
  const agyRow = walk(ui.catalogList, (n) => n.dataset?.catalogId === 'agy')[0];
  assert.ok(agyRow);
  assert.equal(walk(ui.addedList, (n) => n.dataset?.catalogId === 'agy').length, 0);
  assert.ok(allText(agyRow).includes('Not installed'));
  assert.equal(allText(agyRow).includes('Ready'), false);
  assert.equal(walk(agyRow, (n) => n.tag === 'button' && n.className === 'primary').length, 0);

  // ready + untested read-only -> in Your agents with "Ready" + muted "read-only check untested" + Re-verify/Disable in menu
  const roRow = walk(ui.addedList, (n) => n.dataset?.catalogId === 'readonly-agent')[0];
  assert.ok(roRow);
  assert.ok(allText(roRow).includes('Signed in'));
  assert.ok(allText(roRow).includes('read-only check untested'));
  assert.equal(walk(roRow, (n) => n.tag === 'button' && n.textContent === 'Disable').length, 1);
  assert.equal(walk(roRow, (n) => n.tag === 'button' && n.textContent === 'Re-verify').length, 1);

  // disabled -> in Your agents with "Disabled" pill + "Set up" in menu
  const pausedRow = walk(ui.addedList, (n) => n.dataset?.catalogId === 'paused-agent')[0];
  assert.ok(pausedRow);
  assert.ok(allText(pausedRow).includes('Disabled'));
  assert.equal(walk(pausedRow, (n) => n.tag === 'button' && n.textContent === 'Set up').length, 1);

  // advanced + not_installed -> in collapsed More agents disclosure, never Ready, no primary Add button
  assert.equal(ui.moreDisclosure.open, false);
  const gemRow = walk(ui.moreList, (n) => n.dataset?.catalogId === 'gemini-cli')[0];
  assert.ok(gemRow);
  assert.equal(walk(ui.addedList, (n) => n.dataset?.catalogId === 'gemini-cli').length, 0);
  assert.equal(walk(ui.catalogList, (n) => n.dataset?.catalogId === 'gemini-cli').length, 0);
  assert.ok(allText(gemRow).includes('Not installed'));
  assert.equal(allText(gemRow).includes('Ready'), false);
  assert.ok(allText(gemRow).includes('Personal Google accounts are unsupported'));
  assert.equal(walk(gemRow, (n) => n.tag === 'button' && n.className === 'primary').length, 0);

  ui.destroy();
});

test('no-duplicate rule reconciles claude/claude-code, hides web-chat/placeholder manifests like grok, and supports menu Escape/outside-click + Details toggle', async () => {
  const agents = [
    { id: 'codex', label: 'Codex', providerId: 'codex', binary: 'codex', source: 'builtin', installed: true, version: '0.1.0', canWrite: true, verified: true, headless: null },
    { id: 'agy', label: 'Google Antigravity', providerId: 'gemini', binary: 'agy', source: 'builtin', installed: true, version: '1.0.0', canWrite: true, verified: true, headless: null },
    { id: 'claude', label: 'Claude', providerId: 'claude', binary: 'claude', source: 'builtin', installed: true, version: '2.1.346', canWrite: false, verified: true, headless: { enabled: false, verified: false } },
    { id: 'claude-code', label: 'Claude Code', providerId: 'claude-code', binary: 'claude', source: 'user', installed: true, version: '2.1.346', canWrite: true, verified: true, headless: { enabled: true, verified: true } },
    { id: 'grok', label: 'Grok', providerId: 'grok', binary: 'grok', source: 'builtin', installed: false, version: null, canWrite: false, verified: true, headless: { enabled: false, verified: false } },
    { id: 'aider', label: 'Aider', providerId: 'aider', binary: 'aider', source: 'builtin', installed: false, version: null, canWrite: false, verified: true, headless: { enabled: false, verified: false } },
    { id: 'gemini', label: 'Gemini', providerId: 'gemini-cli', binary: 'gemini', source: 'builtin', installed: false, version: null, canWrite: false, verified: true, headless: { enabled: false, verified: false } },
    { id: 'drifted-cli', label: 'Drifted CLI', providerId: 'drifted', binary: 'drifted', source: 'user', installed: true, version: '2.0.0', canWrite: true, verified: false, changedSinceOnboarding: true, headless: { enabled: true, verified: false } },
  ];
  const catalog = [
    { id: 'claude-code', agentId: 'claude-code', label: 'Claude Code', binary: 'claude', providerId: 'claude-code', planNote: 'Requires Claude Pro.', autoInstall: true, caveats: [], status: 'supported', builtIn: false, installed: true, version: '2.1.346', state: 'ready', verified: true },
    { id: 'codex', agentId: 'codex', label: 'Codex', binary: 'codex', providerId: 'codex', planNote: 'Built into Jackalope.', autoInstall: false, caveats: [], status: 'supported', builtIn: true, installed: true, version: '0.1.0', state: 'ready', verified: true },
    { id: 'agy', agentId: 'agy', label: 'Antigravity', binary: 'agy', providerId: 'gemini', planNote: 'Built into Jackalope.', autoInstall: false, caveats: [], status: 'supported', builtIn: true, installed: true, version: '1.0.0', state: 'ready', verified: true },
    { id: 'gemini-cli', agentId: 'gemini', label: 'Gemini CLI', binary: 'gemini', providerId: 'gemini-cli', planNote: 'Personal Google accounts are unsupported; use Antigravity instead.', autoInstall: false, caveats: ['Personal Google accounts are unsupported; use Antigravity instead.'], status: 'advanced', builtIn: false, installed: false, version: null, state: 'not_installed', verified: false },
    { id: 'aider', agentId: 'aider', label: 'Aider', binary: 'aider', providerId: 'aider', planNote: 'Requires a model backend; Jackalope strips API keys from agent environments.', autoInstall: false, caveats: ['Requires a model backend; API keys are stripped by design.'], status: 'advanced', builtIn: false, installed: false, version: null, state: 'not_installed', verified: false },
  ];

  const ui = mountUi({
    post: async (action) => {
      if (action === 'agents.list') return { agents };
      if (action === 'agents.catalog') return { entries: catalog, invalid: [] };
      return {};
    },
  });
  await ui.refresh();

  // Grok must not appear anywhere
  assert.equal(allText(ui.agentsSection).includes('Grok'), false);

  // Claude Code appears ONCE (in Your agents), never as separate "Claude" or in Add an agent
  const claudeRows = walk(ui.agentsSection, (n) => n.dataset?.agentId === 'claude-code' || n.dataset?.agentId === 'claude');
  assert.equal(claudeRows.length, 1);
  assert.equal(walk(ui.addedList, (n) => n.dataset?.agentId === 'claude-code').length, 1);
  assert.equal(walk(ui.catalogList, (n) => n.dataset?.catalogId === 'claude-code').length, 0);

  // Codex and Antigravity appear ONCE each (in Your agents)
  assert.equal(walk(ui.addedList, (n) => n.dataset?.catalogId === 'codex').length, 1);
  assert.equal(walk(ui.catalogList, (n) => n.dataset?.catalogId === 'codex').length, 0);
  assert.equal(walk(ui.addedList, (n) => n.dataset?.catalogId === 'agy').length, 1);
  assert.equal(walk(ui.catalogList, (n) => n.dataset?.catalogId === 'agy').length, 0);

  // Drifted CLI shows Check failed pill (never Ready)
  const driftedRow = walk(ui.addedList, (n) => n.dataset?.agentId === 'drifted-cli')[0];
  assert.ok(driftedRow);
  assert.ok(allText(driftedRow).includes('Check failed'));
  assert.equal(allText(driftedRow).includes('Ready'), false);

  // Aider and Gemini CLI are inside More agents only, never Ready
  assert.equal(walk(ui.addedList, (n) => n.dataset?.catalogId === 'aider' || n.dataset?.catalogId === 'gemini-cli').length, 0);
  const aiderRow = walk(ui.moreList, (n) => n.dataset?.catalogId === 'aider')[0];
  assert.ok(aiderRow);
  assert.equal(allText(aiderRow).includes('Ready'), false);

  // Details toggle reveals details panel
  const detailsPanelBefore = walk(aiderRow, (n) => n.className === 'agent-details-panel')[0];
  assert.equal(detailsPanelBefore.hidden, true);
  walk(aiderRow, (n) => n.className === 'agent-details-toggle')[0].click();
  const aiderRowAfter = walk(ui.moreList, (n) => n.dataset?.catalogId === 'aider')[0];
  assert.equal(walk(aiderRowAfter, (n) => n.className === 'agent-details-panel')[0].hidden, false);

  // "..." menu opens, closes on Escape, and closes on outside click
  const codexMenuBtn = walk(ui.addedList, (n) => n.dataset?.catalogId === 'codex')
    .flatMap((r) => walk(r, (n) => n.className === 'agent-menu-btn'))[0];
  codexMenuBtn.click();
  const popoverOpen = walk(ui.addedList, (n) => n.className === 'agent-menu-popover' && !n.hidden);
  assert.equal(popoverOpen.length, 1);

  ui.doc.dispatch('keydown', { key: 'Escape' });
  assert.equal(walk(ui.addedList, (n) => n.className === 'agent-menu-popover' && !n.hidden).length, 0);

  // Re-open and close on outside click
  const codexMenuBtn2 = walk(ui.addedList, (n) => n.dataset?.catalogId === 'codex')
    .flatMap((r) => walk(r, (n) => n.className === 'agent-menu-btn'))[0];
  codexMenuBtn2.click();
  assert.equal(walk(ui.addedList, (n) => n.className === 'agent-menu-popover' && !n.hidden).length, 1);
  ui.doc.dispatch('click', { target: ui.agentsSection });
  assert.equal(walk(ui.addedList, (n) => n.className === 'agent-menu-popover' && !n.hidden).length, 0);

  ui.destroy();
});

test('live onboarding needsUser and failure states surface Needs sign-in and Check failed pills on the agent row', async () => {
  let statusPayload = {
    runId: 'run-live',
    label: 'Claude Code',
    status: 'running',
    phase: 'sign-in',
    phases: { 'sign-in': { status: 'waiting', message: 'Sign in' } },
    needsUser: 'Finish signing in in your browser',
  };
  const ui = mountUi({
    pollIntervalMs: 10,
    post: async (action) => {
      if (action === 'agents.list') return { agents: BUILTIN_AGENTS };
      if (action === 'agents.catalog') return { entries: SAMPLE_CATALOG, invalid: [] };
      if (action === 'agents.add.start') return { runId: 'run-live' };
      if (action === 'agents.add.status') return statusPayload;
      return {};
    },
  });
  await ui.refresh();

  const claudeRow = walk(ui.catalogList, (n) => n.dataset?.catalogId === 'claude-code')[0];
  walk(claudeRow, (n) => n.tag === 'button' && n.className === 'primary')[0].click();
  walk(ui.consentDialog, (n) => n.tag === 'button' && n.textContent === 'Allow')[0].click();
  await new Promise((r) => setTimeout(r, 25));

  // While needsUser is active, row moves to Your agents with "Needs sign-in" pill
  const signInRow = walk(ui.addedList, (n) => n.dataset?.catalogId === 'claude-code')[0];
  assert.ok(signInRow);
  assert.ok(allText(signInRow).includes('Installed, sign-in needed'));

  // When run fails, row shows "Check failed" pill
  statusPayload = {
    runId: 'run-live',
    label: 'Claude Code',
    status: 'failed',
    phase: 'verify',
    phases: { verify: { status: 'failed', message: 'Failed' } },
    error: 'Verification failed',
  };
  await new Promise((r) => setTimeout(r, 30));
  const failedRow = walk(ui.addedList, (n) => n.dataset?.catalogId === 'claude-code')[0];
  assert.ok(failedRow);
  assert.ok(allText(failedRow).includes('Check failed'));
  ui.destroy();
});
