import { readdirSync, statSync } from 'node:fs';
import { basename, join } from 'node:path';
import { getGitCapability } from './git-workspace.mjs';
import { loadTrustedRegistry } from './agent-registry.mjs';
import { ACTIVITY_RECORD_NOTE, appendActivity, readActivity, scanAgentCommits } from './activity-record.mjs';
import { appSigner } from './app-seal.mjs';
import { approveGateConfirmed, archiveOldGateRecord, autoArchiveOldGateRecords, listGateTasks, listPlainTasks, taskSummary, settleGate, vouchGate, approveRules, receiptView, confirmMoved, withGateCache } from './gate.mjs';
import './skill-status.mjs';
import { SKILL_ALIASES } from './skill-install.mjs';
import { TEAM_ROLES, loadProjectProfile } from './project-profile.mjs';
import { JOB_ROLES, jobModel, roleModelPolicy } from './role-policy.mjs';
import { RESOLUTION_ORDER, ROLE_LABELS, WORKFLOWS, ROLE_FILES, backupRolesForAgent, buildRolePreamble, buildStandbyPreamble, writeRoster, doctorProfile, ensureRoleFiles, recommendTeam, matchCounts, profileVersion, rolesForAgent, saveProjectProfile } from './project-team.mjs';
import { runVerifyCommand } from './verify.mjs';
import { redactSecrets } from './guards.mjs';
import {  fault } from './workbench-common.mjs';
import { terminalState } from './terminal-backends.mjs';

export function createTeamActions(context) {
  const { rangeRoot, teamSnapshot, sessions, STAGE_SKILLS, getJobs, readyAgentIds, stateDirectory, prepareTeamFiles, syncOpenPanes, sendRoleToSession, sessionRoles, getModels } = context;
  return {
    'tool.stageViewGet': ({ rangeId, archiveOld = false, now } = {}) => {
      const root = rangeRoot(rangeId);
      const snap = teamSnapshot(root);
      const enabled = snap.profile.team?.enabled !== false;
      const sweep = archiveOld === true && enabled
        ? autoArchiveOldGateRecords(root, now !== undefined ? { now } : {})
        : { ran: false, archived: [], count: 0 };
      const workflow = snap.profile.team?.workflow ?? null;
      const plannerAgent = snap.roles.planner?.agent ?? null;
      const plannerPane = plannerAgent
        ? [...sessions.values()].find((s) => s.active && !s.dot && s.projectRoot === root && s.agent === plannerAgent) ?? null
        : null;
      const plannerState = plannerPane ? terminalState(plannerPane) : null;
      return {
        root,
        enabled,
        workflow,
        isEngineeringLoop: workflow === 'engineering-loop',
        archivedOldCount: sweep.count,
        archivedOld: sweep.archived,
        tasks: withGateCache(() => {
          const checked = listGateTasks(root).map((task) => ({ ...task, ...taskSummary(root, task.id), why: task.why }));
          return [...checked, ...listPlainTasks(root, checked.map((task) => task.id))]
            .sort((a, b) => (Date.parse(b.at) || 0) - (Date.parse(a.at) || 0) || a.id.localeCompare(b.id));
        }),
        planner: {
          agent: plannerAgent,
          paneId: plannerPane?.id ?? null,
          state: plannerState,
          canSend: enabled && plannerAgent === 'claude' && Boolean(plannerPane) && plannerState !== 'blocked',
        },
      };
    },
    'tool.gateArchiveOld': ({ rangeId, id, confirmed }) => {
      if (confirmed !== true) throw fault(400, 'Explicit user confirmation is required.');
      let res;
      try { const root = rangeRoot(rangeId); res = archiveOldGateRecord(root, id, { confirmed: true, signer: appSigner(root) }); }
      catch (error) { throw fault(400, error.message); }
      if (!res.ok) throw fault(400, (res.reasons ?? ['Refused.']).join(' '));
      return res;
    },
    'tool.gateApprove': ({ rangeId, id, stage, confirmed }) => {
      if (confirmed !== true) throw fault(400, 'Explicit user confirmation is required.');
      const root = rangeRoot(rangeId);
      let res;
      try { res = approveGateConfirmed(root, id, stage, { confirmed: true, signer: appSigner(root) }); }
      catch (error) { throw fault(400, error.message); }
      if (res.skipped) throw fault(409, 'Orchestration is off for this project (not checked).');
      if (!res.ok) throw fault(400, (res.reasons ?? ['Approval refused.']).join(' '));
      return res;
    },
    'tool.gateApproveRules': ({ rangeId, id, confirmed }) => {
      if (confirmed !== true) throw fault(400, 'Explicit user confirmation is required.');
      let res;
      try { const root = rangeRoot(rangeId); res = approveRules(root, id, { confirmed: true, signer: appSigner(root) }); }
      catch (error) { throw fault(400, error.message); }
      if (!res.ok) throw fault(400, (res.reasons ?? ['Refused.']).join(' '));
      return res;
    },
    'tool.gateReceipt': ({ rangeId, id }) => {
      try { return receiptView(rangeRoot(rangeId), id); }
      catch (error) { throw fault(400, error.message); }
    },
    // Cheap "has anything changed?" for the Tasks pane, which must not rebuild the list on a timer.
    'tool.gateTasksStamp': ({ rangeId }) => {
      const root = rangeRoot(rangeId);
      const parts = [];
      for (const folder of [join(root, '.agent', 'tasks'), join(root, '.agent', 'results'), join(root, '.agent', 'audit'), join(root, '.agent', 'review'), join(root, '.jackalope', 'gate')]) {
        let names = [];
        try { names = readdirSync(folder).sort(); } catch {}
        for (const name of names) {
          if (name.startsWith('.')) continue;
          try { parts.push(`${name}:${statSync(join(folder, name)).mtimeMs}`); } catch {}
        }
      }
      return { stamp: parts.join('|') };
    },
    'tool.gateProjectMoved': ({ rangeId, confirmed }) => {
      if (confirmed !== true) throw fault(400, 'Explicit user confirmation is required.');
      let res;
      try { const root = rangeRoot(rangeId); res = confirmMoved(root, { confirmed: true, signer: appSigner(root) }); }
      catch (error) { throw fault(400, error.message); }
      if (!res.ok) throw fault(400, (res.reasons ?? ['Refused.']).join(' '));
      return res;
    },
    'tool.gateVouch': ({ rangeId, id, confirmed }) => {
      if (confirmed !== true) throw fault(400, 'Explicit user confirmation is required.');
      let res;
      try { const root = rangeRoot(rangeId); res = vouchGate(root, id, { confirmed: true, signer: appSigner(root) }); }
      catch (error) { throw fault(400, error.message); }
      if (res.skipped) throw fault(409, 'Orchestration is off for this project (not checked).');
      return res;
    },
    'tool.gateSettle': ({ rangeId, id, confirmed }) => {
      if (confirmed !== true) throw fault(400, 'Explicit user confirmation is required.');
      let res;
      try { const root = rangeRoot(rangeId); res = settleGate(root, id, { confirmed: true, signer: appSigner(root) }); }
      catch (error) { throw fault(400, error.message); }
      if (res.skipped) throw fault(409, 'Orchestration is off for this project (not checked).');
      if (!res.ok) throw fault(400, (res.reasons ?? ['Refused.']).join(' '));
      return res;
    },
    'tool.stageSkillSend': ({ rangeId, skill }) => {
      if (!STAGE_SKILLS.includes(skill)) throw fault(400, `Unknown stage skill "${skill ?? ''}".`);
      const root = rangeRoot(rangeId);
      const snap = teamSnapshot(root);
      if (snap.profile.team?.enabled === false) throw fault(409, 'Orchestration is off for this project.');
      const plannerAgent = snap.roles.planner?.agent ?? null;
      if (plannerAgent !== 'claude') {
        const command = (SKILL_ALIASES[plannerAgent] ?? plannerAgent) === 'codex' ? `$${skill}` : `/${skill}`;
        return { sent: false, mode: 'copy', command };
      }
      const pane = [...sessions.values()].find((s) => s.active && s.projectRoot === root && s.agent === 'claude');
      if (!pane) throw fault(404, 'No open Claude planner pane for this project.');
      if (terminalState(pane) === 'blocked') throw fault(409, 'Claude planner pane is waiting at a prompt; answer it before sending a skill command.');
      const command = `/mattpocock-skills:${skill}`;
      pane.lastInputAt = Date.now();
      pane.input(`${command}\r`);
      return { sent: true, mode: 'send', command, paneId: pane.id };
    },
    'tool.teamGet': ({ rangeId, paneAssignments = {} }) => {
      const root = rangeRoot(rangeId);
      const { registry, profile, roles, error, unavailable } = teamSnapshot(root, paneAssignments && typeof paneAssignments === 'object' ? paneAssignments : {});
      const paths = [...new Set([...profile.ownedPaths, ...profile.protectedPaths])];
      const counts = matchCounts(root, paths);
      const open = [...sessions.values()].filter((x) => x.active && !x.dot && x.projectRoot === root && x.agent);
      const recentJobs = getJobs();
      for (const role of Object.values(roles)) {
        const pane = open.find((x) => x.agent === role.agent);
        const failures = recentJobs.filter((job) => job.status === 'failed' && job.providerId === role.agent).length;
        const headroom = typeof unavailable[role.agent] === 'string' && /usage/i.test(unavailable[role.agent]) ? 10 : 100;
        role.policy = roleModelPolicy(role.role, { headroom, failures }) ?? null;
        role.pane = pane ? { id: pane.id, name: pane.terminalName ?? '', state: terminalState(pane), settingsStale: pane.profileVersion !== profileVersion(root) } : null;
      }
      return {
        root, found: profile.found, hasTeam: Boolean(profile.team), error, version: profileVersion(root), enabled: profile.team?.enabled !== false,
        roles, workflow: profile.team?.workflow ?? null, workflows: WORKFLOWS, layout: profile.layout,
        verifyCommand: profile.verifyCommand, ownedPaths: profile.ownedPaths, protectedPaths: profile.protectedPaths,
        matchCounts: counts, warnings: profile.warnings ?? [], resolutionOrder: RESOLUTION_ORDER,
        agents: registry.agents.filter((a) => a.source !== 'project').map((a) => ({ id: a.id, label: a.label, unavailable: unavailable[a.id] ?? null })),
        recommended: recommendTeam(readyAgentIds(registry, unavailable)),
      };
    },
    // Setup asks before it knows which project to use, so this takes the connected agents instead.
    'tool.teamRecommend': ({ agents }) => {
      if (!Array.isArray(agents) || agents.length > 32 || agents.some((id) => typeof id !== 'string' || !/^[a-z0-9][a-z0-9-]{0,47}$/.test(id))) throw fault(400, 'Provide the connected agents.');
      const models = Object.fromEntries(agents.map((id) => {
        const offered = getModels(id);
        return [id, Object.fromEntries(Object.keys(JOB_ROLES).map((job) => [job, jobModel(id, job, offered)]))];
      }));
      return { ...recommendTeam(agents), models };
    },
    'tool.teamSave': ({ rangeId, edits }) => {
      const root = rangeRoot(rangeId);
      if (!edits || typeof edits !== 'object') throw fault(400, 'Edits are required.');
      const registry = loadTrustedRegistry({ stateDir: stateDirectory });
      try {
        const result = saveProjectProfile(root, edits, { registry });
        if (result.changed.length) prepareTeamFiles(root);
        const updated = result.changed.length ? syncOpenPanes(root) : 0;
        return { ...result, panesUpdated: updated };
      } catch (error) { throw fault(400, error.message); }
    },
    'tool.teamSync': ({ rangeId }) => ({ panesUpdated: syncOpenPanes(rangeRoot(rangeId)) }),
    // Muster: put every role's charter and the team roster in this project, then brief each open agent.
    // The orchestrator then confirms readiness with its own muster procedure.
    'tool.muster': ({ rangeId }) => {
      const root = rangeRoot(rangeId);
      const snap = teamSnapshot(root);
      if (snap.profile.team?.enabled === false) throw fault(409, 'Orchestration is off for this project. Turn it on at the top of Project team.');
      if (!snap.profile.found || !snap.profile.team) throw fault(400, 'No team is set for this project yet. Open Project team and press "Use recommended team", then Save.');
      const assigned = TEAM_ROLES.filter((r) => snap.roles[r]?.agent);
      ensureRoleFiles(root, assigned, { libraryDir: join(stateDirectory, 'roles') });
      const roster = writeRoster(root, snap);
      const open = [...sessions.values()].filter((s) => s.active && !s.dot && s.projectRoot === root && s.agent);
      const briefed = [];
      for (const session of open) {
        // Sessions of one agent that split its jobs between them are each briefed on their own.
        if ((!session.job?.role && briefed.some((b) => b.agent === session.agent)) || terminalState(session) === 'blocked') continue;
        const roles = sessionRoles(session, snap.roles);
        if (roles.length) {
          if (sendRoleToSession(session, { update: false, wait: false })) briefed.push({ agent: session.agent, roles: roles.map((r) => ROLE_LABELS[r]) });
          continue;
        }
        const backupRoles = backupRolesForAgent(snap.roles, session.agent);
        const text = buildStandbyPreamble({ backupRoles, project: basename(root), profile: snap.profile, agentId: session.agent });
        session.profileVersion = profileVersion(root);
        session.lastInputAt = Date.now();
        session.input(`${text}\r`);
        try {
          const detail = backupRoles.length
            ? `Sent backup muster brief (${backupRoles.map((r) => ROLE_LABELS[r]).join(', ')})`
            : 'Sent standby muster brief (no role yet)';
          appendActivity(root, { agentId: session.agent, paneName: session.terminalName ?? '', eventType: 'role.injected', detail });
        } catch {}
        briefed.push({ agent: session.agent, roles: [], backupFor: backupRoles.map((r) => ROLE_LABELS[r]) });
      }
      const openIds = new Set(open.map((s) => s.agent));
      const missing = assigned.filter((r) => !openIds.has(snap.roles[r].agent)).map((r) => ({ role: ROLE_LABELS[r], agent: snap.roles[r].agent, backup: snap.roles[r].backup ?? null }));
      const orchestrator = snap.roles.orchestrator?.agent ?? null;
      try { appendActivity(root, { agentId: orchestrator ?? '', paneName: '', eventType: 'team.muster', detail: `Muster: ${briefed.length} agent(s) briefed, ${missing.length} role(s) without an open pane` }); } catch {}
      return { roster, briefed, missing, orchestrator, orchestratorOpen: orchestrator ? openIds.has(orchestrator) : false };
    },
    // The Roles library "R" button: put the role's charter in the project and tell the running agent to read it.
    'tool.roleSend': ({ rangeId, sessionId, role }) => {
      const session = sessions.get(sessionId);
      const roleKey = role === 'planner-checker' ? 'planner' : TEAM_ROLES.find((id) => id === role);
      if (!session?.active || !session.agent) throw fault(404, 'That agent is not running in a terminal.');
      if (!roleKey) return { sent: false, reason: 'This role has no built-in charter to deliver.' };
      const root = rangeRoot(rangeId);
      if (session.projectRoot !== root) throw fault(409, 'That agent belongs to a different project.');
      if (session.dot) throw fault(409, 'Choose a coding terminal instead of a Dot.');
      if (terminalState(session) === 'blocked') throw fault(409, 'Answer the terminal prompt before assigning a role.');
      const profile = loadProjectProfile(root);
      if (profile.team?.enabled === false) throw fault(409, 'Orchestration is off for this project. Turn it on at the top of Project team.');
      ensureRoleFiles(root, [roleKey], { libraryDir: join(stateDirectory, 'roles') });
      // Assigning a role is a decision, so keep it: later sessions in this project are then briefed automatically.
      let saved = false;
      try {
        if (profile.team?.[roleKey] !== session.agent) {
          saveProjectProfile(root, { team: { [roleKey]: session.agent } }, { registry: loadTrustedRegistry({ stateDir: stateDirectory }) });
          saved = true;
        }
      } catch {}
      prepareTeamFiles(root);
      const text = buildRolePreamble({ roles: [roleKey], project: basename(root), profile, agentId: session.agent });
      session.lastInputAt = Date.now();
      session.input(`${text}\r`);
      try { appendActivity(root, { agentId: session.agent, paneName: session.terminalName ?? '', eventType: 'role.injected', detail: `Sent role preamble (${ROLE_LABELS[roleKey]}) from the Roles library` }); } catch {}
      return { sent: true, charter: ROLE_FILES[roleKey], saved };
    },
    'tool.teamVerify': async ({ rangeId }) => {
      const root = rangeRoot(rangeId);
      const profile = loadProjectProfile(root);
      if (!profile.verifyCommand) throw fault(400, 'No verify_command is set in jackalope.toml.');
      const res = await runVerifyCommand(root, profile.verifyCommand, { timeoutMs: (profile.verifyTimeoutSeconds ?? 600) * 1000 });
      return { exitCode: res.exitCode, output: redactSecrets(String(res.output ?? '')).slice(-4000), at: new Date().toISOString() };
    },
    'tool.teamDoctor': async ({ rangeId, runVerify = false }) => {
      const root = rangeRoot(rangeId);
      const registry = loadTrustedRegistry({ stateDir: stateDirectory });
      const openAgents = [...sessions.values()].filter((x) => x.active && !x.dot && x.projectRoot === root && x.agent).map((x) => x.agent);
      return doctorProfile(root, { registry, openAgents, runVerify: runVerify === true });
    },
    'tool.activityList': ({ rangeId, agentId = '', limit = 200 }) => {
      const root = rangeRoot(rangeId);
      const gitAvailable = getGitCapability().available;
      return {
        root,
        entries: readActivity(root, { agentId, limit }),
        commits: gitAvailable ? scanAgentCommits(root, { limit: 30 }) : [],
        gitAvailable,
        note: ACTIVITY_RECORD_NOTE,
      };
    },
    'tool.activityRecord': ({ rangeId, agentId = '', paneName = '', eventType, detail = '' }) => {
      const root = rangeRoot(rangeId);
      try {
        const record = appendActivity(root, { agentId, paneName, eventType, detail });
        return { recorded: true, record };
      } catch (error) {
        throw fault(400, error.message);
      }
    },
  };
}
