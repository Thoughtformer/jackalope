import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createControl } from '../src/control.mjs';
import { openStore } from '../src/store.mjs';
import { loadAgentCatalog, probeAgentSignInStatus } from '../src/onboard.mjs';
import {
  DEFAULT_CHROMA,
  DEFAULT_THEME,
  DEFAULT_WELL,
  generateThemedIcoBytes,
  themedIconFilename,
  writeThemedIcon,
} from '../src/themed-icon.mjs';
import {
  DEFAULT_LOGO_CHROMA,
  DEFAULT_THEME_ID,
  createThemeEditor,
  normalizeTheme,
  presets,
} from '../public/theme-editor.mjs';
import {
  PROGRESS_BAR_HEIGHT_PX,
  PROGRESS_MASCOT_SIZE_PX,
  SKILLS_NO_AGENT_NOTE,
  canShowSkillsChoice,
  computeMascotProgress,
  createInitialWizardState,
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

/**
 * Minimal stub DOM sufficient to drive createGuidedSetup and createThemeEditor
 * in pure Node without launching a browser.
 */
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
    if (sel.startsWith('.')) {
      return el.classList.contains(sel.slice(1));
    }
    if (sel.startsWith('#')) {
      return el.id === sel.slice(1);
    }
    if (sel.includes('[')) {
      const [tagPart, rest] = sel.split('[');
      if (tagPart && el.tagName !== tagPart.toUpperCase()) return false;
      const attr = rest.replace(/\]$/, '');
      const [k, rawV] = attr.split('=');
      if (rawV !== undefined) {
        const expected = rawV.replace(/^"|"$/g, '');
        if (k === 'value') return el.value === expected;
        return el.getAttribute(k) === expected;
      }
      return el.hasAttribute(k);
    }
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

test('Skills step: 0 agents shows plain note and no Yes/No, 1 agent shows list, and updates live on agents-changed', async () => {
  assert.equal(canShowSkillsChoice([], [{ name: 's1' }]), false);
  assert.equal(canShowSkillsChoice([{ id: 'codex', found: false }], [{ name: 's1' }]), false);
  assert.equal(canShowSkillsChoice([{ id: 'codex', found: true }], []), false);
  assert.equal(canShowSkillsChoice([{ id: 'codex', found: true }], [{ name: 's1' }]), true);

  const env = installStubDom();
  try {
    let helpers = [{ id: 'codex', label: 'Codex', state: 'not_installed', found: false }];
    let skills = [];
    const wizard = createGuidedSetup({
      loadHelpers: async () => helpers,
      loadSkills: async () => skills,
      getKeybindings: () => ({}),
      getCurrentThemeId: () => DEFAULT_THEME_ID,
      previewTheme: () => {},
      saveTheme: async () => {},
      addChatProfile: async () => {},
      saveRouting: async () => {},
      installSkill: async () => {},
      onOpenProject: () => {},
    });

    await wizard.open();
    const dlg = env.doc.getElementById('guided-setup-dialog');
    assert.ok(dlg);

    // Navigate from step 0 (helpers) -> step 5 (skills):
    // 0: helpers -> Next -> 1: chats (pick No) -> Next -> 2: workflows (pick No) -> Next
    // -> 3: roles (pick No) -> Next -> 4: routing (pick No) -> Next -> 5: skills
    const clickButton = (text) => {
      const btn = dlg.querySelectorAll('button').find((b) => b.textContent === text);
      assert.ok(btn, `Expected button "${text}"`);
      btn.click();
    };
    clickButton('Next'); // project -> helpers
    clickButton('Next'); // -> chats
    clickButton('No');
    clickButton('Next'); // -> workflows
    clickButton('No thanks');
    clickButton('Next'); // -> roles
    clickButton('No');
    clickButton('Next'); // -> routing
    clickButton("No, I'll do it myself");
    clickButton('Next'); // -> skills

    // With 0 agents: plain note, NO Yes/No choice buttons, Next is enabled
    assert.ok(dlg.textContent.includes(SKILLS_NO_AGENT_NOTE), 'Must show plain Library > Skills note when 0 agents');
    assert.equal(dlg.querySelectorAll('.guided-setup-choice').length, 0, 'Must NOT render Yes/No buttons when 0 agents');
    const nextBtn0 = dlg.querySelectorAll('button').find((b) => b.textContent === 'Next');
    assert.equal(nextBtn0.disabled, false, 'Next must be enabled on 0-agent Skills note');

    // Live update via jackalope:agents-changed: 1 agent installed + skills available
    helpers = [{ id: 'codex', label: 'Codex', state: 'ready', found: true, available: true }];
    skills = [{ name: 'verify-first', source: 'Library', summary: 'Check work first' }];
    env.win.dispatchEvent(new CustomEvent('jackalope:agents-changed', { detail: { hasAgent: true } }));
    await flushMicrotasks();

    assert.equal(dlg.querySelectorAll('.guided-setup-choice').length, 2, 'Must show Yes/No choice once an agent can list skills');
    assert.ok(!dlg.textContent.includes(SKILLS_NO_AGENT_NOTE), 'No-agent note must disappear once an agent is detected');
    clickButton('Yes, show me a few');
    assert.ok(dlg.textContent.includes('verify-first'), 'Must render real skill list when Yes is picked');

    // Back/Next still works
    clickButton('Next');
    assert.ok(dlg.textContent.includes('Passing work between helpers'), 'Next after Skills must advance to Handoffs');
    clickButton('Back');
    assert.ok(dlg.textContent.includes('Want to add some skills?'), 'Back from Handoffs must return to Skills');

    wizard.close();
  } finally {
    env.restore();
  }
});

test('Default theme and chroma: fresh profile is Default Dark with no CRT green, saved CRT is preserved, and icon defaults match', async () => {
  assert.equal(DEFAULT_THEME_ID, 'default-dark');
  assert.equal(DEFAULT_LOGO_CHROMA, '#68b8ff');
  assert.equal(DEFAULT_THEME, 'default-dark');
  assert.equal(DEFAULT_CHROMA, '#68b8ff');
  assert.equal(DEFAULT_WELL, '#0c0e12');

  const initialWizard = createInitialWizardState();
  assert.equal(initialWizard.initialThemeId, 'default-dark');
  assert.equal(initialWizard.selectedThemeId, 'default-dark');

  const normalizedEmpty = normalizeTheme({ colors: {} });
  assert.equal(normalizedEmpty.colors.background, presets['default-dark'].colors.background);
  assert.equal(normalizedEmpty.logo, '#68b8ff');

  // Theme editor: fresh profile (no saved settings) vs saved green-crt profile
  const env = installStubDom();
  try {
    let lastChroma = '';
    const editor = createThemeEditor({
      item: (tag, text, cls) => {
        const node = env.doc.createElement(tag);
        if (text) node.textContent = text;
        if (cls) node.className = cls;
        return node;
      },
      button: (label, onClick) => {
        const b = env.doc.createElement('button');
        b.textContent = label;
        b.addEventListener('click', onClick);
        return b;
      },
      pick: async () => null,
      post: async () => {},
      tell: () => {},
      setLogoChroma: async (c) => { lastChroma = c; },
      syncTerminalTheme: () => {},
    });

    await editor.load(null);
    assert.equal(editor.getCurrentThemeId(), 'default-dark');
    assert.equal(env.doc.documentElement.dataset.theme, 'default-dark');
    assert.equal(lastChroma, '#68b8ff');

    // Saved green-crt setting must be preserved verbatim
    await editor.load({
      selected: 'green-crt',
      colors: { ...presets['green-crt'].colors },
      logo: '#46ff7c',
    });
    assert.equal(editor.getCurrentThemeId(), 'green-crt');
    assert.equal(env.doc.documentElement.dataset.theme, 'green-crt');
    assert.equal(lastChroma, '#46ff7c');
  } finally {
    env.restore();
  }

  // First-paint HTML/CSS defaults must not flash CRT green
  const styleCss = await fs.readFile(path.resolve('public/style.css'), 'utf8');
  const rootBlock = styleCss.slice(0, styleCss.indexOf('}') + 1);
  assert.ok(rootBlock.includes('--background: #111318;'), ':root background must be default-dark');
  assert.ok(rootBlock.includes('--phosphor: #68b8ff;'), ':root phosphor must be default-dark');
  assert.ok(!rootBlock.includes('#46ff7c'), ':root must not default to CRT green');

  const indexHtml = await fs.readFile(path.resolve('public/index.html'), 'utf8');
  assert.ok(indexHtml.includes('data-theme="default-dark"'), 'index.html must start in default-dark');
  assert.ok(indexHtml.includes('content="#111318"'), 'index.html theme-color must match default-dark');

  // Themed icon generator default output matches default-dark
  await withTempDir('jk-default-icon-', async (dir) => {
    const defaultIco = generateThemedIcoBytes();
    const explicitDark = generateThemedIcoBytes({ theme: 'default-dark', chroma: '#68b8ff', well: '#0c0e12' });
    assert.equal(Buffer.compare(defaultIco, explicitDark), 0, 'Default icon bytes must match default-dark');
    assert.equal(themedIconFilename(), 'default-dark-68b8ff.ico');
    const written = writeThemedIcon({ baseDir: dir });
    assert.equal(written.theme, 'default-dark');
    assert.equal(written.chroma, '#68b8ff');
    assert.equal(written.well, '#0c0e12');
    assert.equal(path.basename(written.icoPath), 'default-dark-68b8ff.ico');
  });

  // C# ThemedIcon defaults match default-dark
  const cs = await fs.readFile(path.resolve('desktop/ThemedIcon.cs'), 'utf8');
  assert.ok(cs.includes('DefaultTheme = "default-dark"'));
  assert.ok(cs.includes('DefaultChroma = "#68b8ff"'));
  assert.ok(cs.includes('DefaultWell = "#0c0e12"'));
});

test('Antigravity connect step: never renders browser-wait, uses terminal-pane copy, and Try again always changes visible state', async () => {
  // 1. Catalog uses documented `agy login --status` and has no browser login command
  const { entries } = await loadAgentCatalog();
  const agy = entries.find((e) => e.id === 'agy');
  assert.ok(agy);
  assert.deepEqual(agy.signIn, { status: ['login', '--status'] });

  // 2. probeAgentSignInStatus uses `agy login --status`
  const probedSignedOut = await probeAgentSignInStatus(agy, { command: 'fake-agy', prefixArgs: [] }, {
    launcher: async (_cmd, args) => {
      assert.deepEqual(args, ['login', '--status']);
      return { code: 1, stdout: '', stderr: '' };
    },
  });
  assert.equal(probedSignedOut.signInState, 'sign_in_needed');

  // 3. onboardAgent + control.mjs emit signInMode: 'terminal' and never browser-wait; restartIfRunning replaces stale connect run
  await withTempDir('jk-agy-connect-', async (dir) => {
    const prevMux = process.env.MUX_HOME;
    process.env.MUX_HOME = dir;
    const store = openStore(path.join(dir, 'workspace.db'));
    let agySignedIn = false;
    const openedTerminals = [];
    const control = createControl({
      root: dir,
      stateDirectory: dir,
      base: store,
      openSignInTerminal: async ({ commandText }) => {
        openedTerminals.push(commandText);
        return { id: 'term-agy-1' };
      },
      adapters: {
        logsDir: path.join(dir, 'logs'),
        discoverProviders: async () => [],
        pollIntervalMs: 30,
        resolveProviderCommand: () => ({ command: 'fake-agy', prefixArgs: [], installed: true, error: null }),
        launch: async (_cmd, args) => {
          if (args.includes('--status')) return { code: agySignedIn ? 0 : 1, stdout: '', stderr: '' };
          if (args.includes('--version')) return { code: 0, stdout: 'agy 1.6.0\n', stderr: '' };
          if (args.includes('--help')) return { code: 0, stdout: 'Usage of agy.exe\nlogin\n', stderr: '' };
          return { code: 0, stdout: '', stderr: '' };
        },
        runProvider: async () => ({ ok: true, text: 'ONBOARD-OK' }),
      },
    });
    try {
      const run1 = await control.handle('agents.add.start', {
        consent: true,
        catalogId: 'agy',
        mode: 'connect-only',
        restartIfRunning: true,
      });
      let status1;
      for (let i = 0; i < 40; i += 1) {
        status1 = await control.handle('agents.add.status', { runId: run1.runId });
        if (status1.waitingForUser) break;
        await new Promise((r) => setTimeout(r, 15));
      }
      assert.equal(status1.waitingForUser, true);
      assert.equal(status1.signInMode, 'terminal');
      assert.ok(!/browser/i.test(status1.phaseLabel), `phaseLabel must never mention browser, got: ${status1.phaseLabel}`);
      assert.ok(!/browser/i.test(status1.message), `message must never mention browser, got: ${status1.message}`);

      // Clicking "Open it now" calls reopenSignIn -> opens visible terminal pane running agy
      const reopenRes = await control.handle('agents.add.reopenSignIn', { runId: run1.runId });
      assert.equal(reopenRes.ok, true);
      assert.deepEqual(openedTerminals, ['agy']);

      // Try again with restartIfRunning: true starts a fresh run instead of attaching to the old run
      const run2 = await control.handle('agents.add.start', {
        consent: true,
        catalogId: 'agy',
        mode: 'connect-only',
        restartIfRunning: true,
      });
      assert.notEqual(run2.runId, run1.runId, 'Try again must start a fresh connect run');
      await control.handle('agents.add.cancel', { runId: run2.runId });
    } finally {
      await control.close();
      store.close();
      if (prevMux === undefined) delete process.env.MUX_HOME;
      else process.env.MUX_HOME = prevMux;
    }
  });

  // 4. Wizard UI: Antigravity connect step shows terminal-pane copy, Open it now, Continue I'll do it later, and Try again visibly changes state
  const env = installStubDom();
  try {
    let connectAttempts = 0;
    let openNowCalls = 0;
    const wizard = createGuidedSetup({
      loadHelpers: async () => [{ id: 'agy', label: 'Antigravity', state: 'installed', found: true, catalogId: 'agy', autoInstall: true }],
      loadSkills: async () => [],
      getKeybindings: () => ({}),
      getCurrentThemeId: () => DEFAULT_THEME_ID,
      previewTheme: () => {},
      saveTheme: async () => {},
      installHelper: async () => ({ ok: true }),
      connectHelper: async (helper, onSignInPrompt) => {
        connectAttempts += 1;
        if (connectAttempts === 1) {
          return new Promise((resolve) => {
            onSignInPrompt({
              label: helper.label,
              signInMode: 'terminal',
              onReopen: () => { openNowCalls += 1; },
              onConfirm: async () => resolve({ ok: true }),
              onLater: () => resolve({ ok: false, pending: true, message: `${helper.label} signs in the first time you open it in a terminal pane.` }),
            });
          });
        }
        return { ok: true };
      },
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
    // Step through to Review & click "Set it up"
    clickButton('Next'); // project -> helpers
    clickButton('Next'); // chats
    clickButton('No');
    clickButton('Next'); // workflows
    clickButton('No thanks');
    clickButton('Next'); // roles
    clickButton('No');
    clickButton('Next'); // routing
    clickButton("No, I'll do it myself");
    clickButton('Next'); // skills (0 skills -> note only)
    clickButton('Next'); // handoffs
    clickButton('Next'); // shortcuts
    clickButton('Next'); // theme
    clickButton('Next'); // layout
    clickButton('Next'); // review
    clickButton('Set it up');
    await flushMicrotasks();

    // Verify Antigravity sign-in box copy and buttons (NO browser-wait text!)
    assert.ok(dlg.textContent.includes('Antigravity signs in the first time you open it in a terminal pane.'));
    assert.ok(!/page opened in your browser/i.test(dlg.textContent), 'Must NEVER show browser-wait message for Antigravity');
    clickButton('Open it now');
    assert.equal(openNowCalls, 1, 'Open it now must open terminal pane');

    // Click "Continue, I'll do it later" -> finishes with 1 item needing attention
    clickButton("Continue, I'll do it later");
    await flushMicrotasks();
    assert.ok(dlg.textContent.includes('Almost there: 1 thing needs attention'));

    // Click "Try again" -> visibly retries and transitions to Done ("You're all set!")
    const tryAgainBtn = dlg.querySelectorAll('button').find((b) => b.textContent === 'Try again');
    assert.ok(tryAgainBtn, 'Try again button must be present');
    tryAgainBtn.click();
    await flushMicrotasks();
    assert.equal(connectAttempts, 2, 'Try again must invoke connectHelper a second time');
    assert.ok(dlg.textContent.includes("You're all set!"), 'Visible state must update to Done after successful retry');

    wizard.close();
  } finally {
    env.restore();
  }
});

test('Progress bar height fits sprite and CSS defines stepped mascot animation + reduced motion', async () => {
  assert.ok(PROGRESS_BAR_HEIGHT_PX >= PROGRESS_MASCOT_SIZE_PX + 4, 'Bar height constant must fit sprite + border without clipping');
  const styleCss = await fs.readFile(path.resolve('public/style.css'), 'utf8');
  assert.match(styleCss, /\.guided-setup-progress-track\s*\{[^}]*height:\s*28px;/, 'Progress track must be 28px tall');
  assert.ok(styleCss.includes("url('/assets/jackalope-run-sheet.png')"), 'Must use existing jackalope-run-sheet.png');
  assert.ok(styleCss.includes('@keyframes guided-setup-mascot-run'), 'Must define mascot run keyframes');
  assert.match(styleCss, /guided-setup-mascot-run\s+[\d.]+s\s+steps\(4\)\s+infinite/, 'Must use stepped 4-frame animation');
  assert.match(styleCss, /@media\s*\(prefers-reduced-motion:\s*reduce\)\s*\{[^}]*\.guided-setup-mascot[^}]*animation:\s*none;/s, 'Must show still frame under prefers-reduced-motion');

  const at0 = computeMascotProgress({ completed: 0, total: 4, barWidthPx: 240, spriteWidthPx: PROGRESS_MASCOT_SIZE_PX });
  const at100 = computeMascotProgress({ completed: 4, total: 4, barWidthPx: 240, spriteWidthPx: PROGRESS_MASCOT_SIZE_PX });
  const indet = computeMascotProgress({ completed: 1, total: 4, indeterminate: true, barWidthPx: 240, spriteWidthPx: PROGRESS_MASCOT_SIZE_PX });
  assert.equal(at0.leftPx, 0);
  assert.equal(at100.leftPx, 240 - PROGRESS_MASCOT_SIZE_PX);
  assert.equal(indet.mode, 'indeterminate');
});

test('Helpers step: muse.ai Connect is shown without starting, and cancel aborts', async () => {
  const env = installStubDom();
  try {
    let connects = 0;
    let signal;
    const wizard = createGuidedSetup({
      loadHelpers: async () => [{ id: 'muse-cli', label: 'muse.ai', state: 'installed', autoInstall: true }],
      loadSkills: async () => [],
      getKeybindings: () => ({}),
      getCurrentThemeId: () => DEFAULT_THEME_ID,
      previewTheme: () => {},
      saveTheme: async () => {},
      addChatProfile: async () => {},
      saveRouting: async () => {},
      installSkill: async () => {},
      onOpenProject: () => {},
      connectHelper: (_helper, opts) => {
        connects += 1;
        signal = opts.signal;
        return new Promise((resolve) => {
          signal.addEventListener('abort', () => resolve({ ok: false }), { once: true });
        });
      },
    });
    await wizard.open();
    const dlg = env.doc.getElementById('guided-setup-dialog');
    const findBtn = (text) => dlg.querySelectorAll('button').find((b) => b.textContent === text);
    findBtn('Next').click();
    assert.ok(findBtn('Connect'));
    assert.ok(env.doc.getElementById('guided-setup-dot'));
    assert.equal(connects, 0);
    findBtn('Connect').click();
    await flushMicrotasks();
    assert.equal(connects, 1);
    findBtn('Cancel connection').click();
    assert.equal(signal.aborted, true);
    wizard.close();
  } finally {
    env.restore();
  }
});

test('herdr-core step is skippable and offers download plus Check again', async () => {
  const env = installStubDom();
  try {
    let opened = 0;
    let checks = 0;
    const wizard = createGuidedSetup({
      loadHelpers: async () => [],
      loadSkills: async () => [],
      loadHcStatus: async () => ({ available: false }),
      recheckHc: async () => {
        checks += 1;
        return { available: false };
      },
      openHcUpdates: () => { opened += 1; },
      getKeybindings: () => ({}),
      getCurrentThemeId: () => DEFAULT_THEME_ID,
      previewTheme: () => {},
      saveTheme: async () => {},
      addChatProfile: async () => {},
      saveRouting: async () => {},
      installSkill: async () => {},
      onOpenProject: () => {},
    });
    await wizard.open();
    const dlg = env.doc.getElementById('guided-setup-dialog');
    const findBtn = (text) => dlg.querySelectorAll('button').find((b) => b.textContent === text);
    findBtn('Next').click();
    assert.ok(dlg.textContent.includes('cannot talk to each other'));
    assert.ok(dlg.textContent.includes('shells are limited'));
    findBtn('Open download page').click();
    assert.equal(opened, 1);
    findBtn('Check again').click();
    await new Promise((r) => setImmediate(r));
    assert.equal(checks, 1);
    findBtn('Next').click();
    assert.ok(dlg.textContent.includes('Which AI helpers will you use?'));
    wizard.close();
  } finally {
    env.restore();
  }
});
