#!/usr/bin/env node
import { loadProjectProfile } from '../project-profile.mjs';
import { doctorProfile } from '../project-team.mjs';
import path from 'node:path';
import fs from 'node:fs/promises';
import readline from 'node:readline/promises';
import { pathToFileURL } from 'node:url';
import {
  defaultKitStoreDir,
  defaultProjectsFile,
  defaultRepoKitDir,
  doctorProjects,
  initProject,
  installKit,
} from './kit.mjs';
import {
  generateTaskId,
  readEnvelope,
  renderEnvelopeMessage,
  validateEnvelope,
  writeEnvelope,
} from './envelope.mjs';
import { formatLedgerSummary, readLedger, summarizeLedger } from './ledger.mjs';
import { addAccount, capAccount, listAccounts } from './accounts.mjs';
import { composePacket, importReply, parseChatTemplates, storePacket } from './handoff.mjs';
import { loadAllocation } from '../allocation-config.mjs';
import { loadTrustedRegistry } from '../agent-registry.mjs';
import {
  defaultAccountsFile,
  launchTask,
  loadRoutingConfig,
  parseRouteSpec,
  readAccountsSafe,
  resolveEffectiveCaps,
  selectRoute,
} from './router.mjs';

function parseArgs(argv) {
  const positional = [];
  const flags = {};
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (token.startsWith('--')) {
      const key = token.slice(2);
      const eq = key.indexOf('=');
      if (eq !== -1) {
        flags[key.slice(0, eq)] = key.slice(eq + 1);
      } else if (i + 1 < argv.length && !argv[i + 1].startsWith('--')) {
        flags[key] = argv[i + 1];
        i += 1;
      } else {
        flags[key] = true;
      }
    } else {
      positional.push(token);
    }
  }
  return { positional, flags };
}

async function defaultAskYesNo(promptText) {
  if (!process.stdin.isTTY) return false;
  const rl = readline.createInterface({
    input: process.stdin,
    output: process.stdout,
  });
  try {
    const answer = await rl.question(promptText);
    return /^y(es)?$/i.test(answer.trim());
  } finally {
    rl.close();
  }
}

async function defaultAskText(promptText) {
  if (!process.stdin.isTTY) return '';
  const rl = readline.createInterface({
    input: process.stdin,
    output: process.stdout,
  });
  try {
    return (await rl.question(promptText)).trim();
  } finally {
    rl.close();
  }
}

function splitListFlag(value) {
  if (!value || typeof value !== 'string') return [];
  return value.split(',').map((item) => item.trim()).filter(Boolean);
}

function parsePositiveNumber(value) {
  if (value === undefined || value === null || value === true) return undefined;
  const num = Number(value);
  return Number.isFinite(num) ? num : NaN;
}

export async function runCli(argv = process.argv.slice(2), io = {}) {
  const stdout = io.stdout || ((line) => process.stdout.write(`${line}\n`));
  const stderr = io.stderr || ((line) => process.stderr.write(`${line}\n`));
  const ask = io.ask || defaultAskYesNo;
  const askText = io.askText || defaultAskText;
  const cwd = io.cwd || process.cwd();

  const { positional, flags } = parseArgs(argv);
  const command = positional[0];

  if (!command || command === 'help' || flags.help) {
    stdout('Usage: mux <command> [options]');
    stdout('Commands:');
    stdout('  install   Copy kit/ templates to ~/.mux/kit/');
    stdout('  init      Initialize AGENTS.md, GEMINI.md, .agent/, and kit.lock');
    stdout('  doctor    Report missing, drifted, unmanaged, and outdated files across known projects');
    stdout('  route     Dry-run route selection for a task envelope');
    stdout('  task      Build/validate an envelope, route, launch agent, and record ledger');
    stdout('  ledger    Report cost, success rate, and ECS by task type and tier');
    stdout('  packet    Compose and store a manual chat packet');
    stdout('  import-reply  Store a pasted reply and print any follow-up offer');
    stdout('  accounts  Add, list, or cap configured accounts');
    return 0;
  }

  if (command === 'install') {
    const sourceDir = flags.source ? path.resolve(cwd, flags.source) : defaultRepoKitDir();
    const kitDir = flags['kit-dir'] ? path.resolve(cwd, flags['kit-dir']) : defaultKitStoreDir();
    const result = await installKit({ sourceDir, kitDir });
    stdout(`Installed mux kit v${result.version} to ${result.kitDir} (${result.files.length} files).`);
    return 0;
  }

  if (command === 'init') {
    const projectDir = flags.project
      ? path.resolve(cwd, flags.project)
      : (positional[1] ? path.resolve(cwd, positional[1]) : cwd);
    const kitDir = flags['kit-dir'] ? path.resolve(cwd, flags['kit-dir']) : defaultKitStoreDir();
    let excludeFromGit;
    if (flags.exclude === true) excludeFromGit = true;
    else if (flags['no-exclude'] === true) excludeFromGit = false;

    const result = await initProject(projectDir, {
      kitDir,
      ask,
      excludeFromGit,
    });
    for (const item of result.files) {
      const note = item.outdated ? ' (outdated template)' : '';
      stdout(`${item.file}: ${item.action} [${item.state}]${note}`);
    }
    for (const item of result.scaffold) {
      stdout(`${item.file}: ${item.action}`);
    }
    if (result.gitExclude.updated) {
      stdout(`.git/info/exclude: added ${result.gitExclude.added.join(', ')}`);
    } else if (result.gitExclude.reason === 'declined') {
      stdout('.git/info/exclude: skipped (declined)');
    }
    stdout('Note: agents following AGENTS.md write .agent/plan.md and .agent/checkpoint.md. If this project uses jackalope.toml, include .agent/** in owned_paths so those writes are not flagged by the merge guards.');
    return 0;
  }

  if (command === 'doctor') {
    const kitDir = flags['kit-dir'] ? path.resolve(cwd, flags['kit-dir']) : defaultKitStoreDir();
    const projectsFile = flags['projects-file']
      ? path.resolve(cwd, flags['projects-file'])
      : defaultProjectsFile(kitDir);
    const explicitProjects = [];
    if (flags.project) explicitProjects.push(path.resolve(cwd, flags.project));
    for (const arg of positional.slice(1)) {
      explicitProjects.push(path.resolve(cwd, arg));
    }

    const report = await doctorProjects({
      projects: explicitProjects.length > 0 ? explicitProjects : null,
      kitDir,
      projectsFile,
      fallbackDir: cwd,
    });

    stdout(`mux doctor (kit v${report.kitVersion})`);
    for (const proj of report.projects) {
      if (!proj.exists) {
        stdout(`${proj.projectDir}: [missing directory]`);
        continue;
      }
      stdout(proj.projectDir);
      for (const item of proj.files) {
        const label = item.state === 'clean' && item.outdated
          ? `outdated (v${item.currentVersion} -> v${item.templateVersion})`
          : item.state;
        stdout(`  ${item.file}: ${label}`);
      }
      const profileReport = await doctorProfile(proj.projectDir, { registry: loadTrustedRegistry(), runVerify: Boolean(flags.verify) });
      for (const f of profileReport.findings) stdout(`  [${f.level}] ${f.message}`);
      if (!profileReport.findings.length) stdout('  jackalope.toml: ok');
    }
    const { summary } = report;
    stdout(
      `Summary: ${summary.projects} project(s), ${summary.clean} clean, ` +
      `${summary.missing} missing, ${summary.drifted} drifted, ` +
      `${summary.unmanaged} unmanaged, ${summary.outdated} outdated`,
    );
    return 0;
  }

  if (command === 'route') {
    const fileArg = flags.envelope || positional[1];
    if (!fileArg || typeof fileArg !== 'string') {
      stderr('Usage: mux route <envelope-file> [--kit-dir DIR] [--capped ENGINE] [--exhausted ENGINE] [--json]');
      return 1;
    }
    const kitDir = flags['kit-dir'] ? path.resolve(cwd, flags['kit-dir']) : defaultKitStoreDir();
    const routingPath = flags.routing ? path.resolve(cwd, flags.routing) : null;
    const accountsFile = flags.accounts ? path.resolve(cwd, flags.accounts) : defaultAccountsFile();

    const envelope = await readEnvelope(path.resolve(cwd, fileArg));
    const validation = validateEnvelope(envelope);
    if (!validation.valid) {
      for (const err of validation.errors) stderr(`Invalid envelope: ${err}`);
      return 1;
    }

    const routingConfig = await loadRoutingConfig({ kitDir, routingPath });
    const accounts = await readAccountsSafe(accountsFile);
    const route = selectRoute(envelope, routingConfig, {
      registry: loadTrustedRegistry({ stateDir: path.join(cwd, '.jackalope') }),
      accounts,
      cappedEngines: splitListFlag(flags.capped),
      exhaustedEngines: splitListFlag(flags.exhausted),
    });
    if (route.status === 'blocked') { stderr(`Blocked: ${route.reason}`); return 1; }

    if (flags.json) {
      stdout(JSON.stringify(route, null, 2));
      return 0;
    }

    stdout(`Route: ${route.spec}`);
    if (route.model) stdout(`Model: ${route.model}`);
    if (route.effort) stdout(`Effort: ${route.effort}`);
    if (route.signal) stdout(`Signal: ${route.signal}`);
    stdout(`Why: ${route.reason}`);
    return 0;
  }

  if (command === 'ledger') {
    const projectDir = flags.project ? path.resolve(cwd, flags.project) : cwd;
    const kitDir = flags['kit-dir'] ? path.resolve(cwd, flags['kit-dir']) : defaultKitStoreDir();
    const routingPath = flags.routing ? path.resolve(cwd, flags.routing) : null;
    const routingConfig = await loadRoutingConfig({ kitDir, routingPath });
    const rows = await readLedger(projectDir);
    stdout(formatLedgerSummary(summarizeLedger(rows, routingConfig)));
    return 0;
  }

  if (['accounts', 'packet', 'import-reply'].includes(command)) {
    const project = flags.project ? path.resolve(cwd, flags.project) : cwd;
    try {
      if (command === 'import-reply') {
        if (!positional[1]) throw new Error('Usage: mux import-reply <packet> [--reply-file FILE]');
        let reply = '';
        if (flags['reply-file']) reply = await fs.readFile(path.resolve(cwd, flags['reply-file']), 'utf8');
        else {
          if (process.stdin.isTTY) stdout('Paste the reply and send EOF, or use --reply-file.');
          process.stdin.setEncoding('utf8');
          for await (const chunk of process.stdin) reply += chunk;
        }
        const result = await importReply(project, path.resolve(cwd, positional[1]), reply);
        stdout(`Reply: ${result.replyPath}`);
        if (result.offer) stdout(JSON.stringify({ offer: result.offer, needsHuman: result.needsHuman }, null, 2));
        return 0;
      }

      const file = flags.accounts ? path.resolve(cwd, flags.accounts) : defaultAccountsFile();
      if (command === 'accounts') {
        const [, action, id, until] = positional;
        if (action === 'list') stdout(JSON.stringify(await listAccounts(file), null, 2));
        else if (action === 'cap') await capAccount(file, id, until);
        else if (action === 'add') { const warning = await addAccount(file, {
          id, provider: flags.provider, label: flags.label, role: flags.role, tier: flags.tier,
          surface: flags.surface, browser_profile: flags['browser-profile'],
        }); if (warning) stderr(warning); }
        else throw new Error('Usage: mux accounts add|list|cap <id> [<until>]');
        return 0;
      }

      const role = positional[1];
      const kitDir = flags['kit-dir'] ? path.resolve(cwd, flags['kit-dir']) : defaultKitStoreDir();
      let templateFile = path.join(kitDir, 'CHAT_PREAMBLES.md');
      const markdown = await fs.readFile(templateFile, 'utf8').catch((error) => {
        if (error.code !== 'ENOENT' || flags['kit-dir']) throw error;
        templateFile = path.join(defaultRepoKitDir(), 'CHAT_PREAMBLES.md');
        return fs.readFile(templateFile, 'utf8');
      });
      const templates = parseChatTemplates(markdown);
      const roles = loadAllocation({ file: flags.allocation ? path.resolve(cwd, flags.allocation) : undefined, templates }).packetRoles;
      const config = Object.hasOwn(roles, role) ? roles[role] : null;
      if (!config) throw new Error(`Unknown packet role: ${role ?? '(missing)'}`);
      if (flags.task !== undefined && !/^[\w-]+$/.test(flags.task)) throw new Error('Invalid task id');
      const inputs = flags.inputs ? JSON.parse(await fs.readFile(path.resolve(cwd, flags.inputs), 'utf8')) : {};
      const task = flags.task
        ? await readEnvelope(path.join(project, '.agent', 'tasks', flags.task, 'envelope.md'))
        : { id: generateTaskId(role), goal: inputs.goal, own_only: [] };
      if (!/^[\w-]+$/.test(task.id ?? '')) throw new Error('Invalid task id');
      const accounts = await listAccounts(file);
      const account = accounts.find((entry) => entry.surface === 'chat-manual' && entry.role === config.account_role
        && (!flags.account || entry.id === flags.account)
        && !(Date.parse(entry.capped_until) > Date.now()));
      if (!account || !/^[\w-]+$/.test(account.id)) throw new Error('No available account for this role');
      const routingPath = flags.routing ? path.resolve(cwd, flags.routing) : null;
      const routing = await loadRoutingConfig({ kitDir, routingPath });
      const packet = composePacket(role, task, inputs, account, templates, routing.defaults.packet_max_chars, roles);
      const saved = await storePacket(project, task.id, account.id, packet.text);
      stdout(packet.text);
      stderr(`Packet: ${saved}`);
      if (packet.warning) stderr(packet.warning);
      return 0;
    } catch (error) {
      stderr(error.message);
      return 1;
    }
  }

  if (command === 'task') {
    const projectDir = flags.project ? path.resolve(cwd, flags.project) : cwd;
    const kitDir = flags['kit-dir'] ? path.resolve(cwd, flags['kit-dir']) : defaultKitStoreDir();
    const routingPath = flags.routing ? path.resolve(cwd, flags.routing) : null;
    const accountsFile = flags.accounts ? path.resolve(cwd, flags.accounts) : defaultAccountsFile();
    const fileArg = flags.envelope || positional[1];

    let envelope;
    let savedPath = null;
    if (fileArg && typeof fileArg === 'string') {
      envelope = await readEnvelope(path.resolve(cwd, fileArg));
    } else {
      const caps = {};
      const maxTurns = parsePositiveNumber(flags['max-turns']);
      const maxToolCalls = parsePositiveNumber(flags['max-tool-calls']);
      const maxMinutes = parsePositiveNumber(flags['max-minutes']);
      if (maxTurns !== undefined) caps.max_turns = maxTurns;
      if (maxToolCalls !== undefined) caps.max_tool_calls = maxToolCalls;
      if (maxMinutes !== undefined) caps.max_minutes = maxMinutes;

      envelope = {
        id: flags.id ?? generateTaskId(flags.slug || flags.goal || flags.type || 'task'),
        type: flags.type || null,
        goal: typeof flags.goal === 'string' ? flags.goal : null,
        own_only: splitListFlag(flags['own-only']),
        do_not_touch: splitListFlag(flags['do-not-touch']),
        acceptance: splitListFlag(flags.acceptance),
        stop_when: typeof flags['stop-when'] === 'string' ? flags['stop-when'] : null,
        refactor_allowed: typeof flags['refactor-allowed'] === 'string' ? flags['refactor-allowed'] : null,
        parallel: flags.parallel === true || flags.parallel === 'true',
        swarm: flags.swarm === true || flags.swarm === 'true',
        caps: Object.keys(caps).length > 0 ? caps : null,
        route: typeof flags.route === 'string' ? parseRouteSpec(flags.route) : null,
        parent: typeof flags.parent === 'string' ? flags.parent : null,
        ...(typeof flags.signal === 'string' ? { signal: flags.signal } : {}),
        ...(splitListFlag(flags.tags).length > 0 ? { tags: splitListFlag(flags.tags) } : {}),
      };
    }

    const validation = validateEnvelope(envelope);
    if (!validation.valid) {
      for (const err of validation.errors) stderr(`Invalid envelope: ${err}`);
      return 1;
    }

    const routingConfig = await loadRoutingConfig({ kitDir, routingPath });
    if (flags['dry-run']) {
      const accounts = await readAccountsSafe(accountsFile);
      const route = selectRoute(envelope, routingConfig, {
        registry: loadTrustedRegistry({ stateDir: path.join(projectDir, '.jackalope') }),
        accounts,
        cappedEngines: splitListFlag(flags.capped),
        exhaustedEngines: splitListFlag(flags.exhausted),
      });
      if (route.status === 'blocked') { stderr(`Blocked: ${route.reason}`); return 1; }
      const caps = resolveEffectiveCaps({ ...envelope, swarm: route.swarm === true }, routingConfig);
      stdout(`Route: ${route.spec} (${route.reason})`);
      stdout('---');
      stdout(renderEnvelopeMessage({ ...envelope, swarm: route.swarm === true }, { caps }));
      return 0;
    }

    try {
      if (loadProjectProfile(projectDir).team?.enabled === false) {
        stderr('Blocked: Orchestration is off for this project. Turn it on in Project team to delegate tasks.');
        return 1;
      }
    } catch {}

    if (!fileArg) {
      const written = await writeEnvelope(projectDir, envelope);
      envelope = written.envelope;
      savedPath = written.path;
    }

    const outcome = await launchTask(envelope, {
      registry: loadTrustedRegistry({ stateDir: path.join(projectDir, '.jackalope') }),
      projectDir,
      routingConfig,
      kitDir,
      accountsFile,
      cappedEngines: splitListFlag(flags.capped),
      exhaustedEngines: splitListFlag(flags.exhausted),
      prelaunch: io.prelaunch !== undefined ? io.prelaunch : { warn: (msg) => stderr(`Warning: ${msg}`) },
      runner: io.runner,
      quotaReader: io.quotaReader,
      onHalt: io.onHalt || (async ({ reason }) => {
        stderr(`Task halted: ${reason}`);
        const answer = await askText('Cap breached. Choose: escalate / switch / abandon: ');
        return answer || 'abandon';
      }),
      askQuota: io.askQuota !== undefined ? io.askQuota : askText,
      writeLedger: flags['no-ledger'] !== true,
    });

    if (savedPath) stdout(`Envelope: ${savedPath}`);
    if (outcome.status === 'blocked') {
      stderr(`Blocked: ${outcome.reason}`);
      return 1;
    }
    if (outcome.status === 'handoff-required') {
      stdout(`Handoff required: ${outcome.reason}`);
      return 0;
    }
    stdout(`Task ${envelope.id || '(unnamed)'}: ${outcome.status} via ${outcome.route.spec} (${outcome.ledgerRow.minutes}m)`);
    if (outcome.haltedBy) stderr(`Halted by cap: ${outcome.haltedBy}`);
    return outcome.status === 'pass' ? 0 : 1;
  }

  stderr(`Unknown command: ${command}`);
  return 1;
}

const isMain = process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url;
if (isMain) {
  const code = await runCli(process.argv.slice(2));
  process.exitCode = code;
}
