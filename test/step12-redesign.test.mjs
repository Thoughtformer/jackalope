import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createControl } from '../src/control.mjs';
import { openStore } from '../src/store.mjs';
import { fingerprintAgent } from '../src/onboard.mjs';
import {
  GIT_NOT_FOUND_FALLBACK_PREFIX,
  WIZARD_COPY,
  pollUntilDetected,
} from '../public/guided-setup-logic.mjs';
import { createGuidedSetup } from '../public/guided-setup.mjs';
import { removeTemp } from './remove-temp.mjs';

async function withTempDir(prefix, fn) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
  try {
    return await fn(dir);
  } finally {
    await removeTemp(dir);
  }
}

function installStubDom() {
  const listeners = new Map();
  class StubElement {
    constructor(tag) {
      this.tagName = String(tag).toUpperCase();
      this.id = '';
      this.className = '';
      this.children = [];
      this.parentNode = null;
      this.attributes = new Map();
      this.dataset = {};
      this.style = {
        _props: new Map(),
        setProperty(k, v) { this._props.set(k, v); },
        getPropertyValue(k) { return this._props.get(k) || ''; },
      };
      this._textContent = '';
      this.hidden = false;
      this.disabled = false;
      this.open = false;
      this.type = '';
      this.value = '';
      this.checked = false;
      this.clientWidth = 240;
      this._listeners = new Map();
      this.classList = {
        add: (...cls) => {
          const set = new Set(this.className.split(/\s+/).filter(Boolean));
          for (const c of cls) set.add(c);
          this.className = [...set].join(' ');
        },
        remove: (...cls) => {
          const set = new Set(this.className.split(/\s+/).filter(Boolean));
          for (const c of cls) set.delete(c);
          this.className = [...set].join(' ');
        },
        toggle: (c, force) => {
          const set = new Set(this.className.split(/\s+/).filter(Boolean));
          const has = set.has(c);
          const next = force === undefined ? !has : Boolean(force);
          if (next) set.add(c); else set.delete(c);
          this.className = [...set].join(' ');
          return next;
        },
        contains: (c) => this.className.split(/\s+/).filter(Boolean).includes(c),
      };
    }
    get isConnected() {
      let cur = this;
      while (cur) {
        if (cur === doc.body || cur === doc.documentElement) return true;
        cur = cur.parentNode;
      }
      return false;
    }
    get childElementCount() { return this.children.filter((c) => c instanceof StubElement).length; }
    get textContent() {
      if (this.children.length === 0) return this._textContent;
      return this.children.map((c) => c.textContent).join('');
    }
    set textContent(v) {
      this.children = [];
      this._textContent = String(v ?? '');
    }
    append(...nodes) {
      for (const n of nodes) {
        if (!n) continue;
        if (n.parentNode) n.parentNode.removeChild(n);
        n.parentNode = this;
        this.children.push(n);
      }
    }
    prepend(...nodes) {
      for (let i = nodes.length - 1; i >= 0; i -= 1) {
        const n = nodes[i];
        if (!n) continue;
        if (n.parentNode) n.parentNode.removeChild(n);
        n.parentNode = this;
        this.children.unshift(n);
      }
    }
    removeChild(node) {
      const idx = this.children.indexOf(node);
      if (idx >= 0) {
        this.children.splice(idx, 1);
        node.parentNode = null;
      }
    }
    replaceChildren(...nodes) {
      for (const c of this.children) c.parentNode = null;
      this.children = [];
      this._textContent = '';
      this.append(...nodes);
    }
    remove() {
      if (this.parentNode) this.parentNode.removeChild(this);
    }
    setAttribute(k, v) {
      this.attributes.set(k, String(v));
      if (k === 'id') this.id = String(v);
    }
    getAttribute(k) { return this.attributes.get(k) ?? null; }
    hasAttribute(k) { return this.attributes.has(k); }
    addEventListener(type, fn) {
      if (!this._listeners.has(type)) this._listeners.set(type, new Set());
      this._listeners.get(type).add(fn);
    }
    removeEventListener(type, fn) {
      this._listeners.get(type)?.delete(fn);
    }
    click() {
      if (this.disabled) return;
      for (const fn of [...(this._listeners.get('click') || [])]) fn({ target: this, currentTarget: this, preventDefault() {} });
    }
    focus() { doc.activeElement = this; }
    showModal() { this.open = true; }
    close() { this.open = false; }
    getBoundingClientRect() { return { width: 500, height: 300, top: 0, left: 0, right: 500, bottom: 300 }; }
    querySelectorAll(sel) {
      const selectors = sel.split(',').map((s) => s.trim()).filter(Boolean);
      const out = [];
      const walk = (node) => {
        for (const child of node.children) {
          if (!(child instanceof StubElement)) continue;
          if (selectors.some((s) => matchesSimple(child, s))) out.push(child);
          walk(child);
        }
      };
      walk(this);
      return out;
    }
    querySelector(sel) { return this.querySelectorAll(sel)[0] ?? null; }
  }

  function matchesSimple(el, sel) {
    if (sel.startsWith('.')) return el.classList.contains(sel.slice(1));
    if (sel.startsWith('#')) return el.id === sel.slice(1);
    return el.tagName === sel.toUpperCase();
  }

  class StubTextNode {
    constructor(text) { this.textContent = String(text); this.parentNode = null; }
  }

  const doc = {
    documentElement: new StubElement('html'),
    body: new StubElement('body'),
    activeElement: null,
    createElement: (tag) => new StubElement(tag),
    createTextNode: (text) => new StubTextNode(text),
    getElementById(id) {
      const walk = (node) => {
        for (const c of node.children) {
          if (c instanceof StubElement) {
            if (c.id === id) return c;
            const found = walk(c);
            if (found) return found;
          }
        }
        return null;
      };
      return walk(doc.body);
    },
    querySelector: (sel) => doc.body.querySelector(sel),
    querySelectorAll: (sel) => doc.body.querySelectorAll(sel),
  };

  const win = {
    innerHeight: 800,
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type).add(fn);
    },
    removeEventListener(type, fn) {
      listeners.get(type)?.delete(fn);
    },
    dispatchEvent(event) {
      for (const fn of [...(listeners.get(event.type) || [])]) fn(event);
      return true;
    },
  };

  const prev = {
    document: globalThis.document,
    window: globalThis.window,
    HTMLElement: globalThis.HTMLElement,
    CustomEvent: globalThis.CustomEvent,
  };
  globalThis.document = doc;
  globalThis.window = win;
  globalThis.HTMLElement = StubElement;
  if (typeof globalThis.CustomEvent !== 'function') {
    globalThis.CustomEvent = class CustomEvent {
      constructor(type, init = {}) { this.type = type; this.detail = init.detail; }
    };
  }
  return {
    doc,
    win,
    restore() {
      globalThis.document = prev.document;
      globalThis.window = prev.window;
      globalThis.HTMLElement = prev.HTMLElement;
      globalThis.CustomEvent = prev.CustomEvent;
    },
  };
}

function flushMicrotasks() {
  return new Promise((resolve) => setImmediate(resolve));
}

test('Step 12: single heading, one row per agent, no Connect rows, no warnings for unsigned-in, and closing Sign-in panel polls to Signed in', async () => {
  const env = installStubDom();
  try {
    let agySignedIn = false;
    let pollCalls = 0;
    const signInClicks = [];
    const wizard = createGuidedSetup({
      loadHelpers: async () => [
        { id: 'claude-code', label: 'Claude Code', state: 'not_installed', found: false, catalogId: 'claude-code', autoInstall: true },
        { id: 'codex', label: 'Codex', state: 'not_installed', found: false, catalogId: 'codex', autoInstall: true },
        { id: 'agy', label: 'Antigravity', state: 'not_installed', found: false, catalogId: 'agy', autoInstall: true },
      ],
      loadSkills: async () => [],
      getKeybindings: () => ({}),
      getCurrentThemeId: () => 'default-dark',
      previewTheme: () => {},
      saveTheme: async () => {},
      installHelper: async () => ({ ok: true }),
      signInAgent: async (agent) => {
        signInClicks.push(agent.id);
        return agent.id === 'agy'
          ? { ok: true, mode: 'terminal', commandText: 'agy login' }
          : { ok: true, mode: 'browser', commandText: `${agent.id} login` };
      },
      pollAgentSignInStatuses: async () => {
        pollCalls += 1;
        return [
          { id: 'claude-code', label: 'Claude Code', installed: true, signInState: 'sign_in_needed', signIn: { login: ['auth', 'login'], status: ['auth', 'status'] } },
          { id: 'codex', label: 'Codex', installed: true, signInState: 'signed_in', signIn: { login: ['login'], status: ['login', 'status'] } },
          { id: 'agy', label: 'Antigravity', installed: true, signInState: agySignedIn ? 'signed_in' : 'sign_in_needed', signIn: { status: ['login', '--status'] } },
        ];
      },
      signInPollMs: 25,
      addChatProfile: async () => {},
      saveRouting: async () => {},
      installSkill: async () => {},
      onOpenProject: () => {},
    });

    await wizard.open();
    const dlg = env.doc.getElementById('guided-setup-dialog');
    const clickButton = (text) => {
      const btn = dlg.querySelectorAll('button').find((b) => b.textContent === text);
      assert.ok(btn, `Expected button "${text}"`);
      btn.click();
    };
    clickButton('Next'); // project -> helpers
    // Tick all 3 agents on helpers step
    for (const box of dlg.querySelectorAll('input')) {
      if (box.type === 'checkbox' && !box.checked) {
        box.checked = true;
        for (const fn of box._listeners.get('change') || []) fn({ target: box });
      }
    }
    // Untick custom helper checkbox (last one)
    const checkboxes = dlg.querySelectorAll('input').filter((i) => i.type === 'checkbox');
    const customBox = checkboxes[checkboxes.length - 1];
    customBox.checked = false;
    for (const fn of customBox._listeners.get('change') || []) fn({ target: customBox });

    clickButton('Next'); // chats
    clickButton('No');
    clickButton('Next'); // workflows
    clickButton('No thanks');
    clickButton('Next'); // roles
    clickButton('No');
    clickButton('Next'); // routing
    clickButton("No, I'll do it myself");
    clickButton('Next'); // skills
    clickButton('Next'); // handoffs
    clickButton('Next'); // shortcuts
    clickButton('Next'); // theme
    clickButton('Next'); // layout
    clickButton('Next'); // review
    clickButton('Set it up');
    await flushMicrotasks();

    // 1. Single heading line — no duplicate "Here's what I'll set up" + "Setting things up for you..."
    const titleEl = dlg.querySelector('#guided-setup-title');
    assert.equal(titleEl.textContent, WIZARD_COPY.applyHeading);
    assert.ok(!dlg.textContent.includes("Here's what I'll set up"), 'Old review heading must be replaced');
    assert.ok(!dlg.textContent.includes('Setting things up for you'), 'Duplicate sub-heading must not exist');

    // 2. Exactly ONE row per agent, ZERO "Connect ..." rows, ZERO warning rows for unsigned-in agents
    const rows = dlg.querySelectorAll('.guided-setup-progress-row');
    const labels = rows.map((r) => r.querySelector('.guided-setup-progress-label')?.textContent);
    assert.deepEqual(labels.filter((l) => ['Claude Code', 'Codex', 'Antigravity'].includes(l)), ['Claude Code', 'Codex', 'Antigravity']);
    assert.equal(labels.some((l) => /^Connect\b/i.test(l || '')), false, 'Must NEVER render Connect rows in Step 12');
    assert.equal(rows.some((r) => r.classList.contains('is-failed') || r.classList.contains('is-pending')), false, 'Unsigned-in agents must not have warning styling');
    assert.ok(dlg.textContent.includes("You're all set!"), 'No failure warning when automatic installs succeeded');

    // 3. Closing Sign-in panel appears after automatic rows finish, with NO manual confirmation buttons
    const signInPanel = dlg.querySelector('.guided-setup-signin-panel');
    assert.ok(signInPanel && !signInPanel.hidden, 'Closing Sign in to your agents panel must be visible');
    assert.ok(signInPanel.textContent.includes('Sign in to your agents'));
    assert.equal(signInPanel.querySelectorAll('button').some((b) => /I've signed in|Check again/i.test(b.textContent)), false, 'No manual confirmation buttons');
    assert.equal(signInPanel.querySelectorAll('button').filter((b) => b.textContent === "I'll do this later").length, 1, 'Exactly one skip button for all agents');

    // 4. Click Antigravity Sign in -> visibly changes state with terminal-pane copy (never browser wait)
    const agyRow = signInPanel.querySelectorAll('.guided-setup-signin-row').find((r) => r.dataset.agentId === 'agy');
    const agyBtn = agyRow.querySelector('button');
    agyBtn.click();
    await flushMicrotasks();
    assert.deepEqual(signInClicks, ['agy']);
    assert.ok(signInPanel.textContent.includes('Antigravity signs in inside the terminal pane that just opened.'));
    assert.ok(!/browser/i.test(agyRow.textContent), 'Antigravity row must never claim a browser opened');

    // 5. Polling ticks Antigravity pill to Signed in automatically without any user click
    agySignedIn = true;
    await new Promise((r) => setTimeout(r, 60));
    assert.ok(pollCalls >= 2, 'Status polling must run automatically');
    const agyRowAfter = signInPanel.querySelectorAll('.guided-setup-signin-row').find((r) => r.dataset.agentId === 'agy');
    assert.equal(agyRowAfter.querySelector('.guided-setup-signin-pill')?.textContent, 'Signed in');
    assert.equal(agyRowAfter.querySelector('button'), null, 'Sign in button hides once Signed in');

    // 6. Single "I'll do this later" button hides the sign-in panel cleanly with zero warnings
    const laterBtn = signInPanel.querySelectorAll('button').find((b) => b.textContent === "I'll do this later");
    laterBtn.click();
    assert.equal(signInPanel.hidden, true);

    wizard.close();
  } finally {
    env.restore();
  }
});

test('Antigravity root-cause regressions: stderr help text, terminal-pane agy login, and failed install Try again visibly updates state', async () => {
  // 1. fingerprintAgent reads stderr when --help writes to stderr (exact agy.exe behavior)
  const fp = await fingerprintAgent('agy', {
    resolver: () => ({ command: 'fake-agy', prefixArgs: [] }),
    launcher: async (_cmd, args) => {
      if (args.includes('--version')) return { code: 0, stdout: '1.5.31\n', stderr: '' };
      if (args.includes('--help')) return { code: 0, stdout: '', stderr: 'Usage of agy:\n  login  Sign in to your account\n' };
      return { code: 0, stdout: '', stderr: '' };
    },
  });
  assert.equal(fp.version, '1.5.31');
  assert.ok(fp.helpText.includes('Usage of agy:'), 'Must read stderr help text when stdout is empty');

  // 2. control.mjs agents.signIn: agy opens visible terminal running `agy login` (submit: true); codex/claude launch browser flow
  await withTempDir('jk-agy-signin-mode-', async (dir) => {
    const prevMux = process.env.MUX_HOME;
    process.env.MUX_HOME = dir;
    const store = openStore(path.join(dir, 'workspace.db'));
    const terminalCalls = [];
    const launchedCmds = [];
    const control = createControl({
      root: dir,
      stateDirectory: dir,
      base: store,
      openSignInTerminal: async (opts) => {
        terminalCalls.push(opts);
        return { id: 'term-1' };
      },
      adapters: {
        discoverProviders: async () => [],
        resolveProviderCommand: (providerId, reg) => ({ command: `fake-${reg?.binaryFor?.(providerId) || providerId}`, prefixArgs: [], installed: true, error: null }),
        launch: async (cmd, args) => {
          launchedCmds.push({ cmd, args });
          return { code: 0, stdout: '', stderr: '' };
        },
      },
    });
    try {
      const agyRes = await control.handle('agents.signIn', { id: 'agy' });
      assert.equal(agyRes.ok, true);
      assert.equal(agyRes.mode, 'terminal');
      assert.equal(agyRes.commandText, 'agy login');
      assert.deepEqual(terminalCalls, [{ commandText: 'agy login', submit: true }]);

      const codexRes = await control.handle('agents.signIn', { id: 'codex' });
      assert.equal(codexRes.ok, true);
      assert.equal(codexRes.mode, 'browser');
      assert.ok(launchedCmds.some((c) => c.cmd === 'fake-codex' && c.args.includes('login')));
    } finally {
      await control.close();
      store.close();
      if (prevMux === undefined) delete process.env.MUX_HOME;
      else process.env.MUX_HOME = prevMux;
    }
  });

  // 3. Failed Antigravity install row: Try again visibly changes state and resolves to Installed
  const env = installStubDom();
  try {
    let attempts = 0;
    const wizard = createGuidedSetup({
      loadHelpers: async () => [{ id: 'agy', label: 'Antigravity', state: 'not_installed', found: false, catalogId: 'agy', autoInstall: true }],
      loadSkills: async () => [],
      getKeybindings: () => ({}),
      getCurrentThemeId: () => 'default-dark',
      previewTheme: () => {},
      saveTheme: async () => {},
      installHelper: async () => {
        attempts += 1;
        if (attempts === 1) return { ok: false, message: 'Download interrupted.' };
        return { ok: true };
      },
      pollAgentSignInStatuses: async () => [],
      addChatProfile: async () => {},
      saveRouting: async () => {},
      installSkill: async () => {},
      onOpenProject: () => {},
    });
    await wizard.open();
    const dlg = env.doc.getElementById('guided-setup-dialog');
    const clickButton = (text) => {
      const btn = dlg.querySelectorAll('button').find((b) => b.textContent === text);
      assert.ok(btn, `Expected button "${text}"`);
      btn.click();
    };
    clickButton('Next'); // project -> helpers
    const agyBox = dlg.querySelectorAll('input').find((i) => i.type === 'checkbox');
    agyBox.checked = true;
    for (const fn of agyBox._listeners.get('change') || []) fn({ target: agyBox });
    clickButton('Next'); // chats
    clickButton('No');
    clickButton('Next'); // workflows
    clickButton('No thanks');
    clickButton('Next'); // roles
    clickButton('No');
    clickButton('Next'); // routing
    clickButton("No, I'll do it myself");
    clickButton('Next'); // skills
    clickButton('Next'); // handoffs
    clickButton('Next'); // shortcuts
    clickButton('Next'); // theme
    clickButton('Next'); // layout
    clickButton('Next'); // review
    clickButton('Set it up');
    await flushMicrotasks();

    assert.ok(dlg.textContent.includes('Almost there: 1 thing needs attention'));
    const tryAgainBtn = dlg.querySelectorAll('button').find((b) => b.textContent === 'Try again');
    assert.ok(tryAgainBtn);
    tryAgainBtn.click();
    await flushMicrotasks();
    assert.equal(attempts, 2);
    assert.ok(dlg.textContent.includes("You're all set!"), 'Try again must visibly transition failed install to done');
    wizard.close();
  } finally {
    env.restore();
  }
});

test('Git/install auto-advance: detects within ~15s window without Check again, fallback appears only after ~15s', async () => {
  // 1. Pure pollUntilDetected with fake clock/timer: succeeds on 3rd check within 15s
  let fakeNow = 1000;
  let checks = 0;
  const okRes = await pollUntilDetected(async () => {
    checks += 1;
    return checks >= 3 ? { available: true, version: '2.47.0' } : { available: false };
  }, {
    windowMs: 15_000,
    intervalMs: 1_500,
    now: () => fakeNow,
    wait: async (ms) => { fakeNow += ms; },
  });
  assert.equal(okRes.detected, true);
  assert.equal(checks, 3);
  assert.ok(fakeNow - 1000 < 15_000);

  // 2. Pure pollUntilDetected: stops after 15s when never found
  fakeNow = 1000;
  let failChecks = 0;
  const failRes = await pollUntilDetected(async () => {
    failChecks += 1;
    return { available: false };
  }, {
    windowMs: 15_000,
    intervalMs: 1_500,
    now: () => fakeNow,
    wait: async (ms) => { fakeNow += ms; },
  });
  assert.equal(failRes.detected, false);
  assert.equal(fakeNow - 1000, 15_000);
  assert.ok(failChecks >= 10);

  // 3. Wizard Git step: NO "Check again" button; auto-advances on detection; fallback only after window expires
  const env = installStubDom();
  try {
    let gitChecks = 0;
    const wizard = createGuidedSetup({
      loadHelpers: async () => [],
      loadSkills: async () => [],
      loadGitStatus: async () => ({ available: false }),
      installGit: async () => ({ available: false }),
      recheckGit: async () => {
        gitChecks += 1;
        return { available: gitChecks >= 2, version: '2.47.0' };
      },
      installRecheckWindowMs: 60,
      installRecheckIntervalMs: 15,
      autoAdvanceDelayMs: 0,
      getKeybindings: () => ({}),
      getCurrentThemeId: () => 'default-dark',
      previewTheme: () => {},
      saveTheme: async () => {},
      addChatProfile: async () => {},
      saveRouting: async () => {},
      installSkill: async () => {},
      onOpenProject: () => {},
    });
    await wizard.open();
    const dlg = env.doc.getElementById('guided-setup-dialog');
    dlg.querySelectorAll('button').find((b) => b.textContent === 'Next').click(); // project -> git
    assert.equal(dlg.querySelectorAll('button').some((b) => b.textContent === 'Check again'), false, 'Git step must not have Check again button');
    const installBtn = dlg.querySelectorAll('button').find((b) => b.textContent === 'Install Git');
    installBtn.click();
    await new Promise((r) => setTimeout(r, 80));
    // Auto-advanced from Git step to Step 2 ("Which AI helpers will you use?")
    assert.ok(dlg.textContent.includes('Which AI helpers will you use?'), 'Git step must auto-advance after detection');
    wizard.close();

    // Now test fallback appearing only after recheck window expires
    const wizardFail = createGuidedSetup({
      loadHelpers: async () => [],
      loadSkills: async () => [],
      loadGitStatus: async () => ({ available: false }),
      installGit: async () => ({ available: false }),
      recheckGit: async () => ({ available: false }),
      installRecheckWindowMs: 40,
      installRecheckIntervalMs: 15,
      getKeybindings: () => ({}),
      getCurrentThemeId: () => 'default-dark',
      previewTheme: () => {},
      saveTheme: async () => {},
      addChatProfile: async () => {},
      saveRouting: async () => {},
      installSkill: async () => {},
      onOpenProject: () => {},
    });
    await wizardFail.open();
    const dlg2 = env.doc.getElementById('guided-setup-dialog');
    dlg2.querySelectorAll('button').find((b) => b.textContent === 'Next').click(); // project -> git
    assert.ok(!dlg2.textContent.includes(GIT_NOT_FOUND_FALLBACK_PREFIX), 'Fallback must not show before window expires');
    dlg2.querySelectorAll('button').find((b) => b.textContent === 'Install Git').click();
    await new Promise((r) => setTimeout(r, 90));
    assert.ok(dlg2.textContent.includes(GIT_NOT_FOUND_FALLBACK_PREFIX), 'Fallback must appear after recheck window expires');
    assert.ok(dlg2.textContent.includes('click here.'));
    wizardFail.close();
  } finally {
    env.restore();
  }
});
