import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runInNewContext } from 'node:vm';
import { spawnSync } from 'node:child_process';
import {
  CLAUDE_FOREIGN_STATUSLINE_MSG,
  CLAUDE_LOCAL_USAGE_NOTE,
  CLAUDE_MANUAL_USAGE_HINT,
  CLAUDE_STATUSLINE_WAITING_HINT,
  buildJackalopeStatusLineCommand,
  classifyClaudeStatusLine,
  disableClaudeStatusLine,
  enableClaudeStatusLine,
  inspectClaudeStatusLine,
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
      claudeSettingsFile: join(root, 'claude-settings.json'),
      claudeRateLimitsFile: join(root, 'claude-rate-limits.json'),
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
      statusLine: {
        state: 'off',
        lastSeenMinutes: null,
        reason: null,
        waitingHint: CLAUDE_STATUSLINE_WAITING_HINT,
      },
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
      statusLine: {
        state: 'off',
        lastSeenMinutes: null,
        reason: null,
        waitingHint: CLAUDE_STATUSLINE_WAITING_HINT,
      },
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
      statusLine: {
        state: 'off',
        lastSeenMinutes: null,
        reason: null,
        waitingHint: CLAUDE_STATUSLINE_WAITING_HINT,
      },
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
  assert.ok(allText(containers.usage).includes('66.0% left'));
  assert.ok(allText(containers.usage).includes('88.0% left'));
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
    assert.equal(line, '[Claude Opus] | 5h used 40% | 7d used 15%');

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
    assert.equal(run.stdout.trim(), '[Claude Opus] | 5h used 40% | 7d used 15%');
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

test('Claude settings.json editor: create, merge, spaces in paths, foreign refused, invalid JSON refused, backup+rollback, stale detection, remove only ours', async () => {
  const root = await mkdtemp(join(tmpdir(), 'jackalope-claude-settings-'));
  const settingsFile = join(root, '.claude', 'settings.json');
  const nodeWithSpaces = 'C:\\Program Files\\nodejs\\node.exe';
  const cliWithSpaces = 'C:\\My Projects\\J.A.C.K.A.L.O.P.E\\bin\\jackalope.mjs';
  const oldCliPath = 'C:\\Old Install\\bin\\jackalope.mjs';
  const fixedNow = new Date('2026-12-13T08:09:10').getTime();

  try {
    // 1. Create if missing + spaces quoted properly
    const created = enableClaudeStatusLine({
      settingsFile,
      nodePath: nodeWithSpaces,
      cliPath: cliWithSpaces,
      now: fixedNow,
    });
    assert.equal(created.ok, true);
    assert.equal(created.backupPath, null);
    const createdJson = JSON.parse(readFileSync(settingsFile, 'utf8'));
    assert.equal(createdJson.statusLine.type, 'command');
    assert.equal(
      createdJson.statusLine.command,
      buildJackalopeStatusLineCommand({ nodePath: nodeWithSpaces, cliPath: cliWithSpaces }),
    );
    assert.ok(createdJson.statusLine.command.includes(`"${nodeWithSpaces}"`));
    assert.ok(createdJson.statusLine.command.includes(`"${cliWithSpaces}"`));
    assert.equal(inspectClaudeStatusLine({ settingsFile, cliPath: cliWithSpaces }).kind, 'ours');
    assert.equal(inspectClaudeStatusLine({ settingsFile, cliPath: cliWithSpaces }).stale, false);

    // Stale detection when install path changed
    const staleInspect = inspectClaudeStatusLine({ settingsFile, cliPath: oldCliPath });
    assert.equal(staleInspect.kind, 'ours');
    assert.equal(staleInspect.stale, true);

    // 2. Merge preserves other keys + creates timestamped backup
    await writeFile(settingsFile, JSON.stringify({ theme: 'dark', permissions: { allow: ['Read'] } }, null, 2), 'utf8');
    const merged = enableClaudeStatusLine({
      settingsFile,
      nodePath: nodeWithSpaces,
      cliPath: cliWithSpaces,
      now: fixedNow,
    });
    assert.equal(merged.ok, true);
    assert.match(merged.backupPath, /settings\.json\.bak-20261213-080910$/);
    const mergedJson = JSON.parse(readFileSync(settingsFile, 'utf8'));
    assert.equal(mergedJson.theme, 'dark');
    assert.deepEqual(mergedJson.permissions, { allow: ['Read'] });
    assert.equal(mergedJson.statusLine.type, 'command');

    // 3. Rollback on write/rename error restores original file
    const beforeRollback = readFileSync(settingsFile, 'utf8');
    assert.throws(() => enableClaudeStatusLine({
      settingsFile,
      nodePath: nodeWithSpaces,
      cliPath: cliWithSpaces,
      now: fixedNow + 1000,
      rename: () => { throw new Error('Simulated rename failure'); },
    }), /Simulated rename failure/);
    assert.equal(readFileSync(settingsFile, 'utf8'), beforeRollback);

    // 4. Removal removes ONLY our statusLine and preserves other keys
    const removed = disableClaudeStatusLine({ settingsFile, cliPath: cliWithSpaces, now: fixedNow + 2000 });
    assert.equal(removed.ok, true);
    assert.equal(removed.removed, true);
    const afterRemove = JSON.parse(readFileSync(settingsFile, 'utf8'));
    assert.equal('statusLine' in afterRemove, false);
    assert.equal(afterRemove.theme, 'dark');

    // 5. Foreign statusLine is refused (never overwritten) and never removed
    const foreignContent = JSON.stringify({ theme: 'dark', statusLine: { type: 'command', command: 'my-custom-bar --json' } }, null, 2);
    await writeFile(settingsFile, foreignContent, 'utf8');
    const blocked = enableClaudeStatusLine({ settingsFile, nodePath: nodeWithSpaces, cliPath: cliWithSpaces, now: fixedNow + 3000 });
    assert.equal(blocked.ok, false);
    assert.equal(blocked.blocked, true);
    assert.equal(blocked.reason, CLAUDE_FOREIGN_STATUSLINE_MSG);
    assert.equal(readFileSync(settingsFile, 'utf8'), foreignContent);

    const noRemoveForeign = disableClaudeStatusLine({ settingsFile, cliPath: cliWithSpaces, now: fixedNow + 4000 });
    assert.equal(noRemoveForeign.removed, false);
    assert.equal(noRemoveForeign.foreign, true);
    assert.equal(readFileSync(settingsFile, 'utf8'), foreignContent);

    // 6. Invalid JSON refused (file untouched)
    await writeFile(settingsFile, '{broken json', 'utf8');
    assert.throws(() => enableClaudeStatusLine({ settingsFile, cliPath: cliWithSpaces }), /invalid JSON/i);
    assert.equal(readFileSync(settingsFile, 'utf8'), '{broken json');
    assert.equal(inspectClaudeStatusLine({ settingsFile, cliPath: cliWithSpaces }).kind, 'invalid');
    assert.equal(classifyClaudeStatusLine(null).kind, 'none');
  } finally {
    await rm(root, { recursive: true, force: true, maxRetries: 5 });
  }
});

test('claude.statusline control actions enforce consent:true, reconcile duplicate claude/claude-code rows, and UI renders consent + all 5 row states', async () => {
  const root = await mkdtemp(join(tmpdir(), 'jackalope-claude-ctrl-'));
  const workspaceRoot = join(root, 'workspace');
  const stateDirectory = join(root, 'state');
  const settingsFile = join(root, '.claude', 'settings.json');
  await mkdir(workspaceRoot, { recursive: true });
  await mkdir(stateDirectory, { recursive: true });

  const ws = await startWorkspace({
    port: 0,
    workspaceRoot,
    stateDirectory,
    adapters: {
      discoverProviders: async () => [
        { id: 'claude-code', label: 'Claude Code', mode: 'cli', installed: true, available: true, version: '2.1.346' },
      ],
      readProviderQuota: async () => ({ status: 'unknown' }),
      readClaudeLocalUsage: () => null,
      claudeSettingsFile: settingsFile,
      claudeRateLimitsFile: join(root, 'claude-rate-limits.json'),
    },
  });

  const postRaw = (action, fields = {}) => fetch(`${ws.origin}/api/control`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin: ws.origin, 'x-jackalope-token': ws.token },
    body: JSON.stringify({ action, ...fields }),
  });

  try {
    await postRaw('provider.refresh', {});

    // 1. Nothing written before consent:true
    const denied = await postRaw('claude.statusline.enable', { providerId: 'claude-code' });
    assert.equal(denied.status, 400);
    assert.equal(inspectClaudeStatusLine({ settingsFile }).kind, 'none');

    // 2. With consent:true, writes settings.json and snapshot transitions to waiting
    const allowed = await postRaw('claude.statusline.enable', { providerId: 'claude-code', consent: true });
    assert.equal(allowed.status, 200);
    assert.equal(inspectClaudeStatusLine({ settingsFile }).kind, 'ours');
    const snapWaiting = await (await fetch(`${ws.origin}/api/control`, { headers: { 'x-jackalope-token': ws.token } })).json();
    const claudeRow = snapWaiting.usage.find((u) => u.providerId === 'claude-code');
    assert.equal(claudeRow.localUsage.statusLine.state, 'waiting');

    // 3. Detecting terminal 'claude' reconciles into 'claude-code' (no duplicate row)
    await postRaw('provider.detected', { session: 'term-1', agent: 'claude' });
    const snapDedup = await (await fetch(`${ws.origin}/api/control`, { headers: { 'x-jackalope-token': ws.token } })).json();
    const claudeRows = snapDedup.usage.filter((u) => u.providerId === 'claude' || u.providerId === 'claude-code');
    assert.equal(claudeRows.length, 1);
    assert.equal(claudeRows[0].providerId, 'claude-code');

    // 4. Disable removes only ours and sets state back to off
    const disabled = await postRaw('claude.statusline.disable', { providerId: 'claude-code' });
    assert.equal(disabled.status, 200);
    assert.equal(inspectClaudeStatusLine({ settingsFile }).kind, 'none');
  } finally {
    await ws.close();
    await rm(root, { recursive: true, force: true, maxRetries: 5 });
  }

  // 5. UI consent dialog + all 5 row states (Off, Waiting, Live, Stale + Repair, Blocked)
  const appSource = readFileSync(new URL('../public/app.mjs', import.meta.url), 'utf8');
  const extract = (startMarker, endMarker) => {
    const start = appSource.indexOf(startMarker);
    const end = appSource.indexOf(endMarker, start);
    assert.ok(start >= 0 && end > start, `Could not extract ${startMarker}..${endMarker}`);
    return appSource.slice(start, end);
  };
  class StubTextNode { constructor(t) { this.textContent = String(t); } }
  class StubElement {
    children = []; dataset = {}; attributes = new Map(); listeners = new Map();
    style = { setProperty() {} }; textContent = ''; className = ''; checked = false; open = false; hidden = false; colSpan = 1;
    constructor(tag) { this.tag = tag; }
    append(...nodes) { for (const n of nodes) if (n != null) this.children.push(typeof n === 'string' ? new StubTextNode(n) : n); }
    replaceChildren(...nodes) { this.children = []; this.append(...nodes); }
    setAttribute(k, v) { this.attributes.set(k, String(v)); }
    addEventListener(e, fn) { const l = this.listeners.get(e) ?? []; l.push(fn); this.listeners.set(e, l); }
    dispatch(e, p = {}) { for (const fn of this.listeners.get(e) ?? []) fn({ currentTarget: this, preventDefault() {}, ...p }); }
    click() { this.dispatch('click'); }
    focus() {}
    showModal() { this.open = true; }
    close() { this.open = false; }
    set innerHTML(_) { assert.fail('Must never use innerHTML'); }
  }
  const walk = (n, pred, out = []) => { if (!n) return out; if (pred(n)) out.push(n); for (const c of n.children ?? []) walk(c, pred, out); return out; };
  const allText = (n) => !n ? '' : n instanceof StubTextNode ? n.textContent : [n.textContent || '', ...(n.children ?? []).map(allText)].filter(Boolean).join(' ').trim();

  const containers = { providers: new StubElement('div'), usage: new StubElement('div') };
  const body = new StubElement('body');
  const performed = [];
  const state = {
    providers: [{ id: 'claude-code', label: 'Claude Code', mode: 'cli', installed: true, available: true, version: '2.1.346' }],
    usage: [],
    preferences: { usageSettings: {} },
  };
  const ctx = {
    Node: StubElement,
    document: { createElement: (t) => new StubElement(t), createTextNode: (t) => new StubTextNode(t), body },
    localStorage: { getItem: () => null },
    $: (id) => containers[id],
    list: (v) => (Array.isArray(v) ? v : []),
    getProviders: () => state.providers,
    workbenchPanes: { paneMark: () => new StubElement('span') },
    perform: async (action, fields) => { performed.push([action, fields]); return { ok: true }; },
    tell: () => {},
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
    '({ renderProviders, renderUsage, claudeUsageConsentDialog })',
  ].join('\n'), ctx);

  // Off + consent gate: ticking checkbox opens dialog, reverts checkbox, sends ZERO requests until Allow
  state.usage = [{
    providerId: 'claude-code', label: 'Claude Code', remaining: null, limited: false, windows: [],
    localUsage: { supported: true, enabled: false, todayTokens: null, weekTokens: null, note: CLAUDE_MANUAL_USAGE_HINT, statusLine: { state: 'off', lastSeenMinutes: null, reason: null, waitingHint: CLAUDE_STATUSLINE_WAITING_HINT } },
  }];
  fns.renderProviders();
  assert.ok(allText(containers.providers).includes('Off'));
  const checkbox = walk(containers.providers, (n) => n.tag === 'input' && n.type === 'checkbox')[0];
  checkbox.checked = true;
  checkbox.dispatch('change');
  assert.equal(checkbox.checked, false);
  assert.equal(fns.claudeUsageConsentDialog.open, true);
  assert.equal(performed.length, 0);
  assert.ok(allText(fns.claudeUsageConsentDialog).includes('Jackalope will add a status line to your Claude Code settings so it can read your plan usage. It reads only the usage numbers. You can turn this off any time.'));

  // Clicking Allow sends claude.statusline.enable with consent:true
  walk(fns.claudeUsageConsentDialog, (n) => n.tag === 'button' && n.textContent === 'Allow')[0].click();
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(performed[0][0], 'claude.statusline.enable');
  assert.deepEqual({ ...performed[0][1] }, { providerId: 'claude-code', consent: true });

  // Waiting for first session
  state.usage[0].localUsage.statusLine = { state: 'waiting', lastSeenMinutes: null, reason: null, waitingHint: CLAUDE_STATUSLINE_WAITING_HINT };
  fns.renderProviders();
  assert.ok(allText(containers.providers).includes('Waiting for first session'));
  assert.ok(allText(containers.providers).includes(CLAUDE_STATUSLINE_WAITING_HINT));

  // Live (last seen 3 min ago)
  state.usage[0].localUsage.statusLine = { state: 'live', lastSeenMinutes: 3, reason: null, waitingHint: CLAUDE_STATUSLINE_WAITING_HINT };
  fns.renderProviders();
  assert.ok(allText(containers.providers).includes('Live (last seen 3 min ago)'));

  // Stale + one-click Repair
  state.usage[0].localUsage.statusLine = { state: 'stale', lastSeenMinutes: null, reason: null, waitingHint: CLAUDE_STATUSLINE_WAITING_HINT };
  fns.renderProviders();
  assert.ok(allText(containers.providers).includes('Stale'));
  const repairBtn = walk(containers.providers, (n) => n.tag === 'button' && n.textContent === 'Repair')[0];
  assert.ok(repairBtn);
  repairBtn.click();
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(performed[1][0], 'claude.statusline.repair');
  assert.deepEqual({ ...performed[1][1] }, { providerId: 'claude-code', consent: true });

  // Blocked
  state.usage[0].localUsage.statusLine = { state: 'blocked', lastSeenMinutes: null, reason: CLAUDE_FOREIGN_STATUSLINE_MSG, waitingHint: CLAUDE_STATUSLINE_WAITING_HINT };
  fns.renderProviders();
  assert.ok(allText(containers.providers).includes('Blocked'));
  assert.ok(allText(containers.providers).includes(CLAUDE_FOREIGN_STATUSLINE_MSG));
});

test('snapshot immediately picks up newly written claude-rate-limits.json without provider.refresh and reflects Live/Waiting state even when showUnderAgent is false', async () => {
  const root = await mkdtemp(join(tmpdir(), 'jackalope-claude-live-snap-'));
  const workspaceRoot = join(root, 'workspace');
  const stateDirectory = join(root, 'state');
  const settingsFile = join(root, '.claude', 'settings.json');
  const rateLimitsFile = join(root, 'claude-rate-limits.json');
  await mkdir(workspaceRoot, { recursive: true });
  await mkdir(stateDirectory, { recursive: true });

  const ws = await startWorkspace({
    port: 0,
    workspaceRoot,
    stateDirectory,
    adapters: {
      discoverProviders: async () => [
        { id: 'claude-code', label: 'Claude Code', mode: 'cli', installed: true, available: true, version: '2.1.346' },
      ],
      readProviderQuota: async () => ({ status: 'unknown' }),
      readClaudeLocalUsage: () => ({
        kind: 'local-tokens',
        todayTokens: 249_000,
        weekTokens: 249_000,
        todayTurns: 5,
        weekTurns: 5,
        note: CLAUDE_LOCAL_USAGE_NOTE,
        checkedAt: new Date().toISOString(),
      }),
      claudeSettingsFile: settingsFile,
      claudeRateLimitsFile: rateLimitsFile,
    },
  });

  const post = (action, fields = {}) => fetch(`${ws.origin}/api/control`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin: ws.origin, 'x-jackalope-token': ws.token },
    body: JSON.stringify({ action, ...fields }),
  });
  const snap = async () => (await fetch(`${ws.origin}/api/control`, { headers: { 'x-jackalope-token': ws.token } })).json();

  try {
    await post('provider.refresh', {});

    // Enable statusLine -> Waiting (no snapshot yet, local token fallback present)
    await post('claude.statusline.enable', { providerId: 'claude-code', consent: true });
    const s1 = (await snap()).usage.find((u) => u.providerId === 'claude-code');
    assert.equal(s1.localUsage.statusLine.state, 'waiting');
    assert.equal(s1.remaining, null);
    assert.equal(s1.localUsage.todayTokens, 249_000);

    // Simulate Claude Code running jackalope claude-statusline AFTER startup (no provider.refresh!)
    const nowSec = Math.floor(Date.now() / 1000);
    writeClaudeRateLimitsSnapshot({
      model: { display_name: 'Opus 5.5' },
      rate_limits: {
        five_hour: { used_percentage: 44, resets_at: nowSec + 3600 },
        seven_day: { used_percentage: 7, resets_at: nowSec + 86400 * 5 },
      },
    }, { file: rateLimitsFile });

    // Next snapshot poll IMMEDIATELY surfaces real 5-hour (56%) and 7-day (93%) bars + Live state
    const s2 = (await snap()).usage.find((u) => u.providerId === 'claude-code');
    assert.equal(s2.remaining, 56);
    assert.equal(s2.windows.length, 2);
    assert.equal(s2.windows[0].remainingPercent, 56);
    assert.equal(s2.windows[1].remainingPercent, 93);
    assert.equal(s2.localUsage.statusLine.state, 'live');
    assert.equal(typeof s2.localUsage.statusLine.lastSeenMinutes, 'number');

    // Even if showUnderAgent is toggled off in preferences while our statusLine is still in settings.json,
    // row state remains Live (Off ONLY when our statusLine entry is absent)
    await post('preference.save', { preferences: { usageSettings: { 'claude-code': { showUnderAgent: false } } } });
    const s3 = (await snap()).usage.find((u) => u.providerId === 'claude-code');
    assert.equal(s3.localUsage.statusLine.state, 'live');
    assert.equal(s3.remaining, 56);

    // Removing our statusLine transitions state to Off
    await post('claude.statusline.disable', { providerId: 'claude-code' });
    const s4 = (await snap()).usage.find((u) => u.providerId === 'claude-code');
    assert.equal(s4.localUsage.statusLine.state, 'off');
  } finally {
    await ws.close();
    await rm(root, { recursive: true, force: true, maxRetries: 5 });
  }
});

test('used_percentage 43 (5h) and 7 (7d) display explicit "used" in footer and "left" + matching bar fill (57% / 93%) in Usage table and Dogies', async () => {
  const root = await mkdtemp(join(tmpdir(), 'jackalope-claude-pct-'));
  const snapshotFile = join(root, 'claude-rate-limits.json');
  const now = Date.parse('2026-12-13T12:00:00Z');
  const future5hSec = Math.floor((now + 3_600_000) / 1000);
  const future7dSec = Math.floor((now + 86_400_000 * 5) / 1000);

  try {
    const payload = {
      model: { display_name: 'Opus 5.5' },
      rate_limits: {
        five_hour: { used_percentage: 43, resets_at: future5hSec },
        seven_day: { used_percentage: 7, resets_at: future7dSec },
      },
    };
    const footer = writeClaudeRateLimitsSnapshot(payload, { file: snapshotFile, now });
    assert.equal(footer, '[Opus 5.5] | 5h used 43% | 7d used 7%');

    const parsed = readClaudeRateLimits({ file: snapshotFile, now });
    assert.ok(parsed);
    assert.equal(parsed.remainingPercent, 57);
    assert.equal(parsed.windows[0].remainingPercent, 57);
    assert.equal(parsed.windows[1].remainingPercent, 93);

    const appSource = readFileSync(new URL('../public/app.mjs', import.meta.url), 'utf8');
    const extract = (startMarker, endMarker) => {
      const start = appSource.indexOf(startMarker);
      const end = appSource.indexOf(endMarker, start);
      assert.ok(start >= 0 && end > start, `Could not extract ${startMarker}..${endMarker}`);
      return appSource.slice(start, end);
    };
    class StubTextNode { constructor(t) { this.textContent = String(t); } }
    class StubElement {
      children = []; dataset = {}; attributes = new Map(); props = new Map();
      style = { setProperty: (k, v) => { this.props.set(k, v); } };
      classList = { toggle() {} };
      textContent = ''; className = ''; checked = false; open = false; hidden = false; colSpan = 1;
      constructor(tag) { this.tag = tag; }
      append(...nodes) { for (const n of nodes) if (n != null) this.children.push(typeof n === 'string' ? new StubTextNode(n) : n); }
      replaceChildren(...nodes) { this.children = []; this.append(...nodes); }
      setAttribute(k, v) { this.attributes.set(k, String(v)); }
      addEventListener() {}
      closest(sel) { return sel === '.dogie-actions' ? this : null; }
      querySelector(sel) {
        if (sel === '.dogie-usage') return this.children.find((c) => c.className?.includes('dogie-usage')) ?? null;
        return null;
      }
      querySelectorAll(sel) {
        if (sel === '.dogie-row') return this.children.filter((c) => c.className?.includes('dogie-row'));
        return [];
      }
      remove() {}
      set innerHTML(_) { assert.fail('Must never use innerHTML'); }
    }
    const walk = (n, pred, out = []) => { if (!n) return out; if (pred(n)) out.push(n); for (const c of n.children ?? []) walk(c, pred, out); return out; };
    const allText = (n) => !n ? '' : n instanceof StubTextNode ? n.textContent : [n.textContent || '', ...(n.children ?? []).map(allText)].filter(Boolean).join(' ').trim();

    const dogieRow = new StubElement('button');
    dogieRow.className = 'sidebar-row dogie-row';
    dogieRow.dataset.agentId = 'claude';
    const dogieList = new StubElement('div');
    dogieList.append(dogieRow);

    const containers = { providers: new StubElement('div'), usage: new StubElement('div'), 'dogie-list': dogieList };
    const state = {
      providers: [{ id: 'claude-code', label: 'Claude Code', mode: 'cli', installed: true, available: true, version: '2.1.346' }],
      usage: [{
        providerId: 'claude-code',
        label: 'Claude Code',
        remaining: parsed.remainingPercent,
        limited: false,
        source: 'provider',
        windows: parsed.windows,
        localUsage: {
          supported: true,
          enabled: true,
          todayTokens: 287_800,
          weekTokens: 287_800,
          note: CLAUDE_LOCAL_USAGE_NOTE,
        },
      }],
      preferences: { usageSettings: { 'claude-code': { showUnderAgent: true } } },
    };
    const ctx = {
      Node: StubElement,
      document: { createElement: (t) => new StubElement(t), createTextNode: (t) => new StubTextNode(t), body: new StubElement('body') },
      localStorage: { getItem: () => null },
      $: (id) => containers[id],
      list: (v) => (Array.isArray(v) ? v : []),
      getProviders: () => state.providers,
      workbenchPanes: { paneMark: () => new StubElement('span') },
      perform: async () => ({ ok: true }),
      tell: () => {},
      when: (v) => String(v),
      checkUsageAlerts: () => {},
      noticeLifetime: () => ({}),
      state,
    };
    const fns = runInNewContext([
      extract('function item(', 'function setContent('),
      extract('function setContent(', 'const feedbackLifetime ='),
      extract('let currentAlert = null', 'let checkingUsageAlerts = false;'),
      extract('function updateDogieUsage(', 'function renderWorkflows('),
      '({ renderUsage, updateDogieUsage })',
    ].join('\n'), ctx);

    fns.renderUsage();

    // Usage table shows explicit "left" labels and matching remaining % bar fills
    const usageText = allText(containers.usage);
    assert.ok(usageText.includes('57.0% left'));
    assert.ok(usageText.includes('93.0% left'));
    const usageBars = walk(containers.usage, (n) => n.className === 'usage-bar');
    assert.equal(usageBars.length, 2);
    assert.equal(usageBars[0].props.get('--usage-width'), '57%');
    assert.equal(usageBars[1].props.get('--usage-width'), '93%');

    // Dogies card shows matching remaining % bar fills and NOT local token totals
    const dogieBars = walk(dogieRow, (n) => n.className === 'usage-bar');
    assert.equal(dogieBars.length, 2);
    assert.equal(dogieBars[0].props.get('--usage-width'), '57%');
    assert.equal(dogieBars[1].props.get('--usage-width'), '93%');
    const dogieUsageWrap = walk(dogieRow, (n) => n.className === 'dogie-usage')[0];
    assert.match(dogieUsageWrap.dataset.tip, /^Daily: 57\.0% remaining · Resets .+ · Weekly: 93\.0% remaining · Resets .+$/);
    assert.equal(allText(dogieRow).includes('287.8k'), false);
  } finally {
    await rm(root, { recursive: true, force: true, maxRetries: 5 });
  }
});
