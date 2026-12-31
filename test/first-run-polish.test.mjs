import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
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

test('Default theme and chroma: fresh profile is Default Dark with no CRT green, saved CRT is preserved, and icon defaults match', async () => {
  assert.equal(DEFAULT_THEME_ID, 'default-dark');
  assert.equal(DEFAULT_LOGO_CHROMA, '#68b8ff');
  assert.equal(DEFAULT_THEME, 'default-dark');
  assert.equal(DEFAULT_CHROMA, '#68b8ff');
  assert.equal(DEFAULT_WELL, '#0c0e12');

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
