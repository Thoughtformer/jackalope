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
- Task-file rule: a Builder whose work comes from a task file `.agent/tasks/<id>.md` written by the Planner counts as planned and implements directly inside its `owned_paths`. Plan-first still applies when there is no task file.
- At a phase boundary write .agent/checkpoint.md: diff summary, verified facts, next action.

## Team & delegation
- Roles: **Planner/Checker** (plans tasks, writes acceptance criteria & `owned_paths`, does final acceptance check, tiny fixes <= 10 lines only; never implements features), **Explorer** (answers codebase questions, researches, proposes wide refactors, writes docs; read-heavy, writes only inside its `owned_paths`), **Builder** (implements well-specified features, bugfixes, and tests inside `owned_paths` on its own branch/worktree), **Reviewer** (independent read-only diff review against acceptance criteria, max 8 findings; resolves to a different agent than Builder when >= 2 agents are configured). Keep always-on skills minimal.
- Flow: `Plan (Planner) > Explore (Explorer, when plan asks questions) > Build (Builder, plus Explorer in parallel for docs/refactor tasks on separate owned_paths) > Verify > Review (independent Reviewer) > Accept (Planner)`.
- Delegation protocol: Planner writes `.agent/tasks/<id>.md` (goal, acceptance criteria, owned paths, verify command, max effort/size, branch name). Builder edits only inside `owned_paths`, adds the git commit trailer `Agent: <id>` to commits, and writes `.agent/results/<id>.md` (<= 15 lines: what changed, test result, open issues, and `prompts:` listing any trust/permission prompt that appeared or `prompts: none`). Planner reads only `.agent/results/<id>.md` and `git diff --stat` (plus specific hunks if needed), then accepts or sends a short fix note.
- Visible terminals (`hc`): Every agent works in its own visible terminal in the project folder; NEVER start hidden background sessions with `hc run --bg`.
  1. Find the target agent's terminal with `hc ls` (by name `<project>-<agent>` or matching cwd + agent).
  2. If the target terminal does not exist, print one line `NEEDS PANE: <agent>` and STOP (Jackalope will prompt the user to open it).
  3. Delegate with `hc send <target> "<message>"`. If the sent note does not submit, press Enter via `hc keys <target> enter`.
  4. Always run `hc read <target>` after sending. If the builder shows a trust or permission prompt, STOP and tell the user to answer it — never approve prompts yourself and never use `hc send --force`.
  5. Wait for completion with `hc wait <target>` (never sleep-poll).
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
- Add project-specific conventions, environment notes, and constraints here.
