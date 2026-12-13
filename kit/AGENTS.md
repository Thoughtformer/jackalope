# AGENTS.md
<!-- mux:managed v1 -->
## Task envelope
If a task envelope is given (Type, Goal, Own only, Do not touch, Acceptance, Stop when, Caps, Parallel, Swarm), follow it exactly. Type is one of Build, Fix, Explore, Review.
- Build / Fix: stop when every Acceptance check passes.
- Explore: write findings (one page max) to .agent/findings.md, change no code, then stop.
- Review: return a ranked findings list (max 8), change no code, then stop.

## Working rules
- Make the smallest change that fully solves the task. No extra abstractions, fallbacks, defensive guards, refactors, or features unless strictly required. Only the envelope can waive this (for example: Refactor allowed: [scope]).
- Touch only files named in Own only. If others need changes, stop and say which and why.
- Do not explore the repo broadly. Start from the named files; use rg to find callers.
- Prefer dedicated read, search, and patch tools over shell. Batch independent reads.
- Run targeted tests, not the full suite, unless told. On success report pass/fail counts only; show full logs only on failure.
- Run the Acceptance checks before declaring done. Then stop and summarize the diff in 10 lines or fewer. Do not keep improving.
- Do not spawn subagents or parallel agents unless the envelope says Parallel: yes or Swarm: yes.
- Respect Caps (max turns, tool calls, minutes). On reaching a cap, stop and write a failure report.

## Always ask first
Destructive commands (rm -rf, git reset --hard, force push, DB drops), new dependencies, expanding scope, security-sensitive changes, anything that spends money.

## Failure report
If the same check fails twice, or a cap is hit, stop and write .agent/tasks/<id>/failure.md:
- Tried: what you did, in order (short)
- Error: exact text of the last failure
- Hypothesis: your best guess at the cause
- Suggest: one next step
Do not loop or retry beyond this.

## Sessions
- Plan in one session (write .agent/plan.md); implement in a fresh session that reads it.
- At a phase boundary write .agent/checkpoint.md: diff summary, verified facts, next action.

## Team & delegation
- Roles: **Planner/Checker** (plans tasks, checks results, tiny fixes <= 10 lines only; never implements features), **Builder** (implements inside `owned_paths` on its own branch/worktree), **Reviewer** (read-only diff check against acceptance criteria, max 8 findings). Keep always-on skills minimal.
- Delegation protocol: Planner writes `.agent/tasks/<id>.md` (goal, acceptance criteria, owned paths, verify command, max effort/size, branch name). Builder edits only inside `owned_paths` and writes `.agent/results/<id>.md` (<= 15 lines: what changed, test result, open issues). Planner reads only `.agent/results/<id>.md` and `git diff --stat` (plus specific hunks if needed), then accepts or sends a short fix note.
- Delivery: if `hc` (herdr-core) is available, start/message builders with `hc run --bg`, `hc send`, `hc wait`, `hc read` (see `docs/TEAM.md`); otherwise leave `.agent/tasks/<id>.md` and let the user or Jackalope handoff trigger the builder.
- Communication: Reply to the user tersely. When writing a task or prompt for another agent, write it in full clear sentences.
<!-- /mux:managed -->

## Project (edit freely; mux never overwrites below this line)
### Commands
- install: [cmd]
- test (targeted, single file or package): [cmd]
- typecheck: [cmd]
- lint: [cmd]
- build: [cmd]

### File ownership (jackalope.toml owned_paths)
- Builder owned paths: [configure `owned_paths` in `jackalope.toml`]

### Project boundaries
- Never edit: [lockfiles, generated/, .env*, migrations unless asked]

### Notes
- J.A.C.K.A.L.O.P.E. user & agent reference: `docs/GUIDE.md` (run `jackalope guide` for the install path); team workflow: `docs/TEAM.md`.
