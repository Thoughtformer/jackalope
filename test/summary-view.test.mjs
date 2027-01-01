import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startWorkspace } from '../src/server.mjs';
import { browserSession, sleep } from '../src/test-browser.mjs';
import { agentColorKey, extractTerminalBullets, formatBulletDetail, formatBulletLine, isUnreadableReason } from '../public/pane-summary.mjs';
import { removeTemp } from './remove-temp.mjs';

test('pure summary formatting maps agent colours and describes actions in plain English without raw tool names', () => {
  assert.equal(agentColorKey('claude'), 'claude');
  assert.equal(agentColorKey('claude-code'), 'claude');
  assert.equal(agentColorKey('codex'), 'codex');
  assert.equal(agentColorKey('agy'), 'agy');
  assert.equal(agentColorKey('antigravity'), 'agy');
  assert.equal(agentColorKey('grok'), 'grok');
  assert.match(agentColorKey('muse'), /^theme-[0-3]$/);
  assert.match(agentColorKey('gemini'), /^theme-[0-3]$/);

  assert.equal(
    formatBulletLine({ kind: 'command', title: 'exec_command', detail: '{"cmd":"node --test test/forecast.test.mjs"}', state: 'running' }),
    'Running the tests',
  );
  assert.equal(
    formatBulletLine({ kind: 'command', title: 'Bash', detail: '{"command":"node --test test/forecast.test.mjs"}', output: 'ℹ pass 12\nℹ fail 0', state: 'done' }),
    'Ran the tests: all 12 passed',
  );
  assert.equal(
    formatBulletLine({ kind: 'edit', title: 'apply_patch', detail: '*** Update File: src/map/layers.mjs\n@@', state: 'done' }),
    'Edited layers.mjs',
  );
  assert.equal(
    formatBulletLine({ kind: 'edit', title: 'write_file', detail: '{"Path":"src/new.mjs"}', state: 'running' }),
    'Editing new.mjs',
  );
  assert.equal(
    formatBulletLine({ kind: 'read', title: 'grep_search', detail: '{"query":"stationId"}', state: 'done' }),
    'Searched for "stationId"',
  );
  assert.equal(
    formatBulletLine({ kind: 'tool', title: 'update_steps', detail: '{"steps":[]}', state: 'done' }),
    'Updated task steps',
  );
  assert.equal(
    formatBulletLine({ kind: 'task', title: 'invoke_subagent', detail: '{"Role":"Database Debugger"}', state: 'running' }),
    'Task: Database Debugger',
  );
  assert.equal(
    formatBulletLine({ kind: 'tool', title: 'mcp__sqlite__inspect_schema', detail: '{"path":"app.db"}', state: 'done' }),
    'Inspect schema app.db',
  );
  assert.equal(
    formatBulletLine({ kind: 'message', title: 'Message', detail: '## Summary\n**Cached** the station list and verified tests.\nMore lines', state: 'done' }),
    'Summary',
  );
  assert.equal(
    formatBulletLine({ kind: 'message', title: 'Message', detail: '**Cached** the station list, then retry once\nSecond line', state: 'done' }),
    'Cached the station list, then retry once',
  );
  assert.equal(
    formatBulletDetail({ title: 'Edit', detail: '{"file_path":"src/a.mjs","new_string":"ok"}', output: 'Applied 1 edit' }),
    'file_path: src/a.mjs\nnew_string: ok\n\nApplied 1 edit',
  );
});

function makeFakeTerminal(rows, { cursorRow = rows.length - 1, wrappedRows = new Set() } = {}) {
  return {
    buffer: {
      active: {
        length: rows.length,
        baseY: 0,
        cursorY: cursorRow,
        getLine(r) {
          if (r < 0 || r >= rows.length) return undefined;
          return {
            isWrapped: wrappedRows.has(r),
            translateToString(trimRight = true) {
              return trimRight ? rows[r].replace(/\s+$/, '') : rows[r];
            },
          };
        },
      },
    },
  };
}

test('pane-text summaries parse muse-cli conversations locally (Name, Muse, Muse is thinking... running -> done) and clean custom CLI output', () => {
  // 1. muse-cli: Name: text, multi-line Muse: ... with internal colons, and Muse is thinking... = running
  const thinkingTerm = makeFakeTerminal([
    "PS C:\\proj> muse-cli 'chat'",
    'muse.ai (chat)',
    '────────────────────────',
    'Ada Lovelace: Compare two harmonic tide tables',
    'Muse: NOAA CO-OPS covers 14 harbours.',
    'Note: datum offsets use MLLW.',
    '- Source: primary gauge records',
    'You: <hc from="t6rx">Check storm surge margin</hc>',
    '⠋ Muse is thinking...',
  ]);
  const thinkingBullets = extractTerminalBullets(thinkingTerm, { agent: 'muse-cli' });
  assert.deepEqual(thinkingBullets.map((b) => ({ id: b.id, kind: b.kind, title: b.title, state: b.state })), [
    { id: 'muse-prompt-1', kind: 'prompt', title: 'Prompt: Compare two harmonic tide tables', state: 'done' },
    { id: 'muse-reply-1', kind: 'message', title: 'NOAA CO-OPS covers 14 harbours.', state: 'done' },
    { id: 'muse-prompt-2', kind: 'prompt', title: 'Prompt: Check storm surge margin', state: 'done' },
    { id: 'muse-reply-2', kind: 'message', title: 'Muse is thinking...', state: 'running' },
  ]);
  assert.match(thinkingBullets[1].detail, /Note: datum offsets use MLLW\./, 'internal colon line stays inside Muse reply detail');

  // When Muse finishes replying, muse-reply-2 transitions IN PLACE to done and empty You: prompt is dropped.
  const finishedTerm = makeFakeTerminal([
    "PS C:\\proj> muse-cli 'chat'",
    'Ada Lovelace: Compare two harmonic tide tables',
    'Muse: NOAA CO-OPS covers 14 harbours.',
    'Note: datum offsets use MLLW.',
    'You: Check storm surge margin',
    'Muse: Add 0.4m winter surge margin across outer stations.',
    'You: ',
  ]);
  const finishedBullets = extractTerminalBullets(finishedTerm, { agent: 'muse-cli' });
  assert.equal(finishedBullets.length, 4);
  assert.equal(finishedBullets[3].id, 'muse-reply-2', 'preserves turn bullet id for in-place DOM update');
  assert.equal(finishedBullets[3].state, 'done');
  assert.equal(finishedBullets[3].title, 'Add 0.4m winter surge margin across outer stations.');

  // 2. Custom CLI agent: drops shell prompts, box borders, spinners, progress bars, and shortcut hints; joins wrapped lines; never guesses state.
  const customTerm = makeFakeTerminal([
    'PS C:\\proj> my-open-agent --model qwen2.5-coder',
    '╭──────────────────────────────────────────╮',
    '│  Ctrl+C to exit · ? for shortcuts        │',
    '╰──────────────────────────────────────────╯',
    '❯ Refactor parseStation() to reject NaN heights',
    '⠋ Thinking...',
    '⠹ Working... (2s)',
    '[=========>     ] 64%',
    '● Read src/tides/stations.mjs',
    '● Updated src/tides/stations.mjs (+14 -3)',
    'Summary: parseStation() now rejects NaN ',
    'tide heights cleanly.',
    '──────────────────────────────────────────',
    'my-open-agent> ',
  ], { wrappedRows: new Set([11]) });
  const customBullets = extractTerminalBullets(customTerm, { agent: 'my-open-agent' });
  assert.deepEqual(customBullets.map((b) => b.title), [
    'Prompt: Refactor parseStation() to reject NaN heights',
    'Read src/tides/stations.mjs',
    'Updated src/tides/stations.mjs (+14 -3)',
    'Summary: parseStation() now rejects NaN tide heights cleanly.',
  ]);
  assert.ok(customBullets.every((b) => b.state === null), 'custom agent terminal summary never guesses running/done state');

  // 3. Unreadable record detection distinguishes corrupt/unreadable records from recordless agents.
  assert.equal(isUnreadableReason('No session record is available for this agent yet.'), false);
  assert.equal(isUnreadableReason('No conversation ID is available for this terminal.'), false);
  assert.equal(isUnreadableReason('Muse Code session record is unreadable.'), true);
  assert.equal(isUnreadableReason('Grok session format could not be decoded.'), true);
  assert.equal(isUnreadableReason('Aider chat history could not be parsed.'), true);
});

async function withSummaryHarness(fn) {
  const dir = await mkdtemp(join(tmpdir(), 'summary-view-test-'));
  const root = join(dir, 'workspace');
  await mkdir(root, { recursive: true });
  await mkdir(join(dir, 'state'), { recursive: true });
  const runtime = await startWorkspace({
    port: 0,
    workspaceRoot: root,
    stateDirectory: join(dir, 'state'),
    adapters: { discoverProviders: async () => [] },
  });
  let browser;
  try {
    browser = await browserSession(join(dir, 'edge'));
    await browser.cdp('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'no-preference' }] });
    await browser.cdp('Emulation.setDeviceMetricsOverride', {
      width: 1280,
      height: 820,
      deviceScaleFactor: 1,
      mobile: false,
    });
    await browser.cdp('Page.addScriptToEvaluateOnNewDocument', {
      source: 'try { localStorage.setItem("jackalope-splash-seen","1"); localStorage.setItem("jackalope-setup-choice","completed"); localStorage.setItem("jackalope-next-step-dismissed","1"); } catch {}',
    });
    await browser.cdp('Page.navigate', { url: runtime.bootstrapUrl });
    await browser.wait('document.readyState === "complete"', 'page loaded');
    await browser.evaluate(`(() => {
      const splash = document.querySelector('.splash');
      if (splash) splash.hidden = true;
      const skip = document.querySelector('.guided-setup-skip');
      if (document.getElementById('guided-setup-dialog')?.open && skip) skip.click();
    })()`);
    await browser.evaluate(`(async () => {
      const { mountTerminalPane } = await import('/pane-terminal.mjs');
      const host = document.createElement('div');
      host.id = 'summary-test-host';
      host.style.setProperty('position', 'fixed');
      host.style.setProperty('inset', '0');
      host.style.setProperty('z-index', '99990');
      host.style.setProperty('display', 'grid');
      host.style.setProperty('grid-template-columns', '1fr 1fr 1fr');
      host.style.setProperty('gap', '8px');
      host.style.setProperty('padding', '8px');
      host.style.setProperty('background', 'var(--background)');
      document.body.append(host);

      const agents = new Map();
      const leaves = new Map();
      const receivers = new Map();
      const feeds = new Map();
      const inputs = [];
      const agentUpdates = [];
      const tells = [];

      const element = (tag, text = '', className = '') => {
        const e = document.createElement(tag);
        if (text) e.textContent = text;
        if (className) e.className = className;
        return e;
      };
      const button = (label, handler) => {
        const e = element('button', label);
        e.type = 'button';
        e.addEventListener('click', handler);
        return e;
      };

      async function createPane(id, startedAgent) {
        const section = element('section', '', 'panel workbench-pane');
        section.dataset.pane = id;
        section.dataset.kind = 'terminal';
        const header = element('header', '', 'pane-header');
        const mark = element('span', startedAgent ? startedAgent[0].toUpperCase() : '', 'agent-mark');
        const name = element('span', startedAgent || 'Terminal', 'pane-name');
        const path = element('span', 'C:\\\\proj', 'pane-path');
        const attention = element('span', 'Action needed', 'pane-attention');
        attention.hidden = true;
        const eye = element('button', 'o', 'icon-button pane-toggle');
        eye.type = 'button';
        header.append(mark, name, path, attention, eye);
        section.append(header);
        host.append(section);

        const sessionId = 'sess-' + id;
        const pane = { id, kind: 'terminal', ...(startedAgent ? { startedAgent } : {}) };
        const leaf = { pane, section, kind: 'terminal', updateRole() {} };
        leaves.set(id, leaf);

        const renderAgent = (targetLeaf) => {
          const st = agents.get(targetLeaf.pane.session);
          const needsAttention = Boolean(st?.agent && st.attention);
          targetLeaf.section.toggleAttribute('data-attention', needsAttention);
          targetLeaf.section.toggleAttribute('data-seen', needsAttention && Boolean(st?.seen));
        };

        mountTerminalPane({
          section,
          pane,
          leaf,
          rangeId: 'r1',
          element,
          button,
          safe: (f) => (...a) => Promise.resolve(f(...a)),
          post: async (action, payload) => {
            if (action === 'tool.sessionFeed') {
              return feeds.get(payload.id) ?? { bullets: [], reason: 'No conversation ID is available for this terminal.' };
            }
            if (action === 'tool.terminalInput') {
              inputs.push({ id: payload.id, text: payload.text });
              return { ok: true };
            }
            if (action === 'tool.terminalAgent') {
              agentUpdates.push({ id: payload.id, agent: payload.agent });
              return { detected: true };
            }
            return {};
          },
          tell: (msg, isError) => tells.push({ msg, isError: Boolean(isError) }),
          bindDrop() {},
          assignedRole: () => null,
          copyRole() {},
          onAgentChange() {},
          getLayout: () => null,
          isResizingDivider: () => false,
          leaves,
          terminalAgents: agents,
          agentLabels: { claude: 'Claude', codex: 'Codex', agy: 'Antigravity', grok: 'Grok Build', muse: 'Muse' },
          agentBanners: { claude: /^Claude Code/i },
          processingPattern: /never-matches-processing/,
          focusTab() {},
          startShell: async () => ({ id: sessionId, agent: startedAgent, transport: 'herdr' }),
          shellPlaceholder: () => element('div', '', 'pane-empty'),
          renderAgent,
          renderDogies() {},
          notifyDesktop() {},
          store() {},
          feed: {
            register(_token, opts) { receivers.set(sessionId, opts.onResult); },
            unregister() {},
            nudge() {},
          },
        });
        await leaf.start(undefined, startedAgent ? { agent: startedAgent } : {});
        return { id, sessionId, section, leaf, pane };
      }

      const claudePane = await createPane('p-claude', 'claude');
      const codexPane = await createPane('p-codex', 'codex');
      const shellPane = await createPane('p-shell', undefined);

      window.summaryHarness = {
        createPane,
        agents,
        leaves,
        feeds,
        inputs,
        agentUpdates,
        tells,
        panes: { claude: claudePane, codex: codexPane, shell: shellPane },
        setFeed(paneKey, value) {
          const entry = this.panes[paneKey];
          feeds.set(entry.sessionId, value);
        },
        writeOutput(paneKey, text, hostStatus = null) {
          const entry = this.panes[paneKey];
          const fn = receivers.get(entry.sessionId);
          fn({ output: text, nextOffset: 1, active: true, hostStatus, lastOutputAt: Date.now() });
        },
      };
    })()`);
    await fn(browser);
  } finally {
    if (browser) await browser.close();
    await runtime.close();
    await removeTemp(dir);
  }
}

test('Live | Summary toggle, bullets, live terminal typing, find/jump, themes and glow work in headless Edge', { skip: process.platform !== 'win32' }, async () => {
  await withSummaryHarness(async (browser) => {
    const { evaluate, wait, type, key } = browser;

    // 1. Agent panes (not plain shells) have Live | Summary toggle; per-pane; Live is default.
    const initial = await evaluate(`(() => {
      const cToggle = document.querySelector('[data-pane="p-claude"] .pane-view-toggle');
      const xToggle = document.querySelector('[data-pane="p-codex"] .pane-view-toggle');
      const sToggle = document.querySelector('[data-pane="p-shell"] .pane-view-toggle');
      return {
        claudeHidden: cToggle.hidden,
        claudeLivePressed: cToggle.querySelector('[data-view="live"]').getAttribute('aria-pressed'),
        claudeSummaryPressed: cToggle.querySelector('[data-view="summary"]').getAttribute('aria-pressed'),
        codexHidden: xToggle.hidden,
        shellHidden: sToggle.hidden,
      };
    })()`);
    assert.equal(initial.claudeHidden, false, 'Claude agent pane has Live | Summary toggle');
    assert.equal(initial.claudeLivePressed, 'true', 'Live is default');
    assert.equal(initial.claudeSummaryPressed, 'false');
    assert.equal(initial.codexHidden, false, 'Codex agent pane has Live | Summary toggle');
    assert.equal(initial.shellHidden, true, 'Plain shell does not show Live | Summary toggle');

    // 2a. Empty sessionFeed + empty terminal shows reason plainly; per-pane choice keeps Codex in Live.
    await evaluate(`document.querySelector('[data-pane="p-claude"] [data-view="summary"]').click()`);
    await wait(
      `!document.querySelector('[data-pane="p-claude"] .summary-empty').hidden`,
      'empty reason visible',
    );
    const emptyState = await evaluate(`({
      reasonText: document.querySelector('[data-pane="p-claude"] .summary-empty').textContent,
      codexMode: window.summaryHarness.panes.codex.leaf.getViewMode(),
      claudeMode: window.summaryHarness.panes.claude.leaf.getViewMode(),
    })`);
    assert.equal(emptyState.reasonText, 'No conversation ID is available for this terminal.');
    assert.equal(emptyState.claudeMode, 'summary');
    assert.equal(emptyState.codexMode, 'live', 'Toggle choice is per pane');

    // 2b. When sessionFeed has no bullets, recent terminal lines appear in same style without guessing running/done state.
    await evaluate(`window.summaryHarness.writeOutput('codex', 'Searching for "stationId"\\r\\nUpdated src/map/layers.mjs\\r\\ncodex> ')`);
    await sleep(80);
    await evaluate(`document.querySelector('[data-pane="p-codex"] [data-view="summary"]').click()`);
    await wait(
      `document.querySelectorAll('[data-pane="p-codex"] .summary-item').length >= 2`,
      'fallback terminal lines rendered in Summary',
    );
    const fallbackState = await evaluate(`(() => {
      const items = [...document.querySelectorAll('[data-pane="p-codex"] .summary-item')];
      const lines = items.map((n) => n.querySelector('.summary-line').textContent);
      const states = items.map((n) => n.dataset.state || '');
      const dotColor = getComputedStyle(document.querySelector('[data-pane="p-codex"] .summary-dot')).color;
      return { lines, states, dotColor };
    })()`);
    assert.ok(fallbackState.lines.includes('Searching for "stationId"'));
    assert.ok(fallbackState.lines.includes('Updated src/map/layers.mjs'));
    assert.ok(fallbackState.states.every((s) => s === ''), 'Terminal fallback never guesses step state');
    assert.equal(fallbackState.dotColor, 'rgb(95, 215, 255)', 'Codex dot uses Codex blue');

    // 2c. Bullets from tool.sessionFeed render newest at bottom, Claude orange dot, monospace terminal font/bg, plain English.
    const scrollbackLines = Array.from({ length: 34 }, (_, i) =>
      i === 3 ? 'Run node --test test/forecast.test.mjs'
        : i === 4 ? '12 passed in forecast'
          : `scrollback filler line ${i}`,
    ).join('\r\n') + '\r\nclaude> ';
    await evaluate(`window.summaryHarness.writeOutput('claude', ${JSON.stringify(scrollbackLines)})`);
    await evaluate(`window.summaryHarness.setFeed('claude', {
      bullets: [
        { id: 'b1', kind: 'read', title: 'Read', detail: '{"file_path":"src/tides/forecast.mjs"}', anchor: 'src/tides/forecast.mjs', at: '2026-12-29T10:00:00Z', state: 'done' },
        { id: 'b2', kind: 'command', title: 'Bash', detail: '{"command":"node --test test/forecast.test.mjs"}', output: '12 passed', anchor: 'node --test test/forecast.test.mjs', at: '2026-12-29T10:01:00Z', state: 'done' },
        { id: 'b3', kind: 'message', title: 'Message', detail: 'gone-from-scrollback-999\\nExtra detail paragraph', anchor: 'gone-from-scrollback-999', at: null, state: 'done' },
      ],
      reason: null,
    })`);
    await wait(
      `document.querySelectorAll('[data-pane="p-claude"] .summary-item').length === 3`,
      'sessionFeed bullets refreshed while open',
    );

    // Records open in Highlights, with times; one click switches to every step and back.
    const scope = `document.querySelector('[data-pane="p-claude"] .summary-scope')`;
    assert.equal(await evaluate(`${scope}.textContent`), 'Show all');
    assert.equal(await evaluate(`document.querySelectorAll('[data-pane="p-claude"] .summary-time').length`), 2, 'entries with a time show it');
    await evaluate(`${scope}.click()`);
    assert.equal(await evaluate(`${scope}.textContent + '|' + localStorage.getItem('jackalope.summaryScope')`), 'Highlights|all');
    await evaluate(`${scope}.click()`);
    if (process.env.JK_SHOT) (await import('node:fs')).writeFileSync(process.env.JK_SHOT, Buffer.from((await browser.cdp('Page.captureScreenshot', {})).data, 'base64'));
    const claudeStyle = await evaluate(`(() => {
      const summary = document.querySelector('[data-pane="p-claude"] .pane-summary');
      const cs = getComputedStyle(summary);
      const wellHex = getComputedStyle(document.documentElement).getPropertyValue('--well').trim();
      const probe = document.createElement('div');
      probe.style.setProperty('background', wellHex);
      document.body.append(probe);
      const expectedBg = getComputedStyle(probe).backgroundColor;
      probe.remove();
      const items = [...summary.querySelectorAll('.summary-line')].map((n) => n.textContent);
      const detailsHidden = [...summary.querySelectorAll('.summary-detail')].every((n) => n.hidden);
      const dotColor = getComputedStyle(summary.querySelector('.summary-dot')).color;
      return {
        items,
        detailsHidden,
        dotColor,
        bg: cs.backgroundColor,
        expectedBg,
        fontSize: cs.fontSize,
        fontFamily: cs.fontFamily,
      };
    })()`);
    assert.deepEqual(claudeStyle.items, [
      'Read forecast.mjs',
      'Ran the tests: all 12 passed',
      'gone-from-scrollback-999',
    ], 'Bullets ordered oldest to newest in plain English');
    assert.equal(claudeStyle.detailsHidden, true, 'Detail stays hidden until clicked');
    assert.equal(claudeStyle.dotColor, 'rgb(255, 135, 95)', 'Claude dot uses Claude orange');
    assert.equal(claudeStyle.bg, claudeStyle.expectedBg, 'Summary background matches terminal --well');
    assert.equal(claudeStyle.fontSize, '14px', 'Summary matches terminal 14px font size');
    assert.match(claudeStyle.fontFamily, /Cascadia Mono|Consolas|monospace/i);

    // 3. Bottom rows of the SAME real terminal stay visible under bullets and take typing (no second input box).
    const terminalStrip = await evaluate(`(() => {
      const section = document.querySelector('[data-pane="p-claude"]');
      const summaryRect = section.querySelector('.pane-summary').getBoundingClientRect();
      const stageRect = section.querySelector('.pane-terminal-stage').getBoundingClientRect();
      const inputs = section.querySelectorAll('input, textarea');
      return {
        onlyXtermHelper: inputs.length === 1 && inputs[0].classList.contains('xterm-helper-textarea'),
        uncoveredBottomPx: Math.round(stageRect.bottom - summaryRect.bottom),
        clickX: Math.round(stageRect.left + 40),
        clickY: Math.round(stageRect.bottom - 16),
      };
    })()`);
    assert.equal(terminalStrip.onlyXtermHelper, true, 'No second input box exists; only real xterm textarea');
    assert.ok(terminalStrip.uncoveredBottomPx >= 36, `Real terminal bottom rows stay visible (${terminalStrip.uncoveredBottomPx}px)`);

    await browser.cdp('Input.dispatchMouseEvent', { type: 'mousePressed', x: terminalStrip.clickX, y: terminalStrip.clickY, button: 'left', clickCount: 1 });
    await browser.cdp('Input.dispatchMouseEvent', { type: 'mouseReleased', x: terminalStrip.clickX, y: terminalStrip.clickY, button: 'left', clickCount: 1 });
    await sleep(60);
    await type('status');
    await key('Enter', 'Enter', 13);
    await wait(
      `window.summaryHarness.inputs.filter((x) => x.id === 'sess-p-claude').map((x) => x.text).join('').includes('status')`,
      'typing in Summary bottom rows writes directly to real terminal session',
    );

    // 4a. Click a bullet: expands detail and highlights matching terminal text via leaf.find.
    await evaluate(`document.querySelector('[data-pane="p-claude"] [data-bullet-id="b2"] .summary-bullet-btn').click()`);
    await sleep(60);
    const clickedMatch = await evaluate(`(() => {
      const item = document.querySelector('[data-pane="p-claude"] [data-bullet-id="b2"]');
      const detail = item.querySelector('.summary-detail');
      const term = window.summaryHarness.panes.claude.leaf;
      const selected = document.querySelector('[data-pane="p-claude"] .xterm-selection div');
      return {
        expanded: item.querySelector('.summary-bullet-btn').getAttribute('aria-expanded'),
        detailHidden: detail.hidden,
        detailText: detail.textContent,
        hits: term.find.search('node --test test/forecast.test.mjs').length,
        hasSelectionDom: Boolean(selected && selected.clientWidth > 0),
      };
    })()`);
    assert.equal(clickedMatch.expanded, 'true');
    assert.equal(clickedMatch.detailHidden, false, 'Clicking bullet expands detail');
    assert.match(clickedMatch.detailText, /node --test test\/forecast\.test\.mjs/);
    assert.match(clickedMatch.detailText, /12 passed/);
    assert.ok(clickedMatch.hits > 0);
    assert.equal(clickedMatch.hasSelectionDom, true, 'Matching terminal text is highlighted via leaf.find');

    // 4b. Right-click bullet -> "Go to in session" switches to Live and scrolls to it.
    await evaluate(`(() => {
      const btn = document.querySelector('[data-pane="p-claude"] [data-bullet-id="b2"] .summary-bullet-btn');
      const rect = btn.getBoundingClientRect();
      btn.dispatchEvent(new MouseEvent('contextmenu', {
        bubbles: true,
        cancelable: true,
        button: 2,
        clientX: rect.left + 20,
        clientY: rect.top + 8,
      }));
    })()`);
    await wait(
      `Boolean([...document.querySelectorAll('.pane-menu button')].find((b) => b.textContent === 'Go to in session'))`,
      'Go to in session context menu opened',
    );
    await evaluate(`[...document.querySelectorAll('.pane-menu button')].find((b) => b.textContent === 'Go to in session').click()`);
    await wait(
      `window.summaryHarness.panes.claude.leaf.getViewMode() === 'live'`,
      'Go to in session switched pane to Live',
    );
    const afterJump = await evaluate(`({
      summaryHidden: document.querySelector('[data-pane="p-claude"] .pane-summary').hidden,
      livePressed: document.querySelector('[data-pane="p-claude"] [data-view="live"]').getAttribute('aria-pressed'),
      hasSelectionDom: Boolean(document.querySelector('[data-pane="p-claude"] .xterm-selection div')?.clientWidth > 0),
    })`);
    assert.equal(afterJump.summaryHidden, true);
    assert.equal(afterJump.livePressed, 'true');
    assert.equal(afterJump.hasSelectionDom, true, 'Live session scrolled to and kept target highlighted');

    // 4c. Missing scrollback text says plainly when no longer in scrollback.
    await evaluate(`document.querySelector('[data-pane="p-claude"] [data-view="summary"]').click()`);
    await wait(`!document.querySelector('[data-pane="p-claude"] .pane-summary').hidden`, 'back in Summary');
    await evaluate(`(() => {
      const btn = document.querySelector('[data-pane="p-claude"] [data-bullet-id="b3"] .summary-bullet-btn');
      btn.focus();
      btn.dispatchEvent(new KeyboardEvent('keydown', { key: 'ContextMenu', bubbles: true, cancelable: true }));
    })()`);
    await wait(
      `Boolean([...document.querySelectorAll('.pane-menu button')].find((b) => b.textContent === 'Go to in session'))`,
      'keyboard ContextMenu opened Go to in session',
    );
    await evaluate(`[...document.querySelectorAll('.pane-menu button')].find((b) => b.textContent === 'Go to in session').click()`);
    const missingReport = await evaluate(`({
      detailText: document.querySelector('[data-pane="p-claude"] [data-bullet-id="b3"] .summary-detail').textContent,
      lastTell: window.summaryHarness.tells.at(-1)?.msg ?? '',
    })`);
    assert.match(missingReport.detailText, /No longer in scrollback\./);
    assert.match(missingReport.lastTell, /No longer in scrollback\./);

    // 5. Keyboard navigation, light theme + small pane, and needs-you glow in Summary.
    const themeAndGlow = await evaluate(`(async () => {
      document.documentElement.dataset.theme = 'daylight';
      document.documentElement.style.setProperty('--well', '#eef1f5');
      document.documentElement.style.setProperty('--ink', '#11161f');
      const section = document.querySelector('[data-pane="p-claude"]');
      section.style.setProperty('height', '180px');
      section.style.setProperty('width', '240px');
      // Measured before the question below, which hides the summary.
      let summaryRect, stageRect;
      for (const end = performance.now() + 5000; ;) {
        await new Promise((r) => requestAnimationFrame(r));
        summaryRect = section.querySelector('.pane-summary').getBoundingClientRect();
        stageRect = section.querySelector('.pane-terminal-stage').getBoundingClientRect();
        if ((summaryRect.height > 60 && stageRect.bottom - summaryRect.bottom >= 36) || performance.now() > end) break;
      }

      window.summaryHarness.writeOutput('claude', '\\r\\nDo you want to proceed?', { state: 'blocked' });
      await new Promise((r) => setTimeout(r, 80));
      window.summaryHarness.panes.claude.leaf.detectAgent();

      const lightDotColor = getComputedStyle(section.querySelector('.summary-dot')).color;
      const hasAttention = section.hasAttribute('data-attention');

      const firstBtn = section.querySelector('[data-bullet-id="b1"] .summary-bullet-btn');
      firstBtn.focus();
      firstBtn.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true }));
      const activeBullet = document.activeElement?.closest('.summary-item')?.dataset.bulletId;

      return {
        lightDotColor,
        summaryHeight: Math.round(summaryRect.height),
        bottomStripHeight: Math.round(stageRect.bottom - summaryRect.bottom),
        hasAttention,
        activeBullet,
      };
    })()`);
    assert.equal(themeAndGlow.lightDotColor, 'rgb(196, 69, 28)', 'Light theme uses contrast-checked Claude orange');
    assert.ok(themeAndGlow.summaryHeight > 60, 'Small pane keeps Summary list readable');
    assert.ok(themeAndGlow.bottomStripHeight >= 36, 'Small pane keeps terminal bottom rows visible');
    assert.equal(themeAndGlow.hasAttention, true, 'Needs-you glow works while in Summary');
    assert.equal(themeAndGlow.activeBullet, 'b2', 'Keyboard ArrowDown moves between bullets');

    // A waiting question takes the whole pane, and the summary comes back once it is answered.
    const summaryShown = () => browser.evaluate(`(async () => {
      await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      return getComputedStyle(document.querySelector('.pane-summary:not([hidden])')).visibility;
    })()`);
    assert.equal(await summaryShown(), 'hidden', 'A pending prompt is not covered by the summary');
    await browser.evaluate(`document.querySelector('.pane-summary:not([hidden])').closest('[data-attention]').removeAttribute('data-attention')`);
    assert.equal(await summaryShown(), 'visible', 'The summary returns after the answer');

    assert.equal(browser.errors.length, 0, `Unexpected browser errors: ${JSON.stringify(browser.errors)}`);
  });
});

test('open Summary updates live without switching away, transitions running steps to done or failed in place, and keeps scroll position when scrolled up', { skip: process.platform !== 'win32' }, async () => {
  await withSummaryHarness(async (browser) => {
    const { evaluate, wait } = browser;

    const baseBullets = Array.from({ length: 45 }, (_, i) => ({
      id: `step-${i}`,
      kind: 'edit',
      title: 'Edit',
      detail: JSON.stringify({ file_path: `src/module-${i}.mjs` }),
      anchor: `src/module-${i}.mjs`,
      at: null,
      state: 'done',
    }));

    await evaluate(`window.summaryHarness.setFeed('claude', {
      bullets: [
        ...${JSON.stringify(baseBullets)},
        { id: 'cmd-live', kind: 'command', title: 'Bash', detail: '{"command":"node --test test/live.test.mjs"}', anchor: 'live.test.mjs', at: null, state: 'running' },
      ],
      reason: null,
    })`);

    await evaluate(`document.querySelector('[data-pane="p-claude"] [data-view="summary"]').click()`);
    await wait(
      `Boolean(document.querySelector('[data-pane="p-claude"] [data-bullet-id="cmd-live"]'))`,
      'initial running step rendered',
    );

    const runningBefore = await evaluate(`(() => {
      const summary = document.querySelector('[data-pane="p-claude"] .pane-summary');
      const item = summary.querySelector('[data-bullet-id="cmd-live"]');
      window.__trackedCmdNode = item;
      const dotAnim = getComputedStyle(item.querySelector('.summary-dot')).animationName;
      const stateBadge = item.querySelector('.summary-state');
      // Scroll reader up away from the bottom
      summary.scrollTop = 44;
      return {
        stateAttr: item.dataset.state,
        ariaBusy: item.getAttribute('aria-busy'),
        stateWordHidden: stateBadge.hidden,
        stateWord: stateBadge.textContent,
        dotAnim,
        lineText: item.querySelector('.summary-line').textContent,
        scrollTop: summary.scrollTop,
        overflows: summary.scrollHeight > summary.clientHeight + 80,
      };
    })()`);

    assert.equal(runningBefore.stateAttr, 'running');
    assert.equal(runningBefore.ariaBusy, 'true');
    assert.equal(runningBefore.stateWordHidden, false);
    assert.equal(runningBefore.stateWord, 'running', 'Running step includes visible word, not colour or motion alone');
    assert.equal(runningBefore.dotAnim, 'summary-dot-pulse');
    assert.equal(runningBefore.lineText, 'Running the tests');
    assert.equal(runningBefore.overflows, true, 'List overflows vertically so reader can scroll up');
    assert.equal(runningBefore.scrollTop, 44);

    // Without switching away, finish cmd-live -> done with 18 passed AND start a new running edit-live step!
    await evaluate(`window.summaryHarness.setFeed('claude', {
      bullets: [
        ...${JSON.stringify(baseBullets)},
        { id: 'cmd-live', kind: 'command', title: 'Bash', detail: '{"command":"node --test test/live.test.mjs"}', output: '18 passed', anchor: 'live.test.mjs', at: null, state: 'done' },
        { id: 'cmd-fail', kind: 'command', title: 'Bash', detail: '{"command":"node --test test/broken.test.mjs"}', anchor: 'broken.test.mjs', at: null, state: 'running' },
      ],
      reason: null,
    })`);
    await wait(
      `Boolean(document.querySelector('[data-pane="p-claude"] [data-bullet-id="cmd-fail"]'))`,
      'new running bullet added live without switching away',
    );

    const midUpdate = await evaluate(`(() => {
      const summary = document.querySelector('[data-pane="p-claude"] .pane-summary');
      const cmdItem = summary.querySelector('[data-bullet-id="cmd-live"]');
      const failItem = summary.querySelector('[data-bullet-id="cmd-fail"]');
      window.__trackedFailNode = failItem;
      return {
        sameCmdDomNode: cmdItem === window.__trackedCmdNode,
        cmdState: cmdItem.dataset.state,
        cmdStateHidden: cmdItem.querySelector('.summary-state').hidden,
        cmdLine: cmdItem.querySelector('.summary-line').textContent,
        failState: failItem.dataset.state,
        failWord: failItem.querySelector('.summary-state').textContent,
        scrollTopKept: summary.scrollTop,
      };
    })()`);

    assert.equal(midUpdate.sameCmdDomNode, true, 'Step transitioned from running to done IN PLACE on the same DOM node');
    assert.equal(midUpdate.cmdState, 'done');
    assert.equal(midUpdate.cmdStateHidden, true);
    assert.equal(midUpdate.cmdLine, 'Ran the tests: all 18 passed');
    assert.equal(midUpdate.failState, 'running');
    assert.equal(midUpdate.failWord, 'running');
    assert.equal(midUpdate.scrollTopKept, 44, 'Reader scroll place kept while live bullets arrived');

    // Now transition cmd-fail -> failed in place and add closing message!
    await evaluate(`window.summaryHarness.setFeed('claude', {
      bullets: [
        ...${JSON.stringify(baseBullets)},
        { id: 'cmd-live', kind: 'command', title: 'Bash', detail: '{"command":"node --test test/live.test.mjs"}', output: '18 passed', anchor: 'live.test.mjs', at: null, state: 'done' },
        { id: 'cmd-fail', kind: 'command', title: 'Bash', detail: '{"command":"node --test test/broken.test.mjs"}', output: 'Exit code: 1', anchor: 'broken.test.mjs', at: null, state: 'failed' },
        { id: 'closing', kind: 'message', title: 'Message', detail: '1 test suite failed on broken.test.mjs; awaiting fix.', anchor: 'broken.test.mjs', at: null, state: 'done' },
      ],
      reason: null,
    })`);
    await wait(
      `document.querySelector('[data-pane="p-claude"] [data-bullet-id="cmd-fail"]')?.dataset.state === 'failed'`,
      'running step transitioned to failed in place',
    );

    const afterFail = await evaluate(`(() => {
      const summary = document.querySelector('[data-pane="p-claude"] .pane-summary');
      const failItem = summary.querySelector('[data-bullet-id="cmd-fail"]');
      return {
        sameFailDomNode: failItem === window.__trackedFailNode,
        failWordHidden: failItem.querySelector('.summary-state').hidden,
        failWord: failItem.querySelector('.summary-state').textContent,
        failLine: failItem.querySelector('.summary-line').textContent,
        closingLine: summary.querySelector('[data-bullet-id="closing"] .summary-line').textContent,
        scrollTopKept: summary.scrollTop,
      };
    })()`);

    assert.equal(afterFail.sameFailDomNode, true, 'Failed step transitioned in place on same DOM node');
    assert.equal(afterFail.failWordHidden, false);
    assert.equal(afterFail.failWord, 'failed');
    assert.equal(afterFail.failLine, 'Ran the tests: it failed (error 1)');
    assert.equal(afterFail.closingLine, '1 test suite failed on broken.test.mjs; awaiting fix.');
    assert.equal(afterFail.scrollTopKept, 44, 'Reader scroll place still preserved');
    assert.equal(browser.errors.length, 0, `Unexpected browser errors: ${JSON.stringify(browser.errors)}`);
  });
});

test('plain shell shows no toggle until user starts an agent by hand, then enables Live | Summary and hides it when back to shell', { skip: process.platform !== 'win32' }, async () => {
  await withSummaryHarness(async (browser) => {
    const { evaluate, wait, type, key } = browser;

    // Plain shell initially has no toggle.
    const before = await evaluate(`document.querySelector('[data-pane="p-shell"] .pane-view-toggle').hidden`);
    assert.equal(before, true, 'Plain shell with no agent has no toggle');

    // Focus the plain shell and start Claude by hand (`claude` + Enter).
    const shellPoint = await evaluate(`(() => {
      const r = document.querySelector('[data-pane="p-shell"] .pane-output').getBoundingClientRect();
      return { x: Math.round(r.left + 40), y: Math.round(r.top + 40) };
    })()`);
    await browser.cdp('Input.dispatchMouseEvent', { type: 'mousePressed', x: shellPoint.x, y: shellPoint.y, button: 'left', clickCount: 1 });
    await browser.cdp('Input.dispatchMouseEvent', { type: 'mouseReleased', x: shellPoint.x, y: shellPoint.y, button: 'left', clickCount: 1 });
    await sleep(50);
    await type('claude');
    await key('Enter', 'Enter', 13);

    await wait(
      `!document.querySelector('[data-pane="p-shell"] .pane-view-toggle').hidden`,
      'Live | Summary toggle appears when user starts an agent in a plain shell',
    );

    await evaluate(`window.summaryHarness.setFeed('shell', {
      bullets: [
        { id: 'sh-1', kind: 'edit', title: 'Edit', detail: '{"file_path":"src/hand-started.mjs"}', anchor: 'hand-started.mjs', at: null, state: 'done' },
      ],
      reason: null,
    })`);
    await evaluate(`document.querySelector('[data-pane="p-shell"] [data-view="summary"]').click()`);
    await wait(
      `document.querySelector('[data-pane="p-shell"] [data-bullet-id="sh-1"] .summary-line')?.textContent === 'Edited hand-started.mjs'`,
      'Summary works on agent started by hand in plain shell',
    );

    // When agent exits back to PowerShell prompt on consecutive polls, toggle hides and pane returns to Live.
    await evaluate(`window.summaryHarness.writeOutput('shell', '\\r\\nPS C:\\\\proj> ')`);
    await sleep(80);
    await evaluate(`window.summaryHarness.panes.shell.leaf.detectAgent(); window.summaryHarness.panes.shell.leaf.detectAgent();`);
    const afterExit = await evaluate(`({
      toggleHidden: document.querySelector('[data-pane="p-shell"] .pane-view-toggle').hidden,
      mode: window.summaryHarness.panes.shell.leaf.getViewMode(),
      summaryHidden: document.querySelector('[data-pane="p-shell"] .pane-summary').hidden,
    })`);
    assert.equal(afterExit.toggleHidden, true, 'Toggle hides once agent exits back to plain shell');
    assert.equal(afterExit.mode, 'live');
    assert.equal(afterExit.summaryHidden, true);
    assert.equal(browser.errors.length, 0, `Unexpected browser errors: ${JSON.stringify(browser.errors)}`);
  });
});

test('muse-cli running/done turns, cleaned custom CLI agent panes, and unreadable session records render accurately in headless Edge', { skip: process.platform !== 'win32' }, async () => {
  await withSummaryHarness(async (browser) => {
    const { evaluate, wait } = browser;

    // Mount a muse-cli pane and a custom open-weight CLI agent pane
    await evaluate(`(async () => {
      const h = window.summaryHarness;
      h.panes.museCli = await h.createPane('p-muse-cli', 'muse-cli');
      h.panes.custom = await h.createPane('p-custom', 'qwen-coder');
      h.setFeed('museCli', { bullets: [], reason: 'No session record is available for this agent yet.' });
      h.setFeed('custom', { bullets: [], reason: 'No session record is available for this agent yet.' });
    })()`);

    // 1. muse-cli pane: renders "Name: text", "Muse: ...", and "Muse is thinking..." (running -> done in place), with zero external requests
    await evaluate(`window.summaryHarness.writeOutput(
      'museCli',
      'muse.ai (chat)\\r\\nGrace Hopper: Outline the parser edge cases\\r\\nMuse: Empty input and NaN heights.\\r\\nNote: check negative datums too.\\r\\nYou: Draft the NaN guard\\r\\nMuse is thinking...'
    )`);
    await sleep(80);
    await evaluate(`document.querySelector('[data-pane="p-muse-cli"] [data-view="summary"]').click()`);
    await wait(
      `document.querySelectorAll('[data-pane="p-muse-cli"] .summary-item').length === 4`,
      'muse-cli turns rendered locally from pane text',
    );

    const museRunning = await evaluate(`(() => {
      const pane = document.querySelector('[data-pane="p-muse-cli"]');
      const items = [...pane.querySelectorAll('.summary-item')];
      const last = items[3];
      window.__museThinkingNode = last;
      return {
        toggleHidden: pane.querySelector('.pane-view-toggle').hidden,
        lines: items.map((el) => el.querySelector('.summary-line').textContent),
        lastState: last.dataset.state,
        lastWord: last.querySelector('.summary-state').textContent,
        lastWordHidden: last.querySelector('.summary-state').hidden,
      };
    })()`);
    assert.equal(museRunning.toggleHidden, false);
    assert.deepEqual(museRunning.lines, [
      'Prompt: Outline the parser edge cases',
      'Empty input and NaN heights.',
      'Prompt: Draft the NaN guard',
      'Muse is thinking...',
    ]);
    assert.equal(museRunning.lastState, 'running');
    assert.equal(museRunning.lastWord, 'running');
    assert.equal(museRunning.lastWordHidden, false);

    // Overwrite "Muse is thinking..." line in terminal with "Muse: Use Number.isFinite(height).\r\nYou: "
    await evaluate(`window.summaryHarness.writeOutput(
      'museCli',
      '\\r\\x1b[2KMuse: Use Number.isFinite(height).\\r\\nYou: '
    )`);
    await wait(
      `document.querySelector('[data-pane="p-muse-cli"] [data-bullet-id="muse-reply-2"]')?.dataset.state === 'done'`,
      'muse-cli thinking bullet transitioned to done in place',
    );
    const museDone = await evaluate(`(() => {
      const item = document.querySelector('[data-pane="p-muse-cli"] [data-bullet-id="muse-reply-2"]');
      return {
        sameNode: item === window.__museThinkingNode,
        line: item.querySelector('.summary-line').textContent,
        wordHidden: item.querySelector('.summary-state').hidden,
        totalItems: document.querySelectorAll('[data-pane="p-muse-cli"] .summary-item').length,
      };
    })()`);
    assert.equal(museDone.sameNode, true, 'Muse is thinking... updated to reply in place on the same DOM node');
    assert.equal(museDone.line, 'Use Number.isFinite(height).');
    assert.equal(museDone.wordHidden, true);
    assert.equal(museDone.totalItems, 4, 'trailing empty You: prompt excluded');

    // 2. Custom CLI agent pane: drops borders, spinners, shortcut footer, and empty prompt
    await evaluate(`window.summaryHarness.writeOutput(
      'custom',
      '╭──────────────────────────╮\\r\\n│ ? for shortcuts          │\\r\\n╰──────────────────────────╯\\r\\n❯ Check local tide fixture\\r\\n⠋ Thinking...\\r\\n● Loaded fixtures/tides.json\\r\\n● Verified 14 harbour offsets\\r\\nqwen-coder> '
    )`);
    await sleep(80);
    await evaluate(`document.querySelector('[data-pane="p-custom"] [data-view="summary"]').click()`);
    await wait(
      `document.querySelectorAll('[data-pane="p-custom"] .summary-item').length === 3`,
      'cleaned custom CLI agent bullets rendered',
    );
    const customRendered = await evaluate(`(() => {
      const items = [...document.querySelectorAll('[data-pane="p-custom"] .summary-item')];
      return {
        lines: items.map((el) => el.querySelector('.summary-line').textContent),
        states: items.map((el) => el.dataset.state || ''),
      };
    })()`);
    assert.deepEqual(customRendered.lines, [
      'Prompt: Check local tide fixture',
      'Loaded fixtures/tides.json',
      'Verified 14 harbour offsets',
    ]);
    assert.ok(customRendered.states.every((s) => s === ''));

    // 3. Unreadable record says so plainly even when terminal already has banner text on screen
    await evaluate(`(() => {
      window.summaryHarness.setFeed('custom', {
        bullets: [],
        reason: 'Session record could not be read: corrupted JSON line.',
      });
    })()`);
    await wait(
      `!document.querySelector('[data-pane="p-custom"] .summary-empty').hidden`,
      'unreadable record reason shown plainly',
    );
    const unreadableText = await evaluate(`document.querySelector('[data-pane="p-custom"] .summary-empty').textContent`);
    assert.equal(unreadableText, 'Session record could not be read: corrupted JSON line.');

    assert.equal(browser.errors.length, 0, `Unexpected browser errors: ${JSON.stringify(browser.errors)}`);
  });
});
