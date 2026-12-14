# Changelog

All notable changes to J.A.C.K.A.L.O.P.E. are documented in this file.

## [Unreleased]

### Added
- Routing backups, restore, and honest routing explanation: atomic timestamped backups (keeping last 20) for `allocation.toml` / config files (`backupConfigFile`, `listConfigBackups`, `restoreConfigBackup`), compact **Restore previous** dialog with confirmation and `config.restored` Activity logging, reusable **`i`** info popover generated from live router data (`buildRoutingExplanation`), **`Why:`** lines on routed `task.sent` Activity entries (`explainRouteChoice`), role assignment validation rules (`validateRoleAssignments`), and `parseRoutingToml` fixes for `[x.y]` sub-tables under `[[array]]` and quoted keys.
- Guided setup roles & routing upgrades: separate Yes/No and role-suggestion screens, up to 3 ordered choices per job (`+ Add a backup`, no duplicates, several jobs per helper), live **By helper** summary, Reviewer/Builder same-helper tip, real-logic reason lines, honest routing explanation, and atomic `allocation.toml` ordered-route saving (`saveAllocationRoutes`).
- Starter layout export tool (`scripts/export-layout.mjs` and `npm run export:layout`) plus `kit/layouts/index.json` manifest: reads a named layout from `.jackalope/saved-layouts.json`, strips personal/machine data, validates via `validatePaneLayout`, refuses unknown names or overwrites without `--force`, and updates `kit/layouts/index.json`.
- Terminal tab **Rename tab** context menu item, chat pane **+ Slot** / **×** controls for adding and removing empty `Add a chat` slots, stripping chat account IDs from saved layouts (`cloneCleanLayout`), and hiding **Reset to flow-state** when `kit/layouts/flow-state.json` is absent.
- Seven read-only built-in **Starter layouts** (`flow-state`, `solo`, `crew`, `review-desk`, `face-off`, `think-tank`, `focus`) in `kit/layouts/` shown above user saved layouts in **Load Layout** (user layouts with the same name win; built-ins are never written into `saved-layouts.json`).
- Placeholder terminal tabs (`label`) and empty chat slots (`slotCount`, rendered as `Add a chat` tabs) preserved across save/load and automatically filled first (matching agent jobs to labels when possible) before creating new tabs when opening agent terminals or connecting chats.
- Split **Reset Layout** into **Reset to flow-state** and **Clear all panes** in pane and tab context menus, updated guided setup S10 copy, and documented all starter layouts in `docs/GUIDE.md`.
- Pre-packaged `flow-state` starting layout (`kit/layouts/flow-state.json`) seeded non-destructively on first launch for all new users, plus per-chat **Free or paid?** selection, default second-opinion (`reviewer`) role, automatic chat-pane docking (with a plain finish note when no chat pane exists), and accurate chat handoff copy in guided setup.
- One-click installs for Codex (`npm install -g @openai/codex`, prerequisite-checked for `npm`) and Antigravity (`irm https://antigravity.google/cli/install.ps1 | iex` / `install.sh`) alongside Claude Code in guided first-run setup and **Accounts → Agents**, showing the exact install command in consent, locating binaries via known-paths lookup without restarting, adding a guided manual install card with **Check again** when auto-install is unavailable, and surfacing `Installing` status in **Accounts → Agents**.
- Brand-new folder support in in-app project setup: optional checkboxes (default ticked, consent-gated, idempotent, logged in Activity) to create an empty starting commit when a git repo has no commits (skipping safely if git user.name/email are unset) and to generate a schema-valid starter `jackalope.toml` with stack-detected `verify_command`.
- Guided first-run setup: updated Welcome dialog with **I know my way around - skip setup** and **I'm new - help me set up** (plus **Run setup again** in Settings), an accessible 11-step plain-language modal wizard that writes nothing until Apply, live theme preview with revert, role/routing suggestions, and Apply execution through existing onboarding, profile, routing, skill, and theme actions.
- Open agent terminals per project: one-time consent dialog ("Open terminals for your agents in this folder?") with ready-agent checkboxes, predictable `<project>-<agent>` terminal names registered with `hc`, "Don't ask again for this project", and an "Open agent terminals" Range menu item.
- Workflow requirements pop-up ("Before this workflow can run"): computes required agents from allocation/registry (never trusting commands from workflow files), shows open/not-open/unready status, opens missing terminals as tabs in the planner's existing pane, handles `NEEDS PANE: <agent>` markers, and protects the shipped `Recommended: Plan > Build > Verify > Review` starter workflow with copy-on-edit.
- Per-agent approval mode per project ("Ask me" default or "Auto-approve in this project" only for CLIs with verified `--help` flags), stored in Jackalope project settings with explicit confirmation, persistent `AUTO` tab/Dogies badges, and activity logging.
- Manifest-driven `needsYouPatterns` derived from captured Claude Code, Codex, and Antigravity trust/approval prompt fixtures so agent prompts reliably mark Dogies as Needs you.
- Per-project append-only activity record (`.jackalope/activity.jsonl`, git-ignored) and filterable Activity view logging observable terminal, approval, workflow, task/result, needs-you (event only, never prompt text or answers), owned-path git diff, and `Agent: <id>` trailer commit events.
- In-app project setup ("Set up team rules for this project?" consent click + Range menu status/button) running atomic, idempotent `mux init` logic in-process while preserving existing `AGENTS.md` content.
- Starter team template and delegation protocol: auto-seeded versioned Library roles (`Planner / Checker`, `Builder`, `Reviewer`) and role-based `Plan > Build > Verify > Review` v2 workflow, updated `mux init` team rules (`owned_paths`, delegation protocol, terse-reply rule), atomic allocation profile writer with backup, and `docs/TEAM.md`.
- One-click Claude Code plan usage setup in **Accounts → CLI providers** with a consent dialog, safe backup/rollback edits to `~/.claude/settings.json` (preserving foreign status lines and other keys), live row states (`Off`, `Waiting for first session`, `Live`, `Stale` with one-click `Repair`, `Blocked`), clean removal on untick, and `Claude`/`Claude Code` deduplication across Usage and Dogies.
- Claude Code statusLine `rate_limits` quota reader (`jackalope claude-statusline`): parses Anthropic's documented `rate_limits.five_hour` and `rate_limits.seven_day` (`used_percentage` and Unix-second `resets_at`, ignoring expired windows and optional missing fields) into `~/.mux/claude-rate-limits.json` and surfaces real Today/This week usage bars and alerts when present, falling back cleanly to opt-in local token totals or the `/usage` hint when absent or expired.
- Opt-in local token usage totals for Claude Code in **Accounts → CLI providers** and the usage table (off by default via **Show usage under agent**): reads only token-count and timestamp metadata from `~/.claude/projects/**/*.jsonl` (never credential files or message contents), displays Today and This week token totals labeled `tokens used here (not your plan limit)` with no fake percentage bar, and shows `Plan usage: type /usage inside Claude Code` when opted out or when no local transcripts exist.
- One-click in-app agent onboarding (**Accounts → Agents → Add**) with a consent dialog, live phase progress (find, install, sign in, verify, save), shipped and user agent catalogs, routing preset/placement controls, re-verification, and non-destructive disable (`<id>.json.disabled`).

### Changed
- Sped up GitHub Actions CI without dropping any check: added branch/PR `concurrency` cancellation, a changed-files gate (`scripts/ci-classify-changes.mjs`) so docs-only changes skip heavy Windows jobs while keeping the `windows` and `linux-core` checks green, WebView2 SDK and `~/.npm` caching, moved OS-independent syntax/TypeScript checks to `linux-core` in fail-fast order, and split Windows CI into parallel `windows-build-ui` and 3-shard `windows-tests` jobs.
- Load Layout submenu now lists Starter layouts and Saved layouts as names only (one row per layout, thin divider between sections) and shows starter descriptions on hover or keyboard focus after 300 ms in a side-positioned dark tooltip (also exposed via `aria-description`).
- Exported the owner's balanced `flow-state` layout into `kit/layouts/flow-state.json` (first entry in `kit/layouts/index.json` with `"Best for: everyone. The balanced starting layout."`) via `scripts/export-layout.mjs`.
- Standardized every button on the Settings page (Preferences, Alert sounds, Theme editor, Keybindings, Help & Documentation) onto the shared compact `.btn.btn-compact` style matching the Library `Install` button (`22px` height), keeping **Map pasted palette** full width.
- Moved the Activity dialog's recording explanation out of the dialog body into a reusable header info ("i") popover that closes on Escape, outside click, or re-clicking the icon.
- Planner now owns all git write commands (Builders and Explorers never run git writes), commits only files inside `owned_paths` with `Agent:`, `Committed-by:`, and `Reviewed-by-agent:` trailers, and the Activity view parses and attributes all three trailers.
- Updated `kit/AGENTS.md`, `kit/roles/planner-checker.md`, and `docs/TEAM.md` to require `hc read` confirmation after every `hc send` (with up to two `hc keys <target> enter` retries before stopping and telling the user) and to document plainly that `.agent/` and `.jackalope/` stay local and excluded from git.
- Upgraded the shipped starter workflow to v2 (`Plan > Explore > Build > Verify > Review > Accept`), added `kit/roles/explorer.md` and updated role charters, enforced independent Reviewer resolution (different from Builder when >= 2 agents are configured), and added non-destructive v2 template upgrades (in-place when unmodified, side-by-side `Recommended v2:` copy when user-edited).
- Updated `kit/AGENTS.md`, starter roles, and `docs/TEAM.md` so Builders receiving `.agent/tasks/<id>.md` count as planned and implement directly inside `owned_paths`, and made project-init delegation rules self-contained using visible terminals (`hc ls`, `hc send`, `hc keys <target> enter`, `hc read`, `NEEDS PANE: <agent>`, `prompts:` in results, `Agent: <id>` commit trailer) instead of hidden `hc run --bg` sessions.
- Moved Library `+ Create` buttons beside the Workflows, Roles, and Skills section titles using a shared `--library-title-slot` width so all three align in one left column at compact `22px` Install-button size, keeping Skills import/export icon buttons `22x22` on the right edge.
- Restored original compact Library button sizes (`28px` row/header controls, `22px` Skills `Install` buttons) and understated dark styling (removing `.btn-primary` accent fills on `Install`, `Save`, and `Start`) while keeping aligned right edges and the fixed-width `Installed` column.
- Unified Library screen buttons and inline controls onto a shared `.btn` system (`32px` standard, `28px` compact for list rows; default, `.btn-primary`, and `.btn-icon` variants), aligning section headers, Workflow/Folder rows, and a fixed-width Skills `Install`/`Installed` right column with no horizontal scroll down to `900px`.
- Launch splash now plays in full on the very first launch, then skips immediately on any mouse click or key press on subsequent launches (remembered in `localStorage` inside `try/catch`) and skips automatically when `prefers-reduced-motion` is enabled.
- Redesigned **Accounts → Agents** into compact, aligned single-row lists (**Your agents**, **Add an agent**, and a collapsed **More agents** disclosure) with one status pill per row (`Ready`, `Needs sign-in`, `Check failed`, `Disabled`, `Not set up`, or `Not installed`), a `...` actions menu (closing on `Escape` and outside click), expandable `Details` toggles for long notes, deduplicated entries across sections (reconciling `claude` and `claude-code` into one Claude Code row), and exclusion of non-runnable web-chat placeholder manifests such as Grok.

### Fixed
- Restored themed shortcut and taskbar icons for both repo and release-ZIP installs: persisted theme/chroma and deterministic `%LOCALAPPDATA%\Jackalope\icons\<theme>-<chroma>.ico` via `src/themed-icon.mjs` and `desktop/ThemedIcon.cs`, applied `ICON_BIG`/`ICON_SMALL` and per-window `System.AppUserModel.RelaunchIconResource`/`RelaunchCommand`/`RelaunchDisplayNameResource` in `desktop/WorkbenchHost.cs`, refreshed shortcut/pin `IconLocation` with `SHChangeNotify`, and fixed `desktop/package-release.ps1` to ship the stable self-contained ZIP without `build.ps1` or dated build folders.
- Eliminated the Windows launch console flash (`WindowsTerminal.exe -Embedding` / `OpenConsole.exe` triggered by `agy.exe models` spawning `agy.exe --bg-updater` without `CREATE_NO_WINDOW`) by setting `AGY_CLI_DISABLE_AUTO_UPDATE=true` (and `DISABLE_AUTOUPDATER=1` / `NO_UPDATE_NOTIFIER=1`) in headless provider probes, building to the stable `output\desktop\Jackalope.Desktop.exe` with `System.AppUserModel.ID` and safe taskbar-pin repair, adding `desktop/verify-no-console-flash.ps1`, and adding static `windowsHide: true` / `winexe` / shortcut regression guards.
- Desktop window (`desktop/WorkbenchHost.cs`) now keeps native `WS_THICKFRAME | WS_MAXIMIZEBOX | WS_MINIMIZEBOX | WS_SYSMENU | WS_CAPTION` styles with `WM_NCCALCSIZE`, Per-Monitor V2 DPI handling, WebView2 non-client regions, and `WM_NCHITTEST` (`HTCAPTION`, `HTMAXBUTTON`, resize edges) for native Windows snapping, `Win+Arrow`, `Win+Z` / Snap Layouts flyout, plus a `JACKALOPE_NATIVE_FRAME=1` fallback.
- Guided first-run setup choices now visibly show blue selected state (`aria-pressed`), display a plain confirmation sentence (including an inline routing preview from chosen helpers), disable **Next** with `"Pick one to continue"` until answered, highlight/pulse/focus **Next** after picking, and list skipped answers as `"Skipped: ..."` on the review screen (fixed `.btn` overriding `.primary` and pre-answered defaults).
- Fixed guided first-run setup collapsing into an empty dialog strip at Step 8 (`keybindingsController.getBindings()`), added error/empty-body recovery, per-step Apply timeouts with "Skip this one" for stuck sign-ins, an always-visible header Close (`×`) button, and guaranteed modal/backdrop/focus-trap removal on finish, skip, Escape, or error.
- Fixed terminal pane agent-identity drift where running `hc` commands inside an active agent pane (e.g. Claude Code printing "Antigravity" or "OpenAI Codex") renamed the tab and Dogies entry to the newest banner seen; panes now keep the started/active agent identity until returning to a shell prompt.
- Launch splash skip state (`splashSeen`) now persists in server-side preferences (surviving random loopback ports in the desktop app) and captures early clicks/taps/keypresses before preferences finish loading so clicking, tapping, or pressing any key skips the splash reliably on every launch after the first.
- Dogies sidebar card for Claude Code now renders Daily (5-hour) and Weekly (7-day) "% left" bars whenever non-expired `rate_limits` exist instead of being shadowed by the local token-total fallback.
- Windows desktop shortcut refresh (`desktop/build.ps1`) and `desktop/Open JACKALOPE.ps1` now clear stale launcher arguments, refresh Desktop/Start Menu copies of `Open JACKALOPE Desktop.lnk` to point directly at `Jackalope.Desktop.exe`, and redirect hidden `node.exe` stdio to prevent console flashes at launch.
- Claude Code statusLine usage snapshots (`~/.mux/claude-rate-limits.json`) are now read directly on every `/api/control` snapshot poll and row state (`Live`/`Waiting`/`Stale`/`Blocked`/`Off`) reflects `settings.json` directly instead of staying `Off` or falling back to local tokens until restart/refresh.
- Accounts > Agents catalog cards now show true per-agent state (`Not installed`, `Installed - not set up`, `Ready`, or `Disabled`, plus `Built in` for Codex/Antigravity) based on binary detection and manifest verification, reconciling `claude-code` and `claude` manifests instead of marking unverified or uninstalled built-in entries as "Already added".

### Security
- In-app agent onboarding requires explicit user consent and an authenticated session, allows auto-install only from the shipped catalog (`kit/AGENT_CATALOG.json`), writes manifests and `allocation.toml` atomically with backup/rollback, and fails closed if read-only enforcement (P3) fails.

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
