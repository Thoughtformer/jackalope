import { basename } from 'node:path';
import { isAutoApproveAvailable } from './agent-registry.mjs';
import { resolveTaskRoute, taskRoutes } from './workflows.mjs';

const VALID_AGENT_ID_RE = /^[a-z0-9][a-z0-9-]{0,47}$/;

/**
 * Normalize a provider/agent alias from allocation or workflow steps into a canonical agent ID.
 * Never returns arbitrary commands or paths.
 */
function normalizeAgentCandidate(raw, registry) {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim().toLowerCase();
  if (!trimmed) return null;
  // Reject anything that looks like a command, path, flag, or shell metacharacter.
  if (/[\s/\\;|&$`"'<>()[\]{}]/.test(trimmed) || trimmed.startsWith('-')) {
    return { raw: raw.trim(), id: null, unsafe: true };
  }
  if (!VALID_AGENT_ID_RE.test(trimmed)) {
    return { raw: raw.trim(), id: null, unsafe: true };
  }
  // Allocation routes use providerId (e.g. "gemini" -> agy, "gemini-cli" -> gemini).
  // Check byProviderId before byId so "gemini" resolves to Antigravity (agy), not Gemini CLI.
  const byProvider = registry?.byProviderId?.get(trimmed);
  if (byProvider) {
    return { raw: raw.trim(), id: byProvider.id, unsafe: false };
  }
  if (registry?.byId?.has(trimmed)) {
    return { raw: raw.trim(), id: trimmed, unsafe: false };
  }
  if (trimmed === 'claude-code' && registry?.byId?.has('claude')) {
    return { raw: raw.trim(), id: 'claude', unsafe: false };
  }
  return { raw: raw.trim(), id: trimmed, unsafe: false };
}

/**
 * Map a role name (e.g. "planner", "explorer", "builder", "reviewer") to a routing task key.
 */
const ROLE_TO_TASK = {
  planner: 'architecture',
  'planner-checker': 'architecture',
  'planner / checker': 'architecture',
  checker: 'architecture',
  architect: 'architecture',
  explorer: 'analysis',
  builder: 'implementation',
  implementer: 'implementation',
  tester: 'testing',
  verifier: 'testing',
  reviewer: 'review',
  researcher: 'research',
};

function folderBaseName(projectPath, fallback = 'project') {
  const parts = String(projectPath || '').replace(/[\\/]+$/, '').split(/[\\/]/).filter(Boolean);
  return parts.at(-1) || fallback;
}

/**
 * Generate a predictable, hc-compatible terminal name: <project>-<agent> (1-32 chars, a-z 0-9 - _).
 */
export function predictableTerminalName(projectNameOrRoot, agentId, existingNames = new Set()) {
  const rawProj = folderBaseName(projectNameOrRoot, 'project')
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/^-+|-+$/g, '') || 'project';
  const rawAgent = String(agentId || 'agent')
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/^-+|-+$/g, '') || 'agent';

  const maxProj = Math.max(1, 32 - rawAgent.length - 1);
  const base = `${rawProj.slice(0, maxProj)}-${rawAgent}`.slice(0, 32);
  if (!existingNames.has(base)) return base;

  for (let i = 2; i <= 99; i += 1) {
    const suffix = `-${i}`;
    const candidate = `${base.slice(0, 32 - suffix.length)}${suffix}`;
    if (!existingNames.has(candidate)) return candidate;
  }
  return base;
}

/**
 * Compute workflow terminal requirements from a workflow definition, allocation,
 * trusted agent registry, ready/onboarded agents, and currently open terminals in the project.
 *
 * Security invariant: workflow files can NEVER inject commands or open agents outside
 * the trusted registry. Only trusted + ready agents can be opened.
 */
export function computeWorkflowRequirements({
  workflow,
  allocation = null,
  preferences = {},
  registry,
  readyAgentIds = new Set(),
  openTerminals = [],
  projectRoot = '',
}) {
  const readySet = readyAgentIds instanceof Set
    ? new Set([...readyAgentIds].map((id) => String(id).toLowerCase()))
    : new Set((readyAgentIds ?? []).map((id) => String(id).toLowerCase()));

  const openByAgent = new Map();
  for (const term of openTerminals ?? []) {
    const agent = String(term?.agent ?? '').toLowerCase();
    if (!agent) continue;
    if (!openByAgent.has(agent)) openByAgent.set(agent, term);
  }

  const routes = allocation?.routes ?? taskRoutes;
  const requiredOrder = [];
  const seen = new Set();
  const roleAssignments = {};
  let plannerAgentId = null;
  let builderAgentId = null;
  let reviewerAgentId = null;

  // Ready trusted CLI agents available on this machine (used for independent reviewer fallback).
  const readyTrustedIds = [...readySet].filter((id) => {
    const manifest = registry?.byId?.get(id);
    return Boolean(manifest && manifest.source !== 'project' && manifest.mode === 'cli');
  });

  const pushCandidate = (candidate, { isPlanner = false, isBuilder = false, isReviewer = false, stepKey = null } = {}) => {
    if (!candidate) return null;
    if (candidate.unsafe || !candidate.id) {
      const key = `unknown:${candidate.raw}`;
      if (!seen.has(key)) {
        seen.add(key);
        requiredOrder.push({ kind: 'unknown', raw: candidate.raw, id: null });
      }
      return null;
    }
    const manifest = registry?.byId?.get(candidate.id) ?? null;
    const isTrusted = Boolean(manifest && manifest.source !== 'project');
    if (!isTrusted) {
      const key = `unknown:${candidate.raw}`;
      if (!seen.has(key)) {
        seen.add(key);
        requiredOrder.push({ kind: 'unknown', raw: candidate.raw, id: candidate.id });
      }
      return null;
    }
    if (isPlanner && !plannerAgentId) plannerAgentId = manifest.id;
    if (isBuilder && !builderAgentId) builderAgentId = manifest.id;
    if (isReviewer && !reviewerAgentId) reviewerAgentId = manifest.id;
    if (stepKey) roleAssignments[stepKey] = manifest.id;
    const key = `agent:${manifest.id}`;
    if (!seen.has(key)) {
      seen.add(key);
      requiredOrder.push({ kind: 'agent', id: manifest.id, manifest });
    }
    return manifest.id;
  };

  const resolveTaskToAgent = (taskName, { excludeAgentId = null } = {}) => {
    const route = resolveTaskRoute(taskName, preferences ?? {}, undefined, routes);
    const list = route?.order?.length ? route.order : (routes[taskName] ?? taskRoutes[taskName] ?? []);
    const candidates = list
      .map((entry) => normalizeAgentCandidate(entry, registry))
      .filter((c) => c && !c.unsafe && c.id && registry?.byId?.get(c.id)?.source !== 'project');

    if (excludeAgentId) {
      // Independent reviewer rule: prefer a ready trusted agent different from builderAgentId.
      const readyDiff = candidates.find((c) => readySet.has(c.id) && c.id !== excludeAgentId);
      if (readyDiff) return readyDiff;
      const fallbackReadyDiff = readyTrustedIds.find((id) => id !== excludeAgentId);
      if (fallbackReadyDiff) return { raw: fallbackReadyDiff, id: fallbackReadyDiff, unsafe: false };
      // If no ready agents are populated yet (e.g. pure route inspection), still prefer a different configured agent.
      if (readyTrustedIds.length === 0) {
        const anyDiff = candidates.find((c) => c.id !== excludeAgentId);
        if (anyDiff) return anyDiff;
      }
    }

    const readyMatch = candidates.find((c) => readySet.has(c.id));
    if (readyMatch) return readyMatch;
    if (readyTrustedIds.length > 0) {
      // If the user has ready CLI agents but none appeared in this task's route, fall back to a ready agent.
      const fallbackId = (excludeAgentId && readyTrustedIds.find((id) => id !== excludeAgentId)) || readyTrustedIds[0];
      return { raw: fallbackId, id: fallbackId, unsafe: false };
    }
    return candidates[0] ?? (list[0] ? normalizeAgentCandidate(list[0], registry) : null);
  };

  // Pre-resolve builderAgentId from steps so Reviewer can enforce independence (no self-review when >= 2 agents).
  for (const step of workflow?.steps ?? []) {
    const isBuilderStep = step?.id === 'build' || step?.task === 'implementation' || String(step?.role ?? '').toLowerCase() === 'builder';
    if (!isBuilderStep) continue;
    if (step?.agent) {
      const c = normalizeAgentCandidate(step.agent, registry);
      if (c && !c.unsafe && c.id && registry?.byId?.get(c.id)?.source !== 'project') builderAgentId = c.id;
    } else if (step?.task) {
      const c = resolveTaskToAgent(step.task);
      if (c && !c.unsafe && c.id) builderAgentId = c.id;
    }
    if (builderAgentId) break;
  }

  // 1. Optional declared requirements / roles / agents section (resolved, never trusted as commands)
  const declaredAgents = [
    ...(Array.isArray(workflow?.agents) ? workflow.agents : []),
    ...(Array.isArray(workflow?.requirements?.agents) ? workflow.requirements.agents : []),
  ];
  for (const entry of declaredAgents) {
    pushCandidate(normalizeAgentCandidate(entry, registry));
  }

  const declaredRoles = [
    ...(Array.isArray(workflow?.roles) ? workflow.roles : []),
    ...(Array.isArray(workflow?.requirements?.roles) ? workflow.requirements.roles : []),
  ];
  for (const role of declaredRoles) {
    const key = String(role ?? '').trim().toLowerCase();
    if (!key) continue;
    const mappedTask = ROLE_TO_TASK[key] ?? key;
    const isReviewer = mappedTask === 'review' || key === 'reviewer';
    const isBuilder = mappedTask === 'implementation' || key === 'builder';
    const resolved = resolveTaskToAgent(mappedTask, { excludeAgentId: isReviewer ? builderAgentId : null });
    if (resolved) pushCandidate(resolved, { isPlanner: mappedTask === 'architecture' || key.includes('plan'), isBuilder, isReviewer, stepKey: key });
    else pushCandidate(normalizeAgentCandidate(role, registry));
  }

  // 2. Workflow steps
  for (const step of workflow?.steps ?? []) {
    const stepKey = step?.id || step?.name || step?.task || null;
    const isPlanner = step?.id === 'plan' || step?.id === 'accept' || step?.task === 'architecture' || /plan/i.test(String(step?.name ?? step?.label ?? ''));
    const isBuilder = step?.id === 'build' || step?.task === 'implementation' || String(step?.role ?? '').toLowerCase() === 'builder';
    const isReviewer = step?.id === 'review' || step?.task === 'review' || String(step?.role ?? '').toLowerCase() === 'reviewer';
    if (step?.agent) {
      pushCandidate(normalizeAgentCandidate(step.agent, registry), { isPlanner, isBuilder, isReviewer, stepKey });
    } else if (step?.role) {
      const roleKey = String(step.role).trim().toLowerCase();
      const mappedTask = ROLE_TO_TASK[roleKey] ?? roleKey;
      const resolved = resolveTaskToAgent(mappedTask, { excludeAgentId: isReviewer ? builderAgentId : null });
      if (resolved) pushCandidate(resolved, { isPlanner, isBuilder, isReviewer, stepKey });
      else pushCandidate(normalizeAgentCandidate(step.role, registry), { isPlanner, isBuilder, isReviewer, stepKey });
    } else if (step?.task) {
      const resolved = resolveTaskToAgent(step.task, { excludeAgentId: isReviewer ? builderAgentId : null });
      if (resolved) pushCandidate(resolved, { isPlanner, isBuilder, isReviewer, stepKey });
    }
  }

  const agents = [];
  const missing = [];
  const unready = [];

  for (const entry of requiredOrder) {
    if (entry.kind === 'unknown') {
      const item = {
        id: entry.id || entry.raw,
        label: entry.raw,
        status: 'unready',
        message: `needs an agent you haven't set up: ${entry.raw}`,
        autoApproveAvailable: false,
        autoApproveReason: 'Agent is not in the trusted registry.',
      };
      agents.push(item);
      unready.push(item);
      continue;
    }

    const { id, manifest } = entry;
    const isReady = readySet.has(id);
    const openTerm = openByAgent.get(id) ?? null;

    if (!isReady) {
      const item = {
        id,
        label: manifest.label || id,
        status: 'unready',
        message: `needs an agent you haven't set up: ${manifest.label || id}`,
        autoApproveAvailable: isAutoApproveAvailable(manifest),
        autoApproveReason: manifest.autoApprove?.reason ?? null,
      };
      agents.push(item);
      unready.push(item);
      continue;
    }

    const status = openTerm ? 'open' : 'not-open';
    const item = {
      id,
      label: manifest.label || id,
      status,
      terminalId: openTerm?.id ?? null,
      paneId: openTerm?.paneId ?? null,
      autoApproveAvailable: isAutoApproveAvailable(manifest),
      autoApproveReason: manifest.autoApprove?.reason ?? null,
    };
    agents.push(item);
    if (status === 'not-open') missing.push(item);
  }

  const allOpen = unready.length === 0 && missing.length === 0;
  const canStart = unready.length === 0;
  const folderName = projectRoot ? folderBaseName(projectRoot, 'this folder') : 'this folder';

  return {
    folderName,
    projectRoot,
    plannerAgentId,
    builderAgentId,
    reviewerAgentId,
    roleAssignments,
    agents,
    missing,
    unready,
    allOpen,
    canStart,
    needsPrompt: !allOpen,
  };
}

/**
 * Build the short, neat copy for the 3b workflow requirements pop-up.
 */
export function formatRequirementsPrompt(requirements, { hasExistingAgentPane = true } = {}) {
  const total = requirements.agents.length;
  const missingCount = requirements.missing.length;
  const folder = requirements.folderName || 'this folder';

  const summary = `This workflow uses ${total} ${total === 1 ? 'agent' : 'agents'} in ${folder}.`;
  const tabWord = missingCount === 1 ? 'tab' : 'tabs';
  const asTabsPhrase = missingCount === 1 ? 'as a tab' : 'as tabs';
  const termWord = missingCount === 1 ? 'terminal' : 'terminals';
  const targetPhrase = hasExistingAgentPane
    ? 'your existing agent terminal'
    : 'a new terminal pane';

  const question = missingCount > 0 && requirements.canStart
    ? `Open the ${missingCount} missing ${termWord} ${asTabsPhrase} in ${targetPhrase}?`
    : '';

  const primaryLabel = missingCount > 0 && requirements.canStart
    ? `Open ${missingCount} ${tabWord} and start`
    : '';

  return {
    title: 'Before this workflow can run',
    summary,
    question,
    primaryLabel,
    cancelLabel: 'Cancel',
  };
}
