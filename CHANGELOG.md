# Changelog

All notable changes to J.A.C.K.A.L.O.P.E. are documented in this file.

## [Unreleased]

### Fixed
- Updated the built-in default `flow-state` layout with a running `POWERSHELL` shell tab and 4 chat slots, showed created-not-started agent tabs in the Dogies list, and added isolated persistent `--showcase` mode with `desktop\launch-showcase.ps1` (`kit/layouts/flow-state.json`, `src/showcase.mjs`, `src/server.mjs`, `src/workbench.mjs`, `bin/jackalope.mjs`, `desktop/WorkbenchHost.cs`, `desktop/launch-showcase.ps1`, `public/app.mjs`, `public/ui-tools.mjs`, `public/pane-terminal.mjs`).
- Fixed docked chat browser window discovery failing at `stage=discovery` by launching the GUI chat browser with `windowsHide: false` and `--new-window` (preventing `SW_HIDE` from hiding Chromium/Edge windows), polling up to 30 s for new visible/minimized top-level windows owned by the chosen browser executable with title preference and empty-title helper filtering, and recording full browser path, args, PID, candidates, elapsed time, and decision in `%LOCALAPPDATA%\Jackalope\logs\chat-open-<timestamp>.log` (`src/server.mjs`, `desktop/WorkbenchHost.cs`).
- Fixed docked chat tabs failing with `"Could not open this chat"` for pre-existing `accounts.toml` chat accounts lacking a `mux-managed-*` `browser_profile` by always using an isolated per-account `chat-profiles/<browser>/<id>` store when docking, added automatic browser fallback (preferred -> Edge -> Chrome -> system default) reporting the browser used, and surfaced plain-language failure details with `%LOCALAPPDATA%\Jackalope\logs\chat-open-<timestamp>.log` and an **Open in full browser** action (`src/server.mjs`, `desktop/WorkbenchHost.cs`, `public/pane-chat.mjs`, `public/ui-tools.mjs`, `public/style.css`).
- Fixed docked chat tabs not opening after modal setup dialogs close (activating visible chat panes once dialogs/splash dismiss) and prevented the Windows desktop host (`WS_SYSMENU`) from swallowing `Alt+Space` by intercepting `WM_SYSCOMMAND` (`SC_KEYMENU` + Space) / `ProcessCmdKey` and forwarding it to the keybindings controller (`public/pane-chat.mjs`, `public/ui-tools.mjs`, `public/keybindings.mjs`, `public/app.mjs`, `desktop/WorkbenchHost.cs`).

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
