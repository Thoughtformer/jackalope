# Starter Team Template & Delegation Protocol

J.A.C.K.A.L.O.P.E. acts as a local **meta-harness** — each CLI agent (Claude Code, Codex, Antigravity, Gemini CLI, Grok) is a harness around a model, and Jackalope coordinates those harnesses with shared role charters, workflows, and local checks. Fresh installs automatically seed roles and workflows into **Library** (without overwriting user edits), and `mux init` (or in-app project setup) writes the matching team rules into `AGENTS.md`.

> **Note:** The Engineering loop, `jackalope gate`, and two-pack skill setup (`mattpocock/skills` + `Thoughtformer/jackalope-skills`) ship from `v0.4.0`.

## Roles

Keep each role's always-on skill set empty or minimal—every skill consumes context on every turn.

| Role | May do | May not do | Output cap |
|---|---|---|---|
| **Planner / Checker** | Read code, create task branches, write the plan and `.agent/tasks/<id>.md`, run read-only checks, inspect `.agent/results/<id>.md` + `git diff --stat`, stage/commit owned files with attribution trailers after review & verify, make tiny fixes (<= 10 lines) | Implement full features or multi-file changes directly | Task spec <= 30 lines; fix notes <= 10 lines |
| **Explorer** | Answer codebase questions, research, propose wide refactors, write docs; edit only inside its `owned_paths` when assigned a docs/refactor task | Run any git write command (`switch`, `checkout -b`, `add`, `commit`, `merge`, `reset`, `stash`), edit outside `owned_paths`, or overlap Builder's `owned_paths` | Findings <= 1 page; result file <= 15 lines |
| **Builder** | Implement well-specified features, bugfixes, and tests inside `owned_paths`, run verify, write `.agent/results/<id>.md` | Run any git write command (`switch`, `checkout -b`, `add`, `commit`, `merge`, `reset`, `stash`), edit outside `owned_paths`, expand scope, or spawn subagents unless told | Result file <= 15 lines (no transcripts) |
| **Reviewer** | Independently read diffs, task specs, result files, and test output; check acceptance criteria (resolves to a different agent than Builder when >= 2 agents are configured) | Edit code, modify branches, or run destructive commands | Ranked findings, max 8 items (<= 20 lines) |

## Switch and occupations
Project team and the Dogies sidebar share a sliding **Orchestration** switch (`[team] enabled`, per project, default on; disabled while saving, restores real state on failure). Off stops role preambles (including queued ones), muster, role send, `teamSync`, `workflow.start`, and live `mux task` (`--dry-run` still reports), holds queued workflow jobs without cancelling them, and makes `jackalope gate` report `not checked` (exit 2). Running jobs, user chat, single jobs, `terminalInput`, and other projects keep working; already-briefed sessions keep their instructions until restarted. Every role holds several professional occupations (see its charter) and works as that team.

## Automatic briefing
The Orchestrator needs no setup prompt. Charters and the roster are written before its terminal launches, the rule files point it to its charter, and its first typed message carries its standing orders. Library assignments are saved to the project.

## Muster
Starting a project: open one terminal per agent, then Project team: Use recommended team, Save, Muster team. Tell the Orchestrator `muster`. It reads `.agent/muster.md`, confirms each agent with `hc read`, sends each a brief of 10 lines or fewer, and reports who is ready. It does not start work.

Lean mode: every charter ends with the lean block. Only the Orchestrator or the user can waive a limit, by naming it on a `Lean waivers:` line in the task file. No other source can.

## Workflow: Engineering loop (`engineering-loop`)

Default for newly created starter `jackalope.toml` files; existing projects with a `jackalope.toml`, Orchestration on, and no `workflow` key are offered a one-time non-blocking upgrade banner when opened (Accept writes `workflow = "engineering-loop"`, prepares `.agent/workflow.md`, and updates unmodified managed blocks with backup; Decline writes `plan-build-verify-review`; dismiss writes nothing; roll back anytime in **Project team**).

- **Paths:** Full (`Align > [Explore] > [Prototype+handoff] > Spec > Tickets > Build > Verify > Review > Learn > Accept`) or small fully specified (`Scope > Build > Verify > Review > Learn > Accept`). Any skipped stage needs a written reason; any `done` stage needs evidence detail.
- **Task file & gate:** Add `Path: full|small`, `Builder: <agent>`, `Blocked by: <ids>`, `Owned paths: <paths>`, and `Stage: <name> | done|skipped | <evidence or reason>` to `.agent/tasks/<id>.md`, plus a learning line in `.agent/learnings.md` (`none` allowed). Run `jackalope gate verify <id>`, `jackalope gate review <id> --by <agent> --standards pass|fail --spec pass|fail`, `jackalope gate approve <id> spec|tickets` (interactive confirmation, or via the **Tasks** dialog), and `jackalope gate <id>` before committing.
- **Limits & Sandcastle:** Guardrails are advisory: the gate does not install git hooks and cannot stop raw `git commit` or `hc`; agent IDs and gate/activity records are local and self-reported (forgeable by any local process). Sandcastle is optional and not integrated.
- **Skill packs:** Setup can optionally install [mattpocock/skills](https://github.com/mattpocock/skills) (third-party, MIT — vetted for popularity, license, and hooks, not a security audit) and the eight-skill [Thoughtformer/jackalope-skills](https://github.com/Thoughtformer/jackalope-skills) suite (see [evals/RESULTS.md](https://github.com/Thoughtformer/jackalope-skills/blob/main/evals/RESULTS.md) for test results).

## Workflow: Plan > Explore > Build > Verify > Review > Accept

Seeded into **Library → Workflows** as `plan-build-verify-review.md` (`format: jackalope-steps-v2`, `version: 2`). Steps are task-based (`architecture` -> `analysis` -> `implementation` -> `testing` -> `review` -> `architecture`) with no hard-coded agent names, so `allocation.toml` routes each step to whichever agents you have configured. Whenever at least two agents are available, the Reviewer resolves to a different agent than the Builder (no self-review); with one agent all roles resolve to it. Unmodified seeded copies upgrade in place; edited copies are left untouched and the new version is added alongside them as `Recommended v2: ...`.

1. **Plan** (`read-only`, Planner): write the plan and `.agent/tasks/<id>.md` with acceptance criteria, owned paths, and any codebase questions.
2. **Explore** (`read-only`, Explorer): answer codebase questions, research, and propose wide refactors or docs when the plan asks questions.
3. **Build** (`workspace`, Builder + optional parallel Explorer on separate owned paths): implement inside `owned_paths` and write `.agent/results/<id>.md`.
4. **Verify** (`read-only`): run the project's `verify_command`; block merge if it fails.
5. **Review** (`read-only`, independent Reviewer): check the diff against acceptance criteria.
6. **Accept** (`read-only`, Planner): perform final acceptance check; approve merge only if Verify passed.

## File-Based Delegation Protocol

Works with any mix of CLI agents, with or without `hc` (herdr-core).

### 1. Planner writes `.agent/tasks/<id>.md`
```markdown
# Task <id>
- Goal: <one clear sentence>
- Acceptance criteria:
  - <check 1>
  - <check 2>
- Owned paths: `src/foo.mjs`, `test/foo.test.mjs`
- Verify command: `node --test test/foo.test.mjs`
- Max effort/size: <= 100 changed lines, <= 15 turns
- Branch: `feat/<id>`
```

### 2. Builder implements and writes `.agent/results/<id>.md` (<= 15 lines)
A Builder receiving `.agent/tasks/<id>.md` from the Planner counts as already planned and implements directly inside `owned_paths` (plan-first still applies when there is no task file). Builders and Explorers **never** run git write commands (`switch`, `checkout -b`, `add`, `commit`, `merge`, `reset`, `stash`) — the Planner creates the branch before delegating and commits owned files after review and verification pass.
```markdown
# Result <id>
- Changed: `src/foo.mjs` (+18/-4), `test/foo.test.mjs` (+24/-0)
- Verify: `node --test test/foo.test.mjs` -> 4 pass, 0 fail
- Open issues: none
- prompts: none
```

### 3. Planner checks cheaply and commits owned paths
- Read `.agent/results/<id>.md` and run `git diff --stat` (inspect specific hunks only if needed).
- After Reviewer accepts and verification passes, stage **only** files inside the task's `owned_paths` and commit with attribution trailers:
  ```text
  Agent: <builder agent id>
  Committed-by: <planner agent id>
  Reviewed-by-agent: <reviewer id>
  ```
- Otherwise send back a short fix note (<= 10 lines).

## What Stays Local
`.agent/` (task specs and result notes) and `.jackalope/` (local settings and the activity record) are scratch and local by design and are excluded from git; the work itself is committed by the Planner.

## Cross-Pane Delivery (Visible Terminals Only)

### With `hc` (herdr-core)
Every agent works in its own visible terminal tab in the project folder, named `<project>-<agent>`. The Planner **never** starts hidden background sessions with `hc run --bg`.

```sh
# 1. Find the target agent's visible terminal (by name or matching cwd + agent)
hc ls

# 2. If the target terminal is missing, print this exact marker line and STOP:
#    NEEDS PANE: <agent>
#    Jackalope detects it, marks the Planner as Needs you, and offers to open the tab.

# 3. Delegate to the visible terminal
jackalope tell myproj-codex "Read .agent/tasks/<id>.md and implement it within owned_paths. Write .agent/results/<id>.md (max 15 lines, include prompts:). Do not run git write commands."
#    Messages over 500 characters or with line breaks are saved under the sender's
#    .agent/messages/ and sent as a file reference. Use --cwd to choose that folder.
#    Tell removes its own message files after seven days.

#    It checks the pane, sends, and confirms the agent started. Add --wait to get the answer too.

# 4. Act only on a problem it reports:
#    not-started: STOP and tell the user. Enter was already pressed if the note was left unsent.
#      Without jackalope tell: hc send, hc read myproj-codex, and if the note is still in the input box,
#      hc keys myproj-codex enter and read again. After two attempts, STOP and tell the user.
#    needs-you: STOP and tell the user to answer the prompt.
# Never approve prompts yourself and never use `hc send --force`.

# 5. Wait without polling or sleeping
hc wait myproj-codex
```

## Activity Record
Per project, Jackalope appends observable events to `.jackalope/activity.jsonl` (git-ignored): terminal opened/closed, approval mode changes, workflow starts, task handoffs, results received, needs-you prompts shown/answered (event only, never prompt text or typed answers), owned-path file changes from git status snapshots, and commits carrying the `Agent: <id>` trailer.
Jackalope does **not** record prompts, replies, secrets, file contents, or individual tool calls inside an agent unless that agent offers hooks. For live detail, watch each agent's visible terminal tab and scrollback.

### Without `hc` (file-based / Jackalope handoff)
- Leave `.agent/tasks/<id>.md` in the workspace and tell the user to run the Builder pane (or use Jackalope's handoff checkpoint / chat packet for manual web chats).
- Rule files are delivered per agent manifest (`native` for Codex/Antigravity, `file` for custom `rulesFile` manifests, `prompt` reminder for agents probed with `rulesDelivery: "prompt"` such as Claude Code).

## Usage-Saving Rules

- **Planner never implements** beyond tiny fixes (<= 10 lines); delegate real coding to Builders.
- **Builders return short results** (<= 15 lines in `.agent/results/<id>.md`), never full transcripts.
- **Keep `AGENTS.md` / `CLAUDE.md` short** and always-on skills minimal.
- **Run `/clear` between tasks** (or start a fresh session) so stale context does not burn quota.
- **Communication rule**: Reply to the user tersely. When writing a task or prompt for another agent, write it in full clear sentences.

## Routing backups, restore, and explanation

- Every write to `~/.mux/allocation.toml` (or other config files backed up via `backupConfigFile`) writes a timestamped `.bak-YYYYMMDD-HHMMSS` copy atomically first and keeps the last 20 backups.
- Use **Restore previous** in the Routing controls to pick a dated backup and restore it after confirmation (logged to the project's Activity record as `config.restored`; the current file is backed up first).
- Click the **`i`** info button next to Routing for a live plain-language summary of how Jackalope chooses a helper (explicit assignments first, then roles/provisional ratings, then availability and remaining usage), and inspect each routed task's **`Why:`** line in the Activity dialog.

## Measuring your agents

To test Claude Code, Codex, and Antigravity on your task types and replace provisional ratings with measured ones, use the benchmark harness (`scripts/benchmark/run.mjs`, `scripts/benchmark/score.mjs`, `scripts/benchmark/report.mjs`) with timeouts, budget caps, blind scoring, and backup-protected `--apply`. See [docs/BENCHMARK.md](BENCHMARK.md).
