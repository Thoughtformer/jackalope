#!/usr/bin/env node
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadTrustedRegistry } from '../src/agent-registry.mjs';
import { loadAllocation } from '../src/allocation-config.mjs';
import { git, hasOwnRepository } from '../src/git-workspace.mjs';
import { redactSecrets, scanSecrets } from '../src/guards.mjs';
import { loadProjectProfile } from '../src/project-profile.mjs';
import { startWorkspace } from '../src/server.mjs';
import { runProjectVerify } from '../src/verify.mjs';
import { checkGate, reviewView, askGate, checksGate, settleGate, vouchGate, startGate, receiptView, freezeGate, reviewGate, verifyGate } from '../src/gate.mjs';
import { addAgent, doctorAgents } from '../src/onboard.mjs';
import { writeClaudeRateLimitsSnapshot } from '../src/claude-usage.mjs';
import { CONTEXT_FILE_ENV, writeContextSnapshot } from '../src/context-usage.mjs';
import { APP_VERSION } from '../src/version.mjs';
import { installSkills, skillStatus } from '../src/skill-install.mjs';

process.env.NoDefaultCurrentDirectoryInExePath = '1';

function parseFlags(argv) {
  const flags = {};
  const positional = [];
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg.startsWith('--')) {
      const key = arg.slice(2);
      const next = argv[i + 1];
      if (next && !next.startsWith('--')) {
        flags[key] = next;
        i++;
      } else {
        flags[key] = true;
      }
    } else {
      positional.push(arg);
    }
  }
  return { flags, positional };
}

function usage() {
  console.log([
    'J.A.C.K.A.L.O.P.E. CLI (headless mode)',
    '',
    'Usage:',
    '  jackalope status [--json] [--cwd <dir>]      Show project profile, git status, and agent count',
    '  jackalope agents [--json] [--cwd <dir>]      List registered built-in + custom agents',
    '  jackalope agents add <id> [--binary <name>] [--provider <id>] [--label <text>] [--from <file>] [--interactive] [--force] [--dry-run] [--no-write-probe]',
    '  jackalope agents doctor                       Check onboarded agents',
    '  jackalope routes [--json] [--allocation <f>] Show effective task routes and their source',
    '  jackalope verify [--cwd <dir>]               Run verify_command from jackalope.toml',
    '  jackalope gate <id> [--cwd <dir>]            Check task evidence gate (records accepted on pass)',
    '  jackalope gate freeze <id> [--cwd <dir>]     Freeze acceptance_paths hashes before building',
    '  jackalope gate verify <id> [--cwd <dir>]     Run verify_command and record result + diff hash',
    '  jackalope gate approve <id> <stage>          Refused: approve on the Tasks screen',
    '  jackalope gate review <id> --by <agent> --standards pass|fail --spec pass|fail [--self]',
    '  jackalope model check --task <kind> [--simple] [--failed] [--agent <id>] [--current <model>] [--terminal <ref>]',
    '  jackalope tell <terminal>[,<terminal>] "<message>" [--wait] [--timeout <s>]  Message agents and confirm they started',
    '  jackalope skills [install [pack...]]         Show or install skill packs: jackalope, mattpocock, pstack',
    '  jackalope handoff <file> [--out <path>]      Produce a secret-redacted handoff packet',
    '  jackalope guide [--json]                     Print the path to docs/GUIDE.md',
    '  jackalope claude-statusline                  Read Claude Code statusLine JSON from stdin and cache rate_limits',
    '  jackalope serve [--port <n>] [--cwd <dir>] [--showcase] [--data-dir <dir>] [--showcase-project <path>] [--reset-showcase]',
    '  jackalope --version                           Print the installed Jackalope version',
  ].join('\n'));
}

async function main() {
  const [command = 'help', ...rest] = process.argv.slice(2);
  const { flags, positional } = parseFlags(rest);
  const cwd = resolve(typeof flags.cwd === 'string' ? flags.cwd : process.cwd());
  const stateDir = join(cwd, '.jackalope');

  if (command === '--version' || command === '-v' || command === 'version') {
    console.log(APP_VERSION);
    return;
  }

  if (command === 'help' || command === '--help' || command === '-h') {
    usage();
    return;
  }

  if (command === 'guide') {
    const guidePath = fileURLToPath(new URL('../docs/GUIDE.md', import.meta.url));
    const exists = existsSync(guidePath);
    if (flags.json) {
      console.log(JSON.stringify({ path: guidePath, exists }, null, 2));
    } else {
      console.log(guidePath);
    }
    if (!exists) process.exitCode = 1;
    return;
  }

  // Run by an agent's status line. Writes only the context window numbers, and only inside Jackalope.
  if (command === 'context-status') {
    const chunks = [];
    let total = 0;
    for await (const chunk of process.stdin) {
      total += chunk.length;
      if (total > 64 * 1024) break;
      chunks.push(chunk);
    }
    try {
      const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      const file = process.env[CONTEXT_FILE_ENV];
      const context = file ? writeContextSnapshot(file, parsed) : null;
      const line = flags.usage ? writeClaudeRateLimitsSnapshot(parsed) : '';
      if (line || context) console.log(line || `ctx ${Math.round(context.percent)}%`);
    } catch {
      // Fail silently so the agent's status line never breaks
    }
    return;
  }

  if (command === 'claude-statusline') {
    const chunks = [];
    let total = 0;
    for await (const chunk of process.stdin) {
      total += chunk.length;
      if (total > 64 * 1024) break;
      chunks.push(chunk);
    }
    const raw = Buffer.concat(chunks).toString('utf8').trim();
    if (!raw) return;
    try {
      const parsed = JSON.parse(raw);
      const line = writeClaudeRateLimitsSnapshot(parsed, {
        ...(typeof flags.out === 'string' ? { file: resolve(cwd, flags.out) } : {}),
      });
      if (line) console.log(line);
    } catch {
      // Fail silently so Claude Code's statusLine never breaks
    }
    return;
  }

  if (command === 'agents') {
    if (positional[0] === 'add') {
      const id = positional[1];
      const providerId = flags.provider ?? id;
      if (['codex', 'agy'].includes(id) || ['codex', 'gemini'].includes(providerId)) throw new Error('Built-in agent cannot be taken over');
      const result = await addAgent({ id, binary: flags.binary ?? id, providerId, label: flags.label ?? id, from: flags.from, force: flags.force === true, dryRun: flags['dry-run'] === true, noWriteProbe: flags['no-write-probe'] === true, interactive: flags.interactive === true });
      if (result.file) { console.log(`Wrote ${result.file}`); console.log(result.rulesLine); }
      return;
    }
    if (positional[0] === 'doctor') { await doctorAgents(); return; }
    const registry = loadTrustedRegistry({ stateDir });
    const list = registry.listPublic();
    if (flags.json) {
      console.log(JSON.stringify(list, null, 2));
    } else {
      for (const a of list) {
        console.log(`${a.id.padEnd(10)} ${a.protocol.padEnd(12)} ${a.binary.padEnd(10)} ${a.label}`);
      }
    }
    if (registry.invalid.length) {
      const print = flags.json ? console.error : console.log;
      print('Invalid manifests:');
      for (const entry of registry.invalid) print(`${entry.source}: ${entry.path}: ${entry.field}: ${entry.reason}`);
    }
    return;
  }

  if (command === 'routes') {
    if (flags.allocation === true) {
      console.error('Usage: jackalope routes [--json] [--allocation <file>]');
      process.exitCode = 1;
      return;
    }
    const allocation = loadAllocation(typeof flags.allocation === 'string'
      ? { file: resolve(cwd, flags.allocation) }
      : {});
    if (flags.json) {
      console.log(JSON.stringify({
        source: allocation.source,
        routes: Object.fromEntries(
          Object.entries(allocation.routes).map(([task, order]) => [
            task,
            { order, source: allocation.routeSources[task] },
          ]),
        ),
      }, null, 2));
    } else {
      console.log(`Config: ${allocation.source}`);
      for (const [task, order] of Object.entries(allocation.routes)) {
        const list = order.length ? order.join(' -> ') : '(none)';
        console.log(`${task.padEnd(16)} ${list.padEnd(54)} (${allocation.routeSources[task]})`);
      }
    }
    return;
  }

  if (command === 'status') {
    const profile = loadProjectProfile(cwd);
    const registry = loadTrustedRegistry({ stateDir });
    const isGit = hasOwnRepository(cwd);
    const changes = isGit ? (git(cwd, ['status', '--porcelain=v1']).stdout || '').split(/\r?\n/).filter(Boolean).length : 0;
    const summary = {
      cwd,
      profileFound: profile.found,
      verifyCommand: profile.verifyCommand,
      requireVerifyBeforeMerge: profile.requireVerifyBeforeMerge,
      protectedPaths: profile.protectedPaths,
      gitRepository: isGit,
      uncommittedChanges: changes,
      registeredAgents: registry.agents.length,
    };
    if (flags.json) {
      console.log(JSON.stringify(summary, null, 2));
    } else {
      console.log(`Workspace:  ${summary.cwd}`);
      console.log(`Profile:    ${summary.profileFound ? 'jackalope.toml' : 'defaults (no jackalope.toml)'}`);
      console.log(`Verify:     ${summary.verifyCommand ? summary.verifyCommand.join(' ') : '(not configured)'}`);
      console.log(`Git:        ${isGit ? `${changes} uncommitted change(s)` : 'not initialized'}`);
      console.log(`Agents:     ${summary.registeredAgents} registered`);
    }
    return;
  }

  if (command === 'verify') {
    const res = await runProjectVerify(cwd);
    if (!res.ran) {
      console.error('No verify_command declared in jackalope.toml.');
      process.exitCode = 1;
      return;
    }
    if (res.output) console.log(res.output);
    console.log(`${res.passed ? 'PASS' : 'FAIL'} (${res.durationMs}ms): ${res.command}`);
    process.exitCode = res.passed ? 0 : (res.exitCode || 1);
    return;
  }

  if (command === 'skills') {
    if (positional[0] === 'install') {
      const chosen = process.argv.slice(process.argv.indexOf('install') + 1).filter((a) => !a.startsWith('-'));
      const results = await installSkills(chosen.length ? { packs: chosen } : {});
      for (const r of results) console.log(`${r.agent}: ${r.status}${r.detail ? ` (${r.detail})` : ''}`);
      if (!results.length) console.log('No supported agent (claude, codex, agy, grok, gemini) is installed.');
      process.exitCode = results.some((r) => r.status === 'failed') ? 1 : 0;
      return;
    }
    for (const s of skillStatus()) {
      console.log(s.installed
        ? `${s.agent}: ${Object.entries(s.packs).map(([pack, v]) => `${pack}=${v ?? 'not installed'}`).join(', ')}`
        : `${s.agent}: agent not installed`);
    }
    return;
  }

  if (command === 'tell') {
    const { runTell } = await import('../src/tell.mjs');
    process.exitCode = await runTell(rest);
    return;
  }

  if (command === 'model') {
    if (positional[0] !== 'check') {
      console.error('Usage: jackalope model check --task <kind> [--simple] [--failed] [--agent <id>] [--current <model>] [--terminal <ref>] [--cwd <dir>]');
      process.exitCode = 1;
      return;
    }
    const { runModelCheck } = await import('../src/model-check.mjs');
    const code = await runModelCheck(rest, { cwd, write: (text) => process.stdout.write(text) });
    if (typeof code === 'number') process.exitCode = code;
    return;
  }

  if (command === 'gate') {
    const sub = positional[0];
    if (!sub) {
      console.error('Usage: jackalope gate <id> | freeze <id> | verify <id> | approve <id> <stage> | review <id> --by <agent> --standards pass|fail --spec pass|fail [--verdict accept|send-back] [--findings <text> | --findings-file <path>] [--self] | verdict <id> [--json] | ask <id> --by <agent> --asked <text> | start <id> | receipt <id> | settle <id> | vouch <id> | approve-rules <id> | checks <id> --by <agent>');
      process.exitCode = 1;
      return;
    }
    let res;
    // A task that happens to be named like a subcommand is still checked by `gate <id>`.
    if (['ask', 'settle', 'vouch', 'checks', 'verdict', 'start', 'receipt', 'approve-rules', 'moved'].includes(sub) && !positional[1] && existsSync(resolve(cwd, '.agent', 'tasks', `${sub}.md`))) {
      res = checkGate(cwd, sub);
    } else if (sub === 'verdict') {
      const review = reviewView(cwd, positional[1]);
      if (flags.json) console.log(JSON.stringify({ id: positional[1], review }, null, 2));
      else if (!review) console.log(`No review recorded for ${positional[1]}.`);
      else {
        for (const r of [...review.earlier, review]) {
          console.log(`${r === review ? 'Latest' : 'Earlier'} review by ${r.by} (${r.identity === 'terminal' ? 'confirmed by terminal' : 'self-declared'}): ${r.verdict}${r.stale ? ', STALE (the code changed afterwards)' : ''}`);
          console.log(r.findings || 'Findings were not recorded.');
        }
      }
      process.exitCode = review ? 0 : 1;
      return;
    } else if (sub === 'receipt') {
      const receipt = receiptView(cwd, positional[1]);
      console.log(flags.json ? JSON.stringify(receipt, null, 2) : receipt.text);
      process.exitCode = receipt.ok ? 0 : 1;
      return;
    } else if (sub === 'approve-rules') {
      res = { ok: false, exitCode: 1, status: 'refused', id: positional[1], reasons: ['Refused: only you can approve new rules, with the button on the Tasks screen.'] };
    } else if (sub === 'moved') {
      res = { ok: false, exitCode: 1, status: 'refused', id: 'moved', reasons: ['Refused: only you can confirm a move, with the button on the Tasks screen.'] };
    } else if (sub === 'start') {
      res = startGate(cwd, positional[1]);
    } else if (sub === 'verify') {
      res = await verifyGate(cwd, positional[1]);
      if (res.output) console.log(res.output);
    } else if (sub === 'ask') {
      res = askGate(cwd, positional[1], { by: flags.by, asked: flags.asked });
    } else if (sub === 'checks') {
      res = checksGate(cwd, positional[1], { by: flags.by });
    } else if (sub === 'settle' || sub === 'vouch') {
      // The user's decisions come from the app's button only: anything typed in a terminal, an agent can type.
      res = (sub === 'settle' ? settleGate : vouchGate)(cwd, positional[1]);
      if (!res.ok && !res.skipped) res.reasons = ['Explicit user confirmation is required: use the button on the Tasks screen.'];
    } else if (sub === 'freeze') {
      res = freezeGate(cwd, positional[1]);
    } else if (sub === 'approve') {
      res = { ok: false, exitCode: 1, status: 'refused', id: positional[1], reasons: ['Refused: only you can approve a stage, with the button on the Tasks screen.'] };
    } else if (sub === 'review') {
      res = reviewGate(cwd, positional[1], { by: flags.by, standards: flags.standards, spec: flags.spec, selfReview: flags.self === true, verdict: flags.verdict,
        findings: typeof flags['findings-file'] === 'string' ? readFileSync(resolve(cwd, flags['findings-file']), 'utf8') : flags.findings });
    } else {
      res = checkGate(cwd, sub);
    }
    if (flags.json) {
      console.log(JSON.stringify(res, null, 2));
    } else if (res.skipped) {
      console.log(`not checked: ${res.reasons.join(' ')}`);
    } else if (res.ok) {
      for (const w of res.warnings ?? []) console.warn(`WARN: ${w}`);
      console.log(`${res.status.toUpperCase()}: ${res.id}${res.selfReview ? ' (self-review)' : ''}`);
    } else {
      for (const w of res.warnings ?? []) console.warn(`WARN: ${w}`);
      for (const reason of res.reasons ?? []) console.error(`FAIL: ${reason}`);
    }
    process.exitCode = res.exitCode ?? (res.ok ? 0 : 1);
    return;
  }

  if (command === 'handoff') {
    const target = positional[0];
    if (!target) {
      console.error('Usage: jackalope handoff <file> [--out <path>]');
      process.exitCode = 1;
      return;
    }
    const resolved = resolve(cwd, target);
    if (!existsSync(resolved)) {
      console.error(`File not found: ${resolved}`);
      process.exitCode = 1;
      return;
    }
    const raw = readFileSync(resolved, 'utf8');
    const hits = scanSecrets(raw);
    const redacted = redactSecrets(raw);
    if (hits.length) {
      console.error(`Redacted ${hits.length} potential secret(s) before handoff.`);
    }
    if (typeof flags.out === 'string') {
      writeFileSync(resolve(cwd, flags.out), redacted, 'utf8');
    } else {
      process.stdout.write(redacted);
    }
    return;
  }

  if (command === 'serve') {
    const port = flags.port ? Number(flags.port) : 4177;
    const workspace = await startWorkspace({
      port,
      workspaceRoot: cwd,
      stateDirectory: stateDir,
      showcase: flags.showcase === true,
      dataDir: typeof flags['data-dir'] === 'string' ? flags['data-dir'] : undefined,
      showcaseProject: typeof flags['showcase-project'] === 'string' ? flags['showcase-project'] : undefined,
      resetShowcase: flags['reset-showcase'] === true,
    });
    console.log(`J.A.C.K.A.L.O.P.E. headless server running at ${workspace.bootstrapUrl}`);
    const close = () => workspace.close().catch(() => { process.exitCode = 1; });
    process.once('SIGINT', close);
    process.once('SIGTERM', close);
    return;
  }

  console.error(`Unknown command: ${command}`);
  usage();
  process.exitCode = 1;
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
