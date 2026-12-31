import { isValidConversationId } from './agent-registry.mjs';
import { validId, TERMINAL_NAME, fault } from './workbench-common.mjs';
import { cleanJob } from './role-policy.mjs';

export const paneKinds = new Set(['empty', 'terminal', 'files', 'editor', 'chat', 'changes', 'log-editor', 'preview', 'compare', 'ledger', 'tasks']);

export function validatePaneLayout(pane, { matchesResume = () => false, depth = 0 } = {}) {
  if (pane === null) return null;
  if (!pane || typeof pane !== 'object' || depth > 100) throw fault(400, 'Invalid pane layout.');
  if (pane.children) {
    if (!['right', 'below'].includes(pane.direction) || !Array.isArray(pane.children) ||
        pane.children.length !== 2 || pane.children.some((child) => !child)) throw fault(400, 'Invalid pane split.');
    return {
      direction: pane.direction,
      ratio: Number.isFinite(pane.ratio) ? pane.ratio : undefined,
      children: pane.children.map((child) => validatePaneLayout(child, { matchesResume, depth: depth + 1 })),
    };
  }
  if (pane.tabs !== undefined) {
    if (!validId(pane.id) || !Array.isArray(pane.tabs) || pane.tabs.length < 1 || pane.tabs.length > 101 ||
        pane.tabs.some((tab) => !tab || !['terminal', 'chat', 'files', 'editor', 'preview'].includes(tab.kind) || tab.children || tab.tabs) ||
        new Set(pane.tabs.map((tab) => tab.id)).size !== pane.tabs.length ||
        !pane.tabs.some((tab) => tab.id === pane.active)) throw fault(400, 'Invalid pane group.');
    const shape = {
      id: pane.id,
      tabs: pane.tabs.map((tab) => validatePaneLayout(tab, { matchesResume, depth: depth + 1 })),
      active: pane.active,
    };
    if (pane.collapsed === true) {
      shape.collapsed = true;
      if (Number.isFinite(pane.previousRatio)) shape.previousRatio = pane.previousRatio;
    }
    return shape;
  }
  if (!validId(pane.id) || !paneKinds.has(pane.kind)) throw fault(400, 'Invalid pane.');
  const shape = { id: pane.id, kind: pane.kind };
  if (validId(pane.linkGroup)) shape.linkGroup = pane.linkGroup;
  if (typeof pane.bg === 'string' && /^#[0-9a-f]{6}$/i.test(pane.bg)) shape.bg = pane.bg;
  if (pane.collapsed === true) {
    shape.collapsed = true;
    if (Number.isFinite(pane.previousRatio)) shape.previousRatio = pane.previousRatio;
  }
  if (pane.kind === 'files' && Array.isArray(pane.openFolders)) shape.openFolders = pane.openFolders.filter((path) => typeof path === 'string' && path.length <= 4096);
  if (pane.kind === 'chat') {
    if (Array.isArray(pane.accounts)) shape.accounts = pane.accounts.filter((id) => typeof id === 'string');
    if (typeof pane.account === 'string') shape.account = pane.account;
    if (Number.isInteger(pane.slotCount) && pane.slotCount >= 0 && pane.slotCount <= 8) shape.slotCount = pane.slotCount;
  }
  if (pane.kind === 'terminal') {
    if (typeof pane.label === 'string' && pane.label.trim() && pane.label.length <= 64) shape.label = pane.label.trim();
    if (typeof pane.resume === 'string' && pane.resume.length <= 4096 && matchesResume(pane.resume)) shape.resume = pane.resume;
    if (typeof pane.startedAgent === 'string' && /^[a-z0-9][a-z0-9-]{0,47}$/.test(pane.startedAgent)) shape.startedAgent = pane.startedAgent;
    if (cleanJob(pane.job)) shape.job = cleanJob(pane.job);
    if (pane.autoStart === true) shape.autoStart = true;
    if (typeof pane.dot === 'string' && pane.dot.trim() && pane.dot.length <= 40) shape.dot = pane.dot.trim();
    if (typeof pane.muse === 'string' && pane.muse.trim() && pane.muse.length <= 40) shape.muse = pane.muse.trim();
    if (typeof pane.terminalRef === 'string' && TERMINAL_NAME.test(pane.terminalRef)) shape.terminalRef = pane.terminalRef;
    if (pane.conversation && typeof pane.conversation === 'object' && !Array.isArray(pane.conversation)
        && typeof pane.conversation.agentId === 'string' && /^[a-z0-9][a-z0-9-]{0,47}$/.test(pane.conversation.agentId)
        && isValidConversationId(pane.conversation.id)) {
      shape.conversation = { agentId: pane.conversation.agentId, id: pane.conversation.id };
      if (pane.conversation.approvalMode === 'auto' || pane.conversation.approvalMode === 'ask') {
        shape.conversation.approvalMode = pane.conversation.approvalMode;
      }
    }
  }
  return shape;
}

export const LAYOUT_SCHEMA_VERSION = 1;
