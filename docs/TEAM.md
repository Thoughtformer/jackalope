# Starter Team Template & Delegation Protocol

A lightweight, role-based team setup shipped with J.A.C.K.A.L.O.P.E. Fresh installs automatically seed three roles and one workflow into **Library** (without overwriting user edits), and `mux init` writes the matching team rules into `AGENTS.md`.

## Roles

Keep each role's always-on skill set empty or minimal—every skill consumes context on every turn.

| Role | May do | May not do | Output cap |
|---|---|---|---|
| **Planner / Checker** | Read code, plan tasks, write `.agent/tasks/<id>.md`, run read-only checks, inspect `.agent/results/<id>.md` + `git diff --stat`, make tiny fixes (<= 10 lines) | Implement full features or multi-file changes directly | Task spec <= 30 lines; fix notes <= 10 lines |
| **Builder** | Edit only inside `owned_paths` on its own branch/worktree, run the verify command, write `.agent/results/<id>.md` | Edit outside `owned_paths`, expand scope, spawn subagents unless told, or merge to `main` | Result file <= 15 lines (no transcripts) |
| **Reviewer** | Read diffs, task specs, result files, and test output; check acceptance criteria | Edit code, modify branches, or run destructive commands | Ranked findings, max 8 items (<= 20 lines) |

## Workflow: Plan > Build > Verify > Review

Seeded into **Library → Workflows** as `plan-build-verify-review.md` (`format: jackalope-steps-v2`). Steps are task-based (`architecture` -> `implementation` -> `testing` -> `review`) with no hard-coded agent names, so `allocation.toml` routes each step to whichever agents you have configured.

1. **Plan** (`read-only`): write `.agent/tasks/<id>.md` with acceptance criteria and owned paths.
2. **Build** (`workspace`, isolated worktree): implement inside `owned_paths` and write `.agent/results/<id>.md`.
3. **Verify** (`read-only`): run the project's `verify_command`; block merge if it fails.
4. **Review** (`read-only`): check the diff against acceptance criteria; merge only if Verify passed.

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
```markdown
# Result <id>
- Changed: `src/foo.mjs` (+18/-4), `test/foo.test.mjs` (+24/-0)
- Verify: `node --test test/foo.test.mjs` -> 4 pass, 0 fail
- Open issues: none
```

### 3. Planner checks cheaply
- Read `.agent/results/<id>.md` and run `git diff --stat` (inspect specific hunks only if needed).
- Accept and hand off to Reviewer/merge, or send back a short fix note (<= 10 lines).

## Cross-Pane Delivery

### With `hc` (herdr-core)
If `hc` is installed, the Planner can launch and message a Builder pane directly:

```sh
# Start an interactive builder in the background (pass --no-daemon for Codex)
hc run --bg --name builder-1 --cwd /path/to/worktree codex --no-daemon "Read .agent/tasks/<id>.md and implement it within owned_paths. Write .agent/results/<id>.md (max 15 lines), then report with: hc send $HC_TERMINAL_ID 'Done: .agent/results/<id>.md'"

# Wait without polling or sleeping
hc wait builder-1
# Or wait for all child panes:
hc wait --children all

# Send a follow-up fix note or inspect recent output if needed
hc send builder-1 "Fix the failing assertion in test/foo.test.mjs and re-run verify."
hc read --lines 100 builder-1
```

### Without `hc` (file-based / Jackalope handoff)
- Leave `.agent/tasks/<id>.md` in the workspace and tell the user to run the Builder pane (or use Jackalope's handoff checkpoint / chat packet for manual web chats).
- Rule files are delivered per agent manifest (`native` for Codex/Antigravity, `file` for custom `rulesFile` manifests, `prompt` reminder for agents probed with `rulesDelivery: "prompt"` such as Claude Code).

## Usage-Saving Rules

- **Planner never implements** beyond tiny fixes (<= 10 lines); delegate real coding to Builders.
- **Builders return short results** (<= 15 lines in `.agent/results/<id>.md`), never full transcripts.
- **Keep `AGENTS.md` / `CLAUDE.md` short** and always-on skills minimal.
- **Run `/clear` between tasks** (or start a fresh session) so stale context does not burn quota.
- **Communication rule**: Reply to the user tersely. When writing a task or prompt for another agent, write it in full clear sentences.
