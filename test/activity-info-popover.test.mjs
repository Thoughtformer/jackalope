import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startWorkspace } from '../src/server.mjs';
import { browserSession } from '../src/test-browser.mjs';

const EXPECTED_PARAGRAPHS = [
  'Recorded: terminals opened or closed, approval mode changes, workflows started, tasks sent, results received, needs-you prompts shown or answered (the event only, never the prompt text or typed answers), file changes inside each task\'s owned paths (from git status snapshots), and commits that carry an "Agent: <id>" trailer.',
  'Not recorded: prompts, replies, secrets, file contents, or individual tool calls inside an agent unless that agent provides hooks. Watch live output in each agent\'s terminal tab.',
];

async function withApp(fn) {
  const dir = await mkdtemp(join(tmpdir(), 'jackalope-activity-info-'));
  const workspaceRoot = join(dir, 'workspace');
  const stateDirectory = join(dir, 'state');
  await mkdir(workspaceRoot, { recursive: true });
  await mkdir(stateDirectory, { recursive: true });
  const runtime = await startWorkspace({
    port: 0,
    workspaceRoot,
    stateDirectory,
    adapters: { discoverProviders: async () => [] },
  });
  let browser;
  try {
    browser = await browserSession(join(dir, 'edge'));
    const { cdp, evaluate, wait } = browser;
    await cdp('Emulation.setDeviceMetricsOverride', { width: 900, height: 700, deviceScaleFactor: 1, mobile: false });
    await cdp('Page.navigate', { url: runtime.bootstrapUrl });
    await wait('Boolean(document.querySelector("#workbench-panes .workbench-pane"))', 'workbench');
    await wait('document.getElementById("first-run-dialog")?.open === true', 'welcome');
    await evaluate('document.getElementById("first-run-skip").click()');
    await wait('document.getElementById("first-run-dialog")?.open === false', 'welcome closed');
    return await fn({ browser, cdp, evaluate, wait });
  } finally {
    if (browser) await browser.close();
    await runtime.close();
    await rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  }
}

test('createInfoPopover opens with paragraph text, treats markup as text, and closes on a second click', { skip: process.platform !== 'win32' }, async () => {
  await withApp(async ({ evaluate }) => {
    const result = await evaluate(`(async () => {
      const { createInfoPopover } = await import('/agent-dialogs.mjs');
      const host = document.createElement('dialog');
      host.open = true;
      document.body.append(host);
      const info = createInfoPopover({
        label: 'What is recorded?',
        paragraphs: ['Recorded: demo <b>x</b>', 'Not recorded: secrets'],
        container: host,
        id: 'test-info-popover',
      });
      host.append(info.button);
      info.button.click();
      const opened = {
        hidden: info.popover.hidden,
        expanded: info.button.getAttribute('aria-expanded'),
        paragraphs: Array.from(info.popover.querySelectorAll('p')).map((p) => p.textContent),
        boldNodes: info.popover.querySelectorAll('b').length,
        note: Boolean(document.querySelector('.activity-note')),
      };
      info.button.click();
      return { opened, closed: info.popover.hidden, expandedAfter: info.button.getAttribute('aria-expanded') };
    })()`);
    assert.equal(result.opened.hidden, false);
    assert.equal(result.opened.expanded, 'true');
    assert.deepEqual(result.opened.paragraphs, ['Recorded: demo <b>x</b>', 'Not recorded: secrets']);
    assert.equal(result.opened.boldNodes, 0);
    assert.equal(result.opened.note, false);
    assert.equal(result.closed, true);
    assert.equal(result.expandedAfter, 'false');
  });
});

test('Activity dialog info button toggles popover, shows exact text, closes on Escape and outside click, and removes body explanation', { skip: process.platform !== 'win32' }, async () => {
  const dir = await mkdtemp(join(tmpdir(), 'jackalope-activity-info-'));
  const workspaceRoot = join(dir, 'workspace');
  const stateDirectory = join(dir, 'state');
  await mkdir(workspaceRoot, { recursive: true });
  await mkdir(stateDirectory, { recursive: true });

  const runtime = await startWorkspace({
    port: 0,
    workspaceRoot,
    stateDirectory,
    adapters: { discoverProviders: async () => [] },
  });

  let browser;
  try {
    browser = await browserSession(join(dir, 'edge'));
    const { cdp, evaluate, wait } = browser;
    await cdp('Emulation.setDeviceMetricsOverride', { width: 900, height: 700, deviceScaleFactor: 1, mobile: false });
    await cdp('Page.navigate', { url: runtime.bootstrapUrl });
    await wait('Boolean(document.querySelector("#workbench-panes .workbench-pane"))', 'workbench');
    await wait('document.getElementById("first-run-dialog")?.open === true', 'welcome');
    await evaluate('document.getElementById("first-run-skip").click()');
    await wait('document.getElementById("first-run-dialog")?.open === false', 'welcome closed');

    await wait('Boolean(document.querySelector("#range-list .sidebar-row"))', 'range row');
    await evaluate(`(() => {
      const row = document.querySelector('#range-list .sidebar-row');
      const r = row.getBoundingClientRect();
      row.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: r.left + 10, clientY: r.top + 10 }));
    })()`);
    await wait(`Array.from(document.querySelectorAll('.pane-menu button')).some((b) => b.textContent === 'Activity')`, 'activity menu item');
    await evaluate(`Array.from(document.querySelectorAll('.pane-menu button')).find((b) => b.textContent === 'Activity').click()`);
    await wait('document.getElementById("jackalope-activity-dialog")?.open === true', 'activity dialog open');

    const initial = await evaluate(`(() => {
      const dialog = document.getElementById('jackalope-activity-dialog');
      const btn = dialog.querySelector('.activity-dialog-header .info-popover-trigger');
      const list = dialog.querySelector('.activity-list');
      const note = dialog.querySelector('.activity-note');
      const pop = document.getElementById('jackalope-activity-info-popover');
      const rect = btn ? btn.getBoundingClientRect() : null;
      const cs = btn ? getComputedStyle(btn) : null;
      return {
        hasBtn: Boolean(btn),
        btnText: btn?.textContent || '',
        ariaLabel: btn?.getAttribute('aria-label') || '',
        title: btn?.title || '',
        ariaExpanded: btn?.getAttribute('aria-expanded') || '',
        width: rect ? Math.round(rect.width) : 0,
        height: rect ? Math.round(rect.height) : 0,
        borderRadius: cs?.borderRadius || '',
        hasOldNote: Boolean(note),
        bodyText: list?.textContent || '',
        popHidden: pop ? pop.hidden : true,
      };
    })()`);

    assert.equal(initial.hasBtn, true, 'Header "i" button must exist');
    assert.equal(initial.btnText, 'i');
    assert.equal(initial.ariaLabel, 'What is recorded?');
    assert.equal(initial.title, 'What is recorded?');
    assert.equal(initial.ariaExpanded, 'false');
    assert.equal(initial.width, 22);
    assert.equal(initial.height, 22);
    assert.equal(initial.borderRadius, '50%');
    assert.equal(initial.hasOldNote, false, 'Old .activity-note element must be removed');
    assert.equal(initial.bodyText.includes('Not recorded:'), false, 'Dialog body must not contain explanation');
    assert.equal(initial.bodyText.includes('Watch live output'), false, 'Dialog body must not contain explanation');
    assert.equal(initial.popHidden, true, 'Popover starts closed');

    await evaluate(`document.querySelector('#jackalope-activity-dialog .info-popover-trigger').click()`);
    const opened = await evaluate(`(() => {
      const dialog = document.getElementById('jackalope-activity-dialog');
      const btn = dialog.querySelector('.info-popover-trigger');
      const pop = document.getElementById('jackalope-activity-info-popover');
      const dRect = dialog.getBoundingClientRect();
      const bRect = btn.getBoundingClientRect();
      const pRect = pop.getBoundingClientRect();
      const cs = getComputedStyle(pop);
      return {
        tagName: pop.tagName,
        hidden: pop.hidden,
        ariaExpanded: btn.getAttribute('aria-expanded'),
        paragraphs: Array.from(pop.querySelectorAll('p')).map((p) => p.textContent),
        userSelect: cs.userSelect,
        anchoredBelow: pRect.top >= bRect.bottom - 1,
        withinDialogX: pRect.left >= dRect.left && pRect.right <= dRect.right,
        withinWindow: pRect.left >= 0 && pRect.right <= window.innerWidth && pRect.top >= 0 && pRect.bottom <= window.innerHeight,
      };
    })()`);

    assert.notEqual(opened.tagName, 'DIALOG', 'Popover must not be a new dialog');
    assert.equal(opened.hidden, false, 'Popover must be visible after clicking icon');
    assert.equal(opened.ariaExpanded, 'true');
    assert.deepEqual(opened.paragraphs, EXPECTED_PARAGRAPHS);
    assert.equal(opened.userSelect, 'text');
    assert.equal(opened.anchoredBelow, true, 'Popover must be anchored under the icon');
    assert.equal(opened.withinDialogX, true, 'Popover must not overflow the dialog horizontally at 900px');
    assert.equal(opened.withinWindow, true, 'Popover must not overflow the 900px window');

    await evaluate(`document.querySelector('#jackalope-activity-dialog .info-popover-trigger').click()`);
    const afterSecondClick = await evaluate(`(() => {
      const btn = document.querySelector('#jackalope-activity-dialog .info-popover-trigger');
      const pop = document.getElementById('jackalope-activity-info-popover');
      return { hidden: pop.hidden, ariaExpanded: btn.getAttribute('aria-expanded'), focused: document.activeElement === btn };
    })()`);
    assert.equal(afterSecondClick.hidden, true);
    assert.equal(afterSecondClick.ariaExpanded, 'false');
    assert.equal(afterSecondClick.focused, true);

    await cdp('Input.dispatchKeyEvent', { type: 'keyDown', key: ' ', code: 'Space', windowsVirtualKeyCode: 32 });
    await cdp('Input.dispatchKeyEvent', { type: 'keyUp', key: ' ', code: 'Space', windowsVirtualKeyCode: 32 });
    await wait('document.getElementById("jackalope-activity-info-popover")?.hidden === false', 'popover opened via Space');

    await cdp('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
    await cdp('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
    const afterEscape = await evaluate(`(() => {
      const dialog = document.getElementById('jackalope-activity-dialog');
      const btn = dialog.querySelector('.info-popover-trigger');
      const pop = document.getElementById('jackalope-activity-info-popover');
      return {
        dialogOpen: dialog.open,
        popHidden: pop.hidden,
        ariaExpanded: btn.getAttribute('aria-expanded'),
        focused: document.activeElement === btn,
      };
    })()`);
    assert.equal(afterEscape.dialogOpen, true, 'Escape closes popover without closing Activity dialog');
    assert.equal(afterEscape.popHidden, true, 'Popover closes on Escape');
    assert.equal(afterEscape.ariaExpanded, 'false');
    assert.equal(afterEscape.focused, true, 'Focus returns to icon on Escape');

    await cdp('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Enter', code: 'Enter', text: '\r', windowsVirtualKeyCode: 13 });
    await cdp('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 });
    await wait('document.getElementById("jackalope-activity-info-popover")?.hidden === false', 'popover opened via Enter');

    await evaluate(`document.querySelector('#jackalope-activity-dialog .activity-dialog-title h3').click()`);
    const afterOutside = await evaluate(`(() => {
      const btn = document.querySelector('#jackalope-activity-dialog .info-popover-trigger');
      const pop = document.getElementById('jackalope-activity-info-popover');
      return {
        popHidden: pop.hidden,
        ariaExpanded: btn.getAttribute('aria-expanded'),
        focused: document.activeElement === btn,
      };
    })()`);
    assert.equal(afterOutside.popHidden, true, 'Popover closes on outside click');
    assert.equal(afterOutside.ariaExpanded, 'false');
    assert.equal(afterOutside.focused, true, 'Focus returns to icon on outside click');
    assert.equal(browser.errors.length, 0);
  } finally {
    if (browser) await browser.close();
    await runtime.close();
    await rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  }
});
