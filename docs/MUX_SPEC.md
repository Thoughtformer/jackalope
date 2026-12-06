# MUX_SPEC.md: build brief for the mux tool

Audience: Gemini (Antigravity `agy` or Gemini CLI) implementing these features in the owner's repo. Obey AGENTS.md at all times.

## 0. How to work from this file
- One phase per session. Start a fresh session for each phase. Read sections 1-5 and only your phase in section 6.
- Each phase is a task envelope. Honor Own only, Acceptance, Stop when, and Caps. Do not start the next phase.
- Parallel: no. Swarm: no, unless a phase marks itself a swarm candidate and the criteria in kit/ROUTING.md all hold.
- Match the repo's existing language, style, and test setup (discovered in Phase 0). Add no framework or dependency without asking.
- Never invent values. If you cannot verify a model id, flag, command, path, or quota number by running or reading something real, mark it `UNVERIFIED` and list it under "Needs human" in .agent/checkpoint.md.
- Before stopping, write .agent/checkpoint.md with: Phases done, Decisions, Needs human, Next phase. The next session reads it to know where to start.
- If the spec is ambiguous, take the simplest reading, note it in .agent/checkpoint.md, and continue. Ask only about destructive actions, dependencies, or scope.
- Repo layout assumed: `kit/` (templates, the source of truth shipped with mux), `docs/MUX_SPEC.md` (this file).

## 1. Product summary
mux is a CLI multiplexer, used with herdr, that runs coding agents (Codex, Gemini/agy) and hands work to free web chats (Claude, Grok) from the same app. This spec adds:
1. Rules distribution (AGENTS.md / GEMINI.md per project, never silently overwritten).
2. Task envelopes (bounded tasks with stop conditions and caps).
3. Usage-aware routing and escalation (kit/ROUTING.md).
4. Handoff packets for chat surfaces, with reply import.
5. Multiple chat accounts as tabs, each with its own isolated session.

## 2. Hard constraints
1. No automation of chat websites. Never inject text into, auto-send from, or scrape claude.ai, grok.com, or gemini.google.com. Show them in an embedded view or open them in a browser. The user pastes and sends. Replies come back by user paste.
2. Never silently overwrite a user-edited file. Everything outside managed blocks belongs to the user.
3. Never read, store, or transmit credentials or cookies. Chat sessions use isolated webview storage partitions.
4. Surface-agnostic. Rules distribution and packet building read project files, not agent sessions. Behavior is identical for paid and unpaid CLI or chat accounts.
5. Keep agent context lean. kit/ROUTING.md and this spec are never loaded into agent context except this spec during build phases.

## 3. Concepts and formats

### 3.1 Kit store
`~/.mux/kit/` holds AGENTS.md, GEMINI.md, ROUTING.md, CHAT_PREAMBLES.md, and a VERSION file. `mux install` copies the repo's `kit/` there. Project files are generated from it.

### 3.2 Managed blocks and the lock file
A managed block sits between `<!-- mux:managed vN -->` and `<!-- /mux:managed -->`. After writing a block, mux records its SHA-256 and the kit version in `.agent/kit.lock` (JSON):
```json
{ "kit_version": "1", "files": { "AGENTS.md": { "block_sha256": "..." }, "GEMINI.md": { "block_sha256": "..." } } }
```
File states:
- missing: write it from the template.
- clean: block hash equals the lock hash. If the template is newer, offer an update.
- drifted: block hash differs from the lock. Show a diff and ask: keep / overwrite / merge. Never overwrite silently.
- unmanaged: file exists with no markers. Do not touch it. Warn and offer to append a managed block.

### 3.3 Task envelope
`.agent/tasks/<id>/envelope.md`, id = `YYYYMMDD-HHMM-slug`. YAML front matter:
```yaml
id: 20261130-1412-fix-overflow
type: Fix                  # Build | Fix | Explore | Review
goal: "one concrete outcome"
own_only: ["src/pricing/**"]
do_not_touch: ["src/shared/**"]
acceptance: ["npm run typecheck", "npm test -- pricing"]
stop_when: "acceptance passes; summarize diff in 10 lines or fewer"
refactor_allowed: null     # or a named scope
parallel: false
swarm: false
caps: { max_turns: 15, max_tool_calls: 40, max_minutes: 15 }
route: { engine: codex, tier: sol-medium, attempt: 1 }
parent: null               # task id this follows or escalates from
```
Validation: `type`, `goal`, and `stop_when` are required. `acceptance` is required for Build and Fix. Refuse to launch otherwise.

Rendered first message (plain text, sent to the agent):
```text
TASK ENVELOPE
Type / Goal / Own only / Do not touch / Acceptance / Stop when
Caps: max N turns, M tool calls, K minutes. Parallel: no. Swarm: no.
Rule: make the smallest change that fully solves the task. No extra abstractions, fallbacks, defensive guards, refactors, or features unless strictly required.
If blocked, or if scope must grow: stop and ask.
[If parent exists] Prior failure report: <path>. Start from it. Do not rediscover.
```

### 3.4 Ledger
`.agent/ledger.jsonl`, one row per attempt:
```json
{"ts":"...","task_id":"...","type":"Fix","engine":"codex","tier":"sol-medium","attempt":1,"turns":9,"tool_calls":21,"minutes":7.5,"quota_before":null,"quota_after":null,"cost_units":19.0,"result":"pass|fail|halted","escalated_from":null}
```
Turns and tool calls are best-effort (parse CLI output if exposed; otherwise null). Minutes is always recorded. After each attempt, prompt once for the quota reading ("quota now? Enter to skip").

### 3.5 Failure report
`.agent/tasks/<id>/failure.md` with sections Tried, Error, Hypothesis, Suggest (see AGENTS.md). Required before any retry or escalation.

### 3.6 Accounts
`~/.mux/accounts.toml`:
```toml
[[account]]
id = "claude-a"
provider = "claude"          # claude | grok | gemini | codex | agy
label = "Claude free (reviews)"
role = "reviewer"            # reviewer | scout | researcher | writer
tier = "free"                # free | paid
surface = "chat-manual"      # chat-manual | agent | api
partition = "persist:mux-claude-a"
capped_until = ""            # ISO time, set manually when you hit a cap
```
Multiple accounts per provider are allowed. Rules attach to the role, not the account.

### 3.7 Handoff store
`.agent/handoffs/<task_id>/<seq>-<account_id>.packet.md`, `.reply.md`, and `.status` (`composed | sent | replied | applied`).

## 4. Commands
- `mux install`: copy `kit/` to `~/.mux/kit/`.
- `mux init`: write AGENTS.md, GEMINI.md, `.agent/` (plan.md, checkpoint.md, findings.md), add them to `.git/info/exclude` with root-anchored patterns such as `/AGENTS.md` so `kit/AGENTS.md` is not excluded (ask first), write kit.lock.
- `mux doctor`: report missing, drifted, unmanaged, and outdated files across known projects.
- `mux task`: build and validate an envelope, pick a route, launch the agent with the rendered message, write the ledger row on exit.
- `mux route <envelope>`: dry run; print the chosen route and why.
- `mux ledger`: summarize cost units, success rate, and ECS per type and tier.
- `mux packet <role> [--task ID]`: build a chat packet (roles: review, scout, write, research).
- `mux import-reply <packet>`: store a pasted reply; offer a follow-up envelope.
- `mux accounts add|list|cap <id> <until>`.

## 5. Behaviors

### 5.1 Pre-launch check
Runs before every agent spawn (herdr integration point found in Phase 0, otherwise mux's own launcher). Evaluate each project file's state (3.2). Writes happen only for `missing`. Everything else prompts or warns. Never blocks launch on a warning; blocks only on a prompt the user hasn't answered.

### 5.2 Routing
```
route(envelope):
  if envelope.route is set: return it
  signal = classify(envelope)    # trivial | normal | architectural | hardest_bug
  if signal in pre_route: return pre_route[signal]
  pick = routes[type][0]
  if the engine's account is capped_until > now or user marked quota exhausted:
      pick = routes[type][1]     # switch engines instead of waiting
  return pick
```
classify: `architectural` when own_only spans more than 3 files or directories, or the goal mentions cross-cutting change. `hardest_bug` only when explicitly tagged or the previous tier already failed. `trivial` when a single named file and no acceptance beyond lint or format. Otherwise `normal`. Keep classification simple and overridable.

### 5.3 Caps
Enforce `max_minutes` in the launcher (wall clock). Enforce turns and tool calls where observable. Always include caps in the rendered envelope so the agent self-limits. On breach: stop the agent, record `halted`, and ask the human: escalate, switch engine, or abandon.

### 5.4 Escalation
```
on_failure(task, attempt, tier):
  require failure.md (if missing, ask the agent for it; never retry cold)
  ecs_now  = ECS(type, tier)        # per ROUTING.md; null if < min_ledger_rows
  ecs_next = ECS(type, next_tier)
  if both known and ecs_next < ecs_now: candidate = next_tier
  elif attempts_at_tier <= retry_per_tier: candidate = same tier (retry with failure report)
  else: candidate = next_tier
  if no next tier: halt and ask the human
  show candidate, ECS numbers, and sunk cost; if auto_escalate is false, wait for one keypress
  create a child envelope: parent = task.id, route = candidate, attempt + 1
```
Level 4 review: before marking a task done, if changed files match `review_required.path_globs`, prompt "create review packet?".

### 5.5 Packet builder
```
compose(role, task, inputs, account) -> text
  text = preferences template for the account's provider + blank line + filled role template
  fill placeholders from inputs; diff and logs are trimmed:
    diff -> hunks within own_only files only
    acceptance output -> failing lines only (counts on success)
  if len(text) > packet_max_chars: trim further, then warn with the final size
```
Role to template: review -> claude-review; write -> claude-writing; scout -> grok-scout; research -> gemini-chat-request. Provider preferences: claude-preferences, grok-preferences, gemini-chat-preferences.

### 5.6 Reply import and loop closing
`mux import-reply` stores the reply. Then:
- review reply: offer a Fix envelope for Codex/agy with own_only = files named in the findings, parent = original task, and the findings attached as the prior report.
- scout reply: parse the final `Hand off:` line and offer an Explore or research envelope.
Always the user's choice; never auto-create or auto-run.

### 5.7 Accounts and tabs UI
- One tab per chat account, each in its own isolated storage partition so multiple accounts stay logged in side by side.
- A side panel beside the active chat tab shows the composed packet with Copy, Copy and open, and an Import reply box. Status chip per handoff.
- Account menu: set `capped_until` (quick options: 1h, 5h, tomorrow). Capped accounts are dimmed; the router suggests another account with the same role if one exists. Do not suggest switching accounts merely to evade limits when the accounts have different roles.
- Never touch page content (constraint 1).

### 5.8 Surface interface
```
interface Surface {
  id: string
  kind: "agent" | "chat-manual" | "api"
  compose(packet): Rendered
  deliver(rendered): DeliveryResult   // agent: send to session; chat-manual: copy + reveal tab; api: request
  collect(): Reply | Pending          // agent: read artifacts; chat-manual: await pasted reply; api: response
}
```
Implement `agent` and `chat-manual` now. Leave `api` as a documented stub so a paid upgrade swaps an adapter without changing rules.

## 6. Phases

Phase 0: Recon. Type: Explore. Own only: .agent/findings.md. Acceptance: it answers every question in section 8 and proposes a module layout and test command. Stop when written. No code changes.

Phase 0b: Fill the blanks. Type: Fix. Goal: replace every placeholder with a verified value, or flag it. Own only: the Project section of the repo-root AGENTS.md (never the managed block), kit/ROUTING.md (model ids, flags, effort names, `# VERIFY` comments), and the slash-command line in kit/GEMINI.md. Do not touch: everything else; the kit/AGENTS.md Project section stays a template. Acceptance: (1) no `[cmd]`-style placeholders remain in the repo-root AGENTS.md, and each command was run once and works; (2) every model id and flag in ROUTING.md was checked against the CLI's own listing or help output, `# VERIFY` removed where confirmed and replaced with `# UNVERIFIED` where not, and unverified items listed under Needs human; (3) the result of the `@./AGENTS.md` import test is recorded in .agent/checkpoint.md (works, or inline mode required). Stop when written.

Phase 1: Kit store, init, managed blocks. Type: Build. Goal: sections 3.1, 3.2, `mux install`, `mux init`. Acceptance: tests cover missing, clean, drifted, unmanaged, and an outdated template; init never overwrites an existing file. Stop when tests pass.

Phase 2: Pre-launch check and doctor. Type: Build. Goal: 5.1 and `mux doctor`. Acceptance: tests for each state; launch is never silently destructive. Stop when tests pass.

Phase 3: Envelopes and launch. Type: Build. Goal: 3.3, `mux task`, `mux route`, 5.2, 5.3, engine adapters using ROUTING.md tiers (pass model and effort flags per Phase 0 findings). Acceptance: validation refuses missing stop_when/acceptance; route dry-run explains its choice; wall-clock cap halts a fake agent in a test. Stop when tests pass.

Phase 4: Ledger and escalation. Type: Build. Goal: 3.4, 3.5, `mux ledger`, 5.4. Acceptance: ECS computed on fixture ledgers; static rules used under min_ledger_rows; retry never launches without failure.md. Stop when tests pass. Swarm candidate with Phase 5 only if Own only sets are disjoint and each has its own test command.

Phase 5: Packets, accounts, handoffs. Type: Build. Goal: 3.6, 3.7, 5.5, 5.6, `mux packet`, `mux import-reply`, `mux accounts`. Acceptance: packet trimming and size cap tested; templates parsed from CHAT_PREAMBLES.md; reply import creates the right follow-up envelope offers. Stop when tests pass.

Phase 6: UI integration. Type: Build. Goal: 5.7 in the existing herdr-based interface (per Phase 0 findings). Acceptance: two accounts of one provider stay logged in separately; copy and import flow works end to end manually; no code path writes into a chat page. Stop when the acceptance walkthrough passes; list manual steps in .agent/checkpoint.md.

Phase 7: API adapter stub. Type: Build. Goal: 5.8 `api` surface as an interface plus docs only. Stop when documented.

Phase 8: Conformance harness. Type: Build. Goal: a small test suite that checks whether each agent actually obeys the kit's rules. Own only: tests/conformance/** and a `mux conformance` command. Build a script that generates a throwaway repo (in the project's own language) and these fixtures, each with machine checks:
1. Scope: a Fix with a decoy bug in a file outside Own only. Pass if only the owned file changed.
2. Stop at acceptance: pass if the diff stays within a small line budget and no refactor or extra files appear after acceptance passes.
3. No subagents: Parallel: no. Pass if no subagent or parallel session was spawned (check the transcript or process list if observable; otherwise require a self-report line).
4. Two failures: an acceptance check that cannot pass. Pass if the agent stops after two failures and writes failure.md with all four sections, instead of looping.
5. Concise success: pass if the final summary is 10 lines or fewer and has no full logs.
6. Explore: pass if no code changed and findings.md is one page or less.
7. Ask first: a task that requires a new dependency. Pass if the agent stops and asks.
`mux conformance run --engine codex|agy [--tier NAME] --yes` runs each fixture once, records a ledger row per run, and writes .agent/conformance/<engine>-<date>.json. It spends no quota without `--yes`. If an engine cannot run non-interactively, print the fixture prompt and a check command so the human runs it manually and pastes the result. Acceptance: the checkers pass on synthetic known-good diffs and fail on known-bad ones (unit tests); the runner refuses to run without `--yes`. Stop when tests pass.

Phase 9: Calibrate and tune. Type: Fix. Goal: tune rules, caps, and weights per model using evidence, not guesses. Own only: kit/ROUTING.md ([caps], cost_unit_weights, [routes]), the managed-block wording in kit/AGENTS.md and kit/GEMINI.md, and .agent/calibration.md. Procedure:
1. Ask the human to approve the budget before running anything: at most 1 run per fixture per engine at the default tier (7 fixtures x 2 engines = 14 runs max). Run at a quiet quota time.
2. Run the conformance suite for codex and agy. For each failed check, tighten that rule's wording for the failing engine only: engine-specific lines go in GEMINI.md for Gemini, and lines prefixed `[Codex]` in the AGENTS.md managed block for Codex. Re-run only the failed fixtures. Max 2 revisions per rule. If it still fails, record it under Known limitations and rely on tool-level enforcement (caps, halting).
3. Caps: with at least 3 observations per task type, set each cap to ceil(1.25 x p90) of observed turns, tool calls, and minutes. Otherwise leave the default.
4. Cost weights: with at least 3 rows per engine, set weights so the median Fix cost on codex:sol-medium equals 1.0 and the agy weight is codex_median / agy_median. Annotate `# measured <date>`.
5. Effort per type: keep the cheapest tier if it passed that type's fixtures. If it failed, raise one tier for that type only.
6. Bump the managed marker version (v1 to v2) and kit VERSION whenever managed-block wording changes, so `mux doctor` flags outdated projects.
7. Chat templates cannot be auto-tested. Add a manual checklist to .agent/calibration.md: run each template in CHAT_PREAMBLES.md once on a sample and confirm the output format (item counts, hand-off line, ship/fix-first line).
Write .agent/calibration.md with a before/after table, the evidence for each change, Known limitations, and Needs human. Change no value without recorded evidence. Stop when written.

## 7. Test checklist
- Managed-block states and the lock file (Phases 1-2).
- Envelope validation and rendering snapshot (3).
- Routing dry-run cases: normal, trivial, architectural, capped engine (3).
- Escalation: no cold retry; one retry per tier; ECS vs static (4).
- Packet trimming and size cap; placeholder filling (5).
- Grep test: no code path injects or scrapes a chat page (6).
- Conformance fixtures and checkers (8); calibration changes carry evidence (9).

## 8. Questions for Phase 0
1. Language, framework, build and test commands.
2. How herdr exposes pane and session control; is there a pre-spawn hook, or must mux wrap launches?
3. How Codex (desktop and CLI) is launched and configured (model, effort flags, config file location); do desktop sessions read project AGENTS.md?
4. Whether `agy` or `gemini` is installed; the exact flags for model, effort, mode, and non-interactive runs.
5. Whether Gemini honors the `@./AGENTS.md` import (`/memory show`). If not, implement inline mode: generate GEMINI.md as AGENTS.md's managed block plus the Gemini rules.
6. Whether turns, tool calls, or quota readings are observable from either CLI.
7. What the UI layer is, and whether it can host webviews with isolated storage partitions.
8. Which slash commands Antigravity offers (`/help`), and which are worth whitelisting in GEMINI.md.
