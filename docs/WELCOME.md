# Welcome to J.A.C.K.A.L.O.P.E.

**J.A.C.K.A.L.O.P.E.** is short for:

- **J** — Joint
- **A** — Agent
- **C** — Command
- **K** — Kit
- **A** — Auditing
- **L** — Locally
- **O** — Orchestrated
- **P** — Parallel
- **E** — Executions

Thanks for trying it out. Jackalope is a local **meta-harness** and **CLI multiplexer** for AI coding agents.

## What it is

- **Meta-harness:** each AI coding agent (Claude Code, Codex, Antigravity and others) is a "harness" around a model. Jackalope sits above them and runs, coordinates and checks them.
- **CLI multiplexer:** many agent terminals share one window, next to your browser chats and project files.

It runs on your computer and uses the AI tools you already have.

## Recommended workflow stacks

All three are **optional and highly recommended**. In setup, tick the ones you want and Jackalope installs them with each agent's own installer, only where missing.

- **Jackalope skills** are the Jackalope workflow: next step, idea, plan, investigation, design, review and lessons, built around your approvals.
- **[Matt Pocock skills](https://github.com/mattpocock/skills)** take work from plan to tickets, test-first build and review.
- **[pstack](https://github.com/cursor/plugins/tree/main/pstack)** by poteto adds rigorous investigate, design, verify and review playbooks.

The Jackalope path: `trailhead` (where am I?), `kindling` and `roundup` (what exactly?), `blaze` (spec and tasks), build, `showdown` (prove it), `campfire` (keep the lesson). `tracker` answers how and why along the way. Prefer Matt Pocock's or pstack's own style? Turn **Orchestration** off and call their skills as their authors intended.

Good to know: pstack is large, and some of its modes are built to keep working without stopping to ask, so keep your agent's permission prompts on. It is not installed automatically for Gemini CLI, because two of its skills share names with Matt Pocock's. Grok Build gets it through Claude Code's copy.

## What makes it different

- **Guided first-run setup.** Click **I'm new - help me set up** to install supported helpers (Claude Code, Codex, Antigravity), pick a starter layout, and sign in at your own pace — no terminal commands required.
- **Side by side.** Terminals, docked chats, files, changes, activity, and live preview in one tiling layout you can save and reload.
- **Compare before you commit.** Send one task to two to four agents in isolated Git worktrees, run your own tests on each result, and keep the winner.
- **Guard rails.** Protected paths, secret scanning, and verify-before-merge help catch mistakes before they land.
- **Local and plain.** No cloud account, no third-party npm dependencies, and never reads your AI credential files.

## Your first five minutes

1. Click **I'm new - help me set up** (or **I know my way around - skip setup** if you prefer to explore first).
2. Open a project folder — Jackalope calls it a **Range**.
3. Press **Alt + S** for **Settings** (themes, shortcuts, and **About & Updates**).
4. Press **F1** whenever you want the **Guide**.

## Where to learn more

The **Guide** (`docs/GUIDE.md`) is both a plain-language walkthrough and a developer reference for setup, agents, layouts, keyboard shortcuts, and troubleshooting. Press **F1** inside the app or run `jackalope guide` from a terminal.

The project lives on GitHub: https://github.com/Thoughtformer/jackalope

## Questions, problems, ideas

Bug reports, confusing screens, and ideas are all welcome. Write to **thoughtformerstudio@proton.me**.

Enjoy it, and happy building.
