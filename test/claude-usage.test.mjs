import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runInNewContext } from 'node:vm';
import { spawnSync } from 'node:child_process';
import {
  CLAUDE_LOCAL_USAGE_NOTE,
  CLAUDE_MANUAL_USAGE_HINT,
  parseClaudeRateLimits,
  readClaudeLocalUsage,
  readClaudeRateLimits,
  writeClaudeRateLimitsSnapshot,
} from '../src/claude-usage.mjs';
import { readProviderQuota } from '../src/providers.mjs';
import { startWorkspace } from '../src/server.mjs';

test('readClaudeLocalUsage totals Today and This week tokens, deduplicates requestId, ignores old/corrupt lines, and never opens credential paths', async () => {
  const root = await mkdtemp(join(tmpdir(), 'jackalope-claude-usage-'));
  const claudeDir = join(root, '.claude');
  const projectsDir = join(claudeDir, 'projects');
  const projA = join(projectsDir, 'proj-a');
  const projB = join(projectsDir, 'proj-b');
  await mkdir(projA, { recursive: true });
  await mkdir(projB, { recursive: true });

  // Place fake credential/auth files that must NEVER be opened
  await writeFile(join(claudeDir, '.credentials.json'), '{"oauthToken":"secret-must-not-read"}', 'utf8');
  await writeFile(join(projectsDir, '.credentials.json'), '{"secret":"no"}', 'utf8');
  await writeFile(join(projA, 'auth.json'), '{"token":"no"}', 'utf8');
  await writeFile(join(projA, 'oauth-token.jsonl'), '{"timestamp":"2026-12-13T10:00:00Z","message":{"usage":{"input_tokens":99999}}}\n', 'utf8');

  const now = new Date('2026-12-13T15:00:00').getTime();
  const todayTs1 = new Date('2026-12-13T09:00:00').toISOString();
  const todayTs2 = new Date('2026-12-13T11:30:00').toISOString();
  const threeDaysAgo = new Date('2026-12-10T14:00:00').toISOString();
  const tenDaysAgo = new Date('2026-12-03T14:00:00').toISOString();

  // Streaming chunks with same requestId should deduplicate to max token total (1000, not 1500)
  const sessionA = [
    JSON.stringify({
      timestamp: todayTs1,
      requestId: 'req-1',
      message: {
        content: [{ type: 'text', text: 'private prompt or reply never retained' }],
        usage: { input_tokens: 300, output_tokens: 200 },
      },
    }),
    JSON.stringify({
      timestamp: todayTs1,
      requestId: 'req-1',
      message: {
        content: [{ type: 'text', text: 'updated streaming chunk' }],
        usage: { input_tokens: 300, output_tokens: 500, cache_creation_input_tokens: 100, cache_read_input_tokens: 100 },
      },
    }),
    '{not valid json at all',
    JSON.stringify({
      timestamp: todayTs2,
      requestId: 'req-2',
      message: { usage: { input_tokens: 400, output_tokens: 100 } },
    }),
    JSON.stringify({
      timestamp: tenDaysAgo,
      requestId: 'req-old',
      message: { usage: { input_tokens: 50_000, output_tokens: 50_000 } },
    }),
  ].join('\n') + '\n';

  const sessionB = [
    JSON.stringify({
      timestamp: threeDaysAgo,
      message: { id: 'msg-week', usage: { input_tokens: 2000, output_tokens: 500, cache_read_input_tokens: 500 } },
    }),
  ].join('\n') + '\n';

  await writeFile(join(projA, 'session-1.jsonl'), sessionA, 'utf8');
  await writeFile(join(projB, 'session-2.jsonl'), sessionB, 'utf8');

  const openedPaths = [];
  const spyReadFile = (filePath, encoding) => {
    openedPaths.push(String(filePath));
    return readFileSync(filePath, encoding);
  };

  try {
    const result = readClaudeLocalUsage({
      projectsDir,
      now,
      readdir: readdirSync,
      readFile: spyReadFile,
      stat: statSync,
    });

    assert.ok(result);
    assert.equal(result.kind, 'local-tokens');
    assert.equal(result.todayTokens, 1500); // req-1 (1000) + req-2 (500)
    assert.equal(result.weekTokens, 4500);  // today (1500) + msg-week (3000); req-old excluded
    assert.equal(result.todayTurns, 2);
    assert.equal(result.weekTurns, 3);
    assert.equal(result.note, CLAUDE_LOCAL_USAGE_NOTE);
    // Ensure no prompt/reply content leaked onto result
    assert.equal(JSON.stringify(result).includes('private prompt'), false);

    // Assert NO credential or auth file was ever opened
    assert.ok(openedPaths.length === 2, `Expected exactly 2 transcript files opened, got ${openedPaths.length}`);
    for (const p of openedPaths) {
      assert.equal(/credentials|auth\.json|token/i.test(p), false, `Must never open credential path: ${p}`);
    }
  } finally {
    await rm(root, { recursive: true, force: true, maxRetries: 5 });
  }
});

test('readClaudeLocalUsage fails silently for missing or corrupt directories', async () => {
  const root = await mkdtemp(join(tmpdir(), 'jackalope-claude-empty-'));
  try {
    // Missing dir
    assert.equal(readClaudeLocalUsage({ projectsDir: join(root, 'does-not-exist') }), null);

    // Only corrupt JSONL
    const proj = join(root, 'projects', 'broken');
    await mkdir(proj, { recursive: true });
    await writeFile(join(proj, 'corrupt.jsonl'), '{{{broken\nnot json\n', 'utf8');
    assert.equal(readClaudeLocalUsage({ projectsDir: join(root, 'projects') }), null);
  } finally {
    await rm(root, { recursive: true, force: true, maxRetries: 5 });
  }
});

test('Claude Code local usage is opt-in (off by default) via showUnderAgent and never fakes a percentage', async () => {
  const root = await mkdtemp(join(tmpdir(), 'jackalope-claude-optin-'));
  const workspaceRoot = join(root, 'workspace');
  const stateDirectory = join(root, 'state');
  await mkdir(workspaceRoot, { recursive: true });
  await mkdir(stateDirectory, { recursive: true });

  let readCalls = 0;
  let mockReading = {
    kind: 'local-tokens',
    todayTokens: 12_400,
    weekTokens: 98_500,
    todayTurns: 4,
    weekTurns: 20,
    note: CLAUDE_LOCAL_USAGE_NOTE,
    checkedAt: new Date().toISOString(),
  };

  const ws = await startWorkspace({
    port: 0,
    workspaceRoot,
    stateDirectory,
    adapters: {
      discoverProviders: async () => [
        { id: 'claude-code', label: 'Claude Code', mode: 'cli', installed: true, available: true, version: '2.1.346' },
      ],
      readProviderQuota: async () => ({ status: 'unknown' }),
      readClaudeLocalUsage: () => {
        readCalls += 1;
        return mockReading;
      },
    },
  });

  const post = async (action, fields = {}) => {
    const res = await fetch(`${ws.origin}/api/control`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: ws.origin, 'x-jackalope-token': ws.token },
      body: JSON.stringify({ action, ...fields }),
    });
    assert.equal(res.status, 200);
    return (await res.json()).result;
  };
  const getSnapshot = async () => {
    const res = await fetch(`${ws.origin}/api/control`, {
      headers: { 'x-jackalope-token': ws.token },
    });
    assert.equal(res.status, 200);
    return res.json();
  };

  try {
    await post('provider.refresh', {});
    // Default: opt-in is OFF -> reader must NOT be called
    const snapOff = await getSnapshot();
    assert.equal(readCalls, 0);
    const claudeOff = snapOff.usage.find((u) => u.providerId === 'claude-code');
    assert.ok(claudeOff);
    assert.equal(claudeOff.remaining, null);
    assert.equal(claudeOff.limited, false);
    assert.deepEqual(claudeOff.localUsage, {
      supported: true,
      enabled: false,
      todayTokens: null,
      weekTokens: null,
      note: CLAUDE_MANUAL_USAGE_HINT,
    });

    // Opt in via showUnderAgent -> reader IS called, returns honest token totals and still null remaining %
    await post('preference.save', { preferences: { usageSettings: { 'claude-code': { showUnderAgent: true } } } });
    const snapOn = await getSnapshot();
    assert.ok(readCalls >= 1);
    const claudeOn = snapOn.usage.find((u) => u.providerId === 'claude-code');
    assert.equal(claudeOn.remaining, null);
    assert.equal(claudeOn.limited, false);
    assert.deepEqual(claudeOn.localUsage, {
      supported: true,
      enabled: true,
      todayTokens: 12_400,
      weekTokens: 98_500,
      note: CLAUDE_LOCAL_USAGE_NOTE,
    });

    // Opted in, but no local files found -> honest /usage hint, no fake 0%
    mockReading = null;
    const snapMissing = await getSnapshot();
    const claudeMissing = snapMissing.usage.find((u) => u.providerId === 'claude-code');
    assert.equal(claudeMissing.remaining, null);
    assert.deepEqual(claudeMissing.localUsage, {
      supported: true,
      enabled: true,
      todayTokens: null,
      weekTokens: null,
      note: CLAUDE_MANUAL_USAGE_HINT,
    });
  } finally {
    await ws.close();
    await rm(root, { recursive: true, force: true, maxRetries: 5 });
  }
});

test('UI renders Claude Code checkbox and usage rows for opted-out, opted-in with tokens, and opted-in without files without percentage bars or innerHTML', async () => {
  const appSource = readFileSync(new URL('../public/app.mjs', import.meta.url), 'utf8');
  const extract = (startMarker, endMarker) => {
    const start = appSource.indexOf(startMarker);
    const end = appSource.indexOf(endMarker, start);
    assert.ok(start >= 0 && end > start, `Could not extract ${startMarker}..${endMarker}`);
    return appSource.slice(start, end);
  };

  class StubTextNode {
    constructor(text) { this.textContent = String(text); }
  }
  class StubElement {
    children = [];
    dataset = {};
    attributes = new Map();
    style = { setProperty() {} };
    textContent = '';
    className = '';
    checked = false;
    colSpan = 1;
    constructor(tag) { this.tag = tag; }
    append(...nodes) {
      for (const n of nodes) {
        if (n !== undefined && n !== null) this.children.push(typeof n === 'string' ? new StubTextNode(n) : n);
      }
    }
    replaceChildren(...nodes) { this.children = []; this.append(...nodes); }
    setAttribute(k, v) { this.attributes.set(k, String(v)); }
    addEventListener() {}
    set innerHTML(_) { assert.fail('Usage UI must never use innerHTML'); }
  }
  const walk = (node, pred, out = []) => {
    if (!node) return out;
    if (pred(node)) out.push(node);
    for (const c of node.children ?? []) walk(c, pred, out);
    return out;
  };
  const allText = (node) => {
    if (!node) return '';
    if (node instanceof StubTextNode) return node.textContent;
    return [node.textContent || '', ...(node.children ?? []).map(allText)].filter(Boolean).join(' ').trim();
  };

  const containers = { providers: new StubElement('div'), usage: new StubElement('div') };
  const state = {
    providers: [{ id: 'claude-code', label: 'Claude Code', mode: 'cli', installed: true, available: true, version: '2.1.346' }],
    usage: [],
    preferences: { usageSettings: {} },
  };
  const ctx = {
    Node: StubElement,
    document: { createElement: (tag) => new StubElement(tag), createTextNode: (t) => new StubTextNode(t) },
    localStorage: { getItem: () => null },
    $: (id) => containers[id],
    list: (v) => (Array.isArray(v) ? v : []),
    getProviders: () => state.providers,
    workbenchPanes: { paneMark: () => new StubElement('span') },
    perform: () => Promise.resolve(),
    when: (v) => String(v),
    updateDogieUsage: () => {},
    checkUsageAlerts: () => {},
    noticeLifetime: () => ({}),
    state,
  };
  const fns = runInNewContext([
    extract('function item(', 'function setContent('),
    extract('function setContent(', 'const feedbackLifetime ='),
    extract('let currentAlert = null', 'let checkingUsageAlerts = false;'),
    '({ renderProviders, renderUsage })',
  ].join('\n'), ctx);

  // 1. Opted out (default)
  state.usage = [{
    providerId: 'claude-code',
    label: 'Claude Code',
    remaining: null,
    limited: false,
    windows: [],
    localUsage: { supported: true, enabled: false, todayTokens: null, weekTokens: null, note: CLAUDE_MANUAL_USAGE_HINT },
  }];
  fns.renderProviders();
  fns.renderUsage();
  const providerText = allText(containers.providers);
  assert.ok(providerText.includes('Show usage under agent'));
  assert.equal(walk(containers.providers, (n) => n.tag === 'button' && n.textContent === '🔔').length, 0);
  assert.ok(allText(containers.usage).includes(CLAUDE_MANUAL_USAGE_HINT));
  assert.equal(walk(containers.usage, (n) => n.className === 'usage-bar').length, 0);

  // 2. Opted in with local token counts
  state.preferences.usageSettings['claude-code'] = { showUnderAgent: true };
  state.usage = [{
    providerId: 'claude-code',
    label: 'Claude Code',
    remaining: null,
    limited: false,
    windows: [],
    localUsage: { supported: true, enabled: true, todayTokens: 12_400, weekTokens: 148_200, note: CLAUDE_LOCAL_USAGE_NOTE },
  }];
  fns.renderProviders();
  fns.renderUsage();
  const usageText = allText(containers.usage);
  assert.ok(usageText.includes('12.4k tokens'));
  assert.ok(usageText.includes('148.2k tokens'));
  assert.ok(usageText.includes(CLAUDE_LOCAL_USAGE_NOTE));
  assert.equal(walk(containers.usage, (n) => n.className === 'usage-bar').length, 0);

  // 3. Opted in without local files -> fallback hint, no percentage bar
  state.usage = [{
    providerId: 'claude-code',
    label: 'Claude Code',
    remaining: null,
    limited: false,
    windows: [],
    localUsage: { supported: true, enabled: true, todayTokens: null, weekTokens: null, note: CLAUDE_MANUAL_USAGE_HINT },
  }];
  fns.renderUsage();
  assert.ok(allText(containers.usage).includes(CLAUDE_MANUAL_USAGE_HINT));
  assert.equal(walk(containers.usage, (n) => n.className === 'usage-bar').length, 0);

  // 4. Real statusLine rate_limits present -> real percentage bars + alert bell take priority over Path B
  state.usage = [{
    providerId: 'claude-code',
    label: 'Claude Code',
    remaining: 66,
    limited: false,
    source: 'provider',
    windows: [
      { id: 'five_hour', group: 'claude', label: '5-hour', durationMinutes: 300, remainingPercent: 66, resetAt: '2026-12-13T18:00:00.000Z' },
      { id: 'seven_day', group: 'claude', label: '7-day', durationMinutes: 10080, remainingPercent: 88, resetAt: '2026-12-20T00:00:00.000Z' },
    ],
    localUsage: { supported: true, enabled: true, todayTokens: 12_400, weekTokens: 148_200, note: CLAUDE_LOCAL_USAGE_NOTE },
  }];
  fns.renderProviders();
  fns.renderUsage();
  assert.equal(walk(containers.providers, (n) => n.tag === 'button' && n.textContent === '🔔').length, 1);
  assert.equal(walk(containers.usage, (n) => n.className === 'usage-bar').length, 2);
  assert.ok(allText(containers.usage).includes('66.0%'));
  assert.ok(allText(containers.usage).includes('88.0%'));
});

test('parseClaudeRateLimits handles Unix seconds resets_at, optional windows, and ignores expired windows', () => {
  const now = Date.parse('2026-12-13T12:00:00Z');
  const future5hSec = Math.floor(Date.parse('2026-12-13T17:00:00Z') / 1000);
  const future7dSec = Math.floor(Date.parse('2026-12-19T12:00:00Z') / 1000);
  const pastSec = Math.floor(Date.parse('2026-12-13T11:59:00Z') / 1000);

  // Both valid
  const both = parseClaudeRateLimits({
    rate_limits: {
      five_hour: { used_percentage: 34, resets_at: future5hSec },
      seven_day: { used_percentage: 12.5, resets_at: future7dSec },
    },
  }, { now });
  assert.ok(both);
  assert.equal(both.status, 'known');
  assert.equal(both.remainingPercent, 66);
  assert.equal(both.windows.length, 2);
  assert.equal(both.windows[0].durationMinutes, 300);
  assert.equal(both.windows[0].remainingPercent, 66);
  assert.equal(both.windows[0].resetAt, '2026-12-13T17:00:00.000Z');
  assert.equal(both.windows[1].durationMinutes, 10080);
  assert.equal(both.windows[1].remainingPercent, 87.5);
  assert.equal(both.windows[1].resetAt, '2026-12-19T12:00:00.000Z');

  // Expired five_hour ignored, valid seven_day kept
  const partial = parseClaudeRateLimits({
    rate_limits: {
      five_hour: { used_percentage: 95, resets_at: pastSec },
      seven_day: { used_percentage: 20, resets_at: future7dSec },
    },
  }, { now });
  assert.ok(partial);
  assert.equal(partial.windows.length, 1);
  assert.equal(partial.windows[0].id, 'seven_day');
  assert.equal(partial.remainingPercent, 80);

  // Both expired or absent -> null
  assert.equal(parseClaudeRateLimits({
    rate_limits: {
      five_hour: { used_percentage: 50, resets_at: pastSec },
      seven_day: { used_percentage: 50, resets_at: pastSec },
    },
  }, { now }), null);
  assert.equal(parseClaudeRateLimits({ model: { display_name: 'Claude' } }, { now }), null);
});

test('writeClaudeRateLimitsSnapshot, readProviderQuota, and jackalope claude-statusline CLI persist only rate_limits and enforce trusted manifest rule', async () => {
  const root = await mkdtemp(join(tmpdir(), 'jackalope-statusline-'));
  const snapshotFile = join(root, 'claude-rate-limits.json');
  const future5hSec = Math.floor((Date.now() + 3_600_000) / 1000);
  const future7dSec = Math.floor((Date.now() + 86_400_000 * 5) / 1000);

  try {
    const payload = {
      model: { display_name: 'Claude Opus' },
      secretField: 'must-not-be-saved',
      rate_limits: {
        five_hour: { used_percentage: 40, resets_at: future5hSec },
        seven_day: { used_percentage: 15, resets_at: future7dSec },
      },
    };
    const line = writeClaudeRateLimitsSnapshot(payload, { file: snapshotFile });
    assert.equal(line, '[Claude Opus] | 5h: 40% 7d: 15%');

    // Verify saved JSON contains ONLY rate_limits + observedAt (no extra fields)
    const savedRaw = readFileSync(snapshotFile, 'utf8');
    assert.equal(savedRaw.includes('must-not-be-saved'), false);

    // readProviderQuota returns real known quota for trusted claude-code
    const quota = await readProviderQuota('claude-code', {
      refresh: true,
      claudeRateLimitsFile: snapshotFile,
      manifest: { id: 'claude-code', providerId: 'claude-code', source: 'user', binary: 'claude' },
    });
    assert.equal(quota.status, 'known');
    assert.equal(quota.remainingPercent, 60);
    assert.equal(quota.windows.length, 2);

    // Untrusted project-layer manifest must NOT be honored
    const untrusted = await readProviderQuota('claude-code', {
      refresh: true,
      claudeRateLimitsFile: snapshotFile,
      manifest: { id: 'claude-code', providerId: 'claude-code', source: 'project', binary: 'claude' },
    });
    assert.equal(untrusted.status, 'unknown');

    // CLI subcommand: jackalope claude-statusline --out <file>
    const cliFile = join(root, 'cli-rate-limits.json');
    const run = spawnSync(process.execPath, ['bin/jackalope.mjs', 'claude-statusline', '--out', cliFile], {
      input: JSON.stringify(payload),
      encoding: 'utf8',
    });
    assert.equal(run.status, 0);
    assert.equal(run.stdout.trim(), '[Claude Opus] | 5h: 40% 7d: 15%');
    const fromCli = readClaudeRateLimits({ file: cliFile });
    assert.ok(fromCli);
    assert.equal(fromCli.remainingPercent, 60);

    // Corrupt stdin fails silently with exit 0
    const badRun = spawnSync(process.execPath, ['bin/jackalope.mjs', 'claude-statusline', '--out', cliFile], {
      input: '{not-json',
      encoding: 'utf8',
    });
    assert.equal(badRun.status, 0);
  } finally {
    await rm(root, { recursive: true, force: true, maxRetries: 5 });
  }
});
