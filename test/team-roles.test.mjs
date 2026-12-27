import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { buildStarterProfileToml } from '../src/project-setup.mjs';
import { parseProjectProfile } from '../src/project-profile.mjs';
import { ROLE_FILES, buildRolePreamble, ensureRoleFiles, recommendTeam, resolveTeam, saveProjectProfile } from '../src/project-team.mjs';
import { modelForTier, roleModelPolicy } from '../src/role-policy.mjs';
import { initialPreferences, routeJob } from '../src/workflows.mjs';

const temp = () => mkdtempSync(join(tmpdir(), 'jk-team-'));

test('the team has an orchestrator, and every role may name a backup that differs from its primary', () => {
  const profile = parseProjectProfile('agents = ["claude", "codex"]\n[team]\norchestrator = "claude"\nbuilder = "codex"\n[team.backup]\norchestrator = "codex"\nbuilder = "codex"\nbogus = "x"\n');
  assert.equal(profile.team.orchestrator, 'claude');
  assert.deepEqual(profile.team.backup, { orchestrator: 'codex' });
  assert.ok(profile.warnings.some((w) => /team\.backup\.builder is the same agent/.test(w)));
  assert.ok(profile.warnings.some((w) => /team\.backup\.bogus/.test(w)));
});

test('backups save to jackalope.toml and read back, and clearing one removes it', () => {
  const root = temp();
  try {
    writeFileSync(join(root, 'jackalope.toml'), 'agents = ["claude", "codex"]\n');
    const saved = saveProjectProfile(root, { team: { orchestrator: 'claude', builder: 'codex', backup: { orchestrator: 'codex', builder: 'claude' } } });
    assert.deepEqual(saved.changed.sort(), ['team.backup.builder', 'team.backup.orchestrator', 'team.builder', 'team.orchestrator']);
    const text = readFileSync(join(root, 'jackalope.toml'), 'utf8');
    assert.match(text, /\[team\.backup\]/);
    const profile = parseProjectProfile(text);
    assert.deepEqual(profile.team.backup, { orchestrator: 'codex', builder: 'claude' });
    saveProjectProfile(root, { team: { backup: { builder: null } } });
    assert.deepEqual(parseProjectProfile(readFileSync(join(root, 'jackalope.toml'), 'utf8')).team.backup, { orchestrator: 'codex' });
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('a backup covers a role only while its primary is unavailable, and never overrides a pane the person chose', () => {
  const profile = parseProjectProfile('[team]\norchestrator = "claude"\nbuilder = "codex"\n[team.backup]\norchestrator = "codex"\nbuilder = "agy"\n');
  const healthy = resolveTeam({ profile });
  assert.deepEqual([healthy.orchestrator.agent, healthy.orchestrator.usedBackup, healthy.orchestrator.backup], ['claude', false, 'codex']);
  const covered = resolveTeam({ profile, unavailable: { claude: 'its usage is almost used up' } });
  assert.deepEqual([covered.orchestrator.agent, covered.orchestrator.rule, covered.orchestrator.usedBackup], ['codex', 'backup', true]);
  assert.match(covered.orchestrator.why, /claude\) is unavailable: its usage is almost used up.*codex\) is covering/);
  assert.equal(covered.builder.agent, 'codex');
  // Both unavailable: the primary stays, nothing is invented.
  assert.equal(resolveTeam({ profile, unavailable: { claude: 'x', codex: 'y' } }).orchestrator.agent, 'claude');
  // A pane the person assigned is not swapped away.
  assert.equal(resolveTeam({ profile, paneAssignments: { orchestrator: 'claude' }, unavailable: { claude: 'x' } }).orchestrator.agent, 'claude');
});

test('the recommended team fills the core roles with a primary and a backup, and the reviewer never reviews its own build', () => {
  const full = recommendTeam(['codex', 'claude', 'agy']);
  assert.deepEqual(full.team, { orchestrator: 'claude', planner: 'claude', builder: 'codex', explorer: 'agy', reviewer: 'agy', scout: null, researcher: null });
  assert.deepEqual(full.backup, { orchestrator: 'codex', planner: 'codex', builder: 'agy', explorer: 'codex', reviewer: 'claude', scout: null, researcher: null });
  const pair = recommendTeam(['codex', 'agy']);
  assert.equal(pair.team.builder, 'codex');
  assert.notEqual(pair.team.reviewer, pair.team.builder);
  assert.deepEqual([pair.team.orchestrator, pair.team.explorer], ['codex', 'agy']);
  const solo = recommendTeam(['codex']);
  assert.deepEqual(solo.team, { orchestrator: 'codex', planner: 'codex', builder: 'codex', explorer: 'codex', reviewer: 'codex', scout: null, researcher: null });
  assert.ok(Object.values(solo.backup).every((id) => id === null));
  assert.deepEqual(recommendTeam([]).team.builder, null);
  // A custom agent can fill a role when the usual ones are absent.
  assert.equal(recommendTeam(['mystery']).team.builder, 'mystery');
  // Every recommendation is a valid profile.
  const assignments = (roles) => Object.entries(roles).filter(([, agent]) => agent).map(([role, agent]) => `${role} = "${agent}"`).join('\n');
  const toml = `[team]\n${assignments(full.team)}\n[team.backup]\n${assignments(full.backup)}\n`;
  assert.doesNotThrow(() => parseProjectProfile(toml));
});

test('a new project starts with the recommended team already written, which the person can edit later', () => {
  const toml = buildStarterProfileToml({ agents: ['claude', 'codex', 'agy'], ownedPaths: ['src/**'] });
  const profile = parseProjectProfile(toml);
  assert.equal(profile.team.orchestrator, 'claude');
  assert.equal(profile.team.builder, 'codex');
  assert.equal(profile.team.explorer, 'agy');
  assert.equal(profile.team.backup.builder, 'agy');
  assert.equal(parseProjectProfile(buildStarterProfileToml({ agents: [] })).team, null, 'no ready agents, no invented team');
});

test('role policy starts each role at its own tier and adjusts for priority, failures and usage left', () => {
  const tiers = Object.fromEntries(['orchestrator', 'planner', 'builder', 'explorer', 'reviewer'].map((role) => [role, roleModelPolicy(role).tier]));
  assert.deepEqual(tiers, { orchestrator: 'deep', planner: 'deep', builder: 'balanced', explorer: 'fast', reviewer: 'deep' });
  assert.equal(roleModelPolicy('nobody'), null);
  assert.equal(roleModelPolicy('builder', { priority: 'urgent' }).tier, 'deep');
  assert.equal(roleModelPolicy('builder', { failures: 2 }).tier, 'deep');
  assert.equal(roleModelPolicy('explorer', { priority: 'low' }).tier, 'fast', 'never below the bottom');
  // Low usage steps judgment roles down but never to the bottom; a builder can drop to fast.
  assert.equal(roleModelPolicy('reviewer', { headroom: 10 }).tier, 'balanced');
  assert.equal(roleModelPolicy('orchestrator', { headroom: 5, mode: 'saver' }).tier, 'balanced');
  assert.equal(roleModelPolicy('builder', { headroom: 10 }).tier, 'fast');
  // Repeated failures outrank saving usage.
  assert.equal(roleModelPolicy('builder', { failures: 3, headroom: 5 }).tier, 'deep');
  assert.match(roleModelPolicy('builder', { failures: 2 }).reasons.join(' '), /2 earlier attempts failed/);
  assert.equal(roleModelPolicy('builder', { priority: 'urgent' }).effort, 'high');
});

test('tiers map to concrete models per agent', () => {
  const gemini = ['gemini-hydrogen-low', 'gemini-neon-medium', 'gemini-neon-high'];
  const codex = ['gpt-sol', 'gpt-astra'];
  assert.deepEqual(['deep', 'balanced', 'fast'].map((tier) => modelForTier('gemini', tier, gemini)), ['gemini-neon-high', 'gemini-neon-medium', 'gemini-hydrogen-low']);
  assert.deepEqual(['deep', 'balanced', 'fast'].map((tier) => modelForTier('codex', tier, codex)), ['gpt-astra', 'gpt-sol', 'gpt-sol']);
  assert.equal(modelForTier('claude', 'deep', []), null);
});

test('a job delegated to a role takes its model from the role policy, and a pinned model still wins', () => {
  const providers = [
    { id: 'codex', available: true, mode: 'cli', supportsWorkspaceWrite: true, models: ['gpt-sol', 'gpt-astra'] },
    { id: 'gemini', available: true, mode: 'cli', supportsWorkspaceWrite: true, models: ['gemini-hydrogen-low', 'gemini-neon-medium', 'gemini-neon-high'] },
  ];
  const base = { task: 'implementation', priority: 'normal', access: 'read-only' };
  const build = routeJob({ ...base, role: 'builder' }, providers, {}, initialPreferences);
  assert.deepEqual([build.providerId, build.model, build.effort], ['codex', 'gpt-sol', 'medium']);
  assert.match(build.routeReason, /role builder: balanced tier/);
  const review = routeJob({ ...base, role: 'reviewer', providerId: 'gemini', providerPinned: true }, providers, {}, initialPreferences);
  assert.equal(review.model, 'gemini-neon-high');
  const retry = routeJob({ ...base, role: 'builder', priorFailures: 2 }, providers, {}, initialPreferences);
  assert.deepEqual([retry.model, retry.effort], ['gpt-astra', 'high']);
  assert.match(retry.routeReason, /2 earlier attempts failed/);
  const pinned = routeJob({ ...base, role: 'reviewer', model: 'gpt-sol', modelPinned: true, providerId: 'codex', providerPinned: true }, providers, {}, initialPreferences);
  assert.equal(pinned.model, 'gpt-sol');
  // Without a role, the older task-based rules still apply.
  assert.equal(routeJob(base, providers, {}, initialPreferences).model, 'gpt-sol');
});

test('every charter ends with the lean block and its override rule, and only the orchestrator charter hands out waivers', () => {
  const root = temp();
  try {
    ensureRoleFiles(root, ['orchestrator', 'planner', 'builder', 'explorer', 'reviewer']);
    for (const role of ['orchestrator', 'planner', 'builder', 'explorer', 'reviewer']) {
      const text = readFileSync(join(root, ROLE_FILES[role]), 'utf8');
      assert.match(text, /## Lean operating mode \(every role\)/, role);
      assert.match(text, /Your role's scope outranks leanness/, role);
      assert.match(text, /Never grant yourself one/, role);
      assert.match(text, /^## Mission/m, role);
      assert.match(text, /^## Workflow/m, role);
      assert.match(text, /^## Quality bar/m, role);
      assert.match(text, /Stop and escalate when/, role);
    }
    const orchestrator = readFileSync(join(root, ROLE_FILES.orchestrator), 'utf8');
    for (const rule of [/Granting exceptions to lean mode/, /Default to lean/, /Lean waivers:/, /Never waive/, /only after the user approves/, /mux task --dry-run/, /3 or more independent paths/, /Stop all runs/, /one per tier/, /Never read or write another project/i]) {
      assert.match(orchestrator, rule);
    }
    for (const role of ['planner', 'builder', 'explorer', 'reviewer']) {
      assert.doesNotMatch(readFileSync(join(root, ROLE_FILES[role]), 'utf8'), /Granting exceptions to lean mode/, role);
    }
    assert.equal(existsSync(join(root, '.agent', 'roles', 'orchestrator.md')), true);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('the preamble carries the lean rule and the override rule inline, so it holds before the charter is opened', () => {
  const text = buildRolePreamble({ roles: ['builder'], project: 'demo', profile: null });
  assert.match(text, /Work lean: the smallest change that meets the task, nothing extra\./);
  assert.match(text, /Only the Orchestrator or the user can waive a lean limit, and only by naming it in the task; your role's scope always comes first\./);
  assert.equal(/[\r\n]/.test(text), false);
});

test('a swarm run gets room for each worker, and an explicit cap is honored exactly', async () => {
  const { resolveEffectiveCaps } = await import('../src/mux/router.mjs');
  const config = { caps: { Build: { max_turns: 10, max_tool_calls: 20, max_minutes: 15 } } };
  const own = ['a', 'b', 'c'];
  assert.deepEqual(resolveEffectiveCaps({ type: 'Build', own_only: own }, config), { max_turns: 10, max_tool_calls: 20, max_minutes: 15 });
  assert.deepEqual(resolveEffectiveCaps({ type: 'Build', own_only: own, swarm: true }, config), { max_turns: 25, max_tool_calls: 65, max_minutes: 15 });
  assert.deepEqual(resolveEffectiveCaps({ type: 'Build', own_only: own, swarm: true, caps: { max_tool_calls: 30 } }, config).max_tool_calls, 30);
});

test('muster writes every charter and the roster into the project, and says which roles lack a terminal', async () => {
  const { createWorkbench } = await import('../src/workbench.mjs');
  const root = temp();
  try {
    writeFileSync(join(root, 'jackalope.toml'), buildStarterProfileToml({ agents: ['claude', 'codex', 'agy'], ownedPaths: ['src/**'] }));
    const workbench = createWorkbench({ root, stateDirectory: join(root, '.jackalope') });
    const result = await workbench.handle('tool.muster', {});
    assert.equal(result.roster, '.agent/muster.md');
    assert.equal(result.orchestrator, 'claude');
    assert.equal(result.briefed.length, 0);
    assert.deepEqual(result.missing.map((m) => m.role), ['Orchestrator', 'Planner', 'Builder', 'Explorer', 'Reviewer']);
    for (const role of ['orchestrator', 'planner', 'builder', 'explorer', 'reviewer']) assert.equal(existsSync(join(root, ROLE_FILES[role])), true, role);
    const roster = readFileSync(join(root, '.agent', 'muster.md'), 'utf8');
    assert.match(roster, /\| Orchestrator \| claude \| codex \|/);
    assert.match(roster, /never read or write another project/);
    assert.match(roster, /Model check: node "/);
    assert.match(roster, /jackalope\.mjs" model check --task <kind>/);
    const again = await workbench.handle('tool.muster', {});
    assert.equal(readFileSync(join(root, '.agent', 'muster.md'), 'utf8'), roster, 'unchanged team leaves the roster as is');
    assert.equal(again.missing.length, 5);
    const bare = temp();
    try {
      await assert.rejects(createWorkbench({ root: bare, stateDirectory: join(bare, '.jackalope') }).handle('tool.muster', {}), { statusCode: 400 });
    } finally { rmSync(bare, { recursive: true, force: true }); }
    assert.match(readFileSync(join(root, ROLE_FILES.orchestrator), 'utf8'), /## Muster \(command: "muster"\)/);
    assert.match(buildRolePreamble({ roles: ['orchestrator'], project: 'demo', profile: null }), /When the user says "muster", run the Muster procedure in your charter\./);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('every charter names the several professional occupations it holds, each with a deliverable, and works as that team', () => {
  const expected = {
    orchestrator: ['Program Director', 'Engineering Manager', 'FinOps Analyst', 'Risk Manager'],
    planner: ['Requirements Analyst', 'Systems Architect', 'QA Lead', 'Release and Configuration Manager'],
    builder: ['Staff Software Engineer', 'Test Engineer', 'Application Security Engineer', 'Debugging Specialist'],
    explorer: ['Research Analyst', 'Code Forensics Investigator', 'Due-Diligence Analyst'],
    reviewer: ['Code Auditor', 'Application Security Engineer', 'Site Reliability Engineer', 'Release Gatekeeper'],
  };
  const root = temp();
  try {
    ensureRoleFiles(root, Object.keys(expected));
    for (const [role, titles] of Object.entries(expected)) {
      const text = readFileSync(join(root, ROLE_FILES[role]), 'utf8');
      assert.match(text, /## Occupations you hold/, role);
      assert.match(text, /\| Occupation \| Accountable for \| Deliverable \|/, role);
      assert.match(text, /Work as this team, not as one generalist/, role);
      assert.match(text, /doctorate-level/, role);
      for (const title of titles) assert.ok(text.includes(title), `${role} should include ${title}`);
      assert.ok(text.indexOf('## Occupations you hold') < text.indexOf('## Scope'), `${role}: occupations come before scope`);
    }
    assert.match(readFileSync(join(root, ROLE_FILES.reviewer), 'utf8'), /STRIDE/);
    assert.match(readFileSync(join(root, ROLE_FILES.planner), 'utf8'), /INVEST/);
    assert.match(readFileSync(join(root, ROLE_FILES.orchestrator), 'utf8'), /critical path/);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('the orchestration switch is per project, defaults to on, survives saves, and turns off every automatic role message', async () => {
  const { createWorkbench } = await import('../src/workbench.mjs');
  const root = temp();
  try {
    writeFileSync(join(root, 'jackalope.toml'), buildStarterProfileToml({ agents: ['claude', 'codex'], ownedPaths: ['src/**'] }));
    assert.equal(parseProjectProfile(readFileSync(join(root, 'jackalope.toml'), 'utf8')).team.enabled, true);
    const workbench = createWorkbench({ root, stateDirectory: join(root, '.jackalope') });
    assert.equal((await workbench.handle('tool.teamGet', {})).enabled, true);
    await workbench.handle('tool.muster', {});

    const off = await workbench.handle('tool.teamSave', { edits: { team: { enabled: false } } });
    assert.deepEqual(off.changed, ['team.enabled']);
    const text = readFileSync(join(root, 'jackalope.toml'), 'utf8');
    assert.match(text, /^enabled = false$/m);
    assert.match(text, /^builder = "codex"$/m, 'the team settings are kept while it is off');
    assert.equal((await workbench.handle('tool.teamGet', {})).enabled, false);
    await assert.rejects(workbench.handle('tool.muster', {}), { statusCode: 409 });
    await assert.rejects(workbench.handle('tool.roleSend', { sessionId: 'x', role: 'builder' }), { statusCode: 404 });

    const none = await workbench.handle('tool.teamSave', { edits: { team: { enabled: false } } });
    assert.deepEqual(none.changed, [], 'no change when already off');
    await workbench.handle('tool.teamSave', { edits: { team: { enabled: true } } });
    assert.equal((await workbench.handle('tool.teamGet', {})).enabled, true);
    assert.equal((await workbench.handle('tool.muster', {})).roster, '.agent/muster.md');

    // A project with no [team] at all can still be switched off, and an invalid value is rejected.
    const bare = temp();
    try {
      writeFileSync(join(bare, 'jackalope.toml'), 'agents = ["claude"]\n');
      const other = createWorkbench({ root: bare, stateDirectory: join(bare, '.jackalope') });
      await other.handle('tool.teamSave', { edits: { team: { enabled: false } } });
      assert.equal(parseProjectProfile(readFileSync(join(bare, 'jackalope.toml'), 'utf8')).team.enabled, false);
      assert.throws(() => parseProjectProfile('[team]\nenabled = "no"\n'), /team\.enabled/);
    } finally { rmSync(bare, { recursive: true, force: true }); }
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('an orchestrator is briefed automatically: charters and roster are on disk before launch, and the typed message carries its standing orders', async () => {
  const { prepareProjectTeam, buildMusterRoster } = await import('../src/project-team.mjs');
  const { loadProjectProfile } = await import('../src/project-profile.mjs');
  const root = temp();
  try {
    writeFileSync(join(root, 'jackalope.toml'), buildStarterProfileToml({ agents: ['claude', 'codex', 'agy'], ownedPaths: ['src/**'] }));
    const profile = loadProjectProfile(root);
    const roles = resolveTeam({ profile });
    const done = prepareProjectTeam(root, { roles, profile });
    assert.equal(done.prepared, true);
    assert.equal(existsSync(join(root, '.agent', 'roles', 'orchestrator.md')), true);
    const roster = readFileSync(join(root, '.agent', 'muster.md'), 'utf8');
    assert.match(roster, /## Who is who\n- claude: Orchestrator \(`\.agent\/roles\/orchestrator\.md`\), Planner/);
    assert.match(roster, /- agy: [^\n]*Reviewer/);
    assert.match(roster, /- codex: Builder/);
    assert.equal(prepareProjectTeam(root, { roles, profile }).files.length, 0, 'second call changes nothing');

    // The one-line message an orchestrator gets with its first prompt.
    const brief = buildRolePreamble({ roles: ['orchestrator'], project: 'demo', profile });
    for (const rule of [/You lead; you do not build/, /Read the project guides before anything else/, /mux task/, /never `hc run --bg`/, /3\+ independent paths/, /Stop all runs/, /Retry once per tier/, /Only you and the user can waive a lean limit/, /Never touch another project/, /Do not start building until the user says go/, /Muster procedure/]) assert.match(brief, rule);
    assert.equal(/[\r\n]/.test(brief), false);
    assert.doesNotMatch(buildRolePreamble({ roles: ['builder'], project: 'demo', profile }), /You lead; you do not build/);

    // Off, or no team, prepares nothing.
    writeFileSync(join(root, 'jackalope.toml'), `${readFileSync(join(root, 'jackalope.toml'), 'utf8').replace('[team]', '[team]\nenabled = false')}`);
    const offProfile = loadProjectProfile(root);
    assert.equal(prepareProjectTeam(root, { roles, profile: offProfile }).prepared, false);
    assert.equal(prepareProjectTeam(root, { roles, profile: { found: false } }).prepared, false);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('the rule files every agent reads at startup tell it to find its role and follow its charter from the first prompt', () => {
  for (const name of ['AGENTS.md', 'GEMINI.md']) {
    const text = readFileSync(new URL(`../kit/${name}`, import.meta.url), 'utf8');
    assert.match(text, /Your role, from your first reply: if `\.agent\/muster\.md` exists, find your agent in its "Who is who" list/, name);
    assert.match(text, /only the Orchestrator or the user can waive a lean limit/, name);
    assert.ok(text.indexOf('mux:managed') < text.indexOf('Your role, from your first reply'), `${name}: inside the managed block`);
  }
});

test('assigning a role from the Library is saved to the project, even in a project with no jackalope.toml yet', () => {
  const root = temp();
  try {
    const saved = saveProjectProfile(root, { team: { orchestrator: 'claude' } });
    assert.deepEqual(saved.changed, ['team.orchestrator']);
    assert.equal(parseProjectProfile(readFileSync(join(root, 'jackalope.toml'), 'utf8')).team.orchestrator, 'claude');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('every skill the guide offers as ours ships in the Jackalope pack, and a team project gets the guide', () => {
  const guide = readFileSync(new URL('../kit/SKILLS.md', import.meta.url), 'utf8');
  const ours = guide.split('## The path: Jackalope pack first')[1].split('\n## ')[0].match(/`([a-z0-9-]+)`/g).map((s) => s.slice(1, -1));
  for (const name of readdirSync(new URL('../kit/skill-suite/skills', import.meta.url))) assert.ok(ours.includes(name), `guide is missing ${name}`);
  for (const name of ours) assert.equal(existsSync(new URL(`../kit/skill-suite/skills/${name}/SKILL.md`, import.meta.url)), true, name);

  const root = mkdtempSync(join(tmpdir(), 'skill-guide-'));
  try {
    assert.ok(ensureRoleFiles(root, ['builder']).includes('.agent/skills.md'));
    assert.match(readFileSync(join(root, '.agent', 'skills.md'), 'utf8'), /# Which skill, when/);
    assert.match(buildRolePreamble({ roles: ['builder'], project: 'p', profile: {} }), /\.agent\/skills\.md/);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
