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
<!-- /mux:managed -->

## Project (edit freely; mux never overwrites below this line)
### Commands
- install: none (zero npm dependencies; Node >= 24)
- test (targeted, single file or package): `node --test test/<file>.test.mjs`
- test (full): `npm test`
- baseline: `npm run check:baseline`
- ui proof: `npm run test:ui`
- start: `npm start`
- typecheck: CI-only (`tsc --noEmit --allowJs` on `// @ts-check` modules)
- lint: none
- build: `pwsh -NoProfile -File desktop/build.ps1`

### Project boundaries
- Never edit: `.env*`, `public/vendor/`, or files outside `Own only` unless asked.

### Notes
Node >= 24 ESM with zero npm dependencies (`node:test`). Windows-first; use `path.join` and quote paths with spaces. See `docs/DECISIONS.md` for architecture overrides.
