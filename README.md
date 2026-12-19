<div align="center">

# J.A.C.K.A.L.O.P.E.

**One local control room for your AI coding agents, paid CLIs and free web chats side by side.**

[![Release](https://img.shields.io/github/v/release/Thoughtformer/jackalope)](https://github.com/Thoughtformer/jackalope/releases/latest)
[![CI](https://github.com/Thoughtformer/jackalope/actions/workflows/ci.yml/badge.svg)](https://github.com/Thoughtformer/jackalope/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/github/license/Thoughtformer/jackalope)](LICENSE)

![J.A.C.K.A.L.O.P.E. demo: control room, accounts, settings, welcome and guide](docs/assets/showcase/demo.gif)

![J.A.C.K.A.L.O.P.E. control room](docs/assets/showcase/hero-control-room.png)

</div>
J.A.C.K.A.L.O.P.E. is a local, Windows-first workbench for running AI coding agents side by side: terminals, docked web chats, files, diffs, parallel worktree comparisons and quota-aware routing in one tiling window. It has **zero npm runtime dependencies**, needs **Node.js >= 24**, and uses a native WebView2 host on Windows.

## Why Jackalope

- **One control room.** Paid CLI agents (Claude Code, Codex, Antigravity) and docked free web chats (ChatGPT, Claude, Gemini, Grok) share one tiling window with Files, Editor, Changes and Log Editor panes.
- **Roles with backups and usage-aware routing.** Each role can have backups. An agent under 5% remaining quota is skipped, and a Why line explains each choice.
- **A ledger of who did what.** A searchable per-project timeline records which agent did what.
- **Guided first-run setup.** The Welcome screen walks you through installing helpers, picking a starter layout and signing in.
- **Zero-dependency local app.** Loopback only, protected by a per-launch token.
- **Built for agents too.** A technical [agent handbook](docs/AGENT-HANDBOOK.md) and a blind-scored [benchmark harness](docs/BENCHMARK.md) let you measure your own agents. Default routing ratings are provisional until you do.

## Layout and colors

The default theme is dark: background `#0c0e12`, accent `#68b8ff` (see `public/style.css`). The default `flow-state` layout puts a terminal with agent tabs, four docked chat slots, Files, Editor, Changes and Log Editor in one window. Panes can be dragged, linked and saved as named layouts. Ten theme presets and a theme editor are in Settings.

## Install on Windows (ZIP)

1. Open the [latest release](https://github.com/Thoughtformer/jackalope/releases/latest) and download `jackalope-v*-win-x64.zip` and its `.sha256` file.
2. Verify the checksum: `Get-FileHash .\jackalope-v*-win-x64.zip -Algorithm SHA256`.
3. Extract the ZIP and double-click `Jackalope.Desktop.exe`. Node.js is bundled; Git is optional. The build is unsigned, so SmartScreen may ask for **More info, Run anyway**.
4. On the Welcome screen choose **I'm new - help me set up**.

Requires Windows 10/11 x64 with the Microsoft Edge WebView2 Runtime (included with Windows 11).

## Run from source

```powershell
npm start                                       # loopback workbench; open the one-time link it prints
pwsh -NoProfile -File "desktop\Open JACKALOPE.ps1"  # Windows desktop host
node bin/jackalope.mjs status                   # headless CLI
```

Linux and macOS run the browser workbench and CLI only. Docked chat panes need the Windows desktop host. Windows and Ubuntu are covered by CI; macOS is not.

Headless CLI commands: `status`, `agents` (`add`, `doctor`), `routes`, `verify`, `handoff`, `guide`, `claude-statusline`, `serve`. Run `jackalope` with no arguments for usage.

## Highlights

- **Agent registry.** Manifests in `agents/` cover Claude Code, Codex, Antigravity, Gemini CLI, Aider and Grok. Add more in-app under Accounts, or with `jackalope agents add`. Project manifests cannot enable unattended execution.
- **Parallel compare and guards.** Send one task to several agents in isolated Git worktrees, run your `jackalope.toml` `verify_command` in each, and apply the winner. Guards block protected paths, out-of-scope edits, failed verification and obvious secrets.
- **Handoff packets.** `jackalope handoff <file>` produces a secret-redacted packet for pasting into any chat.
- **Showcase mode.** `jackalope serve --showcase` runs from an isolated profile for clean screenshots.

## Default keybindings

Rebind them in **Settings, Keybindings**.

| Shortcut | Action |
|---|---|
| `Ctrl + T` / `Ctrl + P` | New terminal / new empty pane |
| `Ctrl + Z` / `Ctrl + Y` | Undo / redo layout action (up to 20) |
| `Alt + F` | Find in focused pane |
| `Alt + S` | Settings |
| `Alt + Space` | Back to active project |
| `Shift + Tab` / `Tab` | Cycle projects / open terminals |
| `Alt + Z` | Zoom or restore focused pane |
| `Shift + A` / `Shift + C` | Cycle active agents / focus chat |
| `F1` | Open the Guide |

## Develop and verify

```powershell
npm test                                          # node:test suite
npm run check:baseline                            # runtime integrity check
npm run test:ui                                   # headless Edge UI proof (Windows)
pwsh -NoProfile -File desktop\build.ps1           # build Jackalope.Desktop.exe
pwsh -NoProfile -File desktop\package-release.ps1 # build the release ZIP
```

## Architecture

```mermaid
flowchart LR
  Host["Jackalope.Desktop.exe\n(WinForms + WebView2)"] -->|"loopback HTTP + token"| Server["src/server.mjs"]
  Host -->|"Win32 docking"| Chats["Managed browser\nchat profiles"]
  Server --> Workbench["src/workbench.mjs\n(files, git, terminals, preview)"]
  Server --> Control["src/control.mjs + src/mux/*\n(providers, quotas, routing)"]
  Server --> UI["public/*.mjs\n(zero-build frontend)"]
```

- `src/server.mjs`: loopback server with a single-use `/auth` bootstrap, an `HttpOnly; SameSite=Strict` session cookie, Host/Origin checks and CSP.
- `src/workbench.mjs`: scoped files, editor, git changes, terminals, preview, atomic JSON storage with `.bak` recovery.
- `src/control.mjs`, `src/race.mjs`, `src/guards.mjs`, `src/verify.mjs`, `src/ledger-timeline.mjs`: routing, worktree compare, guards, verify and the ledger.
- `desktop/WorkbenchHost.cs`: the WebView2 shell with docked browser profiles.
- Design decisions: [docs/DECISIONS.md](docs/DECISIONS.md). Storage layout: [docs/STORAGE.md](docs/STORAGE.md).

## Trust model

Listens on `127.0.0.1` only, behind a per-launch session. Terminals and agents run with your OS user permissions, and the Preview pane runs the project's own Node module, so preview only projects you trust. Guards are a safety net, not an OS sandbox. Provider credentials are stripped from agent environments.

## Roadmap

Native Linux and macOS desktop apps are planned, with no committed date.

## Provider terms and affiliation

Jackalope launches official provider CLIs and docks your own local browser sessions with manual handoffs. It does not scrape APIs, automate web logins or pool credentials. You are responsible for complying with each provider's terms. Not affiliated with or endorsed by Anthropic, OpenAI, Google, xAI or Microsoft.

## Documentation

- [docs/GUIDE.md](docs/GUIDE.md): tutorial, `jackalope.toml` reference, CLI, troubleshooting (`F1` in the app)
- [docs/HOW-IT-WAS-BUILT.md](docs/HOW-IT-WAS-BUILT.md): how it was designed, built and verified
- [docs/TEAM.md](docs/TEAM.md), [docs/STATUS.md](docs/STATUS.md)
- [CHANGELOG.md](CHANGELOG.md), [SECURITY.md](SECURITY.md), [CONTRIBUTING.md](CONTRIBUTING.md), [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md), [LICENSE](LICENSE)
- Contact: thoughtformerstudio@proton.me (Thoughtformer Studio Commons)
