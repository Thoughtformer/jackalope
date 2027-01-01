# J.A.C.K.A.L.O.P.E. — Product Status

Snapshot: 2026-12-31 (released ZIP: `v0.7.1`). For chronological change history, see `CHANGELOG.md` and `git log --oneline`.

J.A.C.K.A.L.O.P.E. is a local **meta-harness** (control room) that runs, coordinates, and checks AI coding agent harnesses (Claude Code, Codex, Antigravity, Gemini CLI, Grok, and local models via Codex).

## 1. Core v1 (Shipped & Verified)
| Feature | Implementation | Verification |
|---|---|---|
| Loopback server + session auth | `src/server.mjs` (`127.0.0.1`, Host/Origin checks, `HttpOnly; SameSite=Strict` cookie + `X-Jackalope-Token`, single-use `/auth` bootstrap) | `test/workspace.test.mjs`, `npm run test:ui` |
| Desktop host (`Jackalope.Desktop.exe`) | `desktop/WorkbenchHost.cs` (self-launching WinForms + WebView2, maximized full-screen windowed launch, `NotifyIcon` toast alerts, authenticated `OpenChat`), `desktop/build.ps1`, `desktop/package-release.ps1` | `test/desktop-host.test.mjs`, builds & auto-prunes cleanly |
| Tiling workbench, pane tree, undo/redo (20 steps) | `public/pane-tree.mjs`, `public/ui-tools.mjs` | `test/pane-tree.test.mjs`, `npm run test:ui` |
| Named layouts (Save / Load / Delete / Reset) & crash-safe storage | `src/workbench.mjs` (`fsyncSync`), `src/control.mjs`, `src/store.mjs`, `src/mux/accounts.mjs` (`withFileLock` + `fh.sync()`), `src/mux/router.mjs` (`EACCOUNT_PARSE`-only quarantine) | `test/workbench.test.mjs`, `test/store.test.mjs`, `test/mux-handoff.test.mjs` |
| Config-driven Agent Registry | `agents/*.json`, trusted global `~/.mux/agents` or `$MUX_HOME/agents`, and limited project overrides; `src/agent-registry.mjs`, `src/mux/kit.mjs` manage trusted rule files and quota settings | `test/agent-registry.test.mjs`, `test/agent-trust.test.mjs`, `test/agent-rules-quota.test.mjs` |
| Agent onboarding and rule detection | `src/onboard.mjs`, `kit/RULE_FILES.txt`, `bin/jackalope.mjs` | `test/onboard.test.mjs`, `test/onboard-rules.test.mjs`, `test/onboard-windows.test.mjs` (provider runs are injected) |
| Parallel Multi-Agent Compare (isolated worktrees) | `src/race.mjs` (isolated worktrees, startup `pruneOrphans()`), `public/pane-race.mjs` | `test/race.test.mjs` |
| Config-driven routing and headless agents | `kit/ALLOCATION.toml`, `src/allocation-config.mjs` (custom tasks and write opt-in), `src/providers.mjs`, `src/mux/router.mjs`, `src/mux/handoff.mjs` | `test/allocation-config.test.mjs`, `test/headless-agents.test.mjs`, `test/mux-engines.test.mjs`, `test/packet-roles.test.mjs`, `test/agent-rules-quota.test.mjs` |
| Workflow steps | `src/control.mjs`, `src/workflows.mjs` (v2 dependencies, pinned agents and isolated writes; legacy workflows) | `test/workflow-v2.test.mjs`, `test/control.test.mjs` |
| Declarative Project Profiles (`jackalope.toml`) | `src/project-profile.mjs`, `jackalope.toml` (`verify_command`, `owned_paths`, `protected_paths`, `agents`, `layout`) | `test/project-profile.test.mjs` |
| Real Verify Step & Merge Guards | `src/verify.mjs` (runs repo-root `verify_command` with process-tree timeout kill), `src/guards.mjs` (glob-aware `protected_paths`/`owned_paths`, secret scanning on tracked + untracked files, verify-before-merge), `src/git-workspace.mjs` (unified `isPrivateSegment`) | `test/verify.test.mjs`, `test/guards.test.mjs`, `test/control.test.mjs` |
| Session Ledger Timeline with Replay | `src/ledger-timeline.mjs`, `public/pane-ledger.mjs` (searchable per-Range timeline, diffs, verify, quota) | `test/ledger-timeline.test.mjs` |
| Headless CLI & Read-Only Status View | `bin/jackalope.mjs` (`status`, `agents`, `verify`, `handoff`, `serve`), `public/status.html`, `public/status.mjs` (`/api/status` behind session auth; loopback-only, reachable remotely via SSH tunnel) | `test/cli.test.mjs`, `test/workspace.test.mjs` |
| Terminals (`herdr-core` ConPTY + cross-platform pipe fallback) | `src/workbench.mjs` (PowerShell on Windows, POSIX `$SHELL`/`sh` on Linux/macOS), `src/core-stream.mjs`, `public/pane-terminal.mjs`, `public/terminal-theme.mjs` | `test/workbench.test.mjs` |
| Scoped Files, Editor, Changes, expandable Log Editor, Explorer/Clipboard | `src/workbench.mjs`, `public/pane-files.mjs`, `public/pane-changes.mjs`, `public/terminal-media.mjs` | `test/workbench.test.mjs`, `test/pane-changes.test.mjs`, `npm run test:ui` |
| `Alt + F` deep pane finder | `src/workbench.mjs` (`tool.findFiles`), `public/pane-finder.mjs` | `npm run test:ui` |
| Theme Editor (10 presets), Logo Chroma, Terminal ANSI mapping | `public/theme-editor.mjs`, `public/terminal-theme.mjs`, `public/style.css` | `test/theme-editor.test.mjs`, `npm run test:ui` |
| Customizable Keybindings + conflict prompt | `public/keybindings.mjs`, `src/control.mjs` | `test/keybindings.test.mjs`, `npm run test:ui` |
| Inline terminal image/GIF strip + lightbox | `src/server.mjs` (`/api/terminal-image`), `public/terminal-media.mjs` | `test/workspace.test.mjs` (token, `nosniff`, CSP, SVG attachment, `tmpdir` escape) |
| Cross-platform CI workflow | `.github/workflows/ci.yml` (`windows-latest` full suite + `ubuntu-latest` `linux-core` headless/CLI suite, Node 24); macOS is not covered by CI | CI results are reported by the workflow; local Windows `npm test` passed 158 with 5 skipped on 2026-12-11. |

## 2. Added in `v0.4.0`
| Feature | Implementation | Verification |
|---|---|---|
| Engineering loop workflow & local evidence gate (`jackalope gate`, **Tasks** dialog) | `kit/workflows/engineering-loop.md`, `src/gate.mjs`, `public/stage-view.mjs` (advisory; no git hooks; local self-reported records) | `test/gate.test.mjs`, `test/stage-view.test.mjs` |
| Two-pack skill setup (`mattpocock/skills` MIT + `Thoughtformer/jackalope-skills` 8 skills) | `src/skill-install.mjs`, `src/skill-status.mjs`, `bin/jackalope.mjs` (third-party pack checked for popularity/license/hooks, not a security audit; skill test results in [evals/RESULTS.md](https://github.com/Thoughtformer/jackalope-skills/blob/main/evals/RESULTS.md)) | `test/skill-install.test.mjs` |
| New project button & read-only next-step recommendation card | `src/project-recommend.mjs`, `src/workbench.mjs` (`tool.projectCreate`, `tool.projectRecommend`), `public/ui-tools.mjs` | `test/project-recommend.test.mjs` |
| Secret files kept out of the first commit; commit guard | `src/git-workspace.mjs`, `public/pane-changes.mjs` | `test/version-history.test.mjs`, `test/guards.test.mjs` |
| 15 contrast-checked themes (dark & light, terminals, icons) | `public/theme-editor.mjs`, `public/terminal-theme.mjs`, `src/themed-icon.mjs`, `public/style.css` | `test/theme-contrast.test.mjs`, `test/theme-editor.test.mjs`, `test/themed-icon.test.mjs` |
| Per-agent alert sounds & Orchestration switch | `public/alerts.mjs`, `public/ui-tools.mjs`, `src/project-team.mjs` | `test/agent-sounds.test.mjs`, `test/orchestration-off.test.mjs` |
| Local model agents (Ollama, LM Studio via Codex) | `agents/ollama.json`, `agents/lmstudio.json` | `test/skill-install.test.mjs` |

## 3. Power-User / Experimental
- **Docked Web Chat Accounts & Compact Skins**: `desktop/WorkbenchHost.cs` + `browser-skin/` — docks managed Chrome/Edge profiles into chat panes. Provider DOM selectors in `browser-skin/` are subject to upstream web-UI changes; Original (unskinned) toggle is provided as fail-closed fallback.
- **Mux Orchestration & Task Envelopes**: `src/mux/*` (`envelope.mjs`, `router.mjs`, `ledger.mjs`, `handoff.mjs`) — covered by unit tests (`npm test`), intended for advanced multi-agent workflows.
- **Quota Tracking & Task Routing**: `src/control.mjs`, `src/providers.mjs`, `src/allocation-config.mjs` — tracks per-provider windows and uses allocation-configured routes and ratings with quota-aware selection and manual handoffs; users are responsible for complying with each provider's Terms of Service.

## 4. Legacy / Compatibility (Retained for Test Coverage)
- **`/api/notes` and `/api/jobs` HTTP routes** (`src/server.mjs`): UI entry points were retired in favor of the tiling workbench; endpoints remain for backward compatibility and `test/workspace.test.mjs`.
- **Runtime integrity checker** (`src/check-baseline.mjs`): verifies zero-npm-dependency `package.json`, `src/allocation-data.json`, `kit/VERSION`, and vendored xterm (`npm run check:baseline`).

## 5. Known Non-Goals (Current Release)
- Full IDE language-server / AST code editor (Editor pane is intentionally a fast plain-text editor).
- Code-signed MSI installer (currently distributed via `desktop/package-release.ps1` ZIP bundle).

## 6. Roadmap (Planned, Not Yet Built)
- Native desktop apps for Linux and macOS with a native window, docked chat panes, notifications and installers. The Windows-only native shell will be rebuilt in a cross-platform language; there is no committed date.

## Since `v0.4.0`

Released in `v0.5.0` and `v0.5.1`: signed one-click update. See `CHANGELOG.md`.

Released in `v0.6.0`: four-question first run, Quad layout, Tasks screen rework, context window meter, Live | Summary view with Highlights, chat tabs, steadier chat resizing and no drawing while minimized, Muse Code and muse.ai agents, Codex Dot panes, Meta Muse and OpenAI Dot web chats, pane pictures and background colors, attention glow, Resume all and Reopen recent.

Released in `v0.6.1`: full first-run setup wizard, PowerShell 7 in the Windows ZIP, a cheaper attention glow, chat browsers that end with their pane, scrolling fixes and reopened tasks.

Released in `v0.7.0`: one-screen setup that suggests a team and a model per job, new team suggestions when agents change, panes named after their job, and Summary checks that no longer freeze typing.

Released in `v0.7.1`: closing a pane or the app soon after starting Codex keeps the conversation, Summary finds live chats in large histories, and a project switch during skill installation no longer shows a false failure.

Not yet tried by hand in the running app: the Meta Muse and OpenAI Dot web chats, Resume all with recent agents, and dismissing the closing notice during a shutdown.
