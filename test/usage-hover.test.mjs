import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createUsageHelpers, createUsageAlertQueue } from '../public/app-helpers.mjs';
import * as alerts from '../public/alerts.mjs';

class FakeNode {
  constructor(tag, text = '', className = '') {
    this.tag = tag;
    this.textContent = text ?? '';
    this.className = className ?? '';
    this.children = [];
    this.dataset = {};
    this.title = '';
    this.attrs = {};
    this.parent = null;
    this.hidden = false;
    this.disabled = false;
    this.style = { props: {}, setProperty(k, v) { this.props[k] = v; } };
    this.classList = {
      toggle: (name, force) => {
        const parts = new Set(this.className.split(/\s+/).filter(Boolean));
        if (force) parts.add(name);
        else parts.delete(name);
        this.className = [...parts].join(' ');
      },
    };
  }
  append(...items) {
    for (const child of items) {
      if (child instanceof FakeNode) child.parent = this;
      this.children.push(child);
    }
  }
  replaceChildren(...items) {
    this.children = [];
    this.append(...items);
  }
  remove() {
    if (!this.parent) return;
    this.parent.children = this.parent.children.filter((c) => c !== this);
    this.parent = null;
  }
  setAttribute(k, v) { this.attrs[k] = v; }
  closest(sel) {
    const cls = sel.replace(/^\./, '');
    let cur = this;
    while (cur) {
      if (cur.className.split(/\s+/).includes(cls)) return cur;
      cur = cur.parent;
    }
    return null;
  }
  querySelectorAll(sel) {
    const cls = sel.replace(/^\./, '');
    const out = [];
    const walk = (node) => {
      for (const child of node.children) {
        if (!(child instanceof FakeNode)) continue;
        if (child.className.split(/\s+/).includes(cls)) out.push(child);
        walk(child);
      }
    };
    walk(this);
    return out;
  }
  querySelector(sel) { return this.querySelectorAll(sel)[0] ?? null; }
}

test('Dogie usage hover shows reset time like Accounts and refreshes when only resetAt changes', () => {
  const dogieList = new FakeNode('div');
  const actions = new FakeNode('div', '', 'dogie-actions');
  const row = new FakeNode('button', '', 'sidebar-row dogie-row');
  row.dataset.agentId = 'grok';
  actions.append(row);
  dogieList.append(actions);

  const firstReset = '2026-12-27T12:00:00Z';
  const secondReset = '2026-12-27T18:30:00Z';
  const weekReset = '2027-01-01T00:00:00Z';
  const entry = {
    providerId: 'grok',
    windows: [
      { durationMinutes: 1440, remainingPercent: 60, resetAt: firstReset },
      { durationMinutes: 10080, remainingPercent: 80, resetAt: weekReset },
    ],
  };

  const sandbox = {
    $: (id) => (id === 'dogie-list' ? dogieList : null),
    list: (v) => (Array.isArray(v) ? v : []),
    item: (tag, text, className) => new FakeNode(tag, text, className),
    state: { usage: [entry] },
    usageSettings: () => ({ showUnderAgent: true }),
    when: (value) => `AT(${value})`,
  };

  Object.assign(sandbox, createUsageHelpers(sandbox));

  sandbox.updateDogieUsage();
  assert.equal(sandbox.usageBar(null).textContent, '—');
  const accountsDayBar = sandbox.usageBar(60, { resetAt: firstReset, showPercent: true });
  const dogieUsage = row.querySelector('.dogie-usage');
  assert.ok(dogieUsage, 'dogie usage rendered');
  const dogieBars = dogieUsage.querySelectorAll('.usage-bar');
  assert.equal(dogieBars.length, 2);
  assert.equal(dogieBars[0].dataset.tip, accountsDayBar.dataset.tip);
  assert.match(dogieBars[0].dataset.tip, new RegExp(`Resets AT\\(${firstReset}\\)`));
  assert.match(dogieBars[1].dataset.tip, new RegExp(`Resets AT\\(${weekReset}\\)`));
  const firstSignature = dogieUsage.dataset.signature;

  // Update only resetAt, keeping percent unchanged.
  entry.windows[0].resetAt = secondReset;
  sandbox.updateDogieUsage();
  const refreshedUsage = row.querySelector('.dogie-usage');
  assert.notEqual(refreshedUsage.dataset.signature, firstSignature, 'signature changes when only resetAt changes');
  const refreshedBars = refreshedUsage.querySelectorAll('.usage-bar');
  assert.match(refreshedBars[0].dataset.tip, new RegExp(`Resets AT\\(${secondReset}\\)`));
});

test('quota alert for Antigravity (provider id gemini) plays Antigravity sound while Gemini CLI keeps Gemini sound', () => {
  assert.equal(typeof alerts.providerAlertAgentId, 'function', 'providerAlertAgentId should be exported');
  assert.equal(alerts.providerAlertAgentId('gemini'), 'agy');
  assert.equal(alerts.providerAlertAgentId('gemini-cli'), 'gemini');
  // Terminal alert agent IDs remain unchanged.
  assert.equal(alerts.alertAgentId('gemini'), 'gemini');
  assert.equal(alerts.alertAgentId('agy'), 'agy');

  const banner = new FakeNode('div');
  const fired = [];
  const sandbox = {
    $: (id) => (id === 'usage-alert' ? banner : null),
    item: (tag, text, className) => new FakeNode(tag, text, className),
    button: (text) => new FakeNode('button', text),
    pendingUsageAlerts: [],
    currentAlert: null,
    createUsageHandoff() {},
    alertAttention() {},
    alertAgentId: alerts.alertAgentId,
    providerAlertAgentId: alerts.providerAlertAgentId,
    alertController: { fireAlert: (type, el, agentId) => fired.push({ type, agentId }) },
  };
  const queue = createUsageAlertQueue({ ...sandbox, getAlertController: () => sandbox.alertController });

  queue.queueUsageAlerts([{ id: 'gemini', label: 'Google Antigravity', percent: 10 }]);
  queue.current = null;
  queue.queueUsageAlerts([{ id: 'gemini-cli', label: 'Gemini CLI', percent: 10 }]);

  assert.deepEqual(fired, [
    { type: 'quota', agentId: 'agy' },
    { type: 'quota', agentId: 'gemini' },
  ]);
  assert.notDeepEqual(alerts.agentSound('agy', 'quota'), alerts.agentSound('gemini', 'quota'));
});
