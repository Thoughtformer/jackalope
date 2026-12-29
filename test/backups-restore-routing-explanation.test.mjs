import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  backupConfigFile,
  listConfigBackups,
  loadAllocation,
  MAX_CONFIG_BACKUPS,
  restoreConfigBackup,
  saveAllocationRoutes,
} from '../src/allocation-config.mjs';
import { appendActivity, readActivity } from '../src/activity-record.mjs';
import { parseRoutingToml } from '../src/mux/router.mjs';
import { buildRoutingExplanation, explainRouteChoice, routeJob } from '../src/workflows.mjs';
import {
  getHelperUnassignableReason,
  ROLE_SKIP_VALUE,
  validateRoleAssignments,
} from '../public/guided-setup-logic.mjs';
import { removeTemp } from './remove-temp.mjs';

test('parseRoutingToml attaches [x.y] sub-tables under [[array]] and unquotes quoted keys', () => {
  const toml = `
[[surface]]
id = "codex"
"quoted-key" = "value-1"
'single-key' = "value-2"
inline = { "a-b" = "TOP", 'c-d' = "STRONG" }

[surface.ratings]
implementation = "TOP"
review = "STRONG"
`;
  const parsed = parseRoutingToml(toml);
  assert.equal(Array.isArray(parsed.surface), true);
  assert.equal(parsed.surface.length, 1);
  assert.equal(parsed.surface[0].id, 'codex');
  assert.equal(parsed.surface[0]['quoted-key'], 'value-1');
  assert.equal(parsed.surface[0]['single-key'], 'value-2');
  assert.deepEqual(parsed.surface[0].inline, { 'a-b': 'TOP', 'c-d': 'STRONG' });
  assert.deepEqual(parsed.surface[0].ratings, { implementation: 'TOP', review: 'STRONG' });
});

test('config backups are written before change, pruned to last 20 without deleting other files, and restore works + logs to Activity', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'jackalope-backups-'));
  try {
    const allocFile = path.join(dir, 'allocation.toml');
    const unrelatedFile = path.join(dir, 'keep-me.txt');
    await fs.writeFile(unrelatedFile, 'do not delete', 'utf8');
    const starter = await fs.readFile(path.resolve('kit/ALLOCATION.toml'), 'utf8');
    await fs.writeFile(allocFile, starter, 'utf8');

    // Create 25 timestamped backups and verify strictly last 20 are kept
    for (let i = 0; i < 25; i += 1) {
      const stampDate = new Date(2026, 0, 1, 10, 0, i);
      backupConfigFile(allocFile, { now: stampDate });
    }
    const backups = listConfigBackups(allocFile);
    assert.equal(backups.length, MAX_CONFIG_BACKUPS);
    assert.equal(await fs.readFile(unrelatedFile, 'utf8'), 'do not delete');

    // Modify routes via saveAllocationRoutes (creates another backup), then restore the older backup
    saveAllocationRoutes({ implementation: ['claude', 'codex'] }, { file: allocFile });
    const afterChange = loadAllocation({ file: allocFile });
    assert.deepEqual(afterChange.routes.implementation, ['claude', 'codex']);

    const listAfter = listConfigBackups(allocFile);
    assert.equal(listAfter.length, MAX_CONFIG_BACKUPS);
    const oldestInWindow = listAfter[listAfter.length - 1];
    const restored = restoreConfigBackup(allocFile, oldestInWindow.name, { validateAllocation: true });
    assert.equal(restored.restoredFrom, oldestInWindow.name);
    assert.ok(restored.backupPath, 'Current file should be backed up before restore');

    // Path traversal rejected
    assert.throws(() => restoreConfigBackup(allocFile, '../keep-me.txt'), /Invalid backup name/);

    // Activity record accepts config.restored and task.sent with why line
    appendActivity(dir, { eventType: 'config.restored', detail: `Restored allocation.toml from backup ${oldestInWindow.name}` });
    appendActivity(dir, {
      agentId: 'codex',
      eventType: 'task.sent',
      detail: 'Implement fix routed to codex',
      why: 'codex: first choice in your allocation [routes] for Implementation (available and within usage limit).',
    });
    const entries = readActivity(dir);
    assert.equal(entries.length, 2);
    assert.equal(entries[0].eventType, 'task.sent');
    assert.match(entries[0].why, /first choice in your allocation \[routes\]/);
    assert.equal(entries[1].eventType, 'config.restored');
  } finally {
    await removeTemp(dir);
  }
});

test('buildRoutingExplanation and explainRouteChoice reflect live router data and honest not-yet limits', () => {
  const allocation = loadAllocation({ file: path.resolve('kit/ALLOCATION.toml') });
  const preferences = { routes: { implementation: ['codex', 'claude'] } };
  const providers = [
    { id: 'codex', available: true, mode: 'cli', supportsWorkspaceWrite: true, models: [] },
    { id: 'claude', available: true, mode: 'cli', supportsWorkspaceWrite: true, models: [] },
  ];

  const explained = buildRoutingExplanation({ allocation, preferences, providers });
  assert.equal(explained.counts.savedTaskCount, 1);
  assert.equal(explained.counts.readyCount, 2);
  const fullText = explained.paragraphs.join(' ');
  assert.match(fullText, /explicit assignments first/i);
  assert.match(fullText, /starting point/i);
  assert.match(fullText, /at least 5 finished jobs/i);
  assert.match(fullText, /usage mode/i);

  const job = { task: 'implementation', access: 'workspace', priority: 'normal' };
  const route = routeJob(job, providers, {}, preferences, Date.now(), allocation.routes);
  assert.equal(route.providerId, 'codex');
  const why = explainRouteChoice(job, route, allocation, preferences);
  assert.match(why, /codex: first choice in your saved route for Implementation/i);
});

test('validateRoleAssignments enforces Reviewer != Builder when >=2 ready, warns for 1, allows explicit skip, and blocks unready helpers', () => {
  const twoReady = [
    { id: 'codex', label: 'Codex', installed: true, signedIn: true },
    { id: 'claude', label: 'Claude Code', installed: true, signedIn: true },
    { id: 'agy', label: 'Antigravity', installed: false, signedIn: false },
    { id: 'gemini', label: 'Gemini', installed: true, signedIn: false },
  ];

  assert.equal(getHelperUnassignableReason(twoReady[2]), 'Not installed');
  assert.equal(getHelperUnassignableReason(twoReady[3]), 'Not signed in');
  assert.equal(getHelperUnassignableReason(twoReady[0]), '');

  // Reviewer == Builder with >=2 ready helpers is an error
  const sameErr = validateRoleAssignments({
    planner: ['claude'],
    explorer: ['claude'],
    builder: ['codex'],
    reviewer: ['codex'],
  }, twoReady);
  assert.equal(sameErr.ok, false);
  assert.ok(sameErr.errors.some((e) => /Reviewer must be different from Builder/.test(e)));

  // Assigning not-installed or not-signed-in helper is blocked with reason
  const unreadyErr = validateRoleAssignments({
    planner: ['agy'],
    explorer: ['gemini'],
    builder: ['codex'],
    reviewer: ['claude'],
  }, twoReady);
  assert.equal(unreadyErr.ok, false);
  assert.ok(unreadyErr.errors.some((e) => /Not installed/.test(e)));
  assert.ok(unreadyErr.errors.some((e) => /Not signed in/.test(e)));

  // Explicit skip is allowed
  const withSkip = validateRoleAssignments({
    planner: ['claude'],
    explorer: [ROLE_SKIP_VALUE],
    builder: ['codex'],
    reviewer: ['claude'],
  }, twoReady);
  assert.equal(withSkip.ok, true);

  // 1 ready helper allows Builder == Reviewer with a visible warning
  const oneReady = [{ id: 'codex', label: 'Codex', installed: true, signedIn: true }];
  const singleWarn = validateRoleAssignments({
    planner: ['codex'],
    explorer: ['codex'],
    builder: ['codex'],
    reviewer: ['codex'],
  }, oneReady);
  assert.equal(singleWarn.ok, true);
  assert.ok(singleWarn.warnings.some((w) => /Only one helper is ready/.test(w)));
});
