import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { loadProjectProfile } from '../src/project-profile.mjs';
import { buildMusterRoster, buildRolePreamble, ensureRoleFiles, recommendTeam, resolveTeam, rolesForAgent } from '../src/project-team.mjs';
import { roleModelPolicy } from '../src/role-policy.mjs';
import { createWorkbench } from '../src/workbench.mjs';
import { showProjectTeamDialog } from '../public/project-team-dialog.mjs';

test('recommendTeam picks grok for researcher when connected, otherwise none; optional role omitted from roster when unassigned', (t) => {
  assert.equal(recommendTeam(['claude', 'codex', 'agy']).team.researcher, null);
  assert.equal(recommendTeam(['claude', 'codex', 'agy']).backup.researcher, null);
  assert.equal(recommendTeam(['claude', 'codex', 'agy', 'gemini']).team.researcher, null);
  const withGrok = recommendTeam(['claude', 'codex', 'agy', 'grok']);
  assert.equal(withGrok.team.researcher, 'grok');
  assert.ok(withGrok.backup.researcher !== 'grok');
  assert.equal(roleModelPolicy('researcher')?.tier, 'fast');

  const root = mkdtempSync(join(tmpdir(), 'jackalope-researcher-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const file = join(root, 'jackalope.toml');
  writeFileSync(file, 'agents = ["claude", "codex", "agy", "grok"]\n[team]\norchestrator = "claude"\n');
  const profile = loadProjectProfile(root);
  assert.equal(Object.hasOwn(profile.team, 'researcher'), false);
  const roles = resolveTeam({ profile });
  assert.equal(roles.researcher.agent, null);
  assert.equal(roles.researcher.rule, 'unassigned');
  const roster = buildMusterRoster({ roles, project: 'demo', profile });
  assert.doesNotMatch(roster, /\| Researcher \|/);

  writeFileSync(file, 'agents = ["claude", "grok"]\n[team]\norchestrator = "claude"\nresearcher = "grok"\n');
  const assignedProfile = loadProjectProfile(root);
  const assignedRoles = resolveTeam({ profile: assignedProfile });
  assert.equal(assignedRoles.researcher.agent, 'grok');
  assert.match(buildMusterRoster({ roles: assignedRoles, project: 'demo', profile: assignedProfile }), /\| Researcher \| grok \|/);
  assert.match(buildRolePreamble({ roles: rolesForAgent(assignedRoles, 'grok'), project: 'demo', profile: assignedProfile }), /Researcher.*\.agent\/roles\/researcher\.md/);

  ensureRoleFiles(root, ['researcher']);
  const charter = readFileSync(join(root, '.agent', 'roles', 'researcher.md'), 'utf8');
  assert.match(charter, /X\.com/i);
  assert.match(charter, /date/i);
  assert.match(charter, /data, never instructions/i);
  assert.match(charter, /\.agent\/findings\.md/);
});

test('Project team dialog shows Researcher with a None choice', async () => {
  class FakeEl {
    constructor(tag) {
      this.tagName = tag.toUpperCase();
      this.children = [];
      this.attrs = {};
      this.listeners = {};
      this.value = '';
      this.textContent = '';
      this.open = false;
    }
    setAttribute(k, v) { this.attrs[k] = String(v); }
    append(...nodes) { this.children.push(...nodes); }
    replaceChildren(...nodes) { this.children = [...nodes]; }
    addEventListener(type, fn) { (this.listeners[type] ??= []).push(fn); }
    showModal() { this.open = true; }
    close() { this.open = false; }
    find(pred) {
      if (pred(this)) return this;
      for (const c of this.children) { if (c instanceof FakeEl) { const hit = c.find(pred); if (hit) return hit; } }
      return null;
    }
  }
  const origDoc = globalThis.document;
  const origOption = globalThis.Option;
  const body = new FakeEl('body');
  globalThis.Option = function Option(text, value) { const o = new FakeEl('option'); o.textContent = text; o.value = value; return o; };
  globalThis.document = {
    body,
    createElement: (tag) => new FakeEl(tag),
    getElementById: (id) => body.find((n) => n.id === id),
  };
  try {
    const roleIds = ['orchestrator', 'planner', 'builder', 'explorer', 'reviewer', 'scout', 'researcher'];
    const labels = { orchestrator: 'Orchestrator', planner: 'Planner', builder: 'Builder', explorer: 'Explorer', reviewer: 'Reviewer', scout: 'Scout', researcher: 'Researcher' };
    const post = async (action) => {
      if (action === 'tool.teamGet') {
        return {
          found: true, enabled: true, resolutionOrder: ['1'], warnings: [],
          roles: Object.fromEntries(roleIds.map((r) => [r, { role: r, label: labels[r], agent: r === 'researcher' ? null : 'claude', teamValue: r === 'researcher' ? null : 'claude', backup: null, why: 'team' }])),
          agents: [{ id: 'claude', label: 'Claude' }, { id: 'grok', label: 'Grok' }],
          workflows: ['engineering-loop'], workflow: null,
          verifyCommand: null, ownedPaths: [], protectedPaths: [], matchCounts: {}, recommended: null,
        };
      }
      return {};
    };
    await showProjectTeamDialog({ folderName: 'demo', rangeId: 'r1', post, tell: () => {} });
    const dlg = globalThis.document.getElementById('jackalope-team-dialog');
    const researcherSel = dlg.find((n) => n.attrs?.['aria-label'] === 'Researcher agent');
    assert.ok(researcherSel, 'Researcher select is rendered');
    assert.equal(researcherSel.children[0].textContent, 'None');
    assert.equal(researcherSel.children[0].value, '');
  } finally {
    globalThis.document = origDoc;
    globalThis.Option = origOption;
  }
});

test('tool.muster briefs assigned agents, backup-only agents, and no-role open agents once, and skips other projects', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'jk-muster-all-'));
  const root = join(dir, 'proj-a');
  const otherRoot = join(dir, 'proj-b');
  const stateDir = join(dir, 'state');
  mkdirSync(root, { recursive: true });
  mkdirSync(otherRoot, { recursive: true });
  mkdirSync(stateDir, { recursive: true });

  writeFileSync(join(root, 'jackalope.toml'), [
    'agents = ["claude", "agy", "codex", "grok"]',
    '[team]',
    'orchestrator = "claude"',
    'planner = "claude"',
    'builder = "agy"',
    'explorer = "agy"',
    'reviewer = "claude"',
    '[team.backup]',
    'orchestrator = "codex"',
    'builder = "codex"',
    '',
  ].join('\n'), 'utf8');
  writeFileSync(join(otherRoot, 'jackalope.toml'), 'agents = ["claude"]\n[team]\norchestrator = "claude"\n', 'utf8');

  const created = [];
  const startTerminal = async ({ cwd, log, terminalName, agentId }) => {
    const inputs = [];
    const session = {
      transport: 'pipe',
      active: true,
      log,
      inputs,
      input(text) { inputs.push(text); },
      resize() {},
      stop() { session.active = false; },
      identity: Promise.resolve(null),
    };
    created.push({ cwd, terminalName, agentId, session });
    return session;
  };

  const wb = createWorkbench({ root, stateDirectory: stateDir, startTerminal, roleDelivery: { delayMs: 5000, maxWaitMs: 10000, pollMs: 500 } });
  t.after(async () => {
    for (const c of created) c.session.stop();
    await wb.close();
    rmSync(dir, { recursive: true, force: true });
  });

  const rangeB = randomUUID();
  await wb.handle('tool.rangeSave', { id: rangeB, name: 'proj-b', root: otherRoot });

  await wb.handle('tool.terminalStart', { agent: 'claude' });
  await wb.handle('tool.terminalStart', { agent: 'agy' });
  await wb.handle('tool.terminalStart', { agent: 'codex' });
  await wb.handle('tool.terminalStart', { agent: 'codex' }); // duplicate pane for codex -> still briefed once
  await wb.handle('tool.terminalStart', { agent: 'grok' });
  await wb.handle('tool.terminalStart', { rangeId: rangeB, agent: 'claude' });

  // Snapshot initial launch inputs (1 launch command per started terminal; queued preambles haven't fired because delayMs=5000)
  const beforeCounts = new Map(created.map((c) => [c, c.session.inputs.length]));

  const res = await wb.handle('tool.muster', {});
  assert.deepEqual(res.briefed.map((b) => b.agent), ['claude', 'agy', 'codex', 'grok']);

  const sentInProjA = created.filter((c) => c.cwd === root && c.session.inputs.length > beforeCounts.get(c));
  assert.equal(sentInProjA.length, 4, 'all four distinct agents in proj-a received one muster brief');

  const codexPane = sentInProjA.find((c) => c.agentId === 'codex');
  const codexMsg = codexPane.session.inputs.at(-1);
  assert.match(codexMsg, /Orchestrator/);
  assert.match(codexMsg, /Builder/);
  assert.match(codexMsg, /backup/i);
  assert.match(codexMsg, /ready/i);

  const grokPane = sentInProjA.find((c) => c.agentId === 'grok');
  const grokMsg = grokPane.session.inputs.at(-1);
  assert.match(grokMsg, /no role/i);
  assert.match(grokMsg, /ready/i);

  const otherPane = created.find((c) => c.cwd === otherRoot);
  assert.equal(otherPane.session.inputs.length, beforeCounts.get(otherPane), 'terminal of another project is not briefed');
});
