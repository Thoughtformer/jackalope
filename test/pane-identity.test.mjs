import test from 'node:test';
import assert from 'node:assert/strict';
import { resolvePaneAgent, detectNeedsPaneMarker } from '../public/pane-terminal-detect.mjs';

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

  // Pane already identified as claude (from user typing `claude` or initial banner)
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

test('pane clears identity when returning to shell prompt and detects next agent started', () => {
  const atPrompt = resolvePaneAgent({
    currentAgent: 'claude',
    startedAgent: 'claude',
    agentHint: undefined,
    rows: ['Session ended.', 'PS C:\\Projects\\demo> '],
    agentBanners: AGENT_BANNERS,
  });

  assert.equal(atPrompt.agent, undefined);
  assert.equal(atPrompt.shellPrompt, true);
  assert.equal(atPrompt.clearStarted, true);

  const nextAgent = resolvePaneAgent({
    currentAgent: undefined,
    startedAgent: undefined,
    agentHint: 'codex',
    rows: ['OpenAI Codex (v0.2.0)', 'Ready.'],
    agentBanners: AGENT_BANNERS,
  });

  assert.equal(nextAgent.agent, 'codex');
});

test('uninitialized pane detects first matching banner and locks to it', () => {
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
