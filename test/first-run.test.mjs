import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import test from 'node:test';
import { startWorkspace } from '../src/server.mjs';
import { browserSession } from '../src/test-browser.mjs';

test('live browser: four questions, then the chosen layout with no agent started unasked', { skip: process.platform !== 'win32' }, async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'jackalope-first-run-'));
  await mkdir(join(directory, 'ws'));
  const runtime = await startWorkspace({
    port: 0, workspaceRoot: join(directory, 'ws'), stateDirectory: join(directory, 'state'),
    adapters: { discoverProviders: async () => [], runProvider: async () => ({ ok: true, text: '', exitCode: 0, usage: {} }) },
  });
  const browser = await browserSession(join(directory, 'edge'));
  t.after(async () => {
    await browser.close();
    await runtime.close();
    await rm(directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }).catch(() => {});
  });
  const { cdp, evaluate, wait, errors } = browser;
  const shots = resolve('.agent/design/first-run-built');
  await mkdir(shots, { recursive: true });
  const shot = async (name) => writeFile(join(shots, `${name}.png`), Buffer.from((await cdp('Page.captureScreenshot', {})).data, 'base64'));
  const click = (selector) => evaluate(`document.querySelector(${JSON.stringify(selector)}).click()`);
  const heading = (text) => wait(`document.querySelector('#first-run-dialog h2')?.textContent === ${JSON.stringify(text)}`, text);

  await cdp('Emulation.setDeviceMetricsOverride', { width: 1280, height: 720, deviceScaleFactor: 1, mobile: false });
  await cdp('Page.navigate', { url: runtime.bootstrapUrl });
  await wait('document.getElementById("first-run-dialog")?.open === true', 'first run opened');
  await heading('What are you working on?');
  await shot('1-project');
  await click('#first-run-open');

  await heading('Which agents?');
  await wait('Boolean(document.querySelector("#first-run-next"))', 'agents listed');
  await wait('!document.querySelector("#first-run-dialog").textContent.includes("Looking for agents")', 'agent check done');
  await shot('2-agents');
  // Leave every agent unticked so the test never launches a real one.
  await evaluate('document.querySelectorAll("#first-run-dialog [data-agent][aria-pressed=true]").forEach((node) => document.querySelector(`#first-run-dialog [data-agent=${node.dataset.agent}]`).click())');
  await click('#first-run-next');

  await heading('Any web chats alongside?');
  await shot('3-chats');
  await click('#first-run-next');

  await heading('How should it be laid out?');
  assert.equal(await evaluate('document.querySelector("#first-run-dialog [data-layout=solo]").getAttribute("aria-pressed")'), 'true');
  assert.equal(await evaluate('document.querySelectorAll("#first-run-dialog [data-layout=quad] .first-run-picture i").length'), 4);
  await click('#first-run-dialog [data-layout=quad]');
  assert.equal(await evaluate('document.querySelector("#first-run-dialog [data-layout=quad]").getAttribute("aria-pressed")'), 'true');
  await shot('4-layout');
  await click('#first-run-workflow');
  await click('#first-run-start');

  await wait('document.getElementById("first-run-dialog").open === false', 'setup finished');
  await wait('document.querySelectorAll("#workbench-panes .workbench-pane[data-kind=terminal]:not([hidden])").length === 4', 'quad layout on screen');
  assert.equal(await evaluate('localStorage.getItem("jackalope-setup-choice")'), 'completed');
  assert.equal(errors.length, 0, JSON.stringify(errors));
});

test('live browser: skipping setup leaves a next step that reopens it', { skip: process.platform !== 'win32' }, async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'jackalope-skip-'));
  await mkdir(join(directory, 'ws'));
  const runtime = await startWorkspace({
    port: 0, workspaceRoot: join(directory, 'ws'), stateDirectory: join(directory, 'state'),
    adapters: { discoverProviders: async () => [], runProvider: async () => ({ ok: true, text: '', exitCode: 0, usage: {} }) },
  });
  const browser = await browserSession(join(directory, 'edge'));
  t.after(async () => {
    await browser.close();
    await runtime.close();
    await rm(directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }).catch(() => {});
  });
  const { cdp, evaluate, wait, errors } = browser;
  await cdp('Emulation.setDeviceMetricsOverride', { width: 1280, height: 720, deviceScaleFactor: 1, mobile: false });
  await cdp('Page.navigate', { url: runtime.bootstrapUrl });
  await wait('document.getElementById("first-run-dialog")?.open === true', 'first run opened');
  await evaluate('document.getElementById("first-run-skip").click()');
  await wait('Boolean(document.getElementById("skipped-next-step"))', 'next step shown');
  // The open button follows the agent check, which finds nothing on a machine without agents.
  await wait('Boolean(document.getElementById("skipped-open-agent"))', 'open button').catch(() => {});
  await mkdir(resolve('.agent/design/first-run-built'), { recursive: true });
  await writeFile(resolve('.agent/design/first-run-built/5-skipped.png'), Buffer.from((await cdp('Page.captureScreenshot', {})).data, 'base64'));
  await evaluate('document.getElementById("skipped-finish-setup").click()');
  await wait('document.getElementById("first-run-dialog").open === true', 'setup reopened');
  assert.equal(errors.length, 0, JSON.stringify(errors));
});
