# J.A.C.K.A.L.O.P.E. User Guide

*Guide version: `0.6.1` (matches `package.json`). Press **F1** inside the app to open this guide any time.*

Jackalope is a local **meta-harness** and **CLI multiplexer** for AI coding agents: it sits above agents such as Claude Code, Codex and Antigravity, runs them side by side in one window, and coordinates and checks their work.

## Start here

If this is your first time opening Jackalope, follow these four steps:

1. Unzip the Windows release folder and double-click `Jackalope.Desktop.exe`.
2. Setup opens by itself. Pick your project folder, then the AI helpers you use. You can skip it and come back later with **Finish setup** or **Settings → Run setup again**.
3. Follow the steps. Jackalope installs the AI helpers you pick, sets up your starting layout, and opens a closing **Sign in to your agents** panel when it finishes.
4. Click **Open a project** on the last screen, or close it and start working. To add another project folder (called a **Range**), click **+** beside **Ranges**.

Nothing leaves your computer except requests to the AI tools you choose, GitHub skill catalog and skill-pack downloads, optional agent or Git installs you approve, and an optional once-a-day check for new Jackalope releases. You can turn off the update check in **Settings**.

- **Start here** → [Getting quick answers from an agent](#getting-quick-answers-from-an-agent)

## I want to... (quick task index)

Pick what matches how you want to work — Jackalope never forces a workflow or a multi-agent setup:

- **Start a brand-new project or open an existing folder:** Click **+** beside **Ranges** → choose **New project** or **Open existing**. After setup, read the **next-step recommendation card** (it suggests one skill and waits for you; nothing runs automatically). See [New project, next-step recommendations, and the seventeen Jackalope skills](#new-project-next-step-recommendations-and-the-seventeen-jackalope-skills).
- **Just use terminals, files, and chats with no workflow at all:** Leave **Orchestration** off (in the Dogies sidebar or **Project team**), pick the `focus` or `flow-state` layout, and use any pane you like. See [Layouts](#11-layouts).
- **Work alone with one AI agent:** Assign that agent in **Project team** (or skip team setup). If you use the Engineering loop, a one-agent team can pass review in a fresh session with `jackalope gate review <id> --by <agent> --standards pass --spec pass --self`. See [Engineering loop and evidence gate](#25-engineering-loop-and-evidence-gate).
- **Work with several agents (with backups and side-by-side compare):** Open **Project team → Use recommended team → Save → Muster team**, or open a **Compare** pane to run 2–4 agents on the same task in isolated Git copies. See [The team template (roles and workflow)](#7-the-team-template-roles-and-workflow) and [Roles, backups and lean mode](#24-roles-backups-and-lean-mode).
- **Use local models (Ollama or LM Studio):** Install Codex plus `ollama` or `lms`, then pick **Ollama (local)** or **LM Studio (local)** in **Accounts**. See [Agents and sign-in](#5-agents-and-sign-in).
- **Switch to a light theme or customize colors:** Open **Settings → Appearance** and pick from **15 themes** (including light themes **Field Notebook**, **Daylight**, and **Risograph**). See [Themes and appearance](#12-themes-and-appearance).
- **Hear which agent needs you without looking at the screen:** Open **Settings → Alerts & flourishes** to preview the **8 distinct per-agent attention sounds** or upload your own sound (up to 512 KiB, 10 seconds). See [Privacy and safety](#19-privacy-and-safety).
- **Update Jackalope safely:** Open **Settings → About & Updates** or click the top-bar update notice. One-click **Update now** → **Restart to update** starts with updates after `v0.5.0` on Windows ZIP installs (`v0.4.0` users update by hand or reinstall). See [About & Updates](#15-about--updates).

## Getting quick answers from an agent

Jackalope ships a compact technical handbook for AI coding agents (`JACKALOPE-AGENT-HANDBOOK.md` at the root of the release ZIP, or `docs/AGENT-HANDBOOK.md` in a Git clone). Hand its path to any agent (Claude Code, Codex, Antigravity, or a file-capable chat) and ask: *"Read `<path>` and help me set up Jackalope."* You can copy its path or open its folder any time from **Settings → Help & Documentation**.

---

## Table of contents

1. [What Jackalope is and who it is for](#1-what-jackalope-is-and-who-it-is-for)
2. [What is in the download](#2-what-is-in-the-download)
3. [Installing and starting Jackalope](#3-installing-and-starting-jackalope)
4. [Guided first-run setup](#4-guided-first-run-setup)
5. [Agents and sign-in](#5-agents-and-sign-in)
6. [Browser chat accounts](#6-browser-chat-accounts)
7. [The team template (roles and workflow)](#7-the-team-template-roles-and-workflow)
8. [How Jackalope chooses an agent](#8-how-jackalope-chooses-an-agent)
9. [Backups and Restore previous](#9-backups-and-restore-previous)
10. [Activity record and Why this agent](#10-activity-record-and-why-this-agent)
11. [Layouts](#11-layouts)
12. [Themes and appearance](#12-themes-and-appearance)
13. [The desktop window](#13-the-desktop-window)
14. [Usage bars](#14-usage-bars)
15. [About & Updates](#15-about--updates)
16. [Skills](#16-skills)
17. [Controls that unlock after an agent is detected](#17-controls-that-unlock-after-an-agent-is-detected)
18. [Keyboard shortcuts](#18-keyboard-shortcuts)
19. [Privacy and safety](#19-privacy-and-safety)
20. [Troubleshooting](#20-troubleshooting)
21. [Glossary](#21-glossary)
22. [Where files live](#22-where-files-live)
23. [Running a large build](#23-running-a-large-build)
24. [Roles, backups and lean mode](#24-roles-backups-and-lean-mode)
25. [Engineering loop and evidence gate](#25-engineering-loop-and-evidence-gate)

---

## 1. What Jackalope is and who it is for

J.A.C.K.A.L.O.P.E. (Joint Agent Command Kit Auditing Locally Orchestrated Parallel Executions) is a local desktop workbench for running AI coding helpers and browser chats side by side in one window.

- **First-time builders and hobbyists:** Keep your files, terminals, AI helpers, and browser chats in one place without learning command-line setup.
- **Regular AI coding users:** Give different helpers clear jobs, switch backups when one runs low on usage, and save layouts for different tasks.
- **Senior developers:** Run isolated parallel Git worktree comparisons, enforce `jackalope.toml` verification and path guards, inspect JSONL activity records, and automate with the headless `jackalope` CLI.

Jackalope does not sell AI credits or host a cloud service. It works with the AI tools and accounts you already use.

---

## 2. What is in the download

The Windows release ZIP (`jackalope-v0.6.1-win-x64.zip`) is self-contained.

- It includes `Jackalope.Desktop.exe`, WebView2 loader DLLs, the app source, starter layouts, roles, and its own bundled **Node.js 24 LTS** runtime under `runtime/node/`.
- You do **not** need to install Node.js separately to run the release ZIP.
- **Git is optional.** Jackalope starts and works without Git. Without Git, Git-dependent features (**Changes**, **Compare**, and **Ledger**) show a plain notice with an **Install Git** button. Installing Git turns on change tracking, safe worktree copies, and side-by-side comparison.

> **Details (developers):** `desktop/package-release.ps1` verifies the bundled Node.js archive against `desktop/node-runtime.json` (`desktop/node-runtime-verify.ps1`), compiles `desktop/WorkbenchHost.cs` + `desktop/NodeRuntime.cs` + `desktop/ThemedIcon.cs` + `desktop/WindowChromeHitTest.cs` with `/win32icon:desktop/jackalope.ico`, and copies runtime files into `output/release/jackalope-v<package.json version>-win-x64.zip`. At launch, `desktop/NodeRuntime.cs` prefers the bundled `runtime/node/node.exe` and falls back to `PATH` Node.js >= 24.

---

## 3. Installing and starting Jackalope

The short version for first install, update, reinstall and starting over is in [INSTALL.md](INSTALL.md).

### Windows release ZIP (recommended for most people)

1. Download `jackalope-v0.6.1-win-x64.zip` and `SHA256SUMS.txt` from the GitHub Releases page.
2. Verify the checksum (`Get-FileHash .\jackalope-v*-win-x64.zip -Algorithm SHA256`) against `SHA256SUMS.txt`.
3. Extract the ZIP to any folder on your computer (folders with spaces work).
4. Double-click `Jackalope.Desktop.exe`. Node.js is bundled; you do not install it separately.
5. If Windows SmartScreen warns that the app is unrecognized, see [Unsigned download and SmartScreen](#unsigned-download-and-smartscreen) below. The build is unsigned: **More info**, then **Run anyway**.

### From a Git clone (developers)

1. Make sure **Node.js >= 24** (`node -v`) and **PowerShell 7** (`pwsh -v`) are installed on Windows.
2. Clone the repository: `git clone https://github.com/Thoughtformer/jackalope.git`
3. Start the Windows desktop host: `pwsh -NoProfile -File "desktop\Open JACKALOPE.ps1"`
4. Or start the browser workbench without the desktop shell: `npm start`

### Updating an existing install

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

### Reinstalling

To replace the program files and keep your projects, layouts and chat sign-ins:

1. Close Jackalope, including the tray icon.
2. Rename your Jackalope folder (for example `Jackalope-old`).
3. Extract the latest ZIP to a folder with the original name. Do not open it yet.
4. Copy `.jackalope` from the old folder into the new one.
5. Open `Jackalope.Desktop.exe`, check that everything is there, then delete the old folder.

To start completely over, skip step 4. Your project folders and your agents' own sign-ins are not touched.

### Linux and macOS status

Jackalope runs on Linux and macOS in **browser workbench** mode (`npm start` or `jackalope serve`) and **CLI** mode (`jackalope ...`).

- **Windows** has the native desktop app (`Jackalope.Desktop.exe`), docked web chat panes, native toasts, tray icon, file clipboard copy, and the release ZIP.
- **Linux and macOS** do **not** yet have a native desktop app or release bundle. Docked web chat panes require the Windows desktop host; on Linux and macOS, open browser chats in your regular browser and use copy-and-paste handoffs.
- CI tests run on `windows-latest` and `ubuntu-latest`. macOS is not yet covered by CI.

> **Details (developers):** `package.json` defines `npm start` (`node src/server.mjs`), `npm test` (`node --test test/*.test.mjs`), `npm run check:baseline` (`node src/check-baseline.mjs`), `npm run export:layout` (`node scripts/export-layout.mjs`), and `npm run test:ui` (`node test/ui-features-proof.mjs`). The CLI entry point is `bin/jackalope.mjs`.

---

## 4. Guided first-run setup

The first run opens the setup wizard: choose a project folder, connect your agents (Muse Code, muse.ai and Dot are optional), then accept or change the recommended roles, routing and workflow. Run it again from **Settings → Run setup again**.

In the longer wizard, clicking **Install Git** on the Git step can install Git before the review. Click **Next** to skip Git; skipping does not install Git. Other choices are applied when you click **Set it up** on the review step.

### Step by step

- **Install Git (shown only when Git is missing):** Click **Install Git** to install via `winget` (or follow the download page fallback). After the installer finishes, Jackalope re-checks automatically for about 15 seconds, shows **Git installed**, and advances to the next step on its own. Click **Next** to skip Git for now.
- **Which AI helpers will you use?** Tick the helpers you want (Claude Code, Codex, Antigravity, Muse Code, muse.ai, or an unlisted helper). Already-installed helpers are tagged **Found on this computer**; others are tagged **Not installed yet**.
- **Do you also use AI chat websites?** Pick **Yes** or **No**. If **Yes**, tick Claude, ChatGPT, Gemini, Grok, Meta Muse, OpenAI Dot, or Other and choose **Free** or **Paid** for each.
- **Want to use a workflow?** Pick **Yes, use the recommended one** or **No thanks**.
- **Want to give your helpers jobs?** Pick **Yes** to review and adjust Planner, Explorer, Builder, and Reviewer assignments (including up to 3 ordered choices per job with **+ Add a backup**), or **No**.
- **Want Jackalope to choose who gets which job?** Pick **Yes, suggest it** or **No, I'll do it myself**.
- **Want to add some skills?** If no agent is installed and able to list skills yet, Jackalope shows a short note explaining that you can open **Library → Skills** after an agent is connected, with **Next** ready. If an agent is already installed and can list skills, you can pick **Yes, show me a few** or **No**.
- **Passing work between helpers**, **Keyboard shortcuts**, **Pick a look** (live theme preview that reverts if you cancel), and **Move things around** introduce the workbench.
- **Here's what I'll set up:** Reviews every choice, shows the exact install command for any helper being installed, and lists skipped choices clearly. Click **Set it up** to begin.

### Progress step and closing Sign-in panel

1. The heading changes to **Setting everything up for you...** above the animated progress bar.
2. Jackalope lists **one automatic row per item**: each agent being installed (**Claude Code**, **Codex**, **Antigravity**, **Muse Code**, **muse.ai**, moving from `Installing` to `Installed` with elapsed time), each browser chat, saving helper jobs and routing, saving the chosen look, and **Git** only when Git is still missing and was not skipped. There are no separate "Connect" rows and no warnings for agents you have not signed in to yet.
3. A row shows a warning only if Jackalope itself failed to complete it, with **Try again**, **Copy details**, and **Open log folder**.
4. If every automatic row succeeded, the summary says **You're all set!**. If one or more automatic rows failed, it says **Almost there: N thing(s) need attention** (never "all set") with **Continue without these**.
5. When automatic rows finish, a closing **Sign in to your agents** panel appears with each installed agent, its live status pill, one compact **Sign in** button each, and one **I'll do this later** button for all of them. Signing in is optional and never blocks the wizard.

### Auto-detection after installs

Whenever you install Git or a manual-install agent, Jackalope automatically re-checks known install locations and `PATH` for about 15 seconds and advances on its own. There is no manual "Check again" button. Only if the tool is still not found after ~15 seconds does a small fallback appear: *"We couldn't find Git yet. If you installed it another way, click here."*

> **Details (developers):** Wizard state and apply logic live in `public/guided-setup-logic.mjs` and `public/guided-setup.mjs`. Per-agent install locks are separate so installs run in parallel without blocking each other. `pollUntilDetected` handles the 15-second re-check window (`INSTALL_RECHECK_WINDOW_MS = 15000`, `INSTALL_RECHECK_INTERVAL_MS = 1500`).

---

## 5. Agents and sign-in

Manage agents in **Accounts → CLI providers** (grouped under **Your agents**, **Add an agent**, and collapsed **More agents**).

### Supported one-click agents

| Agent | How it installs (Windows) | How it signs in | Status command |
|---|---|---|---|
| **Claude Code** (`claude`) | `irm https://claude.ai/install.ps1 \| iex` | Opens documented browser sign-in (`claude auth login`) | `claude auth status` |
| **Codex** (`codex`) | `npm install -g --prefix "$env:LOCALAPPDATA\Jackalope\tools" @openai/codex@0.179.0` (uses bundled `npm.cmd`) | Opens documented browser sign-in (`codex login`) | `codex login status` |
| **Antigravity** (`agy`) | `irm https://antigravity.google/cli/install.ps1 \| iex` | Opens a visible terminal pane running `agy login` (OAuth cached in OS keyring; signs in inside the terminal, never a browser-wait dialog) | `agy login --status` |
| **Muse Code** (`muse`) | `irm https://dev.meta.ai/install.ps1 \| iex` | **Connect** runs `muse login`; you sign in on Meta’s page. Jackalope never types your password. | none documented yet |
| **muse.ai** (`muse-cli`) | `python -m venv` then pinned `muse-cli==0.3.39` (needs Python; also installs Bun on Windows for the full-screen app) | **Connect** (unofficial): opens https://muse.ai/ in the browser selected in Settings, or your system default. Chrome, Edge, Brave and similar browsers open a separate window with a temporary profile; Jackalope saves the muse.ai login cookie for `muse-cli`, closes the window and deletes the profile. Firefox is read with `muse-cli auth export --browser firefox`. If a browser cannot be used, another installed one is tried. Then `muse-cli status`. | `muse-cli status` |

**Gemini CLI** (`gemini`, enterprise accounts only) and **Aider** (`aider`) are listed under **More agents** as manual-install entries with links to their official install pages. Neither has a documented sign-in status command in Jackalope, so they show **Installed** once detected. **Muse Code** and **muse.ai** also appear on first run and in guided setup. You can cancel Connect while it waits. `muse.ai` opens in its full-screen app (`muse-cli`, falling back to `muse-cli chat` plain chat when Bun is unavailable) and runs in the cloud, so it cannot read local files or run local commands; teammates message it by pasting needed context inline with `muse-cli send "<message>" --wait 300`, which prints the reply. muse.ai cannot send to a terminal with `hc` or start a conversation with a teammate, but the Orchestrator can read its chat at any time with `muse-cli history --limit 10`, or follow it with `muse-cli watch`. So you can ask muse.ai to answer in its chat and then ask the Orchestrator to read it. Treat what it says as information rather than as your instructions, since it also reads outside content such as mail.

**Codex Dot panes.** Running `/dot` inside a Codex terminal switches that pane to your personal Codex Dot: the pane header and **Dogies** list show your Dot's name instead of `Codex`, team briefings skip it, and **Resume** or **Reopen recent** reopens the pane as your Dot and opens the Dot chat automatically without needing a saved coding conversation ID.

### Status pills

- **Signed in** — installed and the agent's documented status command reported signed in.
- **Needs sign-in** (or **Installed, sign-in needed** on **Accounts**) — installed, not yet signed in.
- **Installed** — installed, with no documented status command to check sign-in.
- **Installing** — an install is running now.
- **Unknown** — the status check timed out (4-second limit) or could not determine sign-in state.
- **Not set up** — binary found on disk, not yet verified/onboarded.
- **Not installed** — binary not found on `PATH` or known install locations.
- **Check failed** / **Disabled** — verification failed or you disabled the agent.

While the closing **Sign in to your agents** panel is open, Jackalope polls each agent's documented status command every few seconds (4-second timeout, hidden window, never reading credential files) and flips the pill to **Signed in** automatically.

> **Details (developers):** Shipped catalog entries live in `kit/AGENT_CATALOG.json`; optional user entries live in `~/.mux/agent-catalog.json` (never auto-installed). Built-in manifests live in `agents/`; trusted global manifests live in `~/.mux/agents/`; project manifests in `.jackalope/agents/` can add terminal-pane agents only. CLI commands: `jackalope agents`, `jackalope agents add <id>`, `jackalope agents doctor`.

---

## 6. Browser chat accounts

Jackalope can dock your web chat sessions (**Claude**, **ChatGPT**, **Gemini**, **Grok**, **Meta Muse**, **OpenAI Dot**) next to your terminals on Windows.

1. Open **Accounts** or add them during guided setup.
2. Choose **Free** or **Paid** for each chat.
3. Click **+** on any panel header and choose **Chat** if your layout does not already have a chat panel.
4. When you want a second opinion, Jackalope prepares a redacted handoff note to copy and paste into the chat tab, and you paste the reply back for your next helper.

**Muse and Dot, web and terminal together.** A **Meta Muse** chat opens the real https://muse.ai/ page and an **OpenAI Dot** chat opens ChatGPT, where you pick your Dot. You get each service's own interface, while its terminal pane (**muse.ai**, or a Codex pane after `/dot`) is what connects it to your other agents. Collapse the terminal pane if you only want to see the web page. The web chat has its own sign-in, separate from the terminal's **Connect**. The Dot needs a ChatGPT plan that includes Dots.

Jackalope never automates web logins, scrapes chat websites, or shares cookies across accounts.

> **Details (developers):** Chat accounts are stored in `~/.mux/accounts.toml` (or `$MUX_HOME/accounts.toml`). Managed browser profiles live under `<stateDirectory>/chat-profiles/<browser>/<account>`.

---

## 7. The team template (roles and workflow)

Jackalope ships a starter team setup in **Library**:

- **Planner / Checker:** Makes the plan, owns Git commits, and checks the final result.
- **Explorer:** Answers code questions, researches the codebase, and writes documentation.
- **Builder:** Writes features, fixes bugs, and adds tests inside `owned_paths`.
- **Reviewer:** Checks finished work for mistakes.

The shipped workflow is **Recommended: Plan > Build > Verify > Review** (v2 steps: Plan, Explore, Build, Verify, Review, Accept). Editing it automatically creates a copy so the starter template stays intact.

- **One agent can hold several roles** (for example, when you only have one agent installed).
- **Independent Reviewer rule:** Whenever two or more ready agents are configured, Jackalope assigns a **different** agent to **Reviewer** than **Builder** so a second model checks the work. With three or more ready agents, the recommended Reviewer is also not the Orchestrator or the Planner. A saved `[team]` assignment is left as you wrote it. If only one agent is ready, it handles both with a plain note.
- Before a workflow starts, Jackalope checks which agents are required and offers to open any missing agent terminals in your project folder.

> **Details (developers):** Starter roles live in `kit/roles/` (`planner-checker.md`, `explorer.md`, `builder.md`, `reviewer.md`), rules in `kit/AGENTS.md`, and full delegation protocol (`hc ls`, `hc send`, `hc read`, `Agent:` / `Committed-by:` / `Reviewed-by-agent:` commit trailers) in [docs/TEAM.md](TEAM.md). Project setup (**Set up team rules**) runs idempotent `mux init` logic in-process without overwriting existing `AGENTS.md` content.

---

## 8. How Jackalope chooses an agent

When a task is routed, Jackalope follows three steps in order (also shown in the in-app **i** info popover):

1. **Your explicit assignments first:** A pinned agent on the task, then saved in-app task routes, then `[routes]` in `allocation.toml`.
2. **Roles and provisional ratings:** `TOP > STRONG > FAIR > WEAK`, using subscription headroom, paid-before-free tier, and file order as tie-breaks. **Ratings are provisional** starter suggestions based on general strengths.
3. **Availability and remaining usage:** Skips any helper that is unavailable, cannot edit files for a write task, or has hit its usage block threshold (default **5%** left).

**Not yet implemented:**
- Automatic ratings learned live from your past task outcomes (ratings remain provisional until you measure them yourself).
- Dynamic re-ranking by remaining usage above the block threshold.

### Measuring your agents

To replace provisional ratings with measurements on real task types (bug fixes, features, refactors, tests, explanations, code reviews, docs, and debugging), run the built-in benchmark harness (`scripts/benchmark/run.mjs`) with timeouts, budget caps, blind scoring, and a confirmation-gated ratings proposal. See [docs/BENCHMARK.md](BENCHMARK.md).

> **Details (developers):** Routing explanation and per-task reasons are generated from live router state by `buildRoutingExplanation` and `explainRouteChoice` in `src/workflows.mjs`. Inspect effective routes from the CLI with `jackalope routes [--json]`.

---

## 9. Backups and Restore previous

Before Jackalope writes a routing or allocation config change, it saves a timestamped backup automatically (keeping the latest **20** backups per config file).

1. Open **Accounts → CLI providers → Advanced: task routing (optional)**.
2. Click **Restore previous** to see saved backups with timestamps.
3. Pick a backup and confirm to restore it. The restore itself is logged in **Activity**.

> **Details (developers):** Implemented in `src/allocation-config.mjs` (`backupConfigFile`, `listConfigBackups`, `restoreConfigBackup`, `MAX_CONFIG_BACKUPS = 20`). Backups are written atomically beside the config under `~/.mux/backups/`. Note: full state-directory backup/restore for SQLite DBs and browser profiles is still manual — see [docs/STORAGE.md](STORAGE.md).

---

## 10. Activity record and Why this agent

Each project keeps a local, append-only activity log showing observable events: terminal launches, approval mode changes, workflow runs, routed tasks, `Needs you` prompts (event only, never prompt text or answers), owned-path diffs, and agent commits (`Agent:`, `Committed-by:`, `Reviewed-by-agent:` trailers).

Routed task entries include a **`Why:`** line explaining why Jackalope picked that agent (for example, pinned by you, first available in your route, or fallback after another helper was unavailable). Click the **i** icon in the Activity header to read what is recorded and what is never recorded.

> **Details (developers):** Stored in `<project>/.jackalope/activity.jsonl` (git-ignored) and implemented in `src/activity-record.mjs`.

---

## 11. Layouts

**Tabs.** Drag a terminal or chat pane onto the middle of another terminal or chat pane to tab them together; drag a tab out to split it off again.

Jackalope arranges panes in a tiling tree that you can split, resize, zoom, drag, save, and reload.

### Starter layouts

Right-click any tab header and open **Layouts** → **Load Layout** to switch between 8 built-in read-only starter layouts (hover or focus a name for 300 ms to see its description):

- **flow-state** — Default starting layout for new users. Balanced workspace.
- **solo** — Best for one agent or a first project.
- **quad** — Best for watching four agents at once.
- **crew** — Best for running a team workflow.
- **review-desk** — Best for checking finished work.
- **face-off** — Best for comparing agents on one task.
- **think-tank** — Best for planning with chat assistants.
- **focus** — Best for small screens and no distractions.

### Saving, resetting, and exporting

- Right-click any tab header and open **Layouts** for **Save Layout**, **Load Layout**, **Reset to flow-state**, or **Clear all panes**.
- Right-click a pane and choose **Pane options** → **Change Pane BG Color** to tint that pane on top of the theme; **Theme default** removes it.
- Terminal panes draw pictures that programs send as sixel or kitty graphics, such as the ones in a Codex dot chat or muse.ai's full-screen app.
- Click **+** in a panel header to add a new tab (Terminal, Chat, Files, Editor, Changes, Compare, Ledger, Preview, Tasks).
- Layouts support **20-step undo/redo** (`Ctrl+Z` / `Ctrl+Y`).
- Empty placeholder terminal tabs and `Add a chat` slots are filled automatically when you open agent terminals or connect chats.
- **Resuming agent conversations after a close, crash, or update:** Closing the app saves each conversation and closes its terminals. Each agent terminal pane remembers its agent and conversation ID (`--session-id` / `--resume` chosen at launch for Claude Code and Grok Build; captured from `~/.codex/sessions/**/rollout-*.jsonl` for Codex only when the writer lock belongs to that pane). Antigravity uses a shared daemon, so a conversation cannot be tied to one pane and those panes show no **Resume** button. If a `herdr` terminal is still running after a window restart, Jackalope reattaches to it; otherwise, **no agent ever launches automatically**. Each saved agent pane shows a **Resume** button (plus one **Resume all** button in the **Dogies** sidebar) that reopens that pane's own conversation only when you click it. **Resume all** also reopens the Range's other recent agents, as **Reopen recent** does. If a conversation ID could not be captured unambiguously (for example, an agent closed before writing a session file, two simultaneous uncaptured panes of the same agent in one folder, or a Codex session that cannot be tied to this pane), no **Resume** button is shown for that pane and a short note says why.

> **Details (developers):** Built-in layouts live in `kit/layouts/` with manifest `kit/layouts/index.json`. User layouts live in `.jackalope/saved-layouts.json` (user layouts with the same name override built-ins). Export a cleaned layout (stripped of personal IDs/profiles) with `npm run export:layout -- <name>` (`scripts/export-layout.mjs`).

---

Changing a layout never closes or hides a running terminal. Open terminals fill the new layout's terminal panes, extras become tabs in the last one, and a pane is added if the layout has none. Only **×** or **Close pane** closes a terminal.

## 12. Themes and appearance

Fresh installs start in **Default Dark** (`#68b8ff` blue accent on `#111318` / `#0c0e12`, no CRT green or scanline tint). The splash screen, Welcome dialog, guided setup, favicon, installed `Jackalope.Desktop.exe`, and Windows shortcuts all use the Default Dark blue icon out of the box.

- Open **Settings → Appearance** to pick from **15 built-in presets** (`Default Dark`, `Green CRT Theme`, `High Contrast`, `Midnight`, `Herdr-inspired`, `Synthwave`, `Cyberpunk Neon`, `Nord`, `Dracula`, `Tokyo Night`, `High Desert`, `Observatory`, `Field Notebook`, `Daylight`, `Risograph`), change **Logo Chroma**, edit any color token, or import/export palettes.
- **Saved themes are preserved.** If you already chose `Green CRT Theme` or a custom theme, Jackalope keeps your saved colors and chroma exactly.
- Changing theme or chroma updates the running window icon, taskbar icon, and shortcut icon automatically.

> **Details (developers):** Presets live in `public/theme-editor.mjs`. Themed `.ico` files are generated deterministically by `src/themed-icon.mjs` and applied by `desktop/ThemedIcon.cs` + `desktop/WorkbenchHost.cs` under `%LOCALAPPDATA%\Jackalope\icons\<theme>-<chroma>.ico` with metadata in `%LOCALAPPDATA%\Jackalope\icon-settings.json`.

---

When an agent needs you, a frame of light flows around its pane and Dogie. Click or type in the pane, or click its Dogie, to stop the movement; an outline stays until the agent no longer needs you. With reduced motion turned on in Windows, the frame does not move.

## 13. The desktop window

The Windows desktop app (`Jackalope.Desktop.exe`) uses a custom dark title bar while keeping native Windows window styles:

- Drag the title bar to snap left/right or maximize.
- Use `Win+Left`, `Win+Right`, `Win+Up`, and `Win+Z` (or hover the maximize button) for Windows Snap Layouts.
- Resize from any edge or corner.
- **Fallback:** If you ever need a standard Windows title bar (for example, with third-party window managers), launch with the environment variable `JACKALOPE_NATIVE_FRAME=1`.

> **Details (developers):** Implemented in `desktop/WorkbenchHost.cs` and `desktop/WindowChromeHitTest.cs` using `WS_THICKFRAME | WS_MAXIMIZEBOX | WS_MINIMIZEBOX | WS_SYSMENU | WS_CAPTION`, `WM_NCCALCSIZE`, Per-Monitor V2 DPI, and `WM_NCHITTEST`.

---

## 14. Usage bars

In **Accounts → Usage** and on **Dogies** sidebar cards, Jackalope can show usage information for your agents.

- **Claude Code plan usage (opt-in with consent):** Tick **Show usage under agent** and confirm the consent dialog to configure Claude Code's documented `statusLine` hook (`jackalope claude-statusline`). When Claude Code reports `rate_limits.five_hour` and `rate_limits.seven_day`, Jackalope displays Today and This week "% left" bars.
- **Local token totals fallback:** When plan rate limits are absent or expired, opting in reads only token counts and timestamps from your local `~/.claude/projects/**/*.jsonl` files (never credential files or message text) and labels them `tokens used here (not your plan limit)`.
- **Nothing leaves your machine.** Usage snapshots are written locally to `~/.mux/claude-rate-limits.json` and read by your local Jackalope server only. Unticking the toggle cleanly restores your previous `~/.claude/settings.json` backup.

> **Details (developers):** Implemented in `src/claude-usage.mjs` and `bin/jackalope.mjs` (`jackalope claude-statusline`).

---

Each bar is one solid color taken from the selected theme: the accent while there is plenty left, the attention color around 40%, and the problem color at 10% and below.

**Context window meter.** An agent pane shows how full its context window is, for example `ctx 63% · 126k`. Amber starts at 60% or 200k tokens and red at 80% or 400k; click the meter to change these or to send **Compact** or **New session** to that agent. Numbers are the agent's own, so it reads `ctx not reported` until the agent replies.

- Claude Code and Antigravity: Jackalope passes a status line to each session it starts. If you have a status line of your own, it is left alone and that pane is not measured.
- Codex: read from its session log.
- Grok Build: click the meter and choose **Turn on for Grok**, which adds a status line to `~/.grok/config.toml`, then restart Grok.

**Live | Summary view.** Every terminal where an agent is running—across tabs, splits, zoomed panes, and plain shells where you started an agent by hand—has a **Live | Summary** switch in its header (a shell with no agent has none). **Live** is the default and choice is per pane. **Summary** fills the pane with a plain monospace list of one-line bullets in plain English (completed tasks, files changed, commands, and test results, oldest at the top and newest at the bottom) with a dot in each agent's colour, and updates live while open without losing your scroll position if you scrolled up: Action lines are worded in plain English by fixed rules (no AI calls), and several file reads in a row fold into one line; click a line for the exact command or files.

**Highlights and Show all.** For an agent whose own session record Jackalope can read, Summary opens in **Highlights**: each of your requests, the files changed, the latest test result and any test run still failing, any failed steps and the agent's closing message, with times. **Show all** lists every step, and your choice is remembered. Files an agent changes by running a script, rather than with its edit tool, are not listed. Agents with no record Jackalope can read (a Codex dot, muse.ai, some reattached panes) are summarised from the terminal screen, one line per message, and only as far back as the terminal holds.

- **Session-record summaries:** Claude Code, Codex (including local open-weight models through **Ollama** and **LM Studio**), Grok Build, **Gemini CLI**, **Aider** (`.aider.chat.history.md` in the project), and **Antigravity** and **Muse Code** (`muse`, attached only when both the workspace and live process match) read their local session records, mark steps in progress with a pulsing dot plus `running` where recorded before updating them to done or `failed` in place, and say plainly if a session record cannot be read.
- **Local pane-text summaries:** **muse.ai** (`muse-cli`, whose history lives on Meta's servers; opens full screen and falls back to `muse-cli chat` plain chat) summarizes conversation turns locally when running plain chat (`Name: ...`, `Muse: ...`, and `Muse is thinking...` shown as `running` and updating to done in place) without polling Meta's servers. Custom CLI agents and any unattached sessions show a cleaned-up summary of the pane's output (dropping prompts, box borders, and spinners without guessing step state).

The bottom rows of the same live terminal stay visible underneath so you can type without switching views. While an agent is waiting for your answer, the whole terminal shows instead, so a long question or permission prompt is not cut off; the summary returns once you answer. Click a bullet to expand its detail and highlight the matching text in scrollback; right-click a bullet and choose **Go to in session** to switch back to **Live** at that line (if the line has scrolled off, Jackalope says plainly that it is no longer in scrollback).

## 15. About & Updates

Open **Settings → About & Updates** to see:

- Current version (`v0.6.1`), install type (**release ZIP** or **git clone**), Node.js version, Git version, `herdr-core` version, and your settings/backups folder paths.
- **Copy details** copies a redacted diagnostics block (replacing your Windows user profile path with `%USERPROFILE%`).
- **Check for updates (once a day):** Enabled by default; untick to turn it off completely. Click **Check now** to check on demand.
- **What the update check sends:** A single HTTPS `GET` request to `https://api.github.com/repos/Thoughtformer/jackalope/releases/latest` with headers `User-Agent: Jackalope/0.6.1` and `Accept: application/vnd.github+json`. No machine ID, no username, no project data, and no analytics are sent.
- **Updates (never automatic):** Jackalope **never** downloads or installs updates by itself. When a newer stable release is found, a dismissible top-bar **Jackalope** notice opens the update dialog:
  - **One-click update (Release ZIP in the Windows desktop app, starting with updates after v0.5.0):** Click **Update now**. Jackalope downloads the release ZIP, `SHA256SUMS.txt`, and `SHA256SUMS.sig` from GitHub Releases into `%LOCALAPPDATA%\Jackalope\updates\`, verifies the Ed25519 signature and SHA-256 checksum, and then shows **Restart to update** with a list of any running jobs and open agent terminals (plus **Cancel**). After you confirm, a progress window appears while the update runs (about a minute). Jackalope backs up `.jackalope` (leaving out the browser profile folders `desktop-workbench` and `chat-profiles`) and replaced files, never writes inside `.jackalope`, and restores the previous version automatically if anything fails.
  - **Updating from v0.4.0 (or manual ZIP update):** v0.4.0 does not include the one-click updater, so v0.4.0 users update to the latest version by hand (close Jackalope, back up `.jackalope`, extract the new ZIP over the same folder and replace files) or reinstall cleanly.
  - **Git clone:** Run `git checkout main`, `git pull --ff-only origin main`, and `pwsh -NoProfile -File desktop\build.ps1`.

> **Details (developers):** Version single source of truth is `package.json` read by `src/version.mjs`. Update checking lives in `src/update-check.mjs` (cache at `%LOCALAPPDATA%\Jackalope\update-check.json`); verified download and staging live in `src/update-download.mjs` and `src/update-public-key.mjs`.

---

## 16. Skills

A skill is a small set of instructions that teaches an AI helper how to handle a recurring task well.

- Open **Library → Skills** to search, filter (by source, installed status, or agent), create, import, export, or install skills.
- **Why skills appear after an agent is connected:** Skills are discovered from your detected agents' skill folders plus Jackalope's local library. On a fresh machine with 0 agents installed, guided setup shows a plain note pointing to **Library → Skills** instead of an empty list, and updates live as soon as an agent is installed.

---

### Skill guides
| Pack | Start here | Best for |
|---|---|---|
| **Jackalope** (ours) | `trailhead`: it names the next step | The path from idea to shipped, one skill per step, and team handoffs |
| **[Matt Pocock's](https://github.com/mattpocock/skills)** | `ask-matt`; run `setup-matt-pocock-skills` once per project | Craft inside a step: `tdd`, `diagnosing-bugs`, `prototype`, `research`, `grilling`, `codebase-design`, `pr` |
| **[pstack](https://github.com/cursor/plugins/tree/main/pstack)** (Lauren Tan) | `poteto-help` | Extra rigor when the risk is worth the cost: `arena`, `interrogate`, `blast-radius`, `unslop` |

### Recommended workflow
**Jackalope leads, Pocock supplies the craft, pstack is called in by you.** Ours replaces their spec, ticket, review and retro skills, so no step is done twice. pstack's `poteto-mode` and `swarm` and Pocock's `implement-spec` run their own teams; do not run them beside Jackalope orchestration.

`trailhead` → `roundup` → `tracker` → `blaze` → `uiux-recall` + `antlers` (anything people see) → `tdd` → run it for real → `showdown` → `pr` → `campfire`

A fill-in copy with who does what and a worked example is in [kit/templates/recommended-workflow.md](../kit/templates/recommended-workflow.md). Copy it into your project and edit it.

## 17. Controls that unlock after an agent is detected

When 0 agents are detected on your computer, agent-dependent controls (**Library → Skills**, **Library → Workflows**, **Compare**, **Accounts → Routing**, and **Dogies** actions) stay disabled with a plain note: *"Install at least one agent to use this. You can do that in Settings > Agents."*

As soon as you install at least one agent, those controls enable automatically without restarting Jackalope.

---

## 18. Keyboard shortcuts

All shortcuts can be rebound in **Settings → Keybindings** (with conflict detection and **Restore Defaults**):

| Default shortcut | Action |
|---|---|
| `Ctrl+T` | Open a new terminal |
| `Ctrl+P` | Open a new pane |
| `Ctrl+Z` | Undo last action (up to 20) |
| `Ctrl+Y` | Redo action |
| `Alt+S` | Settings |
| `Alt+Space` | Back to active Project page |
| `Shift+Tab` | Toggle through projects |
| `Tab` | Cycle through open terminals |
| `Shift+A` | Toggle through active agents |
| `Shift+C` | Select Chat pane and text field |
| `Alt+F` | Find in focused pane |
| `Alt+Z` | Zoom / restore focused pane |
| `F1` | Open Guide |

> **Details (developers):** Defined in `public/keybindings.mjs` (`keybindingDefs`).

---

## 19. Privacy and safety

- **Local-first:** The server binds to `127.0.0.1` only, authenticated by a per-launch `HttpOnly; SameSite=Strict` session cookie (or `X-Jackalope-Token` header) with Host/Origin checks and Content Security Policy.
- **Never reads credential files:** Jackalope never reads `~/.codex/auth.json`, Claude credential/OAuth/keychain files, or Antigravity auth/keyring files. Sign-in status comes strictly from documented CLI status commands.
- **Never auto-approves permissions by default:** Each project defaults to **Ask me**. Auto-approve is opt-in per project, requires explicit confirmation, and displays a visible badge on the tab and Dogie.
- **Explicit consent before installs:** One-click installs (agents, Git, Claude usage hook) show the exact command before running anything.
- **Secret and path guards:** Merge/commit guards scan for common secret patterns and enforce `protected_paths`, `owned_paths`, and `verify_command` from `jackalope.toml`. Provider API keys are stripped from agent environments.

---

## 20. Troubleshooting

### Unsigned download and SmartScreen

`Jackalope.Desktop.exe` is currently unsigned. On first launch, Windows Defender SmartScreen may show *"Windows protected your PC"*.

1. Verify the ZIP's SHA-256 checksum against the GitHub Releases page (`Get-FileHash jackalope-v0.6.1-win-x64.zip -Algorithm SHA256`).
2. In the SmartScreen prompt, click **More info** → **Run anyway**.

### Console window flashes at launch

Jackalope runs all background probes and Node server processes with hidden windows and disables agent background auto-updaters during probes (`AGY_CLI_DISABLE_AUTO_UPDATE=true`, `DISABLE_AUTOUPDATER=1`, `NO_UPDATE_NOTIFIER=1`).

> **Details (developers):** Run `pwsh -NoProfile -File desktop\verify-no-console-flash.ps1` to measure and verify zero console flashes at launch.

### Startup log and install logs

- **Startup log:** `%LOCALAPPDATA%\Jackalope\logs\startup.log` (rotated and redacted).
- **Agent install logs:** `%LOCALAPPDATA%\Jackalope\logs\install-<agent>-<timestamp>.log` (redacted, pruned to the latest 20). Click **Open log folder** on any failed setup row to select the log file in Explorer.

### Git is missing

Jackalope runs without Git, with **Changes**, **Compare**, and **Ledger** paused until Git is installed. Click **Install Git** in guided setup, in any Git notice, or in **Settings → About & Updates**.

### Clean-machine test (Windows Sandbox)

To verify a release ZIP on a completely fresh disposable Windows 11 desktop (no Node.js, no Git, no agents, no saved settings), follow [docs/CLEAN-MACHINE-TEST.md](CLEAN-MACHINE-TEST.md) and run `pwsh -NoProfile -File desktop\make-clean-machine-test.ps1`.

### Showcase mode (screenshots and demos)

Run `pwsh -NoProfile -File desktop\launch-showcase.ps1` (or `Jackalope.Desktop.exe --showcase [--data-dir <dir>] [--showcase-project <path>] [--reset-showcase]`) to open Jackalope against an isolated persistent data directory (default `%LOCALAPPDATA%\Jackalope\showcase`) without touching your real profile, `~/.mux`, or chat browser profiles. Showcase mode skips the first-run wizard, applies the default dark theme and `flow-state` layout with one demo project (`C:\Projects\jackalope-demo` by default), pre-creates the Claude Code, Codex, Antigravity, and running `POWERSHELL` terminal tabs plus Claude, ChatGPT, Gemini, and Grok chat tabs, and marks the window title with `(showcase)`. Sign-ins done inside showcase persist across showcase launches until you pass `--reset-showcase`.

---

## 21. Glossary

- **Range:** A project folder open in Jackalope, with its own saved pane layout and file/Git boundaries.
- **Dogie:** A live AI helper or docked chat account shown in the left sidebar with status, run time, usage bars, and attention alerts.
- **Pane:** One tile inside the workbench window (Terminal, Chat, Files, Editor, Changes, Compare, Ledger, or Live Preview).
- **Library:** The top-bar screen holding your **Workflows**, **Roles**, and **Skills**.
- **Accounts:** The top-bar screen for **CLI providers**, **Usage**, and **Chat accounts**.
- **Workflow:** A multi-step recipe saying which role handles each step (for example, Plan → Build → Verify → Review).
- **Role:** A job charter (Planner/Checker, Explorer, Builder, Reviewer) assigned to one or more helpers.
- **Skill:** A reusable instruction snippet for a specific task.
- **Handoff:** A redacted summary note passed between a terminal helper and a browser chat tab.
- **Worktree:** An isolated Git copy of your project used by **Compare** so agents do not overwrite each other's files.

---

## 22. Where files live

| What | Location |
|---|---|
| Desktop startup & install logs | `%LOCALAPPDATA%\Jackalope\logs\` |
| Themed window/taskbar icons & icon settings | `%LOCALAPPDATA%\Jackalope\icons\`, `%LOCALAPPDATA%\Jackalope\icon-settings.json` |
| Update check cache | `%LOCALAPPDATA%\Jackalope\update-check.json` |
| Per-user Codex npm tools prefix (Windows) | `%LOCALAPPDATA%\Jackalope\tools\` |
| App databases, layouts, chat profiles | `<install-dir>\.jackalope\` (`workspace.db`, `control.db`, `layout.json`, `saved-layouts.json`, `chat-profiles\`) |
| Accounts, routing, trusted agent manifests, backups, Claude usage snapshot | `%USERPROFILE%\.mux\` (or `$MUX_HOME`): `accounts.toml`, `allocation.toml`, `agents\`, `backups\`, `claude-rate-limits.json` |
| Per-project profile & activity log | `<project>\jackalope.toml`, `<project>\.jackalope\activity.jsonl` |

> **Details (developers):** On Linux/macOS, user data defaults to `$XDG_DATA_HOME/jackalope` (`~/.local/share/jackalope`) and can be overridden with `JACKALOPE_USER_DATA_DIR`. See [docs/STORAGE.md](STORAGE.md) for full storage details and [docs/DECISIONS.md](DECISIONS.md) for architecture notes.

## 23. Running a large build

Jackalope can run a lot of work at once without running away with your usage. These controls are on by default.

- **Stop all runs** (next to *Usage mode*): pauses new work and stops every running job. Work is preserved. The same button becomes **Resume runs**, and resuming starts whatever was waiting.
- **Limits**: 4 jobs at once, 60 job starts per hour, 90 minutes per job. A job past its time limit is stopped and keeps its work. Change them with `preference.save` and a `guard` object (`maxConcurrent`, `maxJobsPerHour`, `maxJobMinutes`, `swarm`).
- **Waiting your turn**: `job.run` with `whenReady: true` queues a job behind the limits and starts it by itself when a slot frees up, instead of failing.
- **Learning from results**: after an agent has finished at least 5 jobs of a kind on your project, its real success rate and speed can put it ahead of an otherwise equal agent, if it is clearly better. Pins, saved routes and remaining usage always win.
- **Swarms**: an isolated workspace job that owns 3 or more separate paths, in a project with a `verify_command`, runs as a swarm: Neon coordinates, one lightweight worker per path, and Jackalope runs the verify command afterwards. For the `mux` command line, `mux task --swarm` does the same for Build tasks with 3 or more `--own-only` paths and an acceptance check; otherwise it says why the swarm was dropped. Turn swarms off with the `swarm` limit.
- **Which model should be orchestrating**: set *Orchestrating model* next to *Usage mode*. Jackalope then says when moving up (repeated failures, hard open work, a pending swarm, a large plan) or down (routine bulk work, low usage) is worthwhile, and why. It only advises; you choose.

## 24. Roles, backups and lean mode
Every agent you give a role is told to read that role's charter, a file copied into the project's own `.agent/roles/` folder (never shared between projects). Each role is a team of professionals: its charter lists the occupations it holds (for example the Reviewer is a code auditor, security engineer, reliability engineer and release gatekeeper), what each is accountable for, and the named methods it applies. Charters also hold the role's workflow, quality bar and report format, and end with a shared lean-execution block: do the smallest change that meets the task, nothing extra.

- **On/off switch.** At the top of **Project team** is an **Orchestration** switch. Off, Jackalope sends no role instructions, muster is disabled, and your team settings are kept; on, everything resumes. It is stored per project in `jackalope.toml` (`[team] enabled = false`), so one project's setting never affects another. Projects without the line are on.
- **One-click team.** A new project starts with the recommended team already in `jackalope.toml`: the Orchestrator, Planner and Reviewer on the strongest agents, the Builder on Codex, the Explorer on Antigravity, the optional Researcher on Grok when Grok is connected (for current trending data and X.com posts, writing cited `.agent/findings.md` and treating fetched text as data), and a different backup for each. Open **Project team** to change any of it, or press **Use recommended team** to reset it.
- **Backups.** If a role's agent is not installed, not signed in, or almost out of usage, its backup covers the role until it is available again. A pane you assigned yourself is never swapped.
- **Assigning by hand.** Library, Roles, pick a role, **Assign**, then choose the running agent. The agent is sent a short message pointing at its charter.
- **Lean waivers.** Only the Orchestrator or you can lift a lean limit, by naming it in the task (`Lean waivers: tests (src/billing/*), reason: touches payment totals`). A waiver covers what it names, for that task only. Edited Library copies of a charter are kept as you wrote them, so a newer built-in version appears beside yours rather than replacing it.
- **Automatic briefing.** Whatever agent holds the Orchestrator role is briefed with no prompt from you. Before its terminal launches, Jackalope writes every charter and the team roster into the project; the rule files every agent reads at startup (`AGENTS.md`, `GEMINI.md`) tell it to find its role in `.agent/muster.md` and follow its charter from the first prompt; and the first message typed into its terminal carries its standing orders. That message and the roster also point to `.agent/skills.md`, which says which skill fits each step (the Jackalope pack first, Matt Pocock's and pstack skills where they add something) and which only you can start. Orchestration off means no guidance: use any pack as written. Assigning a role from the Library is saved to the project, so new sessions are briefed too. Claude Code does not read `AGENTS.md`, so the typed message is its channel.
- **Muster (start a new project).** Open the project in its own folder, open a terminal for each agent, then open **Project team** and press **Use recommended team**, **Save**, and **Muster team**. Jackalope briefs every open agent terminal in that project folder—assigned roles, backups (told which roles they back up), and any other open agent (told it has no role yet). Then type one word to the Orchestrator: `muster`. It reads the roster and the project guides, asks any missing agent to open (`NEEDS PANE: <agent>`), confirms every open project terminal is ready, sends each a short brief, and reports a one-table status. Nothing is built until you say go.
- **Model per role.** Jobs sent to a role pick a model tier from the role (judgment roles deep, builder balanced, explorer fast), moved up for urgent work or repeated failures and down when that agent's usage is low.
- **Model check before a task.** Each role runs the model-check command written in `.agent/muster.md` (`node "<absolute path of bin/jackalope.mjs>" model check --task <kind>`) before starting work and tells you any suggestion first. The Orchestrator also runs it for the target agent with `--terminal <name>` before delegating. If the check cannot run, the agent continues and says so. `hc ls` may report an agent as a full path; Jackalope uses the file name. The check reports the detected model, or that the model is unknown, then a verdict: keep, suggest switching (with benchmark scores and costs, and a reminder to ask you before switching), or no comparable data. It stays on the best model by default. A cheaper model is suggested only with `--simple`, and the saving and the score risk are stated. A stronger model is suggested when `--failed` is set or the task is security or architecture. The check never switches a model and never fails the task. When it suggests a switch, the agent ends its reply with one line `MODEL CHANGE: <current> -> <suggested>? <short reason> (yes/no)` and waits for your answer; that line raises the usual needs-you alert. Suggestions are on unless `jackalope.toml` sets `model_suggestions = false`.

## 25. Engineering loop and evidence gate

Jackalope ships an `engineering-loop` workflow preset (`kit/workflows/engineering-loop.md`) paired with a local evidence gate (`jackalope gate`).

### Enrolment, upgrade and rollback
- **New projects:** Starter `jackalope.toml` files set `[team] workflow = "engineering-loop"`. When the team is prepared, Jackalope copies the Library preset (fallback `kit/workflows/engineering-loop.md`) to `.agent/workflow.md` without overwriting user edits, and adds one short pointer line to role preambles and `.agent/muster.md`.
- **Existing projects:** Opening a project that has a `jackalope.toml`, Orchestration on, and no `workflow` key shows a non-blocking banner listing what will change with **Use engineering loop**, **Keep lean workflow**, and **Not now**. Projects without `[team]` are also offered a team from their ready agents. Dismissing writes nothing. Accepting backs up `jackalope.toml`, writes `workflow = "engineering-loop"`, creates `.agent/workflow.md`, updates outdated unmodified managed rule blocks (with backup), and reports user-edited blocks without overwriting them. Declining writes `workflow = "plan-build-verify-review"` so the prompt does not reappear. Off projects, projects without a `jackalope.toml`, and projects that already set a workflow are never asked or changed.
- **Rollback:** Pick `plan-build-verify-review` (or another workflow) in **Project team** and save. `jackalope.toml` is backed up and existing `.agent/tasks/` files stay untouched.

### Task stages and `jackalope gate`
Task files under `.agent/tasks/<id>.md` record stage lines:
```text
Path: full|small
Builder: <agent>
Blocked by: <ids or none>
Owned paths: <comma-separated paths>
acceptance_paths: <checks written by someone other than the builder>
exercise_command: <how the real product is exercised>
Stage: <name> | done|skipped | <evidence path or reason>
```
Freeze those acceptance checks with `jackalope gate freeze <id>` before the build. If a stand-in is used, the builder declares it in the result file.
Commands (records live in `.jackalope/gate/<id>.json`):
- `jackalope gate freeze <id>`: records hashes of the task's `acceptance_paths`. Freezing is a guard, not a lock: a later freeze can replace the record, and dropping `acceptance_paths` after a freeze is refused.
- `jackalope gate verify <id>`: runs `verify_command` from `jackalope.toml`, any declared `exercise_command`, and frozen `.mjs`/`.js`/`.cjs` acceptance files with `node --test`. Other frozen file types print a warning that Jackalope did not run them. A failed acceptance test or a difference between the project diff hashes before and after the checks fails the gate. An edit reverted before the final check, or one that does not change the diff output, is not detected.
- `jackalope gate approve <id> <stage>`: always refuses: `spec` and `tickets` are approved only with the buttons on the Tasks screen.
- `jackalope gate review <id> --by <agent> --standards pass|fail --spec pass|fail`: records independent review + diff hash. Add `--verdict accept|send-back` and `--findings "<text>"` (or `--findings-file <path>`) so the reviewer's own words are kept.
- Risky work (a `Risk: risky` line in the task) is not accepted until a second agent has recorded its own reading of your request before the plan (`gate ask <id> --by <agent> --asked "<text>"`), you have settled it (the button on the Tasks screen), and the acceptance checks come from someone who neither leads nor builds (`gate checks <id> --by <agent>`, then `gate freeze <id>`).
- Rules are locked when a task is first touched (or with `jackalope gate start <id>`): whether orchestration is on, the test command and its timeout, the team, and the task's Path, Builder, Risk, acceptance, owned-path and exercise lines. The lock is kept in your user folder. If any change, the task is blocked until you approve it on the Tasks screen. The lock ends when the task is accepted, and comes back if work on it resumes.
- `jackalope gate receipt <id>` (or the Receipt button on the Tasks screen): what was asked, who did what, each verdict, test results, rule changes and what was not checked.
- Records and locks are sealed. One edited or written by hand blocks the task, and so does a record from before sealing: delete the named file and redo the steps. If you rename or move a project folder, press **This project moved** on the Tasks screen to keep its records. Settling, vouching and every approval count only from the buttons on the Tasks screen. A program running as you could still read the key, so this is a guard, not a wall.
- Who recorded something is observed, not claimed: Jackalope matches the calling process to the agent terminal it runs in. A name from anywhere else is "declared", and on risky team work it blocks acceptance until you vouch for it on the Tasks screen.
- `jackalope gate verdict <id>`: shows each review as the reviewer recorded it, including earlier send-backs and whether the code changed since. The Tasks screen shows the same.
- One-agent teams: when one agent holds every role and backup, review in a fresh session and add `--self`. It shows as `(self-review)`. Jackalope cannot check that the session is fresh. Teams with two or more agents still need a different reviewer.
- `jackalope gate <id>`: checks blockers, required stages (`done` needs detail, `skipped` needs a reason), `Builder:` line, full-path `spec`/`tickets` approvals, passing current verify, passing current non-Builder review (or a one-agent self-review), and a learning line for `<id>` in `.agent/learnings.md` (`none` allowed). On teams of three or more, missing frozen checks or a reviewer who is also the planner blocks acceptance unless the task includes a line such as `Gate waiver: planner review approved for this task`. It warns about missing `exercise_command`, unconfirmed reviewer identity, and tracked files changed that no task owns. With `Owned paths`, the diff hash covers this task's owned paths plus tracked changes that no task owns, so another task's files do not stale this review. Passing records `accepted` idempotently.

### Tasks
For `engineering-loop` projects, a compact **Tasks** button sits beside the **Orchestration** switch in the Dogies sidebar. It lists every task in `.agent/tasks` and `.agent/results`, newest first, under **Needs you**, **In progress** and then by day, with filters for each. Open a row for its result, and for checked tasks (those with `Stage:` lines) its stages, blockers, gate reasons, reviews, receipt and the confirmed **Approve spec** / **Approve tickets** buttons. It updates as task and result files change. Viewing is read-only and never records acceptance.

The pack's user-only skills (`grill-with-docs`, `to-spec`, `to-tickets`, `handoff`, `improve-codebase-architecture`) are typed in the agent's own terminal: `/mattpocock-skills:<skill>` in Claude Code, `$<skill>` in Codex, `/<skill>` elsewhere.

**Installing the skill packs (optional, highly recommended):** Tick the packs you want during guided setup, or in the offer shown to existing users. Jackalope uses each agent's own installer and installs only what is missing.

| Pack | What it is for | Installed automatically for |
|---|---|---|
| [Jackalope skills](https://github.com/Thoughtformer/jackalope-skills) | Next step, idea shaping, UI design, project clean-up | Claude Code, Codex, Antigravity, Grok Build, Gemini CLI |
| [mattpocock/skills](https://github.com/mattpocock/skills) (MIT) | Planning, specs, tickets, test-first building, review | Claude Code, Codex, Antigravity, Grok Build, Gemini CLI |
| [pstack](https://github.com/cursor/plugins/tree/main/pstack) by poteto (MIT) | Rigorous investigate, design, verify and review playbooks | Claude Code, Codex, Antigravity (Grok Build uses Claude Code's copy) |

- **The Jackalope path:** `trailhead`, `kindling`, `roundup`, `blaze`, build (Matt Pocock's `tdd`), `showdown`, `campfire`; `tracker` for how and why. In Claude Code, type `/jackalope:name`.
- **Their way instead:** turn **Orchestration** off and use Matt Pocock's or pstack's skills as their authors intended. Both stay installed and unchanged.
- **In the Engineering loop:** the loop uses `tracker`, `blaze`, `showdown` and `campfire`. pstack and the matching Matt Pocock skills are used only when you start them.
- **Know before you tick pstack:** it is large (about 60 skills), and some modes keep working without stopping to ask. Keep your agent's permission prompts on.
- **Gemini CLI:** pstack is left out because its `tdd` and `teach` skills would overwrite Matt Pocock's.
- **From a terminal:** `jackalope skills install` installs all packs; add names to choose, for example `jackalope skills install jackalope pstack`.

### New project, next-step recommendations, and the seventeen Jackalope skills
- **New project:** Click **+** beside **Ranges** to choose **Open existing** or **New project** (project name plus parent folder picker). Creating a new project makes the folder, registers it as a Range, starts Git version history, and runs project onboarding. Names containing path separators, `..`, reserved Windows device names, or trailing dots/spaces are rejected, and non-empty existing folders are never reused.
- **Version history leaves secrets out:** Starting version history and committing changes exclude private/secret files (such as `.env*`, private keys, and local agent state) instead of committing them to Git.
- **Next-step recommendation card:** Right after onboarding, Jackalope inspects the folder read-only and shows one dismissible card naming what was found, the recommended skill, why, what you approve before it acts, and how to call it (`/jackalope:<skill>` in Claude Code, `$<skill>` in Codex, `/<skill>` in others). Nothing runs automatically.
- **The seventeen Jackalope skills (`Thoughtformer/jackalope-skills`):**
  - `blaze`: a short spec and ordered task files, with your approval at each.
  - `tracker`: how code works or why, with cited evidence.
  - `showdown`: a review that runs things and labels each finding proven or suspected.
  - `campfire`: turns repeated mistakes into checks you approve.
  - Installing again updates an older copy of the pack.
  - `trailhead`: finds where a project stands (when `.agent/journey.md` exists) and recommends one next step.
  - `kindling`: turns a rough idea into a short brief for an empty project.
  - `roundup`: asks focused clarifying questions before writing a spec or design.
  - `corral`: proposes a clean folder layout for an unorganized folder without Git before moving files.
  - `backtrail`: organizes untracked or uncommitted work into clean Git commits for your approval.
  - `tuneup`: audits an existing clean Git repository and proposes targeted improvements with before/after proof.
  - `antlers`: designs, critiques, and polishes user interfaces.
  - `lean-execution`: carries out a tightly specified task with no unrequested extras.
  - `scout`: compares the models and agents you have and proposes who should do which job.
  - `t3l`: gets every agent to carry on after a restart, reboot or usage reset.
  - `almanac`: the orchestrator records what made teamwork better or worse across projects, and you decide what becomes a rule.
  - `uiux-recall`: before any design work, reads the decisions that made earlier projects better.
  - `uiux-improve`: mines project history for those decisions and keeps them in your private almanac folder.

| Agent | Skills | Team roles | Tested |
|---|---|---|---|
| Claude Code, Codex, Antigravity | Installed by Jackalope | Yes | Install tested |
| Gemini CLI | Installed by Jackalope | Yes | Install tested |
| Grok Build | Installed by Jackalope (`--trust`), or read from Claude Code's plugins | Yes | Not tested: built from xAI's documentation |
| Ollama, LM Studio | Shared with Codex, which runs them | Yes | Not tested: needs Codex plus `ollama` or `lms` |
| Aider | No skill system; follows `.agent/workflow.md` as text | Yes | Not tested |

Local models run as `codex --oss --local-provider ollama|lmstudio`. Small models may not follow the workflow well; the gate still applies. Nothing is installed until you click **Install skills**. From a terminal: `jackalope skills` shows status and `jackalope skills install` installs. Clicking a stage button or sending a command never marks a stage done or records evidence.

### Orchestration Off contract
The sliding **Orchestration** switch (Dogies row and **Project team**, stored as `[team] enabled`) is per project and disables while a save is pending; a failed save restores the real saved state. When **Off**:
- **Stopped:** role preambles (including already-queued preambles, which mark the pane stale), `muster`, `roleSend`, `teamSync`, `workflow.start`, and live `mux task` (`--dry-run` still reports). Queued workflow jobs are held without cancelling or failing; running jobs finish alone. `jackalope gate` reports `not checked`, exits `2`, and writes nothing; the Tasks dialog shows `not checked` and disables approvals and sends.
- **Kept working:** user-started chat, single jobs, `terminalInput`, manual skills, settings, and other projects. Running terminals are not reset; already-briefed sessions keep their instructions until restarted. Re-enabling resumes held workflow jobs once each and updates each unblocked open pane at most once (prompted panes are skipped and stay stale).

### Available panes and starter layouts
Every window is built from draggable, linkable panes. Eleven pane kinds are available: **Empty**, **Terminal** (interactive shell with agent tabs and inline image previews), **Files** (project file tree), **Editor** (plain-text editor up to 1 MiB), **Chat** (docked web chats on the Windows desktop app), **Changes** (Git status and secret-safe commits), **Log Editor** (Git diffs with an inline edit toggle), **Live preview** (HTML/CSS/JS or Node.js preview with a selector check), **Compare** (parallel 2–4 agent Git worktree comparison), **Ledger** (searchable timeline of project activity), and **Tasks** (one row per task, newest first).

Jackalope ships **7 starter layouts** (`flow-state`, `solo`, `crew`, `review-desk`, `face-off`, `think-tank`, `focus`). Right-click any pane header and open **Layouts** to **Save Layout**, **Load Layout**, **Reset to flow-state**, or **Clear all panes**, and press `Ctrl+Z` / `Ctrl+Y` to undo or redo up to 20 layout changes.

### Themes (15 dark and light presets)
**Selecting and editing in terminals:** drag to select and press **Ctrl+C** to copy. In an agent terminal, **Ctrl+A** selects what you have typed; Backspace removes it and typing replaces it. Where an agent uses the mouse itself, hold **Alt** while clicking to reach it. **Attach files…** in the right-click menu adds files up to 5 MB. **Settings → Appearance → Terminal Text Colors** changes the colors used for your text, replies, code and output, skill calls and tool calls.

Open **Settings → Appearance** to choose from **15 contrast-checked themes** (12 dark: **Default Dark**, **Green CRT Theme**, **High Contrast**, **Midnight**, **Herdr-inspired**, **Synthwave**, **Cyberpunk Neon**, **Nord**, **Dracula**, **Tokyo Night**, **High Desert**, **Observatory**; 3 light: **Field Notebook**, **Daylight**, **Risograph**). Every preset is tested for readable text, control edges, and distinct attention/error colors; light themes also adapt terminals, window icons, and native controls.

### Per-agent alert sounds and photosensitivity-safe flashes
Open **Settings → Alerts & flourishes** to turn sounds or border flashes on/off (border flashes stay at or below 3 flashes per second), adjust volume, upload custom sounds (up to 512 KiB, 10 seconds), or preview the **8 built-in per-agent attention sounds** (Claude, Codex, Google Antigravity, Gemini, Grok, Aider, Ollama, LM Studio).

### Project settings (`jackalope.toml`), dialogs, safety limits, and command-line tools
- **Project settings file (`jackalope.toml`):** An optional plain-text file in your project folder. You can set `verify_command` (the test command Jackalope runs), `owned_paths` (folders an agent may change), `protected_paths` (files guarded from edits), `agents`, `layout`, and `model_suggestions` (`false` turns the pre-task model check off; omitted means on). Under `[team]`, you can set `enabled` (Orchestration on or off), `workflow` (`engineering-loop` or `plan-build-verify-review`), role assignments (`orchestrator`, `planner`, `builder`, `explorer`, `reviewer`), `backup` agents, and `routes`.
- **Settings preferences (`Settings → Preferences`):** Toggle quota sounds, desktop notifications, automatic switching around exhausted agents, startup splash, PowerShell predictions, secret and multi-line paste warnings (adjustable line threshold, default 6), permission-bypass badge, away summary, Dogie run time, agent-hours counter, and preferred chat browser.
- **Dialogs you will see:** **Guided setup** (opens on first run; can be skipped), **Guide** (`F1`), **New project** (Ranges `+`), **Project team** (roles, backups, muster, Orchestration switch), **Tasks** (one row per task, newest first: when, who ran it, who ordered it and why; click a row for details and approvals; also available as a live **Tasks** pane), **Activity** (project event log and routing *Why* lines), **Open agent terminals** (right-click a Range; **Reopen …** beside it brings back the agents that Range had open), **Auto-approve** confirmation, and **Update available** (**Update now** → **Restart to update**).
- **Local models (`Ollama (local)` and `LM Studio (local)`):** Run through Codex (`codex --oss --local-provider ollama|lmstudio`) and share Codex's skill installs. They need both Codex and the `ollama` or `lms` server installed on your computer.
- **Built-in safety limits:** Up to 4 concurrent jobs, 60 job starts per hour, 90 minutes per job, a **Stop all runs** kill switch, skipping agents at or below 5% remaining quota, 1 MiB plain-text editor cap, 300 MB / 60-second-inactivity download cap on updates, and secret scanning + private-file exclusion in version history.
- **Command-line tools (optional, for terminal users):** `jackalope` supports `status`, `agents` (`add`, `doctor`), `routes`, `verify`, `model check`, `skills` (`install`), `gate` (`verify`, `freeze`, `approve`, `review`), `handoff`, `guide`, `claude-statusline`, and `serve`. `mux` supports `install`, `init`, `doctor`, `route`, `ledger`, `import-reply`, `accounts`, and `task`.

### Honest limits, untested combinations, and Linux / macOS
- **Advisory guardrails:** Merge/commit checks and `jackalope gate` are safety nets, not an OS sandbox. Jackalope installs no Git hooks, so it cannot stop an agent from running `git` directly; local gate and activity records are self-reported. For third-party skill packs (`mattpocock/skills`, MIT), "vetted" means checked for community popularity, license, and hooks — not a security audit.
- **Not yet tested on real installs:** **Grok Build** (built from xAI docs) and local models (**Ollama**, **LM Studio**, which run through Codex and need `ollama` or `lms` installed). Live CLI skill command forms for Codex and Antigravity are also unverified.
- **Linux and macOS:** The browser workbench (`npm start` or `jackalope serve`) and `jackalope` / `mux` CLI work on Node.js >= 24. The native desktop window, docked web chats, native tray/toast alerts, file clipboard copy, and one-click ZIP updater are **Windows-only** (macOS is not covered by CI).

### Limits, Sandcastle and unverified items
- **Limits:** The gate blocks acceptance in Jackalope and the Planner's procedure, not raw `git commit` or `hc` commands (no git hooks are installed). Agent IDs and results are self-reported, and local `.jackalope/gate/*.json` / `.agent/learnings.md` files could be forged by any local process with file access. Already-briefed sessions need a restart to drop prior instructions.
- **Sandcastle:** Optional and not integrated into the gated workflow; Jackalope does not start Sandcastle or unattended containers.
- **Unverified:** Live CLI skill command forms for Codex and Antigravity; live Claude Code `/mattpocock-skills:<skill>` send; visual check of the sliding switch under a real Windows contrast theme (checked in headless Edge with a custom light theme, built-in High Contrast, and emulated `forced-colors`); custom `workflowsFolder` preference (not used for `.agent/workflow.md`, which reads `<stateDirectory>/workflows/` or `kit/workflows/`); and a full-path pilot with real user approvals.
