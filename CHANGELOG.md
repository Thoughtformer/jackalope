# Changelog

All notable changes to J.A.C.K.A.L.O.P.E. are documented in this file.

## [Unreleased]

### Fixed
- The context meter drops the old figure after a window is compacted or cleared, and shows "ctx reset" until the next reply.
- Alt+Z now zooms a terminal pane instead of blanking the workbench, and the zoom stays when the layout redraws.
- Changing or undoing a layout no longer leaves running terminals off screen. They move into the new layout.
- Closing the app saves conversations and closes their terminals, including when the window disappears without a clean close. A clean close now has 30 seconds to finish instead of being cut off.
- A terminal left over from an earlier window no longer makes new agent terminals fail to start in the limited shell; the new terminal takes the next free name.

### Changed
- The Tasks screen lists every task and result, grouped by what needs you, what is in progress and the day it finished, and updates when a result arrives. Its Skills section is gone.
- Usage bars are one solid color that shifts through the selected theme's colors as the usage runs out.

### Added
- Skipping setup now leaves a one-line next step: open an agent, or finish setup.
- Two skills, `uiux-recall` and `uiux-improve`: a private cross-project library of the design decisions that made things better, read before any new design.
- A new first run: four full-window questions (project, agents, web chats, layout), then the workbench opens already set up. The longer setup stays in Settings.
- Grok Build usage bars, read from `grok usage --json`.
- An optional **Scout** team role for live web and X research.
- A distinct sound for each agent and each alert (finished, needs attention, quota). Sounds are now on by default; a saved "off" stays off.
- A moving frame of theme-colored light on the terminal and Dogie of any agent that needs you, until you click or type there.
- A context window meter for Claude Code, Codex, Grok Build and Antigravity, with amber and red warning levels and **Compact** and **New session** buttons.
- The `scout` skill with a fixed source list and score collector, a model recommendation engine (not yet connected to the app) and a quote checker.

## [0.5.1] - 2026-12-26

### Added
- Four Jackalope skills, `blaze`, `tracker`, `showdown` and `campfire` (suite 0.3.0), adapted from mattpocock/skills and pstack (MIT) and used by engineering loop v4. Older copies of the pack are updated.
- [pstack](https://github.com/cursor/plugins/tree/main/pstack) as a third optional workflow skill pack (automatic for Claude Code, Codex and Antigravity).
- Engineering loop: shared principles, stricter review of risky changes, and repeated problems turned into checks. Unedited copies update in place.
- A skill guide (`.agent/skills.md`) placed in every team project and named in each agent's first message, saying which skill to use when and which only you can start. Press **Muster team** once to brief agents already open.
- Tick boxes for each skill pack in guided setup and in the offer to existing users, and `jackalope skills install <pack...>`.

### Changed
- The welcome screen and docs describe Jackalope as a meta-harness and CLI multiplexer and recommend the three workflow stacks.

## [0.5.0] - 2026-12-26

### Added
- One-click verified update download and restart confirmation for Windows ZIP desktop installs (`src/update-download.mjs`, `src/update-public-key.mjs`, `POST /api/update/download`, `POST /api/update/status`, **Update now** → **Restart to update** in the update dialog): verifies Ed25519 `SHA256SUMS.sig` and ZIP SHA-256 over HTTPS from allowlisted GitHub release hosts, enforces a 300 MB cap, deletes partial/failed files, and lists running jobs and open agent terminals before restarting. Starts with updates after `v0.5.0` (`v0.4.0` users update by hand or reinstall).

## [0.4.0] - 2026-12-26

### Added
- A distinct needs-you sound for each agent.
- 15 contrast-checked themes, including light ones; repaired color roles in the existing presets.
- **New project** option under Ranges `+` (alongside **Open existing**) to create a folder, register it as a Range, initialize Git version history, and run onboarding, with validation against path separators, `..`, reserved Windows names, trailing dots/spaces, and non-empty existing folders.
- Post-onboarding **next-step recommendation card** (`src/project-recommend.mjs`): read-only inspection recommending `trailhead`, `kindling`, `corral`, `backtrail`, or `tuneup` with agent invocation syntax and Dismiss (no auto-run).
- Skill setup now installs both **mattpocock/skills** and the **Jackalope skills suite** (`Thoughtformer/jackalope-skills`), installing only what each agent lacks and offering **"What's new: Jackalope skills"** once to existing users (versioned `skills-offer.json`).
- Local model agents **Ollama** and **LM Studio**, run through Codex.
- The team offer and **Use recommended team** now pick only agents installed on this machine.
- One-time offer to install the mattpocock skills for Claude Code, Codex, Antigravity, Grok Build and Gemini CLI, and `jackalope skills [install]`.
- One-agent teams can pass the evidence gate with a fresh-session review (`gate review --self`), shown as `(self-review)`.
- Existing projects without a team are now offered one along with the engineering loop.
- Engineering loop workflow (`engineering-loop`) and evidence gate:
  - Shipped `kit/workflows/engineering-loop.md` (default for new starter `jackalope.toml` files; non-blocking ask-once upgrade banner for eligible existing projects with backup, unmodified managed-block updates, edited-block preservation, and rollback via Project team) and `.agent/workflow.md` delivery with preamble/roster pointers.
  - Added `jackalope gate <id>`, `gate verify`, `gate approve` (interactive confirmation), and `gate review` (`src/gate.mjs`, `.jackalope/gate/<id>.json`) checking blockers, stage lines, `Builder:`, full-path approvals, current diff hash (`HEAD` + tracked diff + untracked owned files, excluding `.agent/`/`.jackalope/`), independent review, and `.agent/learnings.md`.
  - Added compact **Tasks** dialog (`public/stage-view.mjs`) beside the Orchestration switch for `engineering-loop` projects: read-only gate status, confirmed `spec`/`tickets` approval buttons, per-agent `mattpocock-skills` manifest version detection (`src/skill-status.mjs`), and user-only stage skill buttons (send to unblocked Claude planner pane; copy-only for Codex/Antigravity).
- Sliding **Orchestration** switch in the Dogies sidebar and Project team dialog (theme-tokenized pill track and knob, `forced-colors` support, pending-save disable and rollback on failure) and full Off contract (drops queued preambles and marks panes stale, blocks `workflow.start` and live `mux task`, holds queued workflow jobs without cancelling running jobs, skips prompted panes on re-enable, and makes `jackalope gate` report `not checked` with exit 2).
- Automatic orchestrator briefing: charters and the roster are written before an agent launches, `AGENTS.md`/`GEMINI.md` tell every agent to follow its charter from the first prompt, the launch message carries the Orchestrator's standing orders, and Library role assignments are saved to the project.
- Orchestration on/off switch at the top of Project team (per project, `[team] enabled`). Off sends no role instructions and disables muster; settings are kept.
- Muster: one click briefs every open agent and writes the team roster; the Orchestrator's `muster` command confirms readiness and reports.
- Role charters name the professional occupations each role holds, with deliverables and named methods.
- Role charters: every role (Orchestrator, Planner/Checker, Builder, Explorer, Reviewer) now has an expert charter with a mission, scope, step-by-step workflow, quality bar, output caps and escalation rules, plus one shared lean-execution block. Lean limits are lifted only when the Orchestrator or the user names a waiver in the task; the Orchestrator charter says when and how to grant one. Charters are copied into each project's own `.agent/roles/` folder when a role is assigned (never mixed between projects) and the agent is told to read it.
- Project team: an Orchestrator role, a backup agent per role that covers when the primary is unavailable or out of usage, and a "Use recommended team" button. New projects start with the recommended team written to `jackalope.toml`; it can be changed at any time.
- Role-aware model policy (`src/role-policy.mjs`): jobs delegated to a role get a model tier and effort from the role, priority, earlier failures and usage left.
- README showcase: demo GIF, "Why Jackalope", layout and colors, Windows install steps, and a portfolio entry (docs/PORTFOLIO-ENTRY.md).

### Changed
- Adding accounts from two windows at once no longer fails on Windows when the lock file is mid-delete (retries on EPERM/EACCES/EBUSY).
- Swarm runs get a tool-call and turn allowance for each worker, and the swarm prompt no longer asks the coordinator to run the verify command (Jackalope runs it afterwards).
- The Library "R" button now delivers the role to the agent instead of only recording it.
- Routing is simpler: blank-task routes and per-agent fallback routines are removed. Each task has one ordered route; existing fallbacks are folded into task routes automatically on first start. "Prompt for approval" is now one setting, "Ask me before switching agents".
- The router now balances compute: agents at or below 30% remaining are tried after agents with headroom, and get lighter models or lower effort (your saved routes and pins are never overridden).

- Usage mode (Saver / Balanced / Max) next to routing: Saver spares usage early, Max keeps strong models until an agent is nearly empty. The router also spends quota that resets within the hour first, warns when a heavy job starts on an agent with under 15% left, and recommends a swarm (3+ independent subtasks, a verify command, 40%+ headroom).

### Fixed
- Starting version history keeps common secret files out of the first commit.
- Desktop: links to other sites (Install, docs, guide links) now open in your default browser instead of doing nothing; closing a pop-out window no longer shuts down the server of the window it came from; the Node version probe now honours its 3-second timeout; and the server gets 20 seconds instead of 12 to start.
- Large-build support: `job.run` accepts `whenReady` to wait for a free slot and start automatically; resuming runs starts waiting jobs; `mux task --swarm` now actually routes to the swarm coordinator (Neon) when a swarm pays for itself (Build work, 3+ owned paths, an acceptance check, coordinator not capped) and says why when it does not, instead of ignoring the flag and telling Codex to swarm; a load test drives 40 queued jobs through the limits, usage-aware routing and the kill switch. See guide section 23.
- Hardening: sign-in refuses login arguments that are not plain words (a custom agent could otherwise smuggle shell syntax into the sign-in terminal) and ignores repeat clicks for 15 seconds; theme and palette import now returns only files whose content is really a theme or palette; accounts.toml updates are serialized across Jackalope windows with a lock that recovers from crashes; the desktop window turns off developer tools (set JACKALOPE_DEVTOOLS=1 to re-enable) and denies all browser permission requests; and chat docking never grabs a browser window from a different profile.
- Run guard for autonomous routing: a "Stop all runs" kill switch (pauses new work and stops running jobs; one click resumes) plus limits on concurrent jobs (4), job starts per hour (60) and minutes per job (90), and a swarm on/off setting. Jobs past the time limit are stopped and keep their work.
- Model switch advice: Jackalope now says when the orchestrating model should move up (repeated failures, hard open work, a pending swarm, a large plan) or down (routine bulk work, low usage), based on the work in flight and the model you say is running. It never hides the reasons.
- Routing now learns from results: once an agent has at least 5 finished jobs of a kind on your project, its real success rate and speed can move it ahead of an equal agent, but only when it is clearly better (20%+), never over a pin, a saved route or a session in progress, and never ahead of quota headroom. The chosen route says when this happened.
- Swarm launch: an isolated workspace job that owns 3 or more disjoint paths, in a project with a verify command, now runs as a swarm: the Neon coordinator tier is chosen, the prompt tells the agent to split the work one worker per path and run the verify command itself, and the activity log records it. Saver mode never swarms.
- Fixed jobs with owned paths failing the ownership check because of files the app itself wrote at launch (the agent kit files). Those files are tolerated only while their content is unchanged; any later edit to them is still caught.
- Codex is now installed at a pinned version (0.179.0) instead of whatever is newest, so the one-click install gives everyone the same, already-verified build. A test fails if any npm install in the agent catalog is left unpinned. Raising the pin is a deliberate catalog edit; onboarding still checks the new version's flags before trusting it.
- CI and security: workflows are pinned to commit SHAs and Dependabot keeps them current; a new Security workflow runs CodeQL and a repository hygiene check (committed secrets, keys, `.env` files, build artifacts); and tagged releases are built in CI with a SHA-256 checksum file and signed build provenance (see SECURITY.md for how to verify a download).
- Terminals that kept running after Jackalope crashed or was force-quit are now picked back up. Each agent terminal is marked with the window that started it and each pane remembers its terminal; when you reopen, a pane reattaches to its surviving terminal (with recent output) if the window that owned it is gone. A terminal owned by a window that is still running is never taken, and nothing is killed or restarted.
- Desktop: if the window process disappears without a clean shutdown (crash, force-quit), its background server now notices and exits on its own instead of running on unseen. It waits for any running jobs to finish first (up to 2 hours), leaves terminals running in the herdr daemon, and releases its lock and port.
- Setup: the sign-in status poll no longer stacks overlapping checks behind a slow agent, a second click on "Install Git" joins the running install instead of starting another, `jackalope agents doctor` keeps checking the other agents when one is unreachable, and a failed project-setup write no longer leaves a stray `.tmp` file in your project.
- Build scripts: the WebView2 SDK download is now checked against a pinned SHA-256; `Open JACKALOPE.ps1` rebuilds when `NodeRuntime.cs` changes and waits up to 20 seconds for the server; `launch-showcase.ps1` quotes its paths.
- A second window no longer logs the first one out: each instance now uses its own session cookie (`jackalope_session_<port>`), because cookies ignore ports and desktop windows share one WebView2 profile.
- The routing "Usage mode" selector now has a visible label.
- Usage meters recover on their own after a slow start: an installed agent whose sign-in check failed at launch is rediscovered within seconds instead of staying blank until you press refresh.
- Layout, saved-layout and account files are written through unique temp files, so two windows saving at once cannot corrupt them. The doc endpoints no longer return filesystem paths, and requests during shutdown get a 503 instead of an error.
- Opening a second Jackalope window no longer interrupts jobs or deletes race worktrees in the first (only the first instance runs startup recovery); database writes wait up to 10 seconds instead of failing when another instance holds the lock.
- Usage meters no longer go blank after reopening: windows that have not reset yet stay visible, marked stale, until a fresh reading arrives.
- Theme import can no longer read credential or settings files; the API token is compared in constant time.
- Codex and Antigravity usage no longer disappears in a long-running session: plan usage is now re-read in the background every 2 minutes (it previously ran only at startup and expired at the provider's next reset), and a failed read shows "Usage not reported" with the reason in a tooltip instead of a blank row.

## [0.3.2] - 2026-12-15

### Fixed
- Docked chat tabs now open reliably on machines with existing accounts and a browser already running: each docked chat uses an isolated per-account browser profile, launches visibly with robust 30 s window detection and automatic browser fallback (preferred -> Edge -> Chrome -> system default), and shows plain-language errors with a detailed log under `%LOCALAPPDATA%\Jackalope\logs\chat-open-<timestamp>.log` and an **Open in full browser** action.
- Pressing `Alt+Space` now returns to the project page instead of opening the Windows system menu, and docked chat tabs activate cleanly after setup or welcome dialogs close.

### Added
- New built-in default `flow-state` layout with a running `POWERSHELL` shell tab alongside agent tabs, 4 chat slots, and created-not-started agent tabs shown in the Dogies list.
- Isolated persistent showcase mode (`Jackalope.Desktop.exe --showcase`, `desktop\launch-showcase.ps1`) for clean screenshots and demos without touching your real profile, `~/.mux`, or browser profiles.

## [0.3.1] - 2026-12-15

### Fixed
- Fixed first-run wizard skill installs failing when agents were detected (`"Choose eligible agents and an available skill"`): normalized catalog agent IDs (`claude-code` -> `claude`, `antigravity` -> `agy`) in `skills.libraryInstall` and the wizard, defaulted each skill to all detected eligible agents, labeled unavailable/already-installed skills before the install step without counting them as failures, offered **Skip** / **Choose agents** for unrecoverable skill errors instead of **Try again**, and kept heading counts aligned with shown rows (`public/app.mjs`, `public/guided-setup-logic.mjs`, `public/guided-setup.mjs`, `src/control.mjs`).
- Fixed routing backup and threshold behavior in `src/workflows.mjs`: `routeJob` now respects `"Route around exhausted providers"` (`preferences.autoSwitch === false`) at dispatch time, falls through from blocked saved task routes to `allocation.toml` `[routes]`/ratings fallbacks, and `explainRouteChoice` accurately attributes fallthrough routes.

## [0.3.0] - 2026-12-15

### First-run setup
- Added an accessible 11-step guided first-run wizard (**I'm new - help me set up** / **I know my way around - skip setup** with identical compact neutral buttons and no autofocus) that writes nothing until Apply, supports one-click agent installs (Claude Code, Codex, Antigravity), live sign-in status polling, per-agent install locks, redacted per-run install logs, running jackalope mascot progress bar, and honest completion states.
- Added pre-packaged **Starter layouts** (`flow-state`, `solo`, `crew`, `review-desk`, `face-off`, `think-tank`, `focus`) in `kit/layouts/` with hover descriptions, starter-layout export (`scripts/export-layout.mjs`), placeholder terminal tabs / empty chat slots, and default-dark (`#68b8ff`) theme and icon assets.
- Added in-app project setup (empty starting commit, starter `jackalope.toml`, atomic `mux init` team rules), open-agent-terminals consent dialog, workflow requirements pop-up, and optional closing **Agent Handbook** setup panel.

### Windows desktop app
- Bundled a SHA-256-verified Node.js 24 LTS runtime (`runtime/node/`) inside `jackalope-v0.3.0-win-x64.zip` (`desktop/package-release.ps1`, `desktop/NodeRuntime.cs`), with plain-language startup error dialogs, rotated startup logs, and **Settings → About & Updates** (single-source version from `package.json`, opt-out daily GitHub Releases check, manual update instructions).
- Eliminated the Windows launch console flash (`AGY_CLI_DISABLE_AUTO_UPDATE=true`, hidden stdio, static `windowsHide: true` / `winexe` guards, `desktop/verify-no-console-flash.ps1`), restored native Windows snapping / Snap Layouts / Per-Monitor V2 DPI (`desktop/WorkbenchHost.cs`), rebuilt the launcher icon from the current logo (`desktop/jackalope.ico`), and enabled clean startup without Git installed (with one-click Git install).
- Added a repeatable Windows Sandbox clean-machine release test kit (`test/clean-machine/`, `desktop/make-clean-machine-test.ps1`, `docs/CLEAN-MACHINE-TEST.md`) and sped up CI with changed-files gating, caching, and sharded Windows tests.

### Agents and routing
- Redesigned **Accounts → Agents** with true CLI-probed status pills (`Ready`, `Needs sign-in`, `Check failed`, `Disabled`, `Not set up`, `Not installed`), one-click in-app onboarding with P3 read-only fail-closed checks, and per-project approval modes (`Ask me` default or verified-flag auto-approve).
- Added atomic timestamped routing backups (`backupConfigFile`, `listConfigBackups`, `restoreConfigBackup`, keeping last 20), **Restore previous** dialog, live routing explanation popovers, **`Why:`** Activity lines, Claude Code `statusLine` `rate_limits` quota tracking (`jackalope claude-statusline`), opt-in local token totals, and v2 starter workflow (`Plan > Explore > Build > Verify > Review > Accept`) with independent reviewer resolution and `Agent:` / `Committed-by:` / `Reviewed-by-agent:` commit trailers.
- Fixed terminal pane agent-identity drift, launch splash persistence, Library button alignment, and Activity dialog info popover.

### Benchmark harness
- Added a zero-dependency repeatable agent benchmark harness (`scripts/benchmark/run.mjs`, `agents.mjs`, `score.mjs`, `report.mjs`, `kit/benchmark/`, `docs/BENCHMARK.md`) covering Claude Code, Codex, and Antigravity across 8 task types × 2 variants (plus custom tasks in throwaway copies) with documented non-interactive flags, `.benchmark/TASK.md` delivery, unified preflight gate, capability-gap (`Not like-for-like`) reporting, timeouts/budget/usage caps, and `invalid: harness error` exclusion.
- Added blind non-author **judge rotation** (default / `--judge auto` with preflight, up to 2 judges per candidate, averaged integer `0–5` rubric-item JSON parsing, retry-once exclusion, `--judge <agent>` skip-own mode, `--manual` packet mode), **graded pass rate** using mean `acceptanceScore` for `code-review`, `explain-code`, and fractional tasks (showing both `Pass rate` and `Acceptance score` columns), and **safe ratings proposals** (2-line-context unified diff excluding provisional `n < 3` cells, byte-preserving in-place `--apply` with `"yes"` confirmation and backup, plain summary, task-to-rating mapping, and invalid/timed-out sections).

### Documentation
- Rewrote `docs/GUIDE.md` (with `test/docs-accuracy.test.mjs`), shipped `docs/AGENT-HANDBOOK.md` (and `JACKALOPE-AGENT-HANDBOOK.md` at the release ZIP root), refreshed `README.md`, and added `docs/HOW-IT-WAS-BUILT.md` and `docs/BENCHMARK.md`.

## [0.2.0] - 2026-12-12

### Added
- Library shows a Start button beside the Workflow dropdown and a Jobs section with per-job approval.
- `jackalope agents add` onboarding, interactive wizard, fingerprint and read/write enforcement probes, and `agents doctor` drift checks.
- Automatic rule-file detection with a decoy and prompt fallback, allocation `appendSurface`, and invalid-manifest reporting.
- Trusted global agent registry layered between built-in and project manifests; project manifests cannot override trusted execution settings.
- Custom allocation task types with optional workspace write permission and route listings.
- `jackalope-steps-v2` workflows with dependencies, pinned agents, parallel read-only steps and isolated workspace steps.
- Trusted per-agent managed rule files and optional user-configured JSON quota commands.
- Configurable subscriptions, surfaces, ratings and task routes in `allocation.toml`, with a `jackalope routes` command.
- Manifest-driven headless execution, executable workspace-write filtering in Compare, and redacted text-mode failure diagnostics.
- Registry-based mux engine resolution, configurable account IDs and role-keyed manual chat packets with custom templates.
- Terminal secret-paste confirmation, permission-bypass badges, context actions, redacted scrollback export, away digest, alert sounds and flashes, and daily agent-time counters.
- Full-color agent logos, dialog transitions, file paste and drop, and confirmation before opening outside the Range.

### Changed
- mux init explains how to include .agent/** in jackalope.toml ownership rules for agent plan and checkpoint files.
- Compare offers executable agents with workspace-write access; task routes and capabilities follow the configured allocation.
- Agent quota, rule-file delivery and fingerprints are configurable in trusted manifests, with doctor reporting drift and invalid entries.

### Fixed
- Codex runs on Windows explicitly select the unelevated sandbox by default so workspace-write is honored. The Windows sandbox mode can be overridden.
- Compare shows redacted agent replies and run diagnostics for each contender, including runs that make no file changes.
- Text-mode agent failures include redacted diagnostics, and onboarding reports failed probes and interactive sign-in requirements.
- Protected built-in identities and generic provider invocation preserve their intended launch bindings.
- Dogies synchronize after layout undo and redo; terminal filename actions open Explorer within the Range.
- Launcher console flashes, duplicate Range menu entry, chat overlays, tab cycling and sizing, and usage-bar metrics were corrected.

### Security
- Project manifests cannot supply trusted execution, quota, rule or fingerprint settings or replace protected execution identities; provider credentials are filtered from agent environments.

### Documentation
- Added platform-support tables covering browser and terminal limitations, and a roadmap for native Linux and macOS desktop apps.

## [0.1.0] — 2026-12-06

### Added
- **Unified Tiling Workbench**: Draggable, linkable, savable pane tree (Terminals, docked Web Chat profiles, Files, Editor, Changes, expandable Log Editor, Parallel Compare, Session Ledger, Live Preview) with 20-step undo/redo and 10 CRT/modern themes.
- **Borderless Native Desktop Host (`Jackalope.Desktop.exe`)**: Self-launching WinForms + WebView2 host with unified theme-aware top bar, full-screen windowed launch, native toast alerts, and zero console flash.
- **Parallel Multi-Agent Compare**: Dispatch one task to 2–4 agents in isolated Git worktrees, run `verify_command` per worktree, inspect side-by-side diffs, and apply the winner cleanly.
- **Project Profiles (`jackalope.toml`), Real Verify & Merge Guards**: Repo-root-trusted `verify_command` with full process-tree timeout kill, glob-aware additive `protected_paths` and `owned_paths`, secret scanning on tracked and newly created untracked files, and verify-before-merge enforcement.
- **Config-Driven Agent Registry (`agents/*.json`)**: Built-in manifests for `codex`, `claude`, `gemini`, `agy`, `grok`, and `aider` plus per-project `.jackalope/agents/*.json` overrides.
- **Session Ledger, Headless CLI & Read-Only Status**: Searchable per-Range timeline, headless `jackalope` CLI (`status`, `agents`, `verify`, `handoff`, `guide`, `serve`), and loopback-only `/status` view (reachable remotely over SSH tunnel).
- **First-Run Welcome & Guide**: In-app Welcome modal, `F1` Guide (`docs/GUIDE.md`), and `jackalope guide` CLI command.
- **Cross-Platform Core & CI**: Node >= 24 ESM with zero runtime npm dependencies; Windows (`windows-latest`) and Linux (`ubuntu-latest` `linux-core`) GitHub Actions CI.
