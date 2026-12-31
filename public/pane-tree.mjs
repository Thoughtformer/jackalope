// @ts-check

import { recentKey } from './agent-name.mjs';
/**
 * @typedef {Object} PaneNode
 * @property {string} [id]
 * @property {string} [kind]
 * @property {string} [direction]
 * @property {number} [ratio]
 * @property {number} [previousRatio]
 * @property {boolean} [collapsed]
 * @property {string} [linkGroup]
 * @property {string} [account]
 * @property {string[]} [accounts]
 * @property {number} [slotCount]
 * @property {string} [label]
 * @property {string} [startedAgent]
 * @property {{ role?: string, model?: string, effort?: string }} [job]
 * @property {string} [terminalRef]
 * @property {{ agentId: string, id: string, approvalMode?: string }} [conversation]
 * @property {string} [active]
 * @property {string} [bg]
 * @property {string} [dot]
 * @property {string} [muse]
 * @property {PaneNode[]} [tabs]
 * @property {PaneNode[]} [children]
 */

export const tabKinds = new Set(['terminal', 'chat']);

/**
 * @param {PaneNode | null | undefined} node
 * @param {(pane: PaneNode) => void} visit
 */
export function visitPanes(node, visit) {
  if (node?.children) node.children.forEach((child) => visitPanes(child, visit));
  else if (node?.tabs) node.tabs.forEach(visit);
  else if (node) visit(node);
}

/** @param {PaneNode} node */
export function activePane(node) {
  return node.tabs ? node.tabs.find((pane) => pane.id === node.active) ?? node.tabs[0] : node;
}

/**
 * @param {PaneNode} pane
 * @param {PaneNode | null | undefined} node
 * @returns {PaneNode | undefined}
 */
export function groupFor(pane, node) {
  if (!node) return undefined;
  if (node.tabs?.includes(pane)) return node;
  if (node.children) {
    for (const child of node.children) {
      const group = groupFor(pane, child);
      if (group) return group;
    }
  }
}

/**
 * @param {PaneNode} slot
 * @param {PaneNode | null | undefined} node
 * @returns {PaneNode | undefined}
 */
export function parentSplit(slot, node) {
  if (node?.children?.includes(slot)) return node;
  return node?.children?.map((child) => parentSplit(slot, child)).find(Boolean);
}

/**
 * @param {PaneNode | undefined} split
 * @returns {[PaneNode, PaneNode] | undefined}
 */
export function linkedMembers(split) {
  if (!split?.children || split.children.some((child) => child.children)) return;
  const [first, second] = split.children.map((child) => (child.tabs ?? [child]).find((pane) => pane.linkGroup));
  if (first && second && first.linkGroup === second.linkGroup) return [first, second];
}

/**
 * @param {PaneNode} slot
 * @param {PaneNode | null | undefined} root
 */
export function linkedSplit(slot, root) {
  const split = parentSplit(slot, root);
  if (linkedMembers(split)) return split;
}

/**
 * @param {PaneNode | null | undefined} pane
 * @param {PaneNode | null | undefined} root
 */
export function unlinkPane(pane, root) {
  if (!pane?.linkGroup) return;
  const id = pane.linkGroup;
  visitPanes(root, (member) => { if (member.linkGroup === id) delete member.linkGroup; });
}

/**
 * @param {PaneNode} node
 * @param {PaneNode} target
 * @param {PaneNode} next
 * @returns {PaneNode}
 */
export function replace(node, target, next) {
  if (node === target) return next;
  if (node.children) node.children = node.children.map((child) => replace(child, target, next));
  return node;
}

/**
 * @param {PaneNode} node
 * @param {PaneNode} target
 * @returns {PaneNode | null}
 */
export function collapse(node, target) {
  if (node === target) return null;
  if (!node.children) return node;
  node.children = /** @type {PaneNode[]} */ (node.children.map((child) => collapse(child, target)).filter(Boolean));
  return node.children.length === 1 ? node.children[0] : node;
}

/**
 * @param {string} kind
 * @returns {PaneNode}
 */
export function newPane(kind) {
  return { id: crypto.randomUUID(), kind };
}

/**
 * @param {PaneNode} pane
 * @returns {PaneNode}
 */
export function paneGroup(pane) {
  // Only terminals start out as a group; a chat pane becomes one when something is tabbed onto it.
  if (pane.kind !== 'terminal') return pane;
  const { collapsed, previousRatio } = pane;
  delete pane.collapsed;
  delete pane.previousRatio;
  return { id: crypto.randomUUID(), tabs: [pane], active: pane.id, collapsed, previousRatio };
}

/**
 * @param {PaneNode | null | undefined} node
 * @returns {PaneNode | null | undefined}
 */
export function migrateLayout(node) {
  const layout = groupTerminals(node);
  oneTabPerChat(layout);
  return layout;
}

/**
 * A chat account has one tab: removing it removes the account, so a second tab is never a real one.
 * The pane that has it selected keeps it.
 * @param {PaneNode | null | undefined} root
 */
function oneTabPerChat(root) {
  /** @type {PaneNode[]} */
  const chats = [];
  visitPanes(root, (pane) => { if (pane.kind === 'chat') chats.push(pane); });
  for (const id of new Set(chats.flatMap((pane) => pane.accounts ?? []))) {
    const holders = chats.filter((pane) => pane.accounts?.includes(id));
    const keeper = holders.find((pane) => pane.account === id) ?? holders[0];
    for (const pane of holders) {
      if (pane === keeper) continue;
      pane.accounts = (pane.accounts ?? []).filter((other) => other !== id);
      if (pane.account === id) pane.account = pane.accounts[0];
    }
  }
}

/**
 * @param {PaneNode | null | undefined} node
 * @returns {PaneNode | null | undefined}
 */
function groupTerminals(node) {
  if (!node || node.tabs) return node;
  if (node.children) {
    node.children = /** @type {PaneNode[]} */ (node.children.map(groupTerminals));
    return node;
  }
  return paneGroup(node);
}

/**
 * @param {PaneNode | null | undefined} node
 * @param {string} kind
 * @returns {boolean}
 */
export function hasPane(node, kind) {
  return Boolean(node && (node.kind === kind || node.tabs?.some((pane) => pane.kind === kind) ||
    node.children?.some((child) => hasPane(child, kind))));
}

/**
 * @param {string} id
 * @param {PaneNode | null | undefined} node
 * @returns {PaneNode | undefined}
 */
export function findNode(id, node) {
  if (!node) return undefined;
  if (node.id === id) return node;
  return node.children?.map((child) => findNode(id, child)).find(Boolean);
}

/** @param {PaneNode | null | undefined} node */
export function serializeLayoutOnly(node) {
  return JSON.stringify(node, (key, value) =>
    key === 'transport' || key === 'session' || key === 'agent' ? undefined : value);
}

/**
 * @param {PaneNode} node
 * @returns {PaneNode}
 */
export function cloneCleanLayout(node) {
  /** @type {Map<string, string>} */
  const linkMap = new Map();
  /** @param {string | undefined} id */
  const remapLink = (id) => {
    if (!id) return undefined;
    if (!linkMap.has(id)) linkMap.set(id, crypto.randomUUID());
    return linkMap.get(id);
  };
  /**
   * @param {PaneNode} item
   * @returns {PaneNode}
   */
  const walk = (item) => {
    if (!item || typeof item !== 'object') return item;
    if (item.children) {
      /** @type {PaneNode} */
      const next = { direction: item.direction, children: item.children.map(walk) };
      if (item.ratio !== undefined) next.ratio = item.ratio;
      return next;
    }
    if (item.tabs) {
      const tabs = item.tabs.map(walk);
      const activeIndex = Math.max(0, item.tabs.findIndex((t) => t.id === item.active));
      /** @type {PaneNode} */
      const next = { id: crypto.randomUUID(), tabs, active: tabs[activeIndex]?.id ?? tabs[0]?.id };
      if (item.collapsed) next.collapsed = true;
      if (item.previousRatio !== undefined) next.previousRatio = item.previousRatio;
      return next;
    }
    /** @type {PaneNode} */
    const next = { id: crypto.randomUUID(), kind: item.kind };
    if (item.collapsed) next.collapsed = true;
    if (item.previousRatio !== undefined) next.previousRatio = item.previousRatio;
    if (item.linkGroup) next.linkGroup = remapLink(item.linkGroup);
    if (item.bg) next.bg = item.bg;
    if (item.kind === 'terminal' && typeof item.label === 'string' && item.label.trim()) next.label = item.label.trim();
    if (item.kind === 'chat') {
      const slots = Number.isInteger(item.slotCount) && /** @type {number} */ (item.slotCount) > 0
        ? /** @type {number} */ (item.slotCount)
        : (Array.isArray(item.accounts) && item.accounts.length > 0 ? Math.min(8, item.accounts.length) : 0);
      if (slots > 0) next.slotCount = slots;
    }
    return next;
  };
  return walk(node);
}

/**
 * Add new agent terminal panes as tabs in an existing agent terminal group
 * (preferring preferredPaneId, otherwise the first pane in existingAgentPaneIds).
 * If no agent terminal pane exists, opens one new pane group with all newPanes as tabs.
 *
 * @param {PaneNode | null | undefined} root
 * @param {PaneNode[]} newPanes
 * @param {{ preferredPaneId?: string | null, existingAgentPaneIds?: string[] }} [options]
 * @returns {{ layout: PaneNode, targetGroup: PaneNode }}
 */
export function addAgentTabsToLayout(root, newPanes, { preferredPaneId = null, existingAgentPaneIds = [] } = {}) {
  if (!Array.isArray(newPanes) || newPanes.length === 0) {
    const current = root ?? newPane('empty');
    return { layout: current, targetGroup: current };
  }

  /** @param {string | null | undefined} paneId */
  const findGroupContainingPaneId = (paneId) => {
    if (!paneId || !root) return undefined;
    /** @type {PaneNode | undefined} */
    let foundPane;
    visitPanes(root, (pane) => { if (pane.id === paneId) foundPane = pane; });
    return foundPane ? groupFor(foundPane, root) : undefined;
  };

  let targetGroup = findGroupContainingPaneId(preferredPaneId);
  if (!targetGroup) {
    for (const id of existingAgentPaneIds) {
      targetGroup = findGroupContainingPaneId(id);
      if (targetGroup) break;
    }
  }

  if (targetGroup && Array.isArray(targetGroup.tabs)) {
    for (const pane of newPanes) targetGroup.tabs.push(pane);
    targetGroup.active = newPanes[0].id;
    return { layout: /** @type {PaneNode} */ (root), targetGroup };
  }

  const group = paneGroup(newPanes[0]);
  for (let i = 1; i < newPanes.length; i += 1) {
    group.tabs?.push(newPanes[i]);
  }
  group.active = newPanes[0].id;

  if (!root || root.kind === 'empty') {
    return { layout: group, targetGroup: group };
  }

  return {
    layout: { direction: 'right', ratio: 50, children: [root, group] },
    targetGroup: group,
  };
}

/**
 * Match agents to the panes already on screen before creating new tabs: first the stopped pane
 * the agent ran in, then a free terminal placeholder, then an empty pane (returned as `replaces`).
 * Never replaces any terminal pane whose id is in activePaneIds.
 *
 * @param {PaneNode | null | undefined} root
 * @param {Array<{ id: string, label?: string, role?: string }>} agentsToOpen
 * @param {{ activePaneIds?: Iterable<string>, roleByAgent?: Record<string, string[]> }} [options]
 * @returns {{ assignments: Array<{ agent: { id: string, label?: string, role?: string }, pane: PaneNode, reused: boolean, replaces?: PaneNode }>, created: PaneNode[] }}
 */
export function assignAgentTerminalsToPlaceholders(root, agentsToOpen, { activePaneIds = [], roleByAgent = {} } = {}) {
  const busy = new Set(activePaneIds);
  /** @type {PaneNode[]} */
  const freePlaceholders = [];
  /** @type {PaneNode[]} */
  const stopped = [];
  /** @type {PaneNode[]} */
  const emptyPanes = [];
  visitPanes(root, (pane) => {
    if (pane.kind === 'empty') emptyPanes.push(pane);
    if (pane.kind !== 'terminal' || !pane.id || busy.has(pane.id)) return;
    stopped.push(pane);
    if (!pane.conversation?.id) freePlaceholders.push(pane);
  });

  /** @type {Set<string>} */
  const claimed = new Set();
  /** @type {Array<{ agent: { id: string, label?: string, role?: string }, pane: PaneNode, reused: boolean, replaces?: PaneNode }>} */
  const assignments = [];
  /** @type {PaneNode[]} */
  const created = [];

  // Every agent's own pane is claimed before anyone else can take a blank one.
  const own = agentsToOpen.map((agent) => {
    const mine = stopped.filter((pane) => pane.id && !claimed.has(pane.id) && recentKey(pane.conversation?.agentId ?? pane.startedAgent, pane) === agent.id);
    const pane = mine.find((entry) => entry.conversation?.id) ?? mine[0];
    if (pane?.id) claimed.add(pane.id);
    return pane;
  });

  for (const [index, agent] of agentsToOpen.entries()) {
    const mine = own[index];
    if (mine) {
      assignments.push({ agent, pane: mine, reused: true });
      continue;
    }
    const wantedNames = new Set(
      [
        agent.role,
        ...(roleByAgent[agent.id] ?? []),
        agent.label,
        agent.id,
      ]
        .filter((v) => typeof v === 'string' && v.trim())
        .map((v) => /** @type {string} */ (v).trim().toLowerCase()),
    );

    let match = freePlaceholders.find((pane) =>
      pane.id && !claimed.has(pane.id) && !pane.startedAgent
      && typeof pane.label === 'string' && wantedNames.has(pane.label.trim().toLowerCase()),
    );
    if (!match) {
      match = freePlaceholders.find((pane) => pane.id && !claimed.has(pane.id) && !pane.startedAgent);
    }

    if (match && match.id) {
      claimed.add(match.id);
      assignments.push({ agent, pane: match, reused: true });
    } else if (emptyPanes.length) {
      assignments.push({ agent, pane: newPane('terminal'), reused: true, replaces: emptyPanes.shift() });
    } else {
      const fresh = newPane('terminal');
      created.push(fresh);
      assignments.push({ agent, pane: fresh, reused: false });
    }
  }

  return { assignments, created };
}

/** @param {number} [maxSteps] */
export function createLayoutHistory(maxSteps = 20) {
  /** @type {Map<string, { stack: string[], index: number }>} */
  const stacks = new Map();
  /**
   * @param {string | null | undefined} rangeId
   * @param {PaneNode} currentLayout
   */
  const ensure = (rangeId, currentLayout) => {
    const id = rangeId ?? 'default';
    let entry = stacks.get(id);
    if (!entry) {
      entry = { stack: [serializeLayoutOnly(currentLayout)], index: 0 };
      stacks.set(id, entry);
    }
    return entry;
  };
  return {
    /**
     * @param {string | null | undefined} rangeId
     * @param {PaneNode} currentLayout
     */
    record(rangeId, currentLayout) {
      const entry = ensure(rangeId, currentLayout);
      const snap = serializeLayoutOnly(currentLayout);
      if (entry.stack[entry.index] === snap) return false;
      entry.stack.splice(entry.index + 1);
      entry.stack.push(snap);
      if (entry.stack.length > maxSteps + 1) entry.stack.shift();
      entry.index = entry.stack.length - 1;
      return true;
    },
    /**
     * @param {string | null | undefined} rangeId
     * @param {PaneNode} currentLayout
     * @param {number} delta
     */
    step(rangeId, currentLayout, delta) {
      const entry = ensure(rangeId, currentLayout);
      const nextIdx = entry.index + delta;
      if (nextIdx < 0 || nextIdx >= entry.stack.length) return null;
      entry.index = nextIdx;
      return migrateLayout(JSON.parse(entry.stack[entry.index]));
    },
    /**
     * A conversation found only after its pane closed goes on that pane in every step, and in
     * `live` when the close was already undone. A pane with a conversation keeps its own.
     * @param {string | null | undefined} rangeId
     * @param {string | undefined} paneId
     * @param {NonNullable<PaneNode['conversation']>} conversation
     * @param {PaneNode | null | undefined} live
     */
    attachConversation(rangeId, paneId, conversation, live) {
      /** @param {PaneNode | null | undefined} root */
      const attach = (root) => {
        /** @type {PaneNode[]} */
        const panes = [];
        visitPanes(root, (pane) => panes.push(pane));
        const target = panes.find((pane) => pane.id === paneId);
        if (!target || target.conversation?.id || panes.some((pane) => pane.conversation?.id === conversation.id)) return;
        target.conversation = { ...conversation };
      };
      attach(live);
      const entry = stacks.get(rangeId ?? 'default');
      if (!entry) return;
      entry.stack = entry.stack.map((snap) => {
        const layout = JSON.parse(snap);
        attach(layout);
        return serializeLayoutOnly(layout);
      });
    },
  };
}

/**
 * A layout change must never leave a running terminal off screen. Puts `kept` panes into the
 * terminal panes of `next` in order, adds any extras as tabs in the last one, and adds a
 * terminal pane when `next` has none. Panes already in `next` stay where they are.
 *
 * @param {PaneNode} next
 * @param {PaneNode[]} kept
 * @returns {PaneNode}
 */
export function keepTerminals(next, kept) {
  /** @type {Set<string | undefined>} */
  const present = new Set();
  /** @type {PaneNode[]} */
  const slots = [];
  visitPanes(next, (pane) => {
    present.add(pane.id);
    if (pane.kind === 'terminal') slots.push(pane);
  });
  const moving = kept.filter((pane) => !present.has(pane.id));
  if (!moving.length) return next;
  // A named slot such as Planner is part of the layout, so a running terminal never replaces it.
  const open = slots.filter((slot) => !slot.label && !kept.some((pane) => pane.id === slot.id));
  let last = slots.at(-1);
  for (const slot of open) {
    const pane = moving.shift();
    if (!pane) break;
    const group = /** @type {PaneNode} */ (groupFor(slot, next));
    const tabs = /** @type {PaneNode[]} */ (group.tabs);
    if (slot.linkGroup) pane.linkGroup = slot.linkGroup; else delete pane.linkGroup;
    tabs[tabs.indexOf(slot)] = pane;
    if (group.active === slot.id) group.active = pane.id;
    if (slot === last) last = pane;
  }
  if (!moving.length) return next;
  for (const pane of moving) delete pane.linkGroup;
  if (last) {
    const group = groupFor(last, next);
    group?.tabs?.push(...moving);
    // Show a terminal that would otherwise sit behind an empty slot.
    if (group && !group.tabs?.some((pane) => kept.includes(pane) && pane.id === group.active)) group.active = moving[0].id;
    return next;
  }
  const added = { id: crypto.randomUUID(), tabs: moving, active: moving[0].id };
  return next.kind === 'empty' ? added : { direction: 'right', children: [next, added] };
}
