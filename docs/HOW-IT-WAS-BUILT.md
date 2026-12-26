# How J.A.C.K.A.L.O.P.E. Was Built

J.A.C.K.A.L.O.P.E. — a local **meta-harness** (control room) that runs, coordinates, and checks AI coding agent harnesses — was designed and directed by **Aaron Spoonts**, with AI coding agents (Claude Code, Codex, and Antigravity) doing much of the implementation under explicit specifications, code review, and automated test gates. Every feature started from a concrete user problem, went through a scoped plan and pull request, and had to pass automated checks before merging to `main`.

## Meta-Harness Workflow & Honest Limits

- **Dogfooded engineering loop (on `main`, coming after `v0.3.2`):** Tasks flow through role charters (Orchestrator, Planner, Builder, Explorer, Reviewer) with explicit `owned_paths`, targeted verify commands, independent review, and a local evidence gate (`jackalope gate`).
- **Advisory guardrails, not a sandbox:** Merge/commit checks and `jackalope gate` are advisory safety nets backed by local, self-reported records; no git hooks are installed, so the gate cannot stop an agent from running `git` itself.
- **Skill packs:** Third-party packs (`mattpocock/skills`, MIT) are vetted for popularity, license, and hooks (not a security audit). Our own eight-skill suite lives at [Thoughtformer/jackalope-skills](https://github.com/Thoughtformer/jackalope-skills) with published evaluation notes in [evals/RESULTS.md](https://github.com/Thoughtformer/jackalope-skills/blob/main/evals/RESULTS.md).

## How It Was Verified

- **Split CI (`linux-core` + sharded `windows`):** Pull requests run OS-independent syntax checks, `tsc --noEmit` over the typed `public/*.mjs` modules, and core tests on Linux alongside desktop compilation, headless Edge UI proof, and sharded `node:test` suites on Windows.
- **Regression and safety guard tests:** Static tests enforce `windowsHide: true` on every child-process spawn, block permission-bypass flags and credential-path reads in benchmark code, verify `package.json` as the single version source of truth, and check that `docs/GUIDE.md`, `docs/WELCOME.md`, `docs/AGENT-HANDBOOK.md`, and `README.md` match live paths, scripts, and UI labels.
- **Clean-machine testing in Windows Sandbox:** A repeatable Windows Sandbox test kit (`test/clean-machine/`, `desktop/make-clean-machine-test.ps1`) verifies the release ZIP on a fresh Windows environment with no pre-installed Node.js or Git.
- **Console-flash root-cause fix:** Launch console flashes were traced to headless provider probes triggering auto-updater child processes without `CREATE_NO_WINDOW`; the fix disables updater spawns during probes, redirects hidden stdio, and ships a repeatable check (`desktop/verify-no-console-flash.ps1`) plus static regression guards.
- **Blind-scored benchmark harness:** Routing ratings are backed by a zero-dependency benchmark harness (`scripts/benchmark/`) that runs agents in fresh throwaway Git repos with a preflight gate, hidden acceptance tests, anonymized multi-judge rotation (never self-scoring), and confirmation-gated `allocation.toml` updates.

## Key Engineering Decisions

- **Loopback server with per-launch token:** `src/server.mjs` binds only to `127.0.0.1` and bootstraps an `HttpOnly; SameSite=Strict` session cookie (plus `X-Jackalope-Token` header) with Host/Origin checks and CSP.
- **Zero runtime npm dependencies:** Both `src/` and `public/` rely solely on Node.js >= 24 built-ins and native browser ESM, keeping installs small, auditable, and free of third-party package drift.
- **Pinned bundled Node.js with SHA-256 verification:** The Windows release ZIP ships a pinned Node.js 24 LTS runtime verified against `desktop/node-runtime.json` at package time (`desktop/node-runtime-verify.ps1`), so users do not need to install Node.js separately.
- **Git optional at startup:** Jackalope starts cleanly on machines without Git, explains which Git-dependent features are paused, and offers one-click Git installation without requiring a restart.
