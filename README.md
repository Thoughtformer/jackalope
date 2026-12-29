<div align="center">

# J.A.C.K.A.L.O.P.E.

**A local meta-harness and CLI multiplexer for your AI coding agents — paid CLIs and free web chats side by side.**

[![Release](https://img.shields.io/github/v/release/Thoughtformer/jackalope)](https://github.com/Thoughtformer/jackalope/releases/latest)
[![CI](https://github.com/Thoughtformer/jackalope/actions/workflows/ci.yml/badge.svg)](https://github.com/Thoughtformer/jackalope/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/github/license/Thoughtformer/jackalope)](LICENSE)

![J.A.C.K.A.L.O.P.E. demo: control room, Live | Summary view, project setup, files, themes, sounds, library and first run](docs/assets/showcase/demo.gif)

![J.A.C.K.A.L.O.P.E. control room](docs/assets/showcase/hero-control-room.png)

![Live | Summary view: one short line per action in each agent's pane](docs/assets/showcase/summary-view.png)

</div>

**J.A.C.K.A.L.O.P.E.** is a local, Windows-first **meta-harness** and **CLI multiplexer** — one control room that runs, coordinates, and checks AI coding agents (Claude Code, Codex, Antigravity, Gemini CLI, Grok) side by side. Built with **zero npm dependencies** on **Node.js >= 24 (ESM)** and a native **C# WebView2** host.

## What you get

- **One window.** Paid CLI agents (plus local Ollama or LM Studio through Codex) and docked free web chats (ChatGPT, Claude, Gemini, Grok) beside Files, Editor, Changes, Log Editor, Compare, Preview and Tasks. Panes can be dragged, linked, zoomed (`Alt+Z`), undone and saved as layouts.
- **Live or Summary.** Switch any agent's terminal to a plain list of what it finished and what it is doing now, one line each, and keep typing in the terminal underneath. (On `main`; arrives in the next download.)
- **See what each agent has left.** Usage bars per agent, a context window meter with Compact and New session, and a distinct sound and glow when one finishes or needs you.
- **A team, not a pile of terminals.** Give agents roles with backups. An agent under 5% quota is skipped and a plain *Why* line explains each choice. A searchable per-project record shows who did what.
- **Check the work.** Run one task in several agents in isolated Git worktrees, verify each with your own command, and apply the winner. Guards block protected paths, out-of-scope edits, failed checks and obvious secrets.
- **Guided setup and workflows.** An Engineering loop with a local evidence gate, and optional skill packs you tick yourself: [mattpocock/skills](https://github.com/mattpocock/skills) and [pstack](https://github.com/cursor/plugins/tree/main/pstack) (third-party, MIT) and the seventeen-skill Jackalope suite ([Thoughtformer/jackalope-skills](https://github.com/Thoughtformer/jackalope-skills), [test results](https://github.com/Thoughtformer/jackalope-skills/blob/main/evals/RESULTS.md)). Nothing is installed without your approval. A [recommended workflow](kit/templates/recommended-workflow.md) combines the three.
- **Yours and local.** Zero npm dependencies, loopback only, 15 themes, and version history that keeps common secret files out of the first commit.

> **Limits:** the workflow and evidence gate are advisory and their records are self-reported. The gate does not stop an agent from running `git` itself. "Checked" for third-party skill packs means popularity, license and hooks, not a security audit.

A **Range** is a project folder with its own layout. A **Dogie** is a running agent or chat account in the sidebar.

## Install on Windows (ZIP)

1. Open the [latest release](https://github.com/Thoughtformer/jackalope/releases/latest) and download `jackalope-v0.5.1-win-x64.zip` and `SHA256SUMS.txt`.
2. Verify the checksum (`Get-FileHash .\jackalope-v*-win-x64.zip -Algorithm SHA256`) against `SHA256SUMS.txt`.
3. Extract the ZIP and double-click `Jackalope.Desktop.exe` (Node.js is bundled). The build is unsigned, so SmartScreen may ask for **More info, Run anyway**.
4. Answer the four first-run questions: your project, your agents, any web chats and a layout.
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

## Run from source

Needs Node.js 24 or newer. The Windows desktop app also needs PowerShell 7 and the Edge WebView2 Runtime.

```powershell
pwsh -NoProfile -File "desktop\Open JACKALOPE.ps1"   # Windows desktop app
npm start                                            # browser workbench; open the one-time link it prints
```

Interactive terminals need herdr-core; without it the shell accepts submitted commands only.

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

## How it works

```mermaid
flowchart LR
  Host["Jackalope.Desktop.exe\n(WebView2)"] -->|"loopback HTTP + session token"| Server["src/server.mjs"]
  Host --> Chats["Managed browser\nchat profiles"]
  Server --> Workbench["src/workbench*.mjs\n(files, git, terminals, preview)"]
  Server --> Control["src/control*.mjs\n(agents, quotas, routing)"]
  Server --> UI["public/*.mjs\n(no build step)"]
```

More: [decisions](docs/DECISIONS.md), [storage](docs/STORAGE.md), [how it was built](docs/HOW-IT-WAS-BUILT.md).

## Trust Model
J.A.C.K.A.L.O.P.E. listens on `127.0.0.1` only, behind a per-launch session (`HttpOnly; SameSite=Strict` cookie or `X-Jackalope-Token`). Terminals and agents run with your OS user permissions. The Preview pane executes the project's own Node module, so only preview projects you trust. Merge and commit guards block protected paths, out-of-scope edits, failed verification, and obvious secrets — they are a safety net, not an OS sandbox.

Unattended agent execution is enabled only by manifests in the built-in `agents/` folder or `~/.mux/agents`. Project folders can add terminal-pane agents but cannot enable unattended execution or change a trusted agent's binary. Provider credentials are stripped from agent environments.

## Provider Terms of Service & Affiliation
J.A.C.K.A.L.O.P.E. launches official provider CLIs and docks your own local browser sessions using manual handoffs — it does not scrape APIs, automate web logins, or pool credentials. You are responsible for ensuring your account count, usage, and workflows comply with each AI provider's Terms of Service. Not affiliated with or endorsed by Anthropic, OpenAI, Google, xAI, or Microsoft.

## Roadmap / Coming soon
Planned: native desktop apps for Linux and macOS with the same experience as the Windows app, including a native window, docked chat panes, notifications and installers. The Windows app uses Windows-only components, so the native shell will be rebuilt in a cross-platform language rather than ported. There is no committed date.

## Documentation & Contact
- [docs/GUIDE.md](docs/GUIDE.md) — Quick tutorial, `jackalope.toml` reference, CLI, and troubleshooting (`F1` in-app; `jackalope guide` prints its path)
- [docs/TEAM.md](docs/TEAM.md) — Starter team roles, `Plan > Build > Verify > Review` workflow, and file-based / `hc` delegation protocol
- [docs/STATUS.md](docs/STATUS.md), [docs/DECISIONS.md](docs/DECISIONS.md), [docs/STORAGE.md](docs/STORAGE.md)
- [CHANGELOG.md](CHANGELOG.md), [SECURITY.md](SECURITY.md), [CONTRIBUTING.md](CONTRIBUTING.md), [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md), [LICENSE](LICENSE)
- Contact: **thoughtformerstudio@proton.me** (Thoughtformer Studio Commons)
