<div align="center">

# J.A.C.K.A.L.O.P.E.

**A local meta-harness and CLI multiplexer for your AI coding agents — paid CLIs and free web chats side by side.**

[![Release](https://img.shields.io/github/v/release/Thoughtformer/jackalope)](https://github.com/Thoughtformer/jackalope/releases/latest)
[![CI](https://github.com/Thoughtformer/jackalope/actions/workflows/ci.yml/badge.svg)](https://github.com/Thoughtformer/jackalope/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/github/license/Thoughtformer/jackalope)](LICENSE)

![J.A.C.K.A.L.O.P.E. demo: control room, accounts, settings, welcome and guide](docs/assets/showcase/demo.gif)

![J.A.C.K.A.L.O.P.E. control room](docs/assets/showcase/hero-control-room.png)

</div>

Each AI coding agent (Claude Code, Codex, Antigravity, Gemini CLI, Grok) is a **harness** that runs a model. **J.A.C.K.A.L.O.P.E.** is a local, Windows-first **meta-harness** and **CLI multiplexer** — one control room that runs, coordinates, and checks those harnesses side by side. Built with **zero npm dependencies** on **Node.js >= 24 (ESM)** and a native **C# WebView2** host.

## What Jackalope Gives You

1. **Terminal multiplexer and workbench.** Paid CLI agents (Claude Code, Codex, Antigravity, Gemini CLI, Grok, plus local Ollama/LM Studio via Codex) and docked free web chats (ChatGPT, Claude, Gemini, Grok) live in one tiling window alongside Files, Editor, Changes, Log Editor, Parallel Compare, Live Preview, and Tasks.
2. **Orchestration.** Assign roles (Orchestrator, Planner, Builder, Explorer, Reviewer) with backups per role, usage-aware routing (agents under 5% remaining quota are skipped, with a plain-language *Why* line), tracked runs, per-agent alert sounds and desktop notifications, and a searchable per-project activity record.
3. **Vetted workflows available from the start.** Ships the **Engineering loop** workflow (`Align > Spec > Tickets > Build > Verify > Review > Learn > Accept`) with its local evidence gate (`jackalope gate`), plus optional, highly recommended skill packs you tick during setup: [mattpocock/skills](https://github.com/mattpocock/skills) (third-party, MIT), [pstack](https://github.com/cursor/plugins/tree/main/pstack) by poteto (third-party, MIT) and the seventeen-skill Jackalope suite ([Thoughtformer/jackalope-skills](https://github.com/Thoughtformer/jackalope-skills): `trailhead`, `kindling`, `roundup`, `corral`, `backtrail`, `tuneup`, `antlers`, `lean-execution`, `blaze`, `tracker`, `showdown`, `campfire`, `scout`, `t3l`, `almanac`, `uiux-recall`, `uiux-improve`). See [evals/RESULTS.md](https://github.com/Thoughtformer/jackalope-skills/blob/main/evals/RESULTS.md) for current skill test results.
4. **Project setup and polish.** Ranges `+` offers **New project** (name + folder picker) alongside **Open existing**, a read-only post-onboarding **next-step recommendation** card (never auto-runs), per-agent alert sounds, **15 contrast-checked themes** (dark and light), and **safer version history** that keeps common secret files (`.env`, keys, credential files) out of the first commit.

> **Skill packs and workflow:** setup offers them; nothing is installed or changed without your approval.

> **Honesty & limits:** The workflow and evidence gate are **advisory**, and local gate/activity records are **self-reported** — the gate does not install git hooks and cannot stop an agent from running `git` directly. For third-party skill packs (`mattpocock/skills`, `pstack`), **"vetted"** means checked for community popularity, license, and hooks, **not** a security audit.

## Layout and colors

The default theme is dark: background `#111318`, well `#0c0e12`, and accent `#68b8ff` (defined in `public/style.css`). The default `flow-state` layout puts a terminal with agent tabs, docked chat slots, Files, Editor, Changes and Log Editor in one window; every pane can be dragged, linked and saved as a named layout. **15 theme presets** (including light themes *Field Notebook*, *Daylight*, and *Risograph*) are available in Settings.

## Install on Windows (ZIP)

1. Open the [latest release](https://github.com/Thoughtformer/jackalope/releases/latest) and download `jackalope-v*-win-x64.zip` and `SHA256SUMS.txt`.
2. Verify the checksum (`Get-FileHash .\jackalope-v*-win-x64.zip -Algorithm SHA256`) against `SHA256SUMS.txt`.
3. Extract the ZIP and double-click `Jackalope.Desktop.exe` (Node.js is bundled). The build is unsigned, so SmartScreen may ask for **More info, Run anyway**.
4. On the Welcome screen choose **I'm new - help me set up**.
5. **Updating later:** One-click in-app updates (**Update now** → Ed25519 signature + SHA-256 verification → **Restart to update**) start with updates **after v0.5.0** on Windows ZIP installs (never automatic; git clones keep `git pull`). Users on **v0.4.0** update to the latest version by hand (back up `.jackalope` and extract the new ZIP over the same folder) or reinstall.

Already have Jackalope? See [Update an existing install](#update-an-existing-install).

## Update an existing install

Jackalope has no installer or uninstaller. Update in place. **Do not delete your Jackalope folder or extract to a new one:** your projects, layouts and chat sign-ins are in its `.jackalope` folder.

**Downloaded ZIP**
1. Close Jackalope (check the tray icon).
2. Copy the `.jackalope` folder somewhere safe.
3. Download the new ZIP from the [latest release](https://github.com/Thoughtformer/jackalope/releases/latest).
4. Extract it **over your existing Jackalope folder** and choose to replace files.
5. Run `Jackalope.Desktop.exe`.

If you already extracted to a new folder, copy `.jackalope` from the old folder into the new one while Jackalope is closed.

**Git clone**
1. Close Jackalope.
2. In the Jackalope folder, run:
   ```powershell
   git pull --ff-only origin main
   pwsh -NoProfile -File desktop\build.ps1
   ```
3. Open Jackalope as usual.

How it was designed, built and verified: [docs/HOW-IT-WAS-BUILT.md](docs/HOW-IT-WAS-BUILT.md).


- **Who it is for:** Developers, builders, and hobbyists who already use one or more AI coding assistants and want a single local workspace to route tasks, compare outputs, and enforce project guardrails without a cloud wrapper or extra API billing.
- **Install on Windows (self-contained ZIP):** Download `jackalope-v0.5.1-win-x64.zip` and `SHA256SUMS.txt` from [GitHub Releases](https://github.com/Thoughtformer/jackalope/releases), verify the checksum, extract the folder, and double-click `Jackalope.Desktop.exe` to start guided first-run setup (Node.js 24 LTS is bundled; Git is optional).
- **Unsigned build note:** `Jackalope.Desktop.exe` is currently unsigned, so Windows SmartScreen may prompt **More info → Run anyway** on first launch; verify the published SHA-256 checksum before running.
- **Supported agents:** Built-in support and one-click setup for **Claude Code**, **Codex**, and **Antigravity**, plus manifests for Gemini CLI, Aider, docked web chats (ChatGPT, Claude, Gemini, Grok, NotebookLM), and custom CLI agents via `agents/*.json`.
- **Benchmark note:** Default routing ratings in `allocation.toml` are **provisional** until you measure your own agents with the built-in blind-scored benchmark harness ([docs/BENCHMARK.md](docs/BENCHMARK.md)) and explicitly apply a proposal.
- **How it was built:** See [docs/HOW-IT-WAS-BUILT.md](docs/HOW-IT-WAS-BUILT.md) for how J.A.C.K.A.L.O.P.E. was designed, implemented, and verified.

## What It Does
- **Unified Tiling Workbench**: Arrange Terminals, docked Web Chat accounts, Files, Editor, Changes, Log Editor (with expandable inline editor toggle), Parallel Compare, Live Preview, and Tasks in one draggable, linkable, savable pane tree.
- **Config-Driven Agent Registry (`agents/*.json`)**: Built-in and trusted global manifests configure unattended agents; project manifests can add terminal-pane agents but cannot enable unattended execution or change a trusted agent's binary. Add supported CLI agents in-app via **Accounts → Agents → Add**, or use `jackalope agents add` for custom setups.
- **Parallel Multi-Agent Compare & Merge Guards**: Dispatch one task to 2–4 agents in isolated Git worktrees, run your project's declared `jackalope.toml` `verify_command` per worktree, enforce glob-aware `protected_paths` / `owned_paths` / secret scanning / verify-before-merge, and apply the winning worktree in one click. Compare runs agents that have an executable headless adapter.
- **Session Ledger, Headless CLI & Read-Only Status**: Searchable per-Range timeline (`Ledger` pane), headless `jackalope` CLI (`status`, `agents`, `verify`, `handoff`, `serve`), and a loopback-only read-only `/status` view (reachable remotely via SSH port forwarding, e.g. `ssh -L 4177:127.0.0.1:4177 <host>`).
- **Range & Dogie Model**:
  - **Range**: A project workspace root with its own saved pane layout and scoped file/git boundaries.
  - **Dogie**: A live CLI agent or docked chat account row in the sidebar with activity age, quota bars, attention indicators, and native Windows toast notifications when backgrounded.
- **Bring Your Own Subscriptions**: Coordinate CLI agents and dedicated managed Chrome/Edge chat profiles in one cockpit with quota-aware routing and fallback.
- **Built-in Power-User Tools**:
  - Per-theme Terminal ANSI color palettes + full Theme Editor (15 contrast-checked dark & light presets, palette import/export, live Logo Chroma tinting).
  - `Alt + F` deep pane finder (recursive whole-project file search, full xterm scrollback, Changes, Editor, and Log Editor diffs).
  - Inline terminal image/GIF preview strip with zoom lightbox and one-click download.
  - Save / Load / Reset named layouts (`.jackalope/saved-layouts.json`) and 20-step layout undo/redo.
  - Customizable Keybindings in Settings with conflict detection.

## Prerequisites
- **Windows release ZIP:** Self-contained — bundles its own **Node.js 24 LTS** runtime under `runtime/node/` (no separate Node.js install needed; **Git** is optional and can be installed from inside the app). Requires Windows 10/11 (x64) with Microsoft Edge WebView2 Runtime (pre-installed on Windows 11).
- **From source (developers):**
  - **Node.js >= 24** (`node -v`)
  - **PowerShell 7 (`pwsh`)** (`pwsh -v`) — Windows only; used for desktop launcher and build/release scripts
  - **Microsoft Edge WebView2 Runtime** for the Windows desktop app
- **Linux and macOS:** Use the browser workbench (`npm start` or `jackalope serve`) and CLI (`jackalope ...`). Windows and Ubuntu are covered by CI; macOS is expected to work in browser/CLI modes but is not covered by CI.
- *(Optional)* Install **herdr-core** for interactive terminals; otherwise the pipe shell accepts submitted commands only.

## Quick Start
```powershell
# Desktop app (from release ZIP: double-click Jackalope.Desktop.exe directly)
# Note: Jackalope.Desktop.exe is currently unsigned; Windows SmartScreen may prompt "More info -> Run anyway".
# Verify the SHA-256 checksum on the GitHub Release page before running.

# From source (Windows desktop):
pwsh -NoProfile -File "desktop\Open JACKALOPE.ps1"

# Or run the loopback workbench in a browser (Windows / Linux / macOS):
npm start
```
Open the one-time authentication link printed in the terminal. `jackalope serve` also starts the browser workbench. Docked chats require the Windows desktop host; in a browser, open chats separately and use copy-and-paste packets.

### Platform support

| Feature | Windows | Linux / macOS |
|---|---|---|
| Command-line tools (`jackalope`, `mux`) | Yes, Node >= 24 | Yes, Node >= 24 |
| Routing, allocation, agent onboarding, packets, workflows | CLI and browser workbench | CLI and browser workbench |
| Workbench window | Native desktop app or browser | Browser (`jackalope serve`) |
| Docked web chat panes | Desktop app only | No; open chats separately and copy and paste packets |
| Interactive terminals | Install herdr-core; otherwise submitted commands only | Install herdr-core; otherwise submitted commands only |
| File clipboard copy | Yes | No |
| Native toasts and tray icon | Desktop app | No; browser notifications may be available |
| Installer / release bundle | ZIP bundle | None; run from source |
| Automated testing | `windows-latest` | `ubuntu-latest`; macOS not in CI |

Per Herdr's documentation, its installers cover Linux and macOS, the macOS build is Apple silicon, and herdr-app on Linux needs a Vulkan driver.

## Default Keybindings
All shortcuts can be rebound in **Settings → Keybindings**:

| Shortcut | Action |
|---|---|
| `Ctrl + T` | Open a new terminal pane |
| `Ctrl + P` | Open a new empty pane |
| `Ctrl + Z` / `Ctrl + Y` | Undo / Redo layout action (up to 20 steps) |
| `Alt + F` | Deep find in focused pane |
| `Alt + S` | Open Settings |
| `Alt + Space` | Return to active Project workbench |
| `Shift + Tab` | Toggle through Projects |
| `Tab` | Cycle through open terminals |
| `Alt + Z` | Zoom / restore focused pane (`Ctrl + Z` also restores) |
| `Shift + A` | Cycle active agents |
| `Shift + C` | Focus Chat pane and text field |
| `F1` | Open the built-in Guide (`docs/GUIDE.md`) |

## Verification & Packaging
```powershell
npm test                                         # Unit & integration suite (node:test)
npm run check:baseline                           # Runtime integrity check
npm run test:ui                                  # Headless Edge live UI feature proof
npm run export:layout -- <name>                  # Export a cleaned starter layout
pwsh -NoProfile -File desktop\build.ps1          # Compile Jackalope.Desktop.exe
pwsh -NoProfile -File desktop\package-release.ps1 # Build clean release ZIP in output/release/
```

## Architecture
```mermaid
flowchart LR
  Host["Jackalope.Desktop.exe\n(WinForms + WebView2)"] -->|"Loopback HTTP + HttpOnly Cookie / Token"| Server["src/server.mjs\n(127.0.0.1, Host/Origin/CSP)"]
  Host -->|"Win32 SetParent docking"| Chats["Managed Browser\nChat Profiles"]
  Server --> Workbench["src/workbench.mjs\n(Files, Git, ConPTY, Preview)"]
  Server --> Control["src/control.mjs + src/mux/*\n(Providers, Quotas, Routing)"]
  Server --> UI["public/*.mjs\n(13 Typed ESM Workbench Modules)"]
```

- `agents/` — Built-in agent manifests; `~/.mux/agents/` holds trusted global manifests and `.jackalope/agents/` holds limited project manifests.
- `src/server.mjs` — Loopback HTTP server (`127.0.0.1`), single-use `/auth` bootstrap → `HttpOnly; SameSite=Strict` session cookie (plus `X-Jackalope-Token` header), Host/Origin checks, CSP.
- `src/workbench.mjs` — Scoped filesystem/editor/git-diff/changes, PTY/POSIX terminals, local preview server, atomic `fsync` JSON storage (`schemaVersion: 1` + `.bak` recovery).
- `src/control.mjs`, `src/agent-registry.mjs`, `src/race.mjs`, `src/project-profile.mjs`, `src/verify.mjs`, `src/guards.mjs`, `src/ledger-timeline.mjs` — Config-driven agent registry (manifest metadata + `acpRequest` helper), parallel Git worktree compare, `jackalope.toml` profiles, real project verify with process-tree timeout kill, glob-aware merge/commit guards + secret scanning, searchable session ledger, quota routing, skills/workflows.
- `bin/jackalope.mjs` — Headless CLI (`status`, `agents`, `verify`, `handoff`, `serve`).
- `public/` — Zero-build ESM frontend: 13 `// @ts-check` modules (`pane-tree.mjs`, `pane-finder.mjs`, `pane-changes.mjs`, `pane-files.mjs`, `pane-terminal.mjs`, `pane-chat.mjs`, `pane-race.mjs`, `pane-ledger.mjs`, `status.mjs`, `keybindings.mjs`, `theme-editor.mjs`, `terminal-theme.mjs`, `terminal-media.mjs`), alongside unchecked entrypoints (`app.mjs`, `ui-tools.mjs`) and `style.css`.
- `desktop/WorkbenchHost.cs` — WinForms + WebView2 desktop shell with docked browser profiles and foreground Explorer integration.

## Roadmap / Coming soon
Planned: native desktop apps for Linux and macOS with the same experience as the Windows app, including a native window, docked chat panes, notifications and installers. The Windows app uses Windows-only components, so the native shell will be rebuilt in a cross-platform language rather than ported. There is no committed date.

## Trust Model
J.A.C.K.A.L.O.P.E. listens on `127.0.0.1` only, behind a per-launch session (`HttpOnly; SameSite=Strict` cookie or `X-Jackalope-Token`). Terminals and agents run with your OS user permissions. The Preview pane executes the project's own Node module, so only preview projects you trust. Merge and commit guards block protected paths, out-of-scope edits, failed verification, and obvious secrets — they are a safety net, not an OS sandbox.

Unattended agent execution is enabled only by manifests in the built-in `agents/` folder or `~/.mux/agents`. Project folders can add terminal-pane agents but cannot enable unattended execution or change a trusted agent's binary. Provider credentials are stripped from agent environments.

## Provider Terms of Service & Affiliation
J.A.C.K.A.L.O.P.E. launches official provider CLIs and docks your own local browser sessions using manual handoffs — it does not scrape APIs, automate web logins, or pool credentials. You are responsible for ensuring your account count, usage, and workflows comply with each AI provider's Terms of Service. Not affiliated with or endorsed by Anthropic, OpenAI, Google, xAI, or Microsoft.

## Documentation & Contact
- [docs/GUIDE.md](docs/GUIDE.md) — Quick tutorial, `jackalope.toml` reference, CLI, and troubleshooting (`F1` in-app; `jackalope guide` prints its path)
- [docs/TEAM.md](docs/TEAM.md) — Starter team roles, `Plan > Build > Verify > Review` workflow, and file-based / `hc` delegation protocol
- [docs/STATUS.md](docs/STATUS.md), [docs/DECISIONS.md](docs/DECISIONS.md), [docs/STORAGE.md](docs/STORAGE.md)
- [CHANGELOG.md](CHANGELOG.md), [SECURITY.md](SECURITY.md), [CONTRIBUTING.md](CONTRIBUTING.md), [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md), [LICENSE](LICENSE)
- Contact: **thoughtformerstudio@proton.me** (Thoughtformer Studio Commons) 
