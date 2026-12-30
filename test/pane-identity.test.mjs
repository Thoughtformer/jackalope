import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  detectCommandAgentHint,
  detectNeedsPaneMarker,
  liveRows,
  resolvePaneAgent,
} from '../public/pane-terminal-detect.mjs';
import { createWorkbench } from '../src/workbench.mjs';
import { removeTempSync } from './remove-temp.mjs';

test('liveRows ignores scrollback and bounds the scan to 40 live rows', () => {
  const active = { viewportY: 0, baseY: 100, getLine: i => ({ translateToString: () => String(i) }) };
  const rows = liveRows({ rows: 60, buffer: { active } });
  assert.equal(rows.length, 40);
  assert.equal(rows[0], '120');
  assert.equal(rows.at(-1), '159');
});

const AGENT_BANNERS = {
  codex: /OpenAI Codex \(v\d/,
  claude: /Claude Code/,
  gemini: /Gemini CLI/,
  agy: /\bAntigravity\b/,
  grok: /Grok Build/,
};

test('pane keeps Claude Code identity when hc output mentions Antigravity or Codex', () => {
  const rows = [
    'Claude Code v1.0.0',
    '> hc ls',
    't1  myproj-claude  live  Claude Code',
    't2  myproj-agy     live  Antigravity',
    't3  myproj-codex   live  OpenAI Codex (v0.1.0)',
    '> hc send myproj-agy "Read .agent/tasks/t1.md"',
  ];

  const resolved = resolvePaneAgent({
    currentAgent: 'claude',
    startedAgent: undefined,
    agentHint: undefined,
    rows,
    agentBanners: AGENT_BANNERS,
  });

  assert.equal(resolved.agent, 'claude');
  assert.equal(resolved.shellPrompt, false);
});

test('pane keeps explicitly started agent identity even if other banners appear first', () => {
  const rows = [
    'OpenAI Codex (v0.1.0)',
    'Antigravity',
  ];

  const resolved = resolvePaneAgent({
    currentAgent: undefined,
    startedAgent: 'claude',
    agentHint: undefined,
    rows,
    agentBanners: AGENT_BANNERS,
  });

  assert.equal(resolved.agent, 'claude');
});

test('typed "codex build x" does not change identity when an agent is already established', () => {
  assert.equal(detectCommandAgentHint('codex build x', { currentAgent: 'claude' }), undefined);
  assert.equal(detectCommandAgentHint('codex build x', { startedAgent: 'claude' }), undefined);
  assert.equal(detectCommandAgentHint('codex build x', { currentAgent: undefined, startedAgent: undefined }), 'codex');
  assert.equal(detectCommandAgentHint('  claude.exe --resume abc', {}), 'claude');
});

test('roster text with prompt-like last row does not clear or hijack identity', () => {
  const rosterWithPrompt = [
    '| Role | Agent | Backup |',
    '| Builder | agy | codex |',
    '- claude: Claude Code',
    'PS C:\\Projects\\demo> ',
  ];

  // Single poll with prompt-like last row must NOT clear identity
  const firstPoll = resolvePaneAgent({
    currentAgent: 'claude',
    startedAgent: 'claude',
    agentHint: undefined,
    rows: rosterWithPrompt,
    agentBanners: AGENT_BANNERS,
    consecutiveShellPrompts: 0,
  });
  assert.equal(firstPoll.agent, 'claude');
  assert.equal(firstPoll.shellPrompt, false);
  assert.equal(firstPoll.clearStarted, false);
  assert.equal(firstPoll.consecutiveShellPrompts, 1);

  // If current agent banner is still on screen, even consecutive polls must NOT clear identity
  const withBanner = ['Claude Code v1.0.0', ...rosterWithPrompt];
  const pollA = resolvePaneAgent({
    currentAgent: 'claude',
    startedAgent: 'claude',
    agentHint: undefined,
    rows: withBanner,
    agentBanners: AGENT_BANNERS,
    consecutiveShellPrompts: 0,
  });
  const pollB = resolvePaneAgent({
    currentAgent: 'claude',
    startedAgent: 'claude',
    agentHint: undefined,
    rows: withBanner,
    agentBanners: AGENT_BANNERS,
    consecutiveShellPrompts: pollA.consecutiveShellPrompts,
  });
  assert.equal(pollB.agent, 'claude');
  assert.equal(pollB.shellPrompt, false);
  assert.equal(pollB.consecutiveShellPrompts, 0);
});

test('banner matching is anchored to row start so roster text cannot match uninitialized pane', () => {
  const rosterOnly = [
    't1  myproj-claude  live  Claude Code',
    '| Builder | Antigravity | OpenAI Codex (v0.1.0) |',
    'NEEDS PANE: codex',
  ];

  const resolved = resolvePaneAgent({
    currentAgent: undefined,
    startedAgent: undefined,
    agentHint: undefined,
    rows: rosterOnly,
    agentBanners: AGENT_BANNERS,
  });

  assert.equal(resolved.agent, undefined);
});

test('NEEDS PANE output does not change established identity', () => {
  const resolved = resolvePaneAgent({
    currentAgent: 'claude',
    startedAgent: 'claude',
    agentHint: undefined,
    rows: ['Working...', 'NEEDS PANE: codex'],
    agentBanners: AGENT_BANNERS,
  });

  assert.equal(resolved.agent, 'claude');
  assert.equal(resolved.shellPrompt, false);
});

test('pane clears identity after consecutive shell prompts with no banner and detects next agent', () => {
  const promptRows = ['Session ended.', 'PS C:\\Projects\\demo> '];
  const firstPrompt = resolvePaneAgent({
    currentAgent: 'claude',
    startedAgent: 'claude',
    agentHint: undefined,
    rows: promptRows,
    agentBanners: AGENT_BANNERS,
    consecutiveShellPrompts: 0,
  });
  assert.equal(firstPrompt.agent, 'claude');
  assert.equal(firstPrompt.shellPrompt, false);
  assert.equal(firstPrompt.consecutiveShellPrompts, 1);

  const secondPrompt = resolvePaneAgent({
    currentAgent: 'claude',
    startedAgent: 'claude',
    agentHint: undefined,
    rows: promptRows,
    agentBanners: AGENT_BANNERS,
    consecutiveShellPrompts: firstPrompt.consecutiveShellPrompts,
  });
  assert.equal(secondPrompt.agent, undefined);
  assert.equal(secondPrompt.shellPrompt, true);
  assert.equal(secondPrompt.clearStarted, true);

  const nextAgent = resolvePaneAgent({
    currentAgent: undefined,
    startedAgent: undefined,
    agentHint: 'codex',
    rows: ['OpenAI Codex (v0.2.0)', 'Ready.'],
    agentBanners: AGENT_BANNERS,
  });
  assert.equal(nextAgent.agent, 'codex');
});

test('uninitialized pane detects first row-start matching banner and locks to it', () => {
  const first = resolvePaneAgent({
    currentAgent: undefined,
    startedAgent: undefined,
    agentHint: undefined,
    rows: ['Claude Code v2.0', 'hc ls shows Antigravity'],
    agentBanners: AGENT_BANNERS,
  });

  assert.equal(first.agent, 'claude');
});

test('detectNeedsPaneMarker finds NEEDS PANE: <agent> line', () => {
  assert.equal(detectNeedsPaneMarker(['Working...', 'NEEDS PANE: codex']), 'codex');
  assert.equal(detectNeedsPaneMarker(['  NEEDS PANE: agy  ', 'done']), 'agy');
  assert.equal(detectNeedsPaneMarker(['No marker here']), null);
});

test('tool.terminalAgent refuses swapping an active session from one named agent to another except via null', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'jk-identity-'));
  const stateDirectory = path.join(root, '.jackalope');
  fs.mkdirSync(stateDirectory, { recursive: true });
  const wb = createWorkbench({ root, stateDirectory });
  try {
    const started = await wb.handle('tool.terminalStart', { cols: 80, rows: 24 });
    assert.ok(started?.id, 'terminal session started');

    await wb.handle('tool.terminalAgent', { id: started.id, agent: 'claude' });
    // Re-asserting the same agent is idempotent.
    await wb.handle('tool.terminalAgent', { id: started.id, agent: 'claude' });

    // Direct swap from claude -> codex on an active session must fail with 409.
    await assert.rejects(
      wb.handle('tool.terminalAgent', { id: started.id, agent: 'codex' }),
      { statusCode: 409 },
    );

    // Clearing via null then setting codex succeeds.
    await wb.handle('tool.terminalAgent', { id: started.id, agent: null });
    await wb.handle('tool.terminalAgent', { id: started.id, agent: 'codex' });
  } finally {
    await wb.close();
    removeTempSync(root);
  }
});
