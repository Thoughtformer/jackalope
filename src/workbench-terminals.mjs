import { randomUUID } from 'node:crypto';
import { sessionFeed } from './session-feed.mjs';
import { resolveAgyConversation, resolveClaudeConversation, resolveRecordConversation } from './session-conversation.mjs';
import { existsSync, rmSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';
import { CONTEXT_AGENTS, CONTEXT_FILE_ENV, contextLaunchArgs, inspectGrokStatusLine, readCodexContext, readContextSnapshot, setGrokStatusLine, writeContextSnapshot } from './context-usage.mjs';
import { appendPathEnv, ensureCliShim, powershellTerminalBootstrap, prependPathEnv } from './cli-shim.mjs';
import { museImageTui, writeMuseTheme } from './muse-images.mjs';
import { readMuseName } from './muse-name.mjs';
import { knownAgentBinDirectories } from './providers.mjs';
import { isAutoApproveAvailable, isValidConversationId, loadTrustedRegistry } from './agent-registry.mjs';
import { appendActivity } from './activity-record.mjs';
import { profileVersion } from './project-team.mjs';
import { cleanJob, modelLaunchArgs } from './role-policy.mjs';
import { predictableTerminalName } from './workflow-requirements.mjs';
import { windows, validId, fault } from './workbench-common.mjs';
import { scoped } from './scoped-path.mjs';
import { sessionLog, terminalState, refreshHostStatus, findAdoptableTerminal, startHerdrTerminal, adoptHerdrTerminal, sanitizedEnv, startPipeTerminal, powerShellExecutable } from './terminal-backends.mjs';

export function createTerminalActions(context) {
  const { validateTerminalSize, agentRegistry, rangeRoot, stateDirectory, getProjectSettings, sessions, listCapturedConversationIds, buildAgentLaunchLine, appRoot, cliNodePath, cliShimBaseDir, startTerminal, persistConversationsToSavedLayout, isClosing, prepareTeamFiles, sendRoleToSession, pendingTerminals, item, resolveSessionConversation, redactExportedScrollback, keyBytes } = context;
  const contextDirectory = join(stateDirectory, 'context');
  /** Undefined for panes with nothing to measure; `value` stays null until the agent reports. */
  function sessionContext(session, conversation) {
    const agent = session.contextAgent;
    if (!agent || !session.active) return undefined;
    if (!session.context || session.contextConversationId !== conversation?.id || Date.now() - session.context.readAt >= 2000) {
      const value = agent === 'codex' ? (session.contextReset && !conversation ? { reset: true } : readCodexContext(conversation?.id))
        : session.contextFile ? readContextSnapshot(session.contextFile) : null;
      session.context = { readAt: Date.now(), agent, value, ...(agent === 'grok' ? { grok: inspectGrokStatusLine() } : {}) };
      session.contextConversationId = conversation?.id;
    }
    const { readAt, ...context } = session.context;
    return context;
  }
  function trackCodexInput(session, text) {
    const grok = session.contextAgent === 'grok' && Boolean(session.contextFile);
    if (session.contextAgent !== 'codex' && !grok) return;
    for (const char of text) {
      if (char === '\r' || char === '\n') {
        // Grok sends no status after /new until the next reply, so the old number is cleared here.
        if (grok && ['/new', '/clear'].includes(session.contextInput)) {
          writeContextSnapshot(session.contextFile, { context_window: { current_usage: null } });
          session.context = null;
        } else if (!grok && session.contextInput === '/new') {
          session.conversation = null;
          session.captureTracker = { strategy: 'codex-jsonl', preExisting: new Set(listCapturedConversationIds('codex-jsonl', session.projectRoot, 0)) };
          session.ownerMiss = null;
          session.contextReset = true;
          session.context = null;
        }
        session.contextInput = '';
      } else if (char === '\b' || char === '\x7f') {
        session.contextInput = (session.contextInput ?? '').slice(0, -1);
      } else {
        session.contextInput = ((session.contextInput ?? '') + char).slice(-16384);
      }
    }
  }
  function readSession(session, { offset, tail }) {
    const conversation = resolveSessionConversation(session, { throttled: true });
    return {
      ...(tail ? { output: Buffer.from(session.log.tail(20 * 1024)).subarray(-20 * 1024).toString('utf8') } : session.log.read(offset)),
      active: session.active,
      format: session.format,
      state: terminalState(session),
      hostStatus: refreshHostStatus(session),
      lastOutputAt: session.log.lastOutputAt,
      resume: session.log.resume,
      conversation,
      context: sessionContext(session, conversation),
      settingsStale: Boolean(session.active && session.agent && session.projectRoot && session.profileVersion !== undefined && session.profileVersion !== profileVersion(session.projectRoot)),
    };
  }
  return {
    'tool.terminalStart': async ({ path = '', predictions = false, rangeId, resume, cols = 100, rows = 28, agent, terminalName, approvalMode, paneId, conversationId, resumeConversation = false, dot = false, job: requestedJob }) => {
      const job = cleanJob(requestedJob);
      validateTerminalSize(cols, rows);
      if (resume !== undefined && (typeof resume !== 'string' || resume.length > 4096 || !agentRegistry.matchesResume(resume))) throw fault(400, 'Invalid resume command.');
      if (conversationId !== undefined && conversationId !== null && resumeConversation !== true) {
        throw fault(400, 'Resume requires resumeConversation.');
      }
      const isResuming = resumeConversation === true;
      if (isResuming && !isValidConversationId(conversationId)) throw fault(400, 'Invalid conversation id.');
      const safePaneId = validId(paneId) ? paneId : null;

      const folder = scoped(rangeRoot(rangeId), path);
      if (!folder.stat.isDirectory()) throw fault(400, 'Choose a terminal folder.');

      let manifest = null;
      let effectiveMode = 'ask';
      let resolvedName = typeof terminalName === 'string' && /^[a-z0-9][a-z0-9_-]{0,31}$/.test(terminalName) ? terminalName : undefined;
      if (agent !== undefined && agent !== null && agent !== '') {
        const reg = loadTrustedRegistry({ stateDir: stateDirectory });
        const normalizedId = String(agent).trim().toLowerCase();
        manifest = reg.byId.get(normalizedId);
        if (!manifest || manifest.source === 'project') throw fault(400, `Unknown or untrusted agent: ${agent}`);
        const settings = getProjectSettings(folder.path);
        const requestedMode = approvalMode ?? settings.approvalModes?.[normalizedId] ?? 'ask';
        effectiveMode = requestedMode === 'auto' && isAutoApproveAvailable(manifest) ? 'auto' : 'ask';
        if (!resolvedName) {
          const activeNames = new Set([...sessions.values()].filter((s) => s.active && s.terminalName).map((s) => s.terminalName));
          resolvedName = predictableTerminalName(folder.path, job?.role ? `${normalizedId}-${job.role}` : normalizedId, activeNames);
        }
      }
      if (isResuming) {
        if (!manifest?.session) throw fault(400, 'This agent does not support conversation resume.');
        if ([...sessions.values()].some((s) => s.active && s.conversation?.id === conversationId)) {
          throw fault(409, 'This conversation is already open in another terminal.');
        }
      }

      let initialConversation = null;
      let captureTracker = null;
      // A dot's conversation lives with OpenAI, so there is no Codex session to capture or brief.
      const isDot = dot === true && manifest?.binary === 'codex';
      if (manifest?.session && !isDot) {
        if (isResuming) {
          initialConversation = { agentId: manifest.id, id: conversationId, approvalMode: effectiveMode };
        } else if (manifest.session.strategy === 'assign') {
          initialConversation = { agentId: manifest.id, id: randomUUID(), approvalMode: effectiveMode };
        } else if (manifest.session.strategy === 'codex-jsonl') {
          captureTracker = {
            strategy: manifest.session.strategy,
            preExisting: new Set(listCapturedConversationIds(manifest.session.strategy, folder.path, Date.now() - 15000)),
          };
        }
      }
      // Each session writes its own file, so two panes of one agent never share a number.
      const contextAgent = manifest && CONTEXT_AGENTS.has(manifest.binary) ? manifest.binary : undefined;
      let contextFile;
      let contextArgs = [];
      if (contextAgent && contextAgent !== 'codex') {
        try {
          const extra = contextLaunchArgs(contextAgent, { directory: contextDirectory, projectRoot: folder.path, ...(cliNodePath ? { nodePath: cliNodePath } : {}) });
          if (extra) {
            contextArgs = extra;
            contextFile = join(contextDirectory, `${randomUUID()}.json`);
          }
        } catch {}
      }
      const contextPrefix = !contextFile ? ''
        : windows ? `$env:${CONTEXT_FILE_ENV}='${contextFile.replaceAll("'", "''")}'; ` : `${CONTEXT_FILE_ENV}='${contextFile.replaceAll("'", `'\\''`)}' `;
      const launchLine = manifest
        ? contextPrefix + buildAgentLaunchLine(manifest, effectiveMode, {
          extraArgs: isDot ? ['--enable', 'tui_dots'] : [...modelLaunchArgs(manifest.id, job ?? {}), ...contextArgs],
          conversationId: initialConversation?.id ?? null,
          resumeConversation: isResuming,
        })
        : null;

      const shim = ensureCliShim({
        ...(appRoot ? { appRoot } : {}),
        ...(cliNodePath ? { nodePath: cliNodePath } : {}),
        ...(cliShimBaseDir ? { baseDir: cliShimBaseDir } : {}),
        projectRoot: folder.path,
      });
      const baseEnv = appendPathEnv(sanitizedEnv(), knownAgentBinDirectories());
      const terminalEnv = prependPathEnv(baseEnv, shim.shimDir);
      delete terminalEnv.NoDefaultCurrentDirectoryInExePath; // protects the app itself, not the user's own shell
      const currentPath = baseEnv[Object.keys(baseEnv).find((k) => k.toLowerCase() === 'path') ?? 'PATH'] ?? '';
      const posixShell = process.env.SHELL && isAbsolute(process.env.SHELL) && existsSync(process.env.SHELL) ? process.env.SHELL : '/bin/sh';
      const shell = windows ? powerShellExecutable({ appRoot }) : posixShell;
      const args = windows ? ['-NoLogo', '-NoProfile'] : [];
      const interactiveArgs = windows
        ? [...args, '-NoExit', '-Command', powershellTerminalBootstrap(shim.shimDir, { basePath: currentPath, disablePredictions: predictions === false, museTuiDir: museImageTui() })]
        : args;
      const herdrShell = !windows && existsSync('/usr/bin/env') ? '/usr/bin/env' : shell;
      const herdrArgs = !windows && herdrShell === '/usr/bin/env'
        ? [`PATH=${terminalEnv.PATH ?? shim.shimDir}`, shell, ...interactiveArgs]
        : interactiveArgs;
      const log = sessionLog(true);
      const starting = (async () => {
        const session = startTerminal
          ? await startTerminal({ cwd: folder.path, shell, args: interactiveArgs, env: terminalEnv, shimDir: shim.shimDir, log, cols, rows, terminalName: resolvedName, agentId: manifest?.id, approvalMode: effectiveMode })
          : await startHerdrTerminal(folder.path, herdrShell, herdrArgs, log, cols, rows, { terminalName: resolvedName, agentId: manifest?.id, approvalMode: effectiveMode, dot: isDot }).catch(() =>
            startPipeTerminal(folder.path, shell, args, log, terminalEnv).catch((error) => {
            if (windows && error.code === 'ENOENT') throw fault(409, 'PowerShell 7 is needed to start a shell. Install it with: winget install Microsoft.PowerShell, then restart Jackalope.');
            throw error;
          }));
        if (resolvedName && session.transport === 'herdr') resolvedName = session.name;
        const id = randomUUID();
        sessions.set(id, Object.assign(session, {
          id,
          rangeId,
          paneId: safePaneId,
          dot: isDot,
          projectRoot: folder.path,
          path: folder.display,
          shell,
          agent: manifest?.id,
          terminalName: resolvedName,
          ...(job ? { job } : {}),
          approvalMode: effectiveMode,
          conversation: initialConversation,
          captureTracker,
          contextAgent,
          contextFile,
          startedAt: Date.now(),
          lastInputAt: 0,
          profileVersion: profileVersion(folder.path),
        }));
        if (initialConversation && safePaneId) {
          persistConversationsToSavedLayout([session]);
        }
        if (manifest && !isClosing() && session.active) {
          prepareTeamFiles(folder.path);
          session.input(`${launchLine}\r`);
          if (!isResuming && !isDot) {
            try { sendRoleToSession(session); } catch {}
          } else {
            session.profileVersion = profileVersion(folder.path);
          }
        } else if (resume && !isClosing() && session.active) {
          session.input(resume);
        }
        try {
          appendActivity(folder.path, {
            agentId: manifest?.id ?? '',
            paneName: resolvedName ?? '',
            eventType: 'terminal.opened',
            detail: manifest
              ? `${isResuming ? 'Resumed' : 'Opened'} ${manifest.label} terminal (${effectiveMode === 'auto' ? 'Auto-approve' : 'Ask me'})`
              : 'Opened shell terminal',
          });
        } catch {}
        return {
          id,
          path: folder.display,
          shell,
          agent: manifest?.id ?? null,
          terminalName: resolvedName ?? null,
          approvalMode: effectiveMode,
          transport: session.transport,
          format: session.format,
          state: 'idle',
          terminalRef: session.name ?? null,
          conversation: session.conversation ?? null,
        };
      })();
      pendingTerminals.add(starting);
      try { return await starting; }
      finally { pendingTerminals.delete(starting); }
    },

    // Reattach a pane to a terminal that outlived the window that started it (crash or force-quit).
    'tool.terminalAdopt': async ({ rangeId, terminalRef, dot, job, cols = 100, rows = 28 }) => {
      validateTerminalSize(cols, rows);
      const root = rangeRoot(rangeId);
      if ([...sessions.values()].some((s) => s.active && s.name === terminalRef)) throw fault(409, 'This terminal is already open.');
      const record = await findAdoptableTerminal(terminalRef, root);
      if (!record) throw fault(404, 'There is no terminal to reattach.');
      const starting = (async () => {
        const session = await adoptHerdrTerminal(record, sessionLog(true), cols, rows).catch(() => null);
        if (!session) throw fault(409, 'This terminal could not be reattached.');
        const labelled = session.labels?.jk_agent;
        const manifest = typeof labelled === 'string' ? loadTrustedRegistry({ stateDir: stateDirectory }).byId.get(labelled) : null;
        const agent = manifest && manifest.source !== 'project' ? manifest.id : undefined;
        const approvalMode = session.labels?.jk_mode === 'auto' ? 'auto' : 'ask';
        const id = randomUUID();
        sessions.set(id, Object.assign(session, {
          id, rangeId, ...(cleanJob(job) ? { job: cleanJob(job) } : {}), projectRoot: root, path: '', shell: record.argv?.[0] ?? (windows ? powerShellExecutable({ appRoot }) : '/bin/sh'),
          dot: session.labels?.jk_dot === '1' || dot === true,
          agent, terminalName: undefined, approvalMode, contextAgent: CONTEXT_AGENTS.has(manifest?.binary) && agent ? manifest.binary : undefined, lastInputAt: 0, profileVersion: profileVersion(root),
        }));
        try {
          appendActivity(root, { agentId: agent ?? '', paneName: '', eventType: 'terminal.opened', detail: 'Reattached to a terminal that kept running after the window closed' });
        } catch {}
        return {
          id, path: '', shell: session.shell, agent: agent ?? null, terminalName: null, approvalMode,
          transport: session.transport, format: session.format, state: 'idle', terminalRef: session.name, adopted: true,
        };
      })();
      pendingTerminals.add(starting);
      try { return await starting; }
      finally { pendingTerminals.delete(starting); }
    },

    'tool.museTheme': ({ colors }) => writeMuseTheme(colors),
    'tool.museName': async () => ({ name: await readMuseName() }),
    'tool.contextGrok': ({ on }) => setGrokStatusLine(on === true, cliNodePath ? { nodePath: cliNodePath } : {}),

    'tool.terminalList': () => [...sessions.values()].map((session) =>
      ({ id: session.id, path: session.path, shell: session.shell, active: session.active, transport: session.transport, format: session.format, state: terminalState(session),
        agent: session.agent ?? null, terminalName: session.terminalName ?? null,
        settingsStale: Boolean(session.active && session.agent && session.projectRoot && session.profileVersion !== undefined && session.profileVersion !== profileVersion(session.projectRoot)) })),
    'tool.terminalRead': ({ id, offset, tail }) => {
      const session = item(sessions, id, 'Terminal');
      return readSession(session, { offset, tail });
    },
    'tool.sessionFeed': ({ id, view }) => {
      const session = item(sessions, id, 'Terminal');
      const agent = session.contextAgent ?? session.agent;
      let conversation = resolveSessionConversation(session, { throttled: true });
      if (['muse', 'gemini', 'gemini-cli'].includes(agent)) {
        // The live-process check starts PowerShell and blocks the server, so reuse its answer for a while.
        if (session.recordMatch?.agent !== agent || Date.now() - session.recordMatch.at > (session.recordMatch.value ? 60_000 : 30_000)) {
          const value = resolveRecordConversation({ agent, projectRoot: session.projectRoot, shellPid: session.shellPid, ...(context.homeDir ? { home: context.homeDir } : {}) });
          session.recordMatch = { agent, value, at: Date.now() };
        }
        conversation = session.recordMatch.value;
      }
      if (!conversation?.id && (agent === 'claude' || agent === 'claude-code')) {
        // Matching the process starts PowerShell, so reuse the answer for a while.
        if (session.claudeMatch === undefined || Date.now() - session.claudeMatch.at > (session.claudeMatch.id ? 60_000 : 30_000)) {
          const id = resolveClaudeConversation({ projectRoot: session.projectRoot, shellPid: session.shellPid, ...(context.homeDir ? { home: context.homeDir } : {}) });
          session.claudeMatch = { id, at: Date.now() };
        }
        if (session.claudeMatch.id) conversation = { agentId: 'claude', id: session.claudeMatch.id };
      }
      if (!conversation?.id && (agent === 'agy' || agent === 'antigravity')) {
        if (session.agyMatch === undefined || Date.now() - session.agyMatch.at > 30_000) {
          const id = resolveAgyConversation({ projectRoot: session.projectRoot, shellPid: session.shellPid, since: session.startedAt ?? Date.now() - 86_400_000, ...(context.homeDir ? { home: context.homeDir } : {}) });
          session.agyMatch = { id, at: Date.now() };
        }
        if (session.agyMatch.id) conversation = { agentId: 'agy', id: session.agyMatch.id };
      }
      const bullets = sessionFeed(agent === 'claude-code' ? 'claude' : agent, conversation?.id, {
        ...(context.homeDir ? { home: context.homeDir } : {}),
        workspace: session.projectRoot,
        recordFile: conversation?.file,
        view,
      });
      const reason = bullets.length ? null
        : agent === 'aider' ? 'Aider chat history is unavailable or could not be read.'
        : /muse/i.test(agent ?? '') ? 'No session record is available for this agent yet.'
        : (agent === 'gemini' || agent === 'gemini-cli') ? 'Gemini session record is unavailable or could not be read.'
        : (agent === 'agy' || agent === 'antigravity') && !conversation?.id
          ? 'Antigravity conversation is only attached when the workspace and live process both match.'
          : agent === 'grok' && conversation?.id ? 'Grok session format could not be decoded.'
          : !conversation?.id ? 'No conversation ID is available for this terminal.' : null;
      return { bullets, reason };
    },
    'tool.terminalWait': ({ reads, waitMs = 500 }) => {
      if (!Array.isArray(reads) || reads.length > 256) throw fault(400, 'Invalid terminal wait list.');
      if (waitMs !== undefined && (!Number.isFinite(waitMs) || waitMs < 0)) throw fault(400, 'Invalid wait duration.');
      const cappedWait = Math.min(500, Math.max(0, Math.floor(waitMs)));
      const normalized = reads.map((entry) => {
        const id = entry && typeof entry === 'object' ? entry.id : undefined;
        const offset = entry && typeof entry === 'object' && entry.offset !== undefined ? entry.offset : 0;
        return { id, offset };
      });
      const snapshot = () => normalized.map(({ id, offset }) => {
        if (typeof id !== 'string' || !sessions.has(id)) {
          return { id, error: 'Terminal is not open in this workspace.' };
        }
        try {
          return { id, ...readSession(sessions.get(id), { offset }) };
        } catch (err) {
          return { id, error: err instanceof Error ? err.message : String(err) };
        }
      });
      const hasImmediate = normalized.some(({ id, offset }) => {
        if (typeof id !== 'string' || !sessions.has(id)) return false;
        if (!Number.isSafeInteger(offset) || offset < 0) return true;
        const s = sessions.get(id);
        if (!s.active) return true;
        const r = s.log.read(offset);
        return r.output.length > 0 || r.truncated || r.nextOffset !== offset;
      });
      if (cappedWait === 0 || isClosing()) return { results: snapshot() };
      return new Promise((resolveWait, rejectWait) => {
        let settled = false;
        let coalesceTimer;
        const unsubs = [];
        const finish = () => {
          if (settled) return;
          settled = true;
          clearTimeout(timeoutTimer);
          clearTimeout(coalesceTimer);
          while (unsubs.length) unsubs.pop()();
          // Shutdown stops every terminal: reporting that would make panes forget what to reconnect to.
          if (isClosing()) rejectWait(fault(503, 'Workspace is closing.'));
          else resolveWait({ results: snapshot() });
        };
        const wake = () => {
          if (settled || coalesceTimer !== undefined) return;
          coalesceTimer = setTimeout(finish, 8);
        };
        for (const { id } of normalized) {
          if (typeof id === 'string' && sessions.has(id)) {
            const sub = sessions.get(id).log.subscribe;
            if (typeof sub === 'function') unsubs.push(sub(wake));
          }
        }
        const timeoutTimer = setTimeout(finish, cappedWait);
        if (hasImmediate) wake();
      });
    },
    'tool.terminalExport': ({ id, rangeId }) => {
      rangeRoot(rangeId);
      const session = item(sessions, id, 'Terminal');
      if (rangeId !== undefined && session.rangeId !== undefined && rangeId !== session.rangeId) {
        throw fault(404, 'Terminal is not in this Range.');
      }
      return redactExportedScrollback(session.log.tail(512 * 1024));
    },
    'tool.terminalInput': ({ id, text, submit = false }) => {
      const session = item(sessions, id, 'Terminal');
      if (!session.active) throw fault(409, 'Terminal is stopped.');
      if (typeof text !== 'string' || Buffer.byteLength(text) > 16384) throw fault(400, 'Terminal input is limited to 16 KiB.');
      session.lastInputAt = Date.now();
      trackCodexInput(session, text + (submit ? '\r' : ''));
      session.input(text + (submit ? '\r' : ''));
      return { sent: true };
    },
    'tool.terminalKeys': ({ id, keys }) => {
      const session = item(sessions, id, 'Terminal');
      if (!session.active) throw fault(409, 'Terminal is stopped.');
      if (!Array.isArray(keys) || keys.length > 16 || !keys.every((key) => keyBytes.has(key))) throw fault(400, 'Invalid terminal keys.');
      if (session.transport !== 'herdr' && keys.some((key) => key !== 'enter')) throw fault(409, 'This shell supports submitted commands only.');
      session.lastInputAt = Date.now();
      const text = keys.map((key) => keyBytes.get(key)).join('');
      trackCodexInput(session, text);
      session.input(text);
      return { sent: true };
    },
    'tool.terminalResize': ({ id, cols, rows }) => {
      const session = item(sessions, id, 'Terminal');
      if (!session.active) throw fault(409, 'Terminal is stopped.');
      validateTerminalSize(cols, rows);
      session.resize(cols, rows);
      return { cols, rows };
    },
    'tool.terminalStop': async ({ id, rangeId }) => {
      const session = sessions.get(id);
      if (session && rangeId !== undefined && session.rangeId !== undefined && rangeId !== session.rangeId) throw fault(404, 'Terminal is not in this Range.');
      if (session) {
        resolveSessionConversation(session);
        if (session.conversation) persistConversationsToSavedLayout([session]);
        await session.stop();
        session.active = false;
        sessions.delete(id);
        if (session.contextFile) rmSync(session.contextFile, { force: true });
        session.log.notify?.();
        try {
          appendActivity(session.projectRoot || rangeRoot(rangeId), {
            agentId: session.agent ?? '',
            paneName: session.terminalName ?? '',
            eventType: 'terminal.closed',
            detail: session.agent ? `Closed ${session.agent} terminal` : 'Closed shell terminal',
          });
        } catch {}
      }
      return { stopped: true };
    },

  };
}
