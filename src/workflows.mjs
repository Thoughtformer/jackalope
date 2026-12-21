import { learnedPick } from './learning.mjs';
import { readGuard } from './run-guard.mjs';
import { modelForTier, roleModelPolicy } from './role-policy.mjs';

export const taskRoutes = {
  requirements: ['codex', 'gemini'],
  research: ['gemini-deep-research', 'gemini', 'codex', 'chatgpt-web'],
  trends: ['grok', 'gemini'],
  analysis: ['gemini', 'codex', 'claude'],
  architecture: ['gemini', 'codex', 'claude'],
  strategy: ['codex', 'gemini', 'claude'],
  ux: ['gemini', 'codex', 'claude'],
  design: ['nano-banana', 'gemini', 'claude', 'chatgpt-images'],
  logo: ['chatgpt-images', 'nano-banana'],
  media: ['nano-banana', 'chatgpt-images'],
  video: ['flow'],
  scaffold: ['codex', 'gemini'],
  implementation: ['codex', 'gemini'],
  frontend: ['gemini', 'codex', 'claude'],
  testing: ['codex', 'gemini'],
  review: ['claude', 'codex', 'gemini'],
  defensive: ['gemini', 'codex', 'claude'],
  writing: ['claude', 'codex', 'notebooklm', 'gemini'],
  launch: ['claude', 'codex', 'gemini'],
  conversation: ['codex', 'gemini'],
};

const step = (id, task, label, requires = [], access = 'read-only') => ({ id, task, label, requires, access });

export const workflows = [
  { id: 'fix', label: 'Fix and verify', description: 'Clarify, implement and verify a fix.', steps: [
    step('clarify', 'requirements', 'Clarify the issue'),
    step('fix', 'implementation', 'Implement the fix', ['clarify'], 'workspace'),
    step('test', 'testing', 'Verify the fix', ['fix']),
  ] },
  { id: 'product', label: 'Research to launch', description: 'Develop a product from research through launch.', steps: [
    step('requirements', 'requirements', 'Requirements interview'),
    step('market', 'research', 'Market and competitor research', ['requirements']),
    step('trends', 'trends', 'Live trends and sentiment', ['requirements']),
    step('ux', 'ux', 'UX research', ['requirements']),
    step('architecture', 'architecture', 'System architecture', ['market', 'ux']),
    step('critique', 'review', 'Architecture critique', ['architecture']),
    step('design', 'design', 'Interface concepts and prototype', ['ux', 'critique']),
    step('scaffold', 'scaffold', 'Scaffold the project', ['critique'], 'workspace'),
    step('implementation', 'implementation', 'Implement the project', ['scaffold', 'design'], 'workspace'),
    step('test', 'testing', 'Functional and visual testing', ['implementation']),
    step('review', 'review', 'Independent code evaluation', ['implementation']),
    step('defensive', 'defensive', 'Defensive code review and patch verification', ['implementation']),
    step('copy', 'writing', 'Draft launch content', ['market', 'trends', 'design']),
    step('logo', 'logo', 'Create launch artwork', ['design']),
    step('video', 'video', 'Create launch video', ['design']),
    step('launch', 'launch', 'Review the launch package', ['test', 'review', 'defensive', 'copy', 'logo', 'video']),
  ] },
];

export const taskLabels = Object.fromEntries(Object.entries({
  requirements: 'Requirements', research: 'Market research', trends: 'Trends and sentiment',
  analysis: 'Repository or document analysis', architecture: 'Architecture', strategy: 'Strategy',
  ux: 'UX research', design: 'Interface design', logo: 'Logo and text imagery', media: 'Concept art',
  video: 'Video', scaffold: 'Scaffolding', implementation: 'Implementation', frontend: 'Frontend',
  testing: 'Testing', review: 'Code evaluation', defensive: 'Defensive review', writing: 'Writing',
  launch: 'Launch preparation', conversation: 'Project chat',
}));

export function isKnownTask(task, allocation) {
  return Object.hasOwn(taskRoutes, task) || Object.hasOwn(allocation?.tasks ?? {}, task);
}

export function taskLabelFor(task, allocation) {
  return Object.hasOwn(taskLabels, task) ? taskLabels[task] : allocation?.tasks?.[task]?.label;
}

export const initialPreferences = {
  routingMode: 'balanced',
  audible: false,
  autoSwitch: true,
  requireSignoff: false,
  defaultPriority: 'normal',
  routes: {},
  askBeforeSwitching: false,
};

export function resolveTaskRoute(task, preferences, providerId, routes = taskRoutes) {
  const knownTask = Object.hasOwn(taskRoutes, task) || Object.hasOwn(routes, task);
  const promptForApproval = Boolean(preferences.askBeforeSwitching);
  const specific = knownTask ? preferences.routes?.[task] : undefined;
  if (specific?.length) return { order: specific, source: 'task', promptForApproval };
  const defaults = knownTask ? (routes[task] ?? taskRoutes[task] ?? []) : [];
  const order = [...new Set([providerId, ...defaults])].filter(Boolean);
  if (!order.length) return null;
  return { order, source: 'default', promptForApproval };
}

export function currentUsage(observation, now) {
  if (!observation) return false;
  const observed = Date.parse(observation.observedAt);
  const expires = observation.resetsAt ? Date.parse(observation.resetsAt) : observed + 5 * 60 * 60 * 1000;
  return observed <= now && expires > now;
}

export function usageBlocked(observation, thresholds, now) {
  return currentUsage(observation, now) && (observation.limited ||
    [observation.remaining, ...(observation.windows ?? []).map((window) => window.remainingPercent)]
      .some((remaining) => Number.isFinite(remaining) && thresholds.some((threshold) => remaining <= threshold)));
}

// At or below this percent remaining, an agent counts as "tight": the router prefers other agents
// and lighter tiers for it, well before the hard block threshold (default 5%) stops it entirely.
// Saver spares quota early, Balanced is the default, Max only protects agents that are almost empty.
export const ROUTING_MODES = { saver: 50, balanced: 30, max: 15 };
const WARN_HEADROOM = 15;
const SWARM_MIN_HEADROOM = 40;
const SWARM_MIN_SUBTASKS = 3;
const SPEND_BEFORE_RESET_MINUTES = 60;
const SPEND_BEFORE_RESET_HEADROOM = 60;
const HEAVY_TASKS = ['architecture', 'analysis', 'defensive', 'design'];

/** Lowest remaining percent across the current reading's windows; 100 when usage is unknown. */
export function usageHeadroom(observation, now) {
  if (!currentUsage(observation, now)) return 100;
  const values = [observation.remaining, ...(observation.windows ?? []).map((window) => window.remainingPercent)]
    .filter(Number.isFinite);
  return values.length ? Math.min(...values) : 100;
}

export function providerUsageBlocked(id, observation, preferences, now) {
  const thresholds = preferences.usageSettings?.[id]?.thresholds;
  return usageBlocked(observation, thresholds?.length ? [0, ...thresholds] : [5], now);
}

export function routeJob(job, providers, quotas, preferences, now = Date.now(), routes = taskRoutes, learned = null) {
  const resolved = resolveTaskRoute(job.task, preferences, job.providerId, routes);
  // Saved agents come first; built-in defaults are only a last resort when none of them is usable.
  const userOrdered = resolved?.source === 'task';
  const candidates = job.providerPinned && job.providerId
    ? [job.providerId]
    : [...new Set([...(resolved?.order ?? []), ...(routes[job.task] ?? [])])];
  const order = [...new Set([job.providerId, ...candidates])].filter(Boolean);
  const available = order.flatMap((id) => {
    const provider = providers.find((entry) => entry.id === id);
    if (!provider?.available || job.excludedProviders?.includes(id)) return [];
    if (job.access === 'workspace' && (provider.mode !== 'cli' || provider.supportsWorkspaceWrite !== true)) return [];
    if (job.modelPinned && !provider.models.includes(job.model)) return [];
    return [provider];
  });
  let eligible = preferences?.autoSwitch === false
    ? (available[0] && !providerUsageBlocked(available[0].id, quotas[available[0].id], preferences, now) ? [available[0]] : [])
    : available.filter((provider) => !providerUsageBlocked(provider.id, quotas[provider.id], preferences, now));
  // Compute balancing: when the order was not set by the user or a pin, move agents that are nearly
  // out of quota behind agents with comfortable headroom, so work drains the fullest pool first.
  const headroom = (id) => usageHeadroom(quotas[id], now);
  const mode = Object.hasOwn(ROUTING_MODES, preferences?.routingMode) ? preferences.routingMode : 'balanced';
  const tight = (id) => headroom(id) <= ROUTING_MODES[mode];
  // Quota that is about to reset is free to spend, so an agent with plenty left and a reset within the
  // hour goes first; agents that are nearly empty go last.
  const spendable = (id) => {
    const quota = quotas[id];
    if (!currentUsage(quota, now) || headroom(id) < SPEND_BEFORE_RESET_HEADROOM) return false;
    return (quota.windows ?? []).some((window) => {
      const reset = Date.parse(window.resetAt);
      return reset > now && reset - now <= SPEND_BEFORE_RESET_MINUTES * 60_000;
    });
  };
  const learnedPicks = [];
  if (!userOrdered && !job.providerPinned && !(job.sessionId && job.providerId) && eligible.length > 1) {
    // Within each group, past results break the tie: an agent that has clearly done this kind of
    // task better here moves to the front of its group. Quota still decides which group goes first.
    const groups = [
      eligible.filter((entry) => spendable(entry.id)),
      eligible.filter((entry) => !spendable(entry.id) && !tight(entry.id)),
      eligible.filter((entry) => !spendable(entry.id) && tight(entry.id)),
    ].map((group) => {
      const pick = learnedPick(group, job.task, learned);
      if (!pick) return group;
      learnedPicks.push(pick);
      return [group.find((entry) => entry.id === pick.id), ...group.filter((entry) => entry.id !== pick.id)];
    });
    eligible = groups.flat();
  }
  const provider = eligible[0];
  if (!provider) return null;
  const learnedNote = learnedPicks.find((pick) => pick.id === provider.id)?.note ?? null;
  const constrained = tight(provider.id);
  const trivial = job.priority === 'low' || ['conversation', 'testing', 'scaffold'].includes(job.task);
  let model = job.modelPinned ? job.model : null;
  let effort = job.effort;
  let tierNote = '';
  // A job delegated to a team role takes its model and effort from the role policy, which weighs the
  // role, priority, earlier failures and the usage left. Without a role the task-based rules below apply.
  const providerHeadroom = headroom(provider.id);
  const burnPctPerHour = Number.isFinite(job.burnPctPerHour) ? job.burnPctPerHour : Math.max(0, 100 - providerHeadroom);
  const peerDrains = providers
    .filter((entry) => entry.id !== provider.id && entry.available && quotas[entry.id])
    .map((entry) => Math.max(0, 100 - headroom(entry.id)))
    .filter((used) => used > 0);
  const otherBurnPctPerHour = Number.isFinite(job.otherBurnPctPerHour)
    ? job.otherBurnPctPerHour
    : (peerDrains.length ? peerDrains.reduce((sum, used) => sum + used, 0) / peerDrains.length : 0);
  const rolePolicy = job.role && !job.modelPinned && provider.mode === 'cli'
    ? roleModelPolicy(job.role, {
      priority: job.priority,
      failures: job.priorFailures ?? 0,
      headroom: providerHeadroom,
      mode,
      burnPctPerHour,
      otherBurnPctPerHour,
    })
    : null;
  const roleModel = rolePolicy ? modelForTier(provider.id, rolePolicy.tier, provider.models) : null;
  if (roleModel) {
    model = roleModel;
    effort ??= provider.id === 'codex' ? rolePolicy.effort : null;
    tierNote = `role ${job.role}: ${rolePolicy.tier} tier${rolePolicy.reasons.length > 1 ? ` (${rolePolicy.reasons.slice(1).join('; ')})` : ''}`;
  } else if (!model && provider.mode === 'cli') {
    const matches = (pattern) => provider.models.find((choice) => pattern.test(choice));
    if (provider.id === 'gemini') {
      const heavy = job.priority === 'urgent' || HEAVY_TASKS.includes(job.task);
      // Heavy work keeps the stronger tier when quota is tight, but never the top effort.
      model = heavy
        ? (constrained && job.priority !== 'urgent' ? matches(/neon-medium$/i) ?? matches(/neon-(high|medium)$/i) : matches(/neon-(high|medium)$/i))
        : matches(/hydrogen-(low|medium)$/i) ?? matches(/carbon-(low|medium)$/i);
      if (heavy && constrained && job.priority !== 'urgent') tierNote = 'quota is tight, so the middle tier was used';
    } else if (provider.id === 'codex') {
      const urgentOk = job.priority === 'urgent' && !constrained;
      model = urgentOk ? matches(/astra/i) : matches(/sol/i);
      const saverLight = mode === 'saver' && job.priority !== 'urgent' && !HEAVY_TASKS.includes(job.task);
      effort ??= urgentOk ? 'high' : (job.priority === 'low' || trivial || constrained || saverLight) ? 'low' : 'medium';
      if (job.priority === 'urgent' && constrained) tierNote = 'quota is tight, so the premium model was skipped';
      else if (!job.effort && effort === 'low' && job.priority !== 'low') tierNote = mode === 'saver' ? 'Saver mode, so low effort was used' : 'light task or tight quota, so low effort was used';
    }
  }
  const left = headroom(provider.id);
  const warning = left <= WARN_HEADROOM && (job.priority === 'urgent' || HEAVY_TASKS.includes(job.task) || job.access === 'workspace')
    ? `only ${Math.round(left)}% of this agent's usage is left, so a long run may not finish`
    : null;
  // Recommend a swarm (Neon coordinates, Hydrogen workers) only when it pays for itself: independent
  // subtasks, a machine-checkable verify command, and enough quota to absorb the extra workers.
  const swarm = mode !== 'saver' && readGuard(preferences).swarm && ['gemini', 'agy'].includes(provider.id)
    && job.access === 'workspace' && job.isolate === true
    && Number(job.independentSubtasks) >= SWARM_MIN_SUBTASKS && Boolean(job.verifyCommand)
    && left >= SWARM_MIN_HEADROOM;
  // The coordinator needs the stronger tier; workers are chosen by the agent itself.
  if (swarm && !job.modelPinned) model = provider.models.find((choice) => /neon-high$/i.test(choice)) ?? provider.models.find((choice) => /neon-medium$/i.test(choice)) ?? model;
  return {
    providerId: provider.id,
    model: model ?? null,
    swarm,
    warning,
    effort: effort ?? null,
    mode: provider.mode,
    routeReason: (job.providerPinned
      ? 'Pinned provider within current access and quota'
      : job.sessionId && job.providerId === provider.id
        ? 'Continued existing provider session'
        : `First eligible provider in the ${job.task} preference order${provider.mode === 'manual' ? ' (manual handoff)' : ''}`)
      + (tierNote ? `; ${tierNote}` : '') + (warning ? `; warning: ${warning}` : '') + (learnedNote ? `; learned: ${learnedNote}` : '') + (swarm ? '; swarm launched' : ''),
  };
}

/**
 * Plain-language explanation of how Jackalope picks an agent, generated from live router data.
 */
export function buildRoutingExplanation({ allocation = null, preferences = {}, providers = [] } = {}) {
  const savedTaskCount = Object.keys(preferences?.routes ?? {}).length;
  const explicitRouteCount = Object.keys(allocation?.explicitRoutes ?? {}).length;
  const ratedTaskCount = Object.values(allocation?.routeSources ?? {}).filter((src) => src === 'ratings').length;
  const readyCount = Array.isArray(providers) ? providers.filter((p) => p?.available).length : 0;

  const steps = [
    `1. Your explicit assignments first: pinned agent, saved in-app task routes (${savedTaskCount} configured), then [routes] in allocation.toml (${explicitRouteCount} configured).`,
    `2. Roles and provisional ratings (${ratedTaskCount} tasks currently ranked by ratings): TOP > STRONG > FAIR > WEAK, with subscription headroom, paid-before-free tier, and file order as tie-breaks. Ratings are only a starting point: once an agent has at least 5 finished jobs of a kind, its real success rate and speed on your project can move it ahead of an agent that is otherwise equal, if it is clearly better (20% or more).`,
    `3. Availability and remaining usage (${readyCount} helper${readyCount === 1 ? '' : 's'} currently ready): skips helpers that are unavailable, cannot edit files for write tasks, or have hit their usage block threshold (default 5% left). Beyond that, an agent running low on usage is placed behind agents with comfortable headroom, and your usage mode (Saver, Balanced or Max) sets how early that happens.`,
  ];
  steps.push('Project roles (Planner, Builder, Explorer, Reviewer) resolve in this order: 1. a pane assignment in the app; 2. [team] in the project jackalope.toml; 3. [routes] in ~/.mux/allocation.toml; 4. role/rating defaults and the project agents list. The Project team panel shows which rule chose each role.');
  return {
    title: 'How Jackalope chooses a helper',
    paragraphs: steps,
    notYetImplemented: [
      'Learning from agents that were never tried on a kind of task (an agent with fewer than 5 finished jobs keeps its default place).',
    ],
    counts: { savedTaskCount, explicitRouteCount, ratedTaskCount, readyCount },
  };
}

/**
 * Single "Why this agent?" line for a routed task, derived from the same router data as buildRoutingExplanation.
 */
export function explainRouteChoice(job, route, allocation = null, preferences = {}) {
  if (!job || !route?.providerId) return '';
  const taskName = taskLabelFor(job.task, allocation) || job.task || 'this task';
  const agent = route.providerId;
  if (job.providerPinned) {
    return `${agent}: pinned by you for ${taskName} (available and within usage limit).`;
  }
  if (job.sessionId && job.providerId === agent) {
    return `${agent}: continued existing session for ${taskName}.`;
  }
  const savedOrder = preferences?.routes?.[job.task];
  if (Array.isArray(savedOrder) && savedOrder.length && savedOrder.includes(agent)) {
    const pos = savedOrder.indexOf(agent);
    const rank = pos === 0 ? 'first choice' : `fallback #${pos}`;
    return `${agent}: ${rank} in your saved route for ${taskName} (available and within usage limit).`;
  }
  const routeSource = allocation?.routeSources?.[job.task];
  if (routeSource === 'routes table') {
    const order = allocation?.explicitRoutes?.[job.task] ?? [];
    const pos = order.indexOf(agent);
    const rank = pos === 0 ? 'first choice' : pos > 0 ? `fallback #${pos}` : 'in order';
    return `${agent}: ${rank} in your allocation [routes] for ${taskName} (available and within usage limit).`;
  }
  if (routeSource === 'ratings') {
    const surface = allocation?.surfaces?.find((s) => s.id === agent);
    const rating = surface?.ratings?.[job.task];
    return `${agent}: highest eligible provisional rating${rating ? ` (${rating})` : ''} for ${taskName} (available and within usage limit).`;
  }
  return `${agent}: first eligible helper in the ${taskName} order${route.mode === 'manual' ? ' (manual handoff)' : ''}.`;
}
