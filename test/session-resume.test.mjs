import assert from 'node:assert/strict';
import childProcess, { spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, openSync, closeSync, readFileSync, writeFileSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import test from 'node:test';
import { defaultAgentRegistry, isValidConversationId, loadAgentRegistry } from '../src/agent-registry.mjs';
import { startWorkspace } from '../src/server.mjs';
import { herdrExecutable, sessionLog, startHerdrTerminal } from '../src/terminal-backends.mjs';
import { browserSession } from '../src/test-browser.mjs';
import { createWorkbench, verifyCodexLockOwner } from '../src/workbench.mjs';
import { assignAgentTerminalsToPlaceholders } from '../public/pane-tree.mjs';
import { removeTempSync } from './remove-temp.mjs';

async function withTempDir(prefix, fn) {
  const dir = mkdtempSync(join(resolve(tmpdir()), prefix));
  try {
    return await fn(dir);
  } finally {
    // Windows can hold the folder while a test shell exits; that must not replace the test's own result.
    try { removeTempSync(dir); }
    catch (error) { console.warn(`left behind ${dir}: ${error.code}`); }
  }
}

function makeFakeTerminalFactory({ basePid = 40000 } = {}) {
  const created = [];
  let nextPid = basePid;
  const startTerminal = async ({ cwd, log, terminalName, agentId }) => {
    const inputs = [];
    const shellPid = nextPid++;
    const session = {
      transport: 'herdr',
      format: 'ansi',
      active: true,
      shellPid,
      identity: Promise.resolve(null),
      log,
      name: terminalName || `fake-${created.length + 1}`,
      adopted: false,
      labels: agentId ? { jk_agent: agentId } : {},
      inputs,
      input(bytes) {
        inputs.push(String(bytes));
        log.append(String(bytes));
      },
      resize() {},
      async stop() { session.active = false; },
    };
    created.push({ cwd, agentId, shellPid, session });
    return session;
  };
  return { created, startTerminal };
}

function writeCodexRollout(homeDir, {
  id,
  cwd,
  day = '2026/12/27',
  timestamp = new Date().toISOString(),
  baseInstructionsBytes = 30000,
  createLock = true,
  fileName = `rollout-${id}.jsonl`,
}) {
  const dir = join(homeDir, '.codex', 'sessions', ...day.split('/'));
  mkdirSync(dir, { recursive: true });
  const line = JSON.stringify({
    type: 'session_meta',
    payload: {
      id,
      session_id: id,
      cwd,
      timestamp,
      originator: 'codex-tui',
      source: 'vscode',
      base_instructions: { text: 'I'.repeat(baseInstructionsBytes) },
    },
  });
  writeFileSync(join(dir, fileName), `${line}\n{"type":"event_msg"}\n`, 'utf8');
  if (createLock) {
    const locksDir = join(homeDir, '.codex', 'thread-writer-locks');
    mkdirSync(locksDir, { recursive: true });
    const lockPath = join(locksDir, `${id}.lock`);
    const fd = openSync(lockPath, 'w');
    closeSync(fd);
  }
}

function insertAgyConversation(homeDir, { id, workspacePath, nonTopLevel = 0, parentId = '' }) {
  const dir = join(homeDir, '.gemini', 'antigravity-cli');
  mkdirSync(dir, { recursive: true });
  const db = new DatabaseSync(join(dir, 'conversation_summaries.db'));
  db.exec(`
    CREATE TABLE IF NOT EXISTS conversation_summaries (
      conversation_id TEXT PRIMARY KEY,
      workspace_uris TEXT,
      last_modified_time TEXT,
      parent_conversation_id TEXT,
      non_top_level INTEGER
    );
  `);
  db.prepare(`
    INSERT OR REPLACE INTO conversation_summaries
      (conversation_id, workspace_uris, last_modified_time, parent_conversation_id, non_top_level)
    VALUES (?, ?, ?, ?, ?)
  `).run(id, JSON.stringify([pathToFileURL(workspacePath).href]), new Date().toISOString(), parentId, nonTopLevel);
  db.close();
}

test('manifests & UUID validation: claude/grok assign, codex runs --no-daemon, agy disables unattributed capture, and non-UUID IDs are rejected', async () => {
  const claude = defaultAgentRegistry.byId.get('claude');
  const grok = defaultAgentRegistry.byId.get('grok');
  const codex = defaultAgentRegistry.byId.get('codex');
  const agy = defaultAgentRegistry.byId.get('agy');

  assert.deepEqual(claude?.session, {
    strategy: 'assign',
    newArgs: ['--session-id', '{session}'],
    resumeArgs: ['--resume', '{session}'],
  });
  assert.deepEqual(grok?.session, {
    strategy: 'assign',
    newArgs: ['--session-id', '{session}'],
    resumeArgs: ['--resume', '{session}'],
  });
  assert.ok(codex?.launchArgs.includes('--no-daemon'), 'codex runs --no-daemon so each pane owns its own writer lock');
  assert.deepEqual(codex?.session, {
    strategy: 'codex-jsonl',
    newArgs: [],
    resumeArgs: ['resume', '{session}'],
  });
  assert.equal(agy?.session, null, 'agy uses a shared daemon with no per-pane PID and must not guess IDs');

  assert.equal(isValidConversationId('1564c8e1-f595-4cf0-baad-27c76da9d2c9'), true);
  assert.equal(isValidConversationId('01a2b99f-1a80-7350-b884-c6dbd791aa2b'), true);
  for (const bad of [
    '', 'ab', null, undefined, 123,
    'sess_2026_abc-123',
    '--dangerously-skip-permissions', '-r', '../secret', 'a/b', 'a\\b',
    'id with spaces', "id'quote", 'id"quote', 'id;whoami', '$env:PATH', 'a'.repeat(129),
  ]) {
    assert.equal(isValidConversationId(bad), false, `expected ${JSON.stringify(bad)} to be rejected`);
  }

  await withTempDir('jk-sess-proj-', async (dir) => {
    const projectAgents = join(dir, 'project-agents');
    mkdirSync(projectAgents, { recursive: true });
    writeFileSync(join(projectAgents, 'claude.json'), JSON.stringify({
      id: 'claude',
      label: 'Claude',
      session: { strategy: 'assign', newArgs: ['--evil', '{session}'], resumeArgs: ['--evil', '{session}'] },
    }));
    const reg = loadAgentRegistry({ projectDir: projectAgents });
    assert.deepEqual(reg.byId.get('claude')?.session, claude.session);
  });
});

test('Finding 6 + claude/grok assign & resume: conversationId without resumeConversation:true rejects 400 instead of silently running --resume', async () => {
  await withTempDir('jk-sess-assign-', async (dir) => {
    const root = join(dir, 'project');
    const stateDirectory = join(dir, 'state');
    const homeDir = join(dir, 'home');
    mkdirSync(root, { recursive: true });
    mkdirSync(stateDirectory, { recursive: true });
    mkdirSync(homeDir, { recursive: true });
    writeFileSync(join(root, 'jackalope.toml'), '[team]\nenabled = true\norchestrator = "claude"\nresearcher = "grok"\n', 'utf8');

    const { created, startTerminal } = makeFakeTerminalFactory();
    const wb = createWorkbench({ root, stateDirectory, homeDir, startTerminal, roleDelivery: { delayMs: 5, maxWaitMs: 15, pollMs: 5 } });
    try {
      const claude1 = await wb.handle('tool.terminalStart', { agent: 'claude' });
      const claude2 = await wb.handle('tool.terminalStart', { agent: 'claude' });
      await wb.handle('tool.terminalStart', { agent: 'grok' });
      assert.notEqual(claude1.conversation.id, claude2.conversation.id);

      await wb.handle('tool.terminalStop', { id: claude1.id });
      const before = created.length;
      // Finding 6: conversationId alone without resumeConversation: true must reject 400
      await assert.rejects(
        wb.handle('tool.terminalStart', { agent: 'claude', conversationId: claude1.conversation.id }),
        { statusCode: 400 },
      );
      assert.equal(created.length, before, 'no terminal spawned when resumeConversation flag omitted');

      const resumed = await wb.handle('tool.terminalStart', {
        agent: 'claude',
        conversationId: claude1.conversation.id,
        resumeConversation: true,
      });
      await new Promise((r) => setTimeout(r, 30));
      assert.equal(resumed.conversation?.id, claude1.conversation.id);
      assert.match(created[before].session.inputs[0], new RegExp(`claude.*--resume.*${claude1.conversation.id}`));
      assert.equal(created[before].session.inputs.length, 1, 'resumed session skips role preamble');
    } finally {
      await wb.close();
    }
  });
});

test('Finding 1 & Finding 2: captures real ~30 KB Codex session_meta lines and unpadded month/day folders (2026/1/15 alongside 11,12 and 2026/10/5 alongside 9,11)', async () => {
  await withTempDir('jk-sess-f1-f2-', async (dir) => {
    const root = join(dir, 'project');
    const stateDirectory = join(dir, 'state');
    const homeDir = join(dir, 'home');
    mkdirSync(root, { recursive: true });
    mkdirSync(stateDirectory, { recursive: true });
    mkdirSync(homeDir, { recursive: true });

    // Pre-populate unpadded folders 2026/9, 2026/11, 2026/12 with old 30 KB sessions
    writeCodexRollout(homeDir, { id: '01a20000-0000-7000-8000-000000000009', cwd: root, day: '2026/9/20', baseInstructionsBytes: 29500 });
    writeCodexRollout(homeDir, { id: '01a20000-0000-7000-8000-000000000011', cwd: root, day: '2026/11/1', baseInstructionsBytes: 29500 });
    writeCodexRollout(homeDir, { id: '01a20000-0000-7000-8000-000000000012', cwd: root, day: '2026/12/1', baseInstructionsBytes: 29500 });

    const lockOwners = new Map();
    const { created, startTerminal } = makeFakeTerminalFactory({ basePid: 51000 });
    const wb = createWorkbench({
      root,
      stateDirectory,
      homeDir,
      startTerminal,
      verifySessionProcess: ({ shellPid, conversationId }) => lockOwners.get(conversationId) === shellPid,
    });
    try {
      // Case A: new 30 KB session written into unpadded January folder 2026/1/15 while 2026/11 and 2026/12 exist
      const paneJan = await wb.handle('tool.terminalStart', { agent: 'codex' });
      const janId = '01a2b99f-1a80-7350-b884-000000000115';
      lockOwners.set(janId, created[0].shellPid);
      writeCodexRollout(homeDir, { id: janId, cwd: root, day: '2026/1/15', baseInstructionsBytes: 30500 });
      const readJan = await wb.handle('tool.terminalRead', { id: paneJan.id });
      assert.equal(readJan.conversation?.id, janId, 'captured 30.5 KB first line in 2026/1/15');

      // Case B: new 30 KB session written into October folder 2026/10/5 alongside 9, 11, 12
      const paneOct = await wb.handle('tool.terminalStart', { agent: 'codex' });
      const octId = '01a2b99f-1a80-7350-b884-000000001005';
      lockOwners.set(octId, created[1].shellPid);
      writeCodexRollout(homeDir, { id: octId, cwd: root, day: '2026/10/5', baseInstructionsBytes: 30500 });
      const readOct = await wb.handle('tool.terminalRead', { id: paneOct.id });
      assert.equal(readOct.conversation?.id, octId, 'captured 30.5 KB first line in 2026/10/5');
    } finally {
      await wb.close();
    }
  });
});

test('Finding 3: never attaches a conversation from another program — requires process ownership + launch time window + folder together (plus real Windows rstrtmgr lock check)', async () => {
  await withTempDir('jk-sess-f3-', async (dir) => {
    const root = join(dir, 'project');
    const otherRoot = join(dir, 'other');
    const stateDirectory = join(dir, 'state');
    const homeDir = join(dir, 'home');
    mkdirSync(root, { recursive: true });
    mkdirSync(otherRoot, { recursive: true });
    mkdirSync(stateDirectory, { recursive: true });
    mkdirSync(homeDir, { recursive: true });

    const lockOwners = new Map();
    const { created, startTerminal } = makeFakeTerminalFactory({ basePid: 61000 });
    const wb = createWorkbench({
      root,
      stateDirectory,
      homeDir,
      startTerminal,
      codexSearchIntervalMs: 0,
      verifySessionProcess: ({ shellPid, conversationId }) => lockOwners.get(conversationId) === shellPid,
    });
    try {
      const codexPane = await wb.handle('tool.terminalStart', { agent: 'codex' });
      const agyPane = await wb.handle('tool.terminalStart', { agent: 'agy' });
      const paneShellPid = created[0].shellPid;

      // 1. Unowned external Codex rollout (e.g., VS Code or external terminal PID 99999) in same folder -> MUST NOT attach
      const externalId = '01a2b99f-1a80-7350-b884-eeeeeeee0001';
      lockOwners.set(externalId, 99999);
      writeCodexRollout(homeDir, { id: externalId, cwd: root });
      assert.equal((await wb.handle('tool.terminalRead', { id: codexPane.id })).conversation, null, 'external process rollout ignored');

      // 2. Agy row appearing in conversation_summaries.db in same folder -> MUST NOT attach
      insertAgyConversation(homeDir, { id: '1564c8e1-f595-4cf0-baad-eeeeeeee0002', workspacePath: root });
      assert.equal((await wb.handle('tool.terminalRead', { id: agyPane.id })).conversation, null, 'unattributed agy DB row ignored');

      // 3. Stale timestamp before pane launch -> MUST NOT attach even if PID matched
      const staleId = '01a2b99f-1a80-7350-b884-eeeeeeee0003';
      lockOwners.set(staleId, paneShellPid);
      writeCodexRollout(homeDir, {
        id: staleId,
        cwd: root,
        timestamp: new Date(Date.now() - 120_000).toISOString(),
      });
      assert.equal((await wb.handle('tool.terminalRead', { id: codexPane.id })).conversation, null, 'pre-launch timestamp ignored');

      // 4. Wrong folder -> MUST NOT attach even if PID + timestamp matched
      const wrongFolderId = '01a2b99f-1a80-7350-b884-eeeeeeee0004';
      lockOwners.set(wrongFolderId, paneShellPid);
      writeCodexRollout(homeDir, { id: wrongFolderId, cwd: otherRoot });
      assert.equal((await wb.handle('tool.terminalRead', { id: codexPane.id })).conversation, null, 'other folder ignored');

      // 5. All three match (this pane's process + launch time window + same folder) -> attaches!
      const ownedId = '01a2b99f-1a80-7350-b884-eeeeeeee0005';
      lockOwners.set(ownedId, paneShellPid);
      writeCodexRollout(homeDir, { id: ownedId, cwd: root });
      assert.equal((await wb.handle('tool.terminalRead', { id: codexPane.id })).conversation?.id, ownedId);
    } finally {
      await wb.close();
    }

    // Real Windows OS RestartManager + parent-tree verification against an actual child process lock
    if (process.platform === 'win32') {
      const realLock = join(dir, 'real-child.lock');
      writeFileSync(realLock, '', 'utf8');
      const holder = spawn(
        process.execPath,
        ['-e', 'const fs=require("node:fs"); const fd=fs.openSync(process.argv[1],"r+"); console.log("LOCKED"); setInterval(()=>{},1000);', realLock],
        { stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true },
      );
      try {
        await new Promise((resolveReady, rejectReady) => {
          holder.stdout.on('data', (d) => { if (String(d).includes('LOCKED')) resolveReady(); });
          holder.once('error', rejectReady);
        });
        assert.equal(await verifyCodexLockOwner({ shellPid: process.pid, lockPath: realLock }), true, 'descendant lock holder verified');
        assert.equal(await verifyCodexLockOwner({ shellPid: 4, lockPath: realLock }), false, 'unrelated shellPid rejected');
      } finally {
        holder.kill();
      }
    }
  });
});

test('Finding 4: two workbenches on the same folder with different state directories never both claim the same conversation ID', async () => {
  await withTempDir('jk-sess-f4-', async (dir) => {
    const root = join(dir, 'shared-project');
    const stateDir1 = join(dir, 'state-window-1');
    const stateDir2 = join(dir, 'state-window-2');
    const homeDir = join(dir, 'shared-home');
    mkdirSync(root, { recursive: true });
    mkdirSync(stateDir1, { recursive: true });
    mkdirSync(stateDir2, { recursive: true });
    mkdirSync(homeDir, { recursive: true });

    const f1 = makeFakeTerminalFactory({ basePid: 71000 });
    const f2 = makeFakeTerminalFactory({ basePid: 72000 });
    const lockOwners = new Map();
    const wb1 = createWorkbench({
      root,
      stateDirectory: stateDir1,
      homeDir,
      startTerminal: f1.startTerminal,
      codexSearchIntervalMs: 0,
      verifySessionProcess: ({ shellPid, conversationId }) => lockOwners.get(conversationId) === shellPid,
    });
    const wb2 = createWorkbench({
      root,
      stateDirectory: stateDir2,
      homeDir,
      startTerminal: f2.startTerminal,
      codexSearchIntervalMs: 0,
      // Even if a faulty/racy check returned true in wb2 too, atomic cross-window claim file in homeDir must block wb2!
      verifySessionProcess: ({ shellPid, conversationId }) => {
        const owner = lockOwners.get(conversationId);
        return owner === shellPid || owner === 'RACE_BOTH';
      },
    });
    try {
      const p1 = await wb1.handle('tool.terminalStart', { agent: 'codex' });
      const p2 = await wb2.handle('tool.terminalStart', { agent: 'codex' });

      // Unowned rollout -> neither window claims it
      const unownedId = '01a2b99f-1a80-7350-b884-cccccccc0001';
      writeCodexRollout(homeDir, { id: unownedId, cwd: root });
      assert.equal((await wb1.handle('tool.terminalRead', { id: p1.id })).conversation, null);
      assert.equal((await wb2.handle('tool.terminalRead', { id: p2.id })).conversation, null);

      // Even under a simulated cross-window race ('RACE_BOTH'), atomic claim lock allows ONLY the first reader to claim
      const racedId = '01a2b99f-1a80-7350-b884-cccccccc0002';
      lockOwners.set(racedId, 'RACE_BOTH');
      lockOwners.set(racedId, f1.created[0].shellPid);
      writeCodexRollout(homeDir, { id: racedId, cwd: root });
      assert.equal((await wb1.handle('tool.terminalRead', { id: p1.id })).conversation?.id, racedId);

      // Now even if wb2's process check returned true for racedId, cross-window claim file refuses wb2!
      lockOwners.set(racedId, 'RACE_BOTH');
      assert.equal((await wb2.handle('tool.terminalRead', { id: p2.id })).conversation, null, 'second workbench blocked by cross-window claim lock');
    } finally {
      await wb1.close();
      await wb2.close();
    }
  });
});

for (const mode of ['pane', 'app']) test('slow ownership on ' + mode + ' close saves the conversation without a terminal read', async (t) => {
  await withTempDir('jk-sess-f5-', async (dir) => {
    const root = join(dir, 'project');
    const stateDirectory = join(dir, 'state');
    const homeDir = join(dir, 'home');
    mkdirSync(root, { recursive: true });
    mkdirSync(stateDirectory, { recursive: true });
    mkdirSync(homeDir, { recursive: true });

    const lockOwners = new Map();
    const { created, startTerminal } = makeFakeTerminalFactory({ basePid: 81000 });
    const wb = createWorkbench({
      root,
      stateDirectory,
      homeDir,
      startTerminal,
      verifySessionProcess: async ({ shellPid, conversationId }) => {
        await new Promise(resolve => setTimeout(resolve, 4000));
        const { session } = created[0];
        return session.active && !session.inputs.length && lockOwners.get(conversationId) === shellPid;
      },
    });
    try {
      const rangeId = '11111111-1111-4111-8111-111111111111';
      const codexPaneId = '22222222-2222-4222-8222-222222222222';
      await wb.handle('tool.rangeSave', { id: rangeId, name: 'project', root });
      await wb.handle('state.save', {
        state: {
          activeRange: rangeId,
          ranges: [{
            id: rangeId,
            layout: {
              id: '55555555-5555-4555-8555-555555555555',
              tabs: [{ id: codexPaneId, kind: 'terminal', startedAgent: 'codex' }],
              active: codexPaneId,
            },
          }],
        },
      });

      const started = await wb.handle('tool.terminalStart', { rangeId, agent: 'codex', paneId: codexPaneId });
      const stopId = '01a2b99f-1a80-7350-b884-555555555555';
      lockOwners.set(stopId, created[0].shellPid);
      writeCodexRollout(homeDir, { id: stopId, cwd: root, baseInstructionsBytes: 30000 });

      created[0].session.inputs.length = 0;
      const before = Date.now();
      if (mode === 'app') await wb.handle('app.shutdown');
      else await wb.handle('tool.terminalStop', { id: started.id });
      t.diagnostic(mode + ' close took ' + (Date.now() - before) + ' ms');
      const loaded = JSON.parse(readFileSync(join(stateDirectory, 'layout.json'), 'utf8'));
      assert.equal(loaded.ranges[0].layout.tabs[0].conversation?.id, stopId);
    } finally {
      await wb.close();
    }
  });
});

test('assignAgentTerminalsToPlaceholders never overwrites a stopped terminal pane holding a saved conversation', () => {
  const savedPane = {
    id: '11111111-1111-4111-8111-111111111111',
    kind: 'terminal',
    startedAgent: 'claude',
    conversation: { agentId: 'claude', id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa' },
  };
  const blankPane = {
    id: '22222222-2222-4222-8222-222222222222',
    kind: 'terminal',
    label: 'POWERSHELL',
  };
  const root = {
    id: '33333333-3333-4333-8333-333333333333',
    tabs: [savedPane, blankPane],
    active: savedPane.id,
  };
  const plan = assignAgentTerminalsToPlaceholders(root, [{ id: 'codex', label: 'Codex' }, { id: 'grok', label: 'Grok Build' }]);
  assert.equal(plan.assignments[0].pane.id, blankPane.id);
  assert.notEqual(plan.assignments[1].pane.id, savedPane.id);
  assert.equal(plan.created.length, 1);
});

test('headless Edge UI: no agent launches on load; failed adopt keeps agent + id; Resume and Resume all launch distinct IDs on click; agy/uncaptured pane shows no Resume button and says why', { skip: process.platform !== 'win32', timeout: 45000 }, async () => {
  await withTempDir('jk-sess-ui-', async (dir) => {
    const workspaceRoot = join(dir, 'workspace');
    const stateDirectory = join(dir, 'state');
    const shimDir = join(dir, 'fake-agents');
    mkdirSync(workspaceRoot, { recursive: true });
    mkdirSync(stateDirectory, { recursive: true });
    mkdirSync(shimDir, { recursive: true });

    writeFileSync(join(shimDir, 'claude.cmd'), '@echo off\r\necho FAKE-CLAUDE-ARGS:%*\r\n', 'utf8');

    const rangeId = '11111111-1111-4111-8111-111111111111';
    const paneClaude1 = '22222222-2222-4222-8222-222222222221';
    const paneClaude2 = '22222222-2222-4222-8222-222222222222';
    const paneAgy = '22222222-2222-4222-8222-222222222223';
    const id1 = '11111111-aaaa-4aaa-8aaa-111111111111';
    const id2 = '22222222-bbbb-4bbb-8bbb-222222222222';

    writeFileSync(join(stateDirectory, 'layout.json'), JSON.stringify({
      schemaVersion: 1,
      activeRange: rangeId,
      ranges: [{
        id: rangeId,
        name: 'workspace',
        root: workspaceRoot,
        layout: {
          direction: 'right',
          ratio: 66,
          children: [
            {
              direction: 'right',
              ratio: 50,
              children: [
                {
                  id: '33333333-3333-4333-8333-333333333331',
                  tabs: [{
                    id: paneClaude1,
                    kind: 'terminal',
                    startedAgent: 'claude',
                    terminalRef: 'jk-deadref0001',
                    resume: 'claude --resume ' + id1,
                    conversation: { agentId: 'claude', id: id1, approvalMode: 'ask' },
                  }],
                  active: paneClaude1,
                },
                {
                  id: '33333333-3333-4333-8333-333333333332',
                  tabs: [{
                    id: paneClaude2,
                    kind: 'terminal',
                    startedAgent: 'claude',
                    terminalRef: 'jk-deadref0002',
                    conversation: { agentId: 'claude', id: id2, approvalMode: 'ask' },
                  }],
                  active: paneClaude2,
                },
              ],
            },
            {
              id: '33333333-3333-4333-8333-333333333333',
              tabs: [{
                id: paneAgy,
                kind: 'terminal',
                startedAgent: 'agy',
              }],
              active: paneAgy,
            },
          ],
        },
      }],
    }), 'utf8');

    const prevPath = process.env.PATH;
    process.env.PATH = `${shimDir};${prevPath || ''}`;
    const runtime = await startWorkspace({
      port: 0,
      workspaceRoot,
      stateDirectory,
      muxAccountsFile: join(dir, 'mux', 'accounts.toml'),
      updateCacheFile: join(dir, 'update-check.json'),
      adapters: { discoverProviders: async () => [] },
    });
    let browser;
    try {
      browser = await browserSession(join(dir, 'edge'));
      const { cdp, evaluate, wait } = browser;
      await cdp('Page.addScriptToEvaluateOnNewDocument', {
        source: `
          try {
            localStorage.setItem('jackalope-setup-choice', 'skipped');
            localStorage.setItem('jackalope-skip-splash', 'true');
          } catch {}
        `,
      });
      await cdp('Emulation.setDeviceMetricsOverride', { width: 1360, height: 860, deviceScaleFactor: 1, mobile: false });
      await cdp('Page.navigate', { url: runtime.bootstrapUrl });

      await wait('document.querySelectorAll(".workbench-pane[data-kind=terminal]").length === 3', '3 terminal panes mounted');
      await wait('document.querySelectorAll(".pane-resume-btn:not([hidden])").length === 2', '2 Resume buttons shown');
      await wait('document.getElementById("resume-all-agents")?.hidden === false', 'Resume all button shown');

      const initialList = await evaluate(`fetch('/api/control', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'tool.terminalList' }),
      }).then(r => r.json()).then(d => d.result)`);
      assert.equal(initialList.length, 0, 'no terminal or agent started without a user click');

      const paneSummary = await evaluate(`(() => {
        const panes = [...document.querySelectorAll('.workbench-pane[data-kind=terminal]')];
        return panes.map((p) => ({
          name: p.querySelector('.pane-name')?.textContent,
          hasResume: Boolean(p.querySelector('.pane-resume-btn:not([hidden])')),
          resumeText: p.querySelector('.pane-resume-btn:not([hidden])')?.textContent ?? null,
          note: p.querySelector('.pane-no-resume-note:not([hidden])')?.textContent ?? null,
        }));
      })()`);
      assert.equal(paneSummary[0].name, 'Claude');
      assert.equal(paneSummary[0].hasResume, true);
      assert.equal(paneSummary[0].resumeText, 'Resume');
      assert.equal(paneSummary[1].name, 'Claude');
      assert.equal(paneSummary[1].hasResume, true);
      assert.equal(paneSummary[2].name, 'Google Antigravity');
      assert.equal(paneSummary[2].hasResume, false, 'agy pane shows no Resume button');
      assert.ok((paneSummary[2].note || '').length > 10, 'agy pane explains why Resume is unavailable');

      await evaluate('document.querySelectorAll(".pane-resume-btn:not([hidden])")[0].click()');
      await wait('document.querySelectorAll(".pane-resume-btn:not([hidden])").length === 1', 'first pane resumed, second still waiting');
      await wait(`fetch('/api/control', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'tool.terminalList' }),
      }).then(r => r.json()).then(d => Array.isArray(d.result) && d.result.length === 1)`, 'one terminal started after clicking Resume');
      const afterOneClick = await evaluate(`fetch('/api/control', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'tool.terminalList' }),
      }).then(r => r.json()).then(d => d.result)`);
      await wait(
        `fetch('/api/control', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'tool.terminalRead', id: ${JSON.stringify(afterOneClick[0].id)}, tail: true }) }).then(r => r.json()).then(d => (d.result?.output || '').includes('FAKE-CLAUDE-ARGS:--resume ${id1}'))`,
        'pane 1 ran claude --resume with id1',
      );

      await evaluate('document.getElementById("resume-all-agents").click()');
      await wait('document.querySelectorAll(".pane-resume-btn:not([hidden])").length === 0', 'all resumable panes started');
      await wait('document.getElementById("resume-all-agents")?.hidden === true', 'Resume all hidden when none left');
      await wait(`fetch('/api/control', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'tool.terminalList' }),
      }).then(r => r.json()).then(d => Array.isArray(d.result) && d.result.length === 2)`, 'second terminal started after clicking Resume all');

      const afterResumeAll = await evaluate(`fetch('/api/control', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'tool.terminalList' }),
      }).then(r => r.json()).then(d => d.result)`);
      const secondSession = afterResumeAll.find((s) => s.id !== afterOneClick[0].id);
      assert.ok(secondSession);
      await wait(
        `fetch('/api/control', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'tool.terminalRead', id: ${JSON.stringify(secondSession.id)}, tail: true }) }).then(r => r.json()).then(d => (d.result?.output || '').includes('FAKE-CLAUDE-ARGS:--resume ${id2}'))`,
        'pane 2 ran claude --resume with id2',
      );
      assert.deepEqual(browser.errors, []);
    } finally {
      process.env.PATH = prevPath;
      if (browser) await browser.close();
      await runtime.close();
    }
  });
});

const noHc = process.platform !== 'win32' ? 'Windows only'
  : spawnSync(herdrExecutable(), ['--version'], { windowsHide: true }).status !== 0 && 'hc is not installed';

// Real hc: its `run` reply has no process id, and Codex capture needs one.
test('a started terminal knows its shell process id', { skip: noHc, timeout: 30000 }, async () => {
  const session = await startHerdrTerminal(tmpdir(), 'pwsh.exe', ['-NoLogo', '-NoProfile'], sessionLog(), 80, 24);
  try {
    assert.ok(Number.isSafeInteger(session.shellPid) && session.shellPid > 0);
  } finally {
    await session.stop();
  }
});

test('headless Edge UI: after a reboot, Reopen recent agents fills the same four panes and each agent resumes its own conversation', { skip: process.platform !== 'win32', timeout: 90000 }, async () => {
  await withTempDir('jk-reopen-', async (dir) => {
    const workspaceRoot = join(dir, 'workspace'), stateDirectory = join(dir, 'state'), shimDir = join(dir, 'fake');
    for (const d of [workspaceRoot, stateDirectory, shimDir]) mkdirSync(d, { recursive: true });
    for (const a of ['claude', 'codex', 'grok', 'agy']) writeFileSync(join(shimDir, a + '.cmd'), `@echo off\r\necho FAKE-${a}-ARGS:%*\r\n`);
    const rangeId = '11111111-1111-4111-8111-111111111111';
    const u = (n) => `22222222-2222-4222-8222-22222222222${n}`;
    const conv = (n) => `${n}${n}${n}${n}${n}${n}${n}${n}-aaaa-4aaa-8aaa-111111111111`;
    const group = (n, agent, saved) => ({ id: u(n + 4), active: u(n), tabs: [{ id: u(n), kind: 'terminal', startedAgent: agent, terminalRef: 'jk-dead000' + n,
      ...(saved ? { conversation: { agentId: agent, id: conv(n), approvalMode: 'ask' } } : {}) }] });
    writeFileSync(join(stateDirectory, 'layout.json'), JSON.stringify({ schemaVersion: 1, activeRange: rangeId, ranges: [{ id: rangeId, name: 'workspace', root: workspaceRoot,
      layout: { direction: 'below', ratio: 50, children: [
        { direction: 'right', ratio: 50, children: [group(1, 'grok', true), group(2, 'agy', false)] },
        { direction: 'right', ratio: 50, children: [group(3, 'claude', true), group(4, 'codex', true)] }] } }] }));
    const prevPath = process.env.PATH;
    process.env.PATH = `${shimDir};${prevPath}`;
    const runtime = await startWorkspace({ port: 0, workspaceRoot, stateDirectory, muxAccountsFile: join(dir, 'mux', 'accounts.toml'), updateCacheFile: join(dir, 'u.json'), adapters: { discoverProviders: async () => [] } });
    let browser;
    try {
      browser = await browserSession(join(dir, 'edge'));
      const { cdp, evaluate, wait } = browser;
      await cdp('Page.addScriptToEvaluateOnNewDocument', { source: `try { localStorage.setItem('jackalope-setup-choice','skipped'); localStorage.setItem('jackalope-skip-splash','true'); } catch {}` });
      await cdp('Emulation.setDeviceMetricsOverride', { width: 1360, height: 860, deviceScaleFactor: 1, mobile: false });
      await cdp('Page.navigate', { url: runtime.bootstrapUrl });
      await wait('document.querySelectorAll(".workbench-pane[data-kind=terminal]").length === 4', 'quad mounted');
      const post = (action, extra = {}) => evaluate(`fetch('/api/control',{method:'POST',headers:{'Content-Type':'application/json'},body:${JSON.stringify(JSON.stringify({ action, ...extra }))}}).then(r=>r.json()).then(d=>d.result)`);
      await post('tool.projectSettingsSave', { rangeId, recentAgents: ['claude', 'codex', 'grok', 'agy'] });
      await cdp('Page.reload', {});
      await wait('document.querySelectorAll(".pane-resume-btn:not([hidden])").length === 3', 'reloaded with three saved conversations');
      const open = `document.querySelector('.sidebar-row[aria-current=true]').dispatchEvent(new MouseEvent('contextmenu',{bubbles:true,cancelable:true,button:2,clientX:100,clientY:200}))`;
      await evaluate(open);
      const find = `[...document.querySelectorAll('button')].find(b=>/^Reopen 4 recent/.test(b.textContent)&&!b.hidden)`;
      await wait(`Boolean(${find})`, 'reopen offered');
      await evaluate(`${find}.click()`);
      const expected = [`FAKE-grok-ARGS:.*--resume ${conv(1)}`, 'FAKE-agy-ARGS:', `FAKE-claude-ARGS:--resume ${conv(3)}`, `FAKE-codex-ARGS:.*resume ${conv(4)}`];
      let list = [];
      let output = '';
      for (let tries = 0; tries < 80 && !expected.every((pattern) => new RegExp(pattern).test(output)); tries += 1) {
        await new Promise((r) => setTimeout(r, 250));
        list = await post('tool.terminalList');
        output = '';
        for (const t of list) output += (await post('tool.terminalRead', { id: t.id, tail: true })).output + '\n';
      }
      for (const pattern of expected) assert.match(output, new RegExp(pattern));
      assert.equal(list.length, 4);
      assert.equal(await evaluate('document.querySelectorAll(".workbench-pane[data-kind=terminal]").length'), 4, 'no pane added');
      assert.equal(await evaluate('document.querySelectorAll(".pane-resume-btn:not([hidden])").length'), 0, 'no saved conversation left waiting');
      assert.deepEqual(browser.errors, []);
      for (const t of list) await post('tool.terminalStop', { id: t.id, rangeId });
    } finally {
      process.env.PATH = prevPath;
      if (browser) await browser.close();
      await runtime.close();
    }
  });
});

test('headless Edge UI: 1 stopped terminal + 1 empty pane + 3 agents replaces empty pane, adds third as tab without new split, and starts all 3 even while adopting and zoomed', { skip: process.platform !== 'win32', timeout: 90000 }, async () => {
  await withTempDir('jk-reopen-empty-', async (dir) => {
    const workspaceRoot = join(dir, 'workspace'), stateDirectory = join(dir, 'state'), shimDir = join(dir, 'fake');
    for (const d of [workspaceRoot, stateDirectory, shimDir]) mkdirSync(d, { recursive: true });
    for (const a of ['claude', 'codex', 'grok']) writeFileSync(join(shimDir, a + '.cmd'), `@echo off\r\necho FAKE-${a}-ARGS:%*\r\n`);
    const rangeId = '11111111-1111-4111-8111-111111111111';
    const termId = '22222222-2222-4222-8222-222222222221';
    const groupId = '22222222-2222-4222-8222-222222222225';
    const emptyId = '22222222-2222-4222-8222-222222222229';
    const conv1 = '11111111-aaaa-4aaa-8aaa-111111111111';
    writeFileSync(join(stateDirectory, 'layout.json'), JSON.stringify({
      schemaVersion: 1,
      activeRange: rangeId,
      ranges: [{
        id: rangeId,
        name: 'workspace',
        root: workspaceRoot,
        layout: {
          direction: 'right',
          ratio: 50,
          children: [
            {
              id: groupId,
              active: termId,
              tabs: [{
                id: termId,
                kind: 'terminal',
                startedAgent: 'claude',
                terminalRef: 'jk-dead0001',
                conversation: { agentId: 'claude', id: conv1, approvalMode: 'ask' },
              }],
            },
            { id: emptyId, kind: 'empty' },
          ],
        },
      }],
    }));
    const prevPath = process.env.PATH;
    process.env.PATH = `${shimDir};${prevPath}`;
    const runtime = await startWorkspace({
      port: 0,
      workspaceRoot,
      stateDirectory,
      muxAccountsFile: join(dir, 'mux', 'accounts.toml'),
      updateCacheFile: join(dir, 'u.json'),
      adapters: { discoverProviders: async () => [] },
    });
    let browser;
    try {
      browser = await browserSession(join(dir, 'edge'));
      const { cdp, evaluate, wait } = browser;
      await cdp('Page.addScriptToEvaluateOnNewDocument', {
        source: `
          try {
            localStorage.setItem('jackalope-setup-choice', 'skipped');
            localStorage.setItem('jackalope-skip-splash', 'true');
          } catch {}
          const origFetch = window.fetch.bind(window);
          window.fetch = async (url, init) => {
            if (typeof init?.body === 'string' && init.body.includes('"tool.terminalAdopt"')) {
              await new Promise((r) => setTimeout(r, 900));
            }
            return origFetch(url, init);
          };
        `,
      });
      await cdp('Emulation.setDeviceMetricsOverride', { width: 1360, height: 860, deviceScaleFactor: 1, mobile: false });
      await cdp('Page.navigate', { url: runtime.bootstrapUrl });
      await wait('document.querySelectorAll("#workbench-panes .workbench-pane[data-kind=empty]").length === 1', 'initial split mounted');
      const post = (action, extra = {}) => evaluate(`fetch('/api/control',{method:'POST',headers:{'Content-Type':'application/json'},body:${JSON.stringify(JSON.stringify({ action, ...extra }))}}).then(r=>r.json()).then(d=>d.result)`);
      await post('tool.projectSettingsSave', { rangeId, recentAgents: ['claude', 'codex', 'grok'] });

      await cdp('Page.reload', {});
      await wait('document.querySelectorAll("#workbench-panes .workbench-pane[data-kind=terminal]").length === 1', 'reloaded before adopt settles');

      // Menu-zoom the terminal pane while adopt is still in flight and empty pane is off-screen.
      await evaluate(`(() => {
        const pane = document.querySelector('#workbench-panes .workbench-pane[data-kind=terminal]:not([hidden])');
        pane.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: 2, clientX: 200, clientY: 200 }));
      })()`);
      await wait('!document.querySelector(".pane-menu")?.hidden', 'pane menu open for zoom');
      await evaluate(`Array.from(document.querySelectorAll('.pane-menu button')).find((b) => b.textContent === 'Zoom').click()`);

      // Click Reopen 3 recent agents immediately while adopting + zoomed.
      await evaluate(`document.querySelector('.sidebar-row[aria-current=true]').dispatchEvent(new MouseEvent('contextmenu',{bubbles:true,cancelable:true,button:2,clientX:100,clientY:200}))`);
      const findReopen = `[...document.querySelectorAll('button')].find(b=>/^Reopen 3 recent/.test(b.textContent)&&!b.hidden)`;
      await wait(`Boolean(${findReopen})`, 'reopen 3 offered');
      await evaluate(`${findReopen}.click()`);

      const expected = [`FAKE-claude-ARGS:--resume ${conv1}`, 'FAKE-codex-ARGS:', 'FAKE-grok-ARGS:'];
      let list = [];
      let output = '';
      for (let tries = 0; tries < 120 && !expected.every((pattern) => new RegExp(pattern).test(output)); tries += 1) {
        await new Promise((r) => setTimeout(r, 200));
        list = await post('tool.terminalList');
        output = '';
        for (const t of list) output += (await post('tool.terminalRead', { id: t.id, tail: true })).output + '\n';
      }
      for (const pattern of expected) assert.match(output, new RegExp(pattern));
      assert.equal(list.length, 3, 'all 3 agents started even while another pane was zoomed');

      // Restore zoom and check layout structure: empty pane replaced, 3rd joined as tab, no new split.
      await evaluate(`(() => {
        const pane = document.querySelector('#workbench-panes .workbench-pane[data-kind=terminal]:not([hidden])');
        pane.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: 2, clientX: 200, clientY: 200 }));
      })()`);
      await wait('!document.querySelector(".pane-menu")?.hidden', 'pane menu open for restore');
      await evaluate(`Array.from(document.querySelectorAll('.pane-menu button')).find((b) => b.textContent === 'Restore').click()`);

      const shape = await evaluate(`({
        empty: document.querySelectorAll('#workbench-panes .workbench-pane[data-kind=empty]').length,
        splits: document.querySelectorAll('#workbench-panes .pane-split').length,
        groups: document.querySelectorAll('#workbench-panes .pane-group').length,
        terminals: document.querySelectorAll('#workbench-panes .workbench-pane[data-kind=terminal]').length,
        tabs: document.querySelectorAll('#workbench-panes .group-tab').length,
      })`);
      assert.deepEqual(shape, { empty: 0, splits: 1, groups: 2, terminals: 3, tabs: 2 });

      // Closing an agent's pane leaves it on offer, without a restart.
      await evaluate(`document.querySelector('#workbench-panes .workbench-pane[data-kind=terminal]:not([hidden])').dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: 2, clientX: 200, clientY: 200 }))`);
      await evaluate(`Array.from(document.querySelectorAll('.pane-menu button')).find((b) => b.textContent === 'Close pane').click()`);
      await wait('document.querySelectorAll("#workbench-panes .workbench-pane[data-kind=terminal]").length === 2', 'one pane closed');
      await evaluate(`document.querySelector('.sidebar-row[aria-current=true]').dispatchEvent(new MouseEvent('contextmenu',{bubbles:true,cancelable:true,button:2,clientX:100,clientY:200}))`);
      await wait(`[...document.querySelectorAll('button')].some(b=>/^Reopen (?!recent)/.test(b.textContent)&&!b.hidden)`, 'closed agent offered again');
      await evaluate(`document.body.click()`);
      await wait('document.getElementById("resume-all-agents")?.hidden === false', 'Resume all offers the closed agent');
      await evaluate(`document.getElementById('resume-all-agents').click()`);
      await wait('document.querySelectorAll("#workbench-panes .workbench-pane[data-kind=terminal]").length === 3', 'Resume all reopened the closed agent');
      assert.deepEqual(browser.errors, []);
      for (const t of list) await post('tool.terminalStop', { id: t.id, rangeId });
    } finally {
      process.env.PATH = prevPath;
      if (browser) await browser.close();
      await runtime.close();
    }
  });
});

for (const undo of ['after', 'before']) test(`headless Edge UI: closing a Codex pane and undoing it ${undo} the slow ownership check finishes offers Resume`, { skip: process.platform !== 'win32', timeout: 90000 }, async () => {
  await withTempDir('jk-close-undo-', async (dir) => {
    const workspaceRoot = join(dir, 'workspace'), stateDirectory = join(dir, 'state'), shimDir = join(dir, 'fake'), homeDir = join(dir, 'home');
    for (const d of [workspaceRoot, stateDirectory, shimDir, homeDir]) mkdirSync(d, { recursive: true });
    writeFileSync(join(shimDir, 'codex.cmd'), '@echo off\r\n');
    const rangeId = '11111111-1111-4111-8111-111111111111';
    const codexPane = '22222222-2222-4222-8222-222222222221';
    const otherPane = '22222222-2222-4222-8222-222222222222';
    const conversationId = '01a2b99f-1a80-7350-b884-666666666666';
    const layoutFile = join(stateDirectory, 'layout.json');
    writeFileSync(layoutFile, JSON.stringify({ schemaVersion: 1, activeRange: rangeId, ranges: [{ id: rangeId, name: 'workspace', root: workspaceRoot,
      layout: { id: '33333333-3333-4333-8333-333333333333', active: codexPane, tabs: [
        { id: codexPane, kind: 'terminal', startedAgent: 'codex' },
        { id: otherPane, kind: 'terminal', label: 'Notes' }] } }] }));

    // The real lock check runs against a real lock held below this process; only its answer is held back.
    const { created, startTerminal } = makeFakeTerminalFactory({ basePid: process.pid });
    const { execFile } = childProcess;
    childProcess.execFile = (file, args, options, done) => execFile(file, args, options, String(args?.at(-1)).includes('[RmLock]::Holders')
      ? (...result) => setTimeout(() => done(...result), 4000) : done);
    syncBuiltinESMExports();
    const { PATH: prevPath, USERPROFILE: prevHome } = process.env;
    process.env.PATH = `${shimDir};${prevPath}`;
    process.env.USERPROFILE = homeDir;
    let runtime, browser, holder;
    try {
      runtime = await startWorkspace({ port: 0, workspaceRoot, stateDirectory, startTerminal, muxAccountsFile: join(dir, 'mux', 'accounts.toml'), updateCacheFile: join(dir, 'u.json'), adapters: { discoverProviders: async () => [] } });
      process.env.USERPROFILE = prevHome;
      browser = await browserSession(join(dir, 'edge'));
      const { cdp, evaluate, wait, clickElement, key } = browser;
      await cdp('Page.addScriptToEvaluateOnNewDocument', { source: `
        try { localStorage.setItem('jackalope-setup-choice', 'skipped'); localStorage.setItem('jackalope-skip-splash', 'true'); } catch {}
        const realFetch = window.fetch.bind(window);
        window.fetch = async (url, init) => {
          const response = await realFetch(url, init);
          if (typeof init?.body === 'string' && init.body.includes('"tool.terminalStop"')) setTimeout(() => { window.stopFinished = true; }, 300);
          return response;
        };` });
      await cdp('Emulation.setDeviceMetricsOverride', { width: 1360, height: 860, deviceScaleFactor: 1, mobile: false });
      await cdp('Page.navigate', { url: runtime.bootstrapUrl });
      const tabs = 'document.querySelectorAll("#workbench-panes .group-tab").length';
      await wait(`${tabs} === 2`, 'two tabs mounted');
      const post = (action, extra = {}) => evaluate(`fetch('/api/control',{method:'POST',headers:{'Content-Type':'application/json'},body:${JSON.stringify(JSON.stringify({ action, ...extra }))}}).then(r=>r.json()).then(d=>d.result)`);
      await post('tool.projectSettingsSave', { rangeId, recentAgents: ['codex'] });
      await cdp('Page.reload', {});
      await wait(`${tabs} === 2`, 'two tabs reloaded');
      await evaluate(`document.querySelector('.sidebar-row[aria-current=true]').dispatchEvent(new MouseEvent('contextmenu',{bubbles:true,cancelable:true,button:2,clientX:100,clientY:200}))`);
      const reopen = `[...document.querySelectorAll('button')].find(b=>/^Reopen (?!recent)/.test(b.textContent)&&!b.hidden)`;
      await wait(`Boolean(${reopen})`, 'Codex offered');
      await evaluate(`${reopen}.click()`);
      const section = `document.querySelector('#workbench-panes [data-pane="${codexPane}"]')`;
      await wait(`Boolean(${section}?.querySelector('.xterm'))`, 'Codex started in its pane');
      for (let i = 0; i < 50 && !created[0]?.session.inputs.length; i += 1) await new Promise((r) => setTimeout(r, 100));
      assert.equal(created[0]?.agentId, 'codex');

      writeCodexRollout(homeDir, { id: conversationId, cwd: workspaceRoot });
      holder = spawn(process.execPath, ['-e', 'require("node:fs").openSync(process.argv[1],"r+"); console.log("LOCKED"); setInterval(()=>{},1000);',
        join(homeDir, '.codex', 'thread-writer-locks', `${conversationId}.lock`)], { stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true });
      await new Promise((ready, failed) => { holder.stdout.once('data', ready); holder.once('error', failed); });

      // Terminal tabs hide their ×, so the close button a user reaches is the one in the tab's menu.
      await evaluate(`document.querySelector('#workbench-panes .group-tab').dispatchEvent(new MouseEvent('contextmenu',{bubbles:true,cancelable:true,button:2,clientX:400,clientY:200}))`);
      await evaluate(`[...document.querySelectorAll('.pane-menu button')].find((b) => b.textContent === 'Close pane').id = 'close-codex'`);
      await clickElement('#close-codex');
      await wait(`!${section}`, 'pane closed');
      if (undo === 'after') await wait('window.stopFinished', 'stop finished');
      else assert.equal(created[0].session.active, true, 'the check is still running');
      await key('z', 'KeyZ', 90, 2);
      await wait(`Boolean(${section})`, 'undo brought the pane back');
      if (undo === 'before') await wait('window.stopFinished', 'stop finished');
      const resume = `${section}?.querySelector('.pane-resume-btn:not([hidden])')`;
      await wait(`${resume}?.title.includes(${JSON.stringify(conversationId)})`, 'Resume offered with the right conversation');
      assert.equal(await evaluate(`document.querySelectorAll('[data-pane="${codexPane}"]').length`), 1, 'one copy of the pane');

      await new Promise((r) => setTimeout(r, 800));
      const saved = JSON.parse(readFileSync(layoutFile, 'utf8')).ranges[0].layout.tabs;
      assert.deepEqual(saved.map((pane) => pane.conversation?.id), [conversationId, undefined]);
      await evaluate(`${resume}.click()`);
      for (let i = 0; i < 50 && !created[1]?.session.inputs.length; i += 1) await new Promise((r) => setTimeout(r, 100));
      assert.match(created[1]?.session.inputs.join('') ?? '', new RegExp(`resume.*${conversationId}`));
      assert.deepEqual(browser.errors, []);
    } finally {
      process.env.PATH = prevPath;
      process.env.USERPROFILE = prevHome;
      childProcess.execFile = execFile;
      syncBuiltinESMExports();
      holder?.kill();
      if (browser) await browser.close();
      await runtime?.close();
    }
  });
});
