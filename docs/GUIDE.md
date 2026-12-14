# J.A.C.K.A.L.O.P.E. Guide

A quick tutorial first, then a full reference. This file is written for people and for AI agents: paths, commands and settings are stated exactly.

---

## 1. What this is

A local workbench that puts terminals, agent chats, files, changes and a live preview in one tiling window. You can send one task to several agents, run your project's own tests on each result, and merge only the one you choose.

It runs on your machine. The server listens on `127.0.0.1` only.

## 2. Quick start

**Requirements**
- Windows 10/11 (x64) for the desktop app. Linux and macOS use the browser workbench and command-line tools; macOS is expected to work in the same modes but is not covered by CI.
- Node.js 24 or newer (`node -v`).
- PowerShell 7 on Windows (`pwsh -v`) for building from source and optional terminal process helpers.
- Microsoft Edge WebView2 Runtime for the Windows desktop app (included with Windows 11).
- Optional: install herdr-core for interactive terminals. Without it, the pipe shell accepts submitted commands only.

**Launch**
```powershell
# Desktop app (from release ZIP: double-click Jackalope.Desktop.exe directly)
# Or from source:
pwsh -NoProfile -File "desktop\Open JACKALOPE.ps1"

# Or the browser version
npm start
```
In browser mode the terminal prints a one-time `/auth?n=…` link. Open that link once to sign in.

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

Per Herdr's documentation, its installers cover Linux and macOS, the macOS build is Apple silicon, and herdr-app on Linux needs a Vulkan driver. See the [roadmap](../README.md#roadmap--coming-soon) for planned native desktop apps.

**First-time setup**
New users start with the pre-packaged **flow-state** layout (terminal tabs, chat, files, editor, changes, and log editor) on first launch, whether they run guided setup or skip it; existing users and existing saved layouts are never overwritten.
When you first open J.A.C.K.A.L.O.P.E., the Welcome window offers two choices (alongside **Open the Guide**):
- **I know my way around - skip setup** closes Welcome and goes straight to the workbench without asking again.
- **I'm new - help me set up** opens an 11-step guided setup modal covering AI helpers (found on your computer, one-click installable for Claude Code, Codex, and Antigravity, guided manual install with a **Check again** button for others, or unlisted), browser chat websites (with a **Free or paid?** plan picker, default `reviewer` / second-opinion job, and automatic tab placement in the layout's chat panel), the recommended workflow, helper jobs (Planner, Explorer, Builder, Reviewer — with up to 3 ordered choices per job via **+ Add a backup**, a live **By helper** summary, and a tip when Builder and Reviewer share the same first choice), suggested routing, optional skills, handoffs, keyboard shortcuts, live theme previews, and layout tips.
- Nothing is written to disk, installed, or started until you click **Set it up** on Step 11, where every install lists the exact command that will run as your current user before you confirm. Closing or skipping mid-way changes nothing and reverts any theme preview.
- You can re-run setup any time from **Settings → Help & Documentation → Run setup again**; re-running never overwrites your edits.

**First five minutes**
1. Open a project folder. This creates a **Range**.
2. Open a terminal pane (`Ctrl + T`) and start your agent.
3. Arrange panes by dragging. Save the layout.
4. Press `Alt + S` for settings, or `F1` anytime to open this Guide.

## 3. Concepts

| Term | Meaning |
|---|---|
| **Range** | A project root with its own saved layout and file and git boundaries. |
| **Dogie** | A live agent or chat account shown in the sidebar, with activity age, quota bars and attention markers. |
| **Pane** | A tile in the workbench: terminal, chat, files, editor, changes, ledger, compare, preview, log editor. |
| **Layout** | The arrangement of panes. Layouts can be saved, loaded and reset, with 20 steps of undo and redo. |
| **Compare (race)** | One task sent to 2–4 agents in separate git worktrees. |
| **Profile** | `jackalope.toml` in the project root, declaring tests, agents and guard rules. |

## 4. Everyday tasks

**Start an agent.** Open a terminal pane and run the agent's command. Built-in manifests cover `codex`, `claude`, `gemini`, `agy`, `grok` and `aider`.

**Dock a chat.** Add a chat account in **Accounts** (top bar). Each account uses its own managed browser profile, so your sessions stay separate. Jackalope does not automate logins, scrape, or pool accounts.

**Compare agents.** Open a **Compare** pane (`Ctrl + P` → Compare):
1. **Task prompt:** Describe the change you want each agent to make.
2. **Agents (pick 2–4):** The dropdowns offer agents with an executable headless adapter and workspace-write access. Leave slots 3–4 on `None` for a 2-way compare, or pick up to 4 contenders.
3. **Verify command (optional):** Leave blank to automatically run the `verify_command` declared in your project's `jackalope.toml` (or skip verification if none is set). To override it for a single run, type a space-separated command such as `npm test`, `node --test test/router.test.mjs`, `pytest`, `cargo test`, or `go test ./...`.
4. Click **Run Compare**. Each agent works in its own isolated Git worktree, then Jackalope runs the verify command inside each worktree (60 s timeout, no shell) and badges each card `VERIFY PASS` or `VERIFY FAIL (exit code)`. Inspect the side-by-side diffs, then click **Keep this one** on the winner (or **Discard** to delete all temporary worktrees).

Open **Agent output** on any contender card to see the redacted reply, exit code, elapsed time, and any sign-in, input, or quota flags. **Agent finished without editing files** means the worktree has no diff and the agent left a reply you can read there.

**Keep a winner.** Before anything is applied, the merge guards run (section 6). If a guard blocks the merge, the message names the rule and the file.

**Find things.** `Alt + F` searches the focused pane: whole-project files, terminal scrollback, changes and the editor.

### Layouts

Right-click any pane or tab header to **Save Layout**, **Load Layout**, **Reset to flow-state**, or **Clear all panes**. Seven read-only **Starter layouts** appear at the top of **Load Layout** (saving a layout with the same name overrides the starter locally without modifying built-ins):

- **`flow-state`** — Best for: everyone. The balanced starting layout.
  `[ Terminal tabs / Chat | Files / Editor | Changes / Log Editor ]`
- **`solo`** — Best for one agent, or a first project:
  `[ Files 20% | Terminal 45% | Editor 35% ]`
- **`crew`** — Best for running a team workflow:
  `[ Planner / Builder / Reviewer tabs 60% | Changes 35% / Log Editor 65% (40%) ]`
- **`review-desk`** — Best for checking finished work:
  `[ Changes 35% | Log Editor 60% / (Reviewer 55% | Chat 45%) 40% (65%) ]`
- **`face-off`** — Best for comparing agents on one task:
  `[ Compare 65% ] / [ Changes 40% | Log Editor 60% (35%) ]`
- **`think-tank`** — Best for planning with chat assistants:
  `[ Chat A (2 slots) 50% | Chat B (1 slot) 50% (75%) ] / [ Terminal 25% ]`
- **`focus`** — Best for small screens and no distractions:
  `[ Terminal 100% ]`

Placeholder terminal tabs (such as `Planner`, `Builder`, `Reviewer`) and empty `Add a chat` slots are filled automatically before new tabs are created when you open agent terminals or connect chat accounts.

**Review changes.** The Changes pane shows what changed, per Range.

**Ledger.** The Ledger pane is a searchable timeline of what ran in this Range.

## 5. Configuration

### 5.1 Project profile: `jackalope.toml`

Place this file in the project root. It is read from the **repository root**, not from an agent's working copy, so an agent cannot change its own rules mid-task.

```toml
verify_command = ["node", "--test"]
agents = ["codex", "claude"]
protected_paths = ["docs/"]
owned_paths = ["src/**"]
require_verify_before_merge = true
```

| Key | Type | Meaning |
|---|---|---|
| `verify_command` | array of strings | The command that proves a result is good. Run without a shell, 60 s limit, process tree killed on timeout. Up to 20 items. |
| `agents` | array of strings | Preferred agents for this project. Up to 12. |
| `protected_paths` | array of paths or globs | Additional files agents may not change in a merged result. **Setting this adds to the built-in defaults** (`.github/`, `jackalope.toml`, `package-lock.json`, `yarn.lock`, `pnpm-lock.yaml`, `bun.lockb`), which always stay protected. |
| `owned_paths` | array of paths or globs | If set, a merged result may only change files inside these paths. Include `.agent/**` when agents following `AGENTS.md` write `.agent/plan.md` or `.agent/checkpoint.md`. |
| `require_verify_before_merge` | boolean | If `true`, a result must pass `verify_command` before it can be kept. |
| `layout` | string | Name of a saved layout to open with this project. |

**Globs.** `*` matches within a folder, `**` matches across folders, `?` matches one character. Matching ignores case. A plain name with no slash (for example `package-lock.json`) also matches inside subfolders.

### 5.2 Adding or overriding an agent

Drop a JSON file in `.jackalope/agents/` to add a terminal agent or override an existing agent's display fields. Trusted execution settings remain protected as described below.

```json
{
  "id": "myagent",
  "label": "My Agent",
  "providerId": "myagent",
  "mode": "cli",
  "protocol": "pty",
  "binary": "myagent",
  "exitCommand": "/exit",
  "resumePattern": "^myagent resume [A-Za-z0-9._:-]+$",
  "url": "https://example.com/"
}
```

| Field | Meaning |
|---|---|
| `id`, `label`, `providerId` | Identifiers and display name. |
| `mode` | `cli` or `manual`. |
| `binary` | Executable name, found on your `PATH`. |
| `exitCommand` | Text sent to ask the agent to quit. |
| `resumePattern` | A regular expression a resume command must match exactly. Keep it strict: only letters, digits and `._:-` in the id part. |
| `protocol` | Informational metadata (`pty`, `acp`). `acp` does not add a transport today; it only records what the agent speaks. |

`launchArgs` and `bannerPattern` are accepted in manifests but not yet used.

**Headless execution.** The shipped Claude, Gemini CLI, Grok and Aider examples have `headless.enabled: false` and `headless.verified: false`. Check your installed `<binary> --help`, fill in the matching flags, copy the manifest to `~/.mux/agents` (or `$MUX_HOME/agents`), and set `enabled: true` and `verified: true`. Only built-in and global manifests can supply headless blocks. Project manifests may add terminal-pane agents and override display fields, but cannot supply headless blocks or change the binary or provider ID of an agent whose headless or native Codex/agy execution comes from a trusted layer. Such execution fields are ignored with a warning.

| `headless` field | Validated value and purpose |
|---|---|
| `enabled` | Only `true` enables the adapter; default false. |
| `verified` | `false` disables it; omitted defaults to true. Set true after checking flags. |
| `prompt` | `stdin` (default) or `arg`. |
| `promptFlag` | Required for `arg`: `--` or a long flag matching `^--[a-z0-9][a-z0-9-]{0,40}$`. The prompt follows `--` or is sent as one `--flag=prompt` argument. |
| `output` | `text` (default), `codex-jsonl`, or `agy-jsonl`. |
| `args` | Base argument array, default empty. |
| `access` | Object with `read-only` argument array (default empty) and optional `workspace-write` argument array. The latter is required for workspace writes. |
| `model`, `resume` | Argument arrays, default empty; the entire argument may be `{model}` or `{session}` respectively. |
| `timeoutMinutes` | Number from 1 to 30, default 10. |
| `_note` | Optional informational string. |

Argument arrays may total at most 40 strings, each at most 200 characters; placeholders are allowed only as described above. Optional top-level `models` lists model IDs; invalid entries are filtered. On Windows, supported npm `.cmd` shims are resolved to their Node entry point without a shell. Failed text-mode runs show the last stderr text, redacted for known secrets and limited to 500 characters. Compare only offers executable agents with workspace-write access.

Child processes have known credential and provider override variables removed, as well as names matching credential suffixes and `BEARER_TOKEN`; `OLLAMA_` variables are preserved.

**Agent rules and quota.** A trusted manifest may set `rulesFile` to a bare Markdown filename matching `^[A-Za-z0-9._-]{1,64}\.md$`, except `AGENTS.md` and `GEMINI.md`. When its headless adapter is active, mux init and doctor manage that file with a block directing the agent to the shared `AGENTS.md`; content outside the block is preserved. The built-in Claude manifest names `CLAUDE.md`, but its shipped headless adapter is disabled. Project-layer `rulesFile` values are ignored.

A trusted manifest may also define, for example, `"quota": { "args": ["status", "--json"], "jsonPath": "usage.remainingPercent", "resetPath": "usage.resetsAt" }`. Verify the command and output before adding it to the global manifest; no built-in manifest ships a quota command. `args` has at most 20 strings, each at most 200 characters. Each dot-path segment uses only letters, digits and underscores; `resetPath` is optional. The command runs the trusted binary with a 15-second timeout and must return JSON. A numeric 0–100 value at `jsonPath` is remaining percent; invalid output or values give unknown quota. A valid date string at `resetPath` supplies the reset time. Project-layer quota blocks are ignored. Native Codex and agy quota readers remain unchanged. Add a `cost_unit_weights` entry in `ROUTING.md` for each engine you add.

Personal Google accounts, including Google AI Pro, can no longer sign in to Gemini CLI since 2026-06-18 (`IneligibleTierError`); Google AI Pro users should use Antigravity (`agy`). Gemini CLI also requires a trusted folder.

### Adding an agent

#### In-app one-click onboarding (primary path)

Open **Accounts → Agents** and click **Add** or **Set up** on a supported agent row under **Add an agent** (or use the first-run **Add your first agent** banner in **Library** to jump straight to **Agents**). **Your agents** lists agents that are installed and ready or need attention (**Ready**, **Needs sign-in**, **Check failed**, or **Disabled**). **Add an agent** lists supported agents not yet ready (**Not installed** or **Installed - not set up**), with unsupported/advanced entries and the **Other CLI** custom-command form collapsed under **More agents**. Each agent appears once across sections, and non-runnable web-chat placeholder manifests are not listed as CLI agents.

**Consent dialog.** Clicking **Add** opens a consent box and sends nothing until you click **Allow** (pressing `Escape` or **Cancel** closes it with no request). The consent box lists what the setup run will do:
- If the agent is not yet installed and is eligible for auto-install, it shows the official installer's source address (`docsUrl`) and domain—not the full shell command text.
- A sign-in window opens in your browser so you can sign in with your own account.
- Jackalope runs about four small checks that use a small amount of your plan allowance (or two checks if the recipe has no workspace-write mode).
- Settings are saved in your user `.mux` folder with a backup of your routing file.

**Setup phases.** Once you click **Allow**, the progress panel tracks five phases:
1. **Find it (`detect`)** — Checks whether the CLI binary is on `PATH` or in its catalog `knownPaths` (for example, `%USERPROFILE%/.local/bin` on Windows or `~/.local/bin` on macOS/Linux).
2. **Install (`install`)** — Runs the official installer only if the binary is missing and the entry comes from the shipped catalog with `autoInstall: true`; skipped if already installed.
3. **Sign in (`sign-in`)** — Checks sign-in status, opens the CLI's browser sign-in flow if needed, and falls back to an interactive terminal pane plus an **I'm signed in** confirmation button if needed. Plan-ineligible accounts fail without writing anything.
4. **Check it works (`verify`)** — Fingerprints `--version` and `--help`, verifies every recipe flag against `--help`, and runs probes in a disposable Git repository (P0 startup-rule codeword and decoy check, P1 read/reply, P2 workspace-write file creation, and P3 read-only enforcement).
5. **Save (`save`)** — Writes the manifest and updates task routes atomically, placing the new agent as a secondary option by default so it does not replace your first choice.

**Fail-closed read-only safety and "read-only check untested".** If the read-only enforcement check (P3) fails, Jackalope does **not** add the agent and offers only **Try again** (never an override). If a recipe has no workspace-write mode, P2 and P3 cannot compare write vs. read-only behavior; Jackalope saves the agent as read-only, displays a muted **read-only check untested** note on the row (and in the setup summary: "use it only for review jobs you watch"), and never routes write tasks to it.

**Managing your agents.** Each row in **Your agents** shows its name, version, file-access sub-line (`Can edit files` or `Read-only`), a single status pill, and a **`...`** actions menu:
- **Use for Building**, **Use for Reviewing**, **Use for Everything** — Updates the agent's task routing preset in `allocation.toml`.
- **Make first choice** — Promotes the agent to primary placement in its configured task routes.
- **Re-verify** (non-built-in agents; also shown directly when a CLI version change is detected) — Re-runs fingerprinting and verification probes after a CLI update.
- **Disable** (non-built-in agents; asks for confirmation) — Removes the agent from task routes and renames its manifest from `<id>.json` to `<id>.json.disabled` rather than deleting it. Built-in agents cannot be disabled.

**Catalogs and saved files.**
- Shipped catalog: `kit/AGENT_CATALOG.json` (in the Jackalope installation).
- User catalog: `$MUX_HOME/agent-catalog.json` when `MUX_HOME` is set, otherwise `~/.mux/agent-catalog.json`. User catalog entries are validated and **never auto-install** (`autoInstall` is honored only for shipped catalog entries).
- Saved manifests: `~/.mux/agents/<id>.json` (or `$MUX_HOME/agents/<id>.json`). Disabled manifests are renamed to `<id>.json.disabled`.
- Saved routing: `~/.mux/allocation.toml` (or `$MUX_HOME/allocation.toml`). Before updating `allocation.toml`, Jackalope writes a backup copy and validates the result; if validation fails, it restores the previous allocation and rolls back the manifest write.

**Safety rules.**
- **Consent required:** `agents.add.start` rejects any request without `consent: true`, and only one onboarding run can execute at a time.
- **Authenticated actions:** All onboarding control actions require the authenticated loopback session (`HttpOnly` cookie or `X-Jackalope-Token`).
- **Trusted folders only:** Auto-install commands come only from the shipped `kit/AGENT_CATALOG.json`, and unattended execution manifests are loaded only from built-in `agents/` or `~/.mux/agents` (never from a project's `.jackalope/` folder).
- **Atomic writes and redaction:** Manifest and `allocation.toml` writes are atomic with backup/rollback, probes run in a throwaway Git repo, provider credentials are stripped from agent environments, and error output is secret-redacted.

**Claude Code catalog specifics.** In the shipped `kit/AGENT_CATALOG.json`, the `claude-code` entry configures:
- Sign-in: `claude auth status` to check login state and `claude auth login` to start sign-in (`planNote`: requires Claude Pro, Max, Team, or Enterprise; Claude Free does not include Claude Code).
- Headless execution: `stdin` prompt delivery with base args `["--print", "--output-format", "text", "--safe-mode"]`, read-only access `["--permission-mode", "plan"]`, workspace-write access `["--permission-mode", "acceptEdits"]`, model `["--model", "{model}"]`, and resume `["--resume", "{session}"]`.
- The shipped recipe uses `--safe-mode` rather than `--bare`. Before enabling the agent, Jackalope checks every flag in the recipe against your installed `claude --help` output (run `claude --help` and `claude auth --help` locally to inspect your installed CLI's exact flag descriptions).
- **Claude Code usage display:** Jackalope never reads Claude credential files and never fakes a percentage. To surface real 5-hour and 7-day subscription usage bars (for Pro/Max logins, populated after the first response of a session), point Claude Code's `statusLine` command in `~/.claude/settings.json` at `jackalope claude-statusline`: it reads only `rate_limits.five_hour` and `rate_limits.seven_day` (`used_percentage` and Unix-second `resets_at`, ignoring expired windows) from Claude Code's `stdin` JSON and caches them in `~/.mux/claude-rate-limits.json`. When no active `rate_limits` snapshot is present, **Show usage under agent** is unchecked by default and the **Usage** table shows `Plan usage: type /usage inside Claude Code`; checking **Show usage under agent** opts in to reading only token-count and timestamp metadata from `~/.claude/projects/**/*.jsonl` (never prompts, replies, or auth files) to show Today and This week totals labeled `tokens used here (not your plan limit)`.

#### Command-line onboarding (advanced path)

For custom CLIs or scripted setups, install the CLI, run it interactively once to sign in and trust the folder, then run `jackalope agents add <id> --interactive`. Use `--binary <name>` if its command differs from the id, and `--provider <id>` if its routing provider id differs. The command inspects the installed CLI's version and help, asks for its headless flags, and shows the proposed manifest before running probes. Shipped recipes are optional shortcuts; without a usable recipe the wizard opens in a terminal. For automation, `--from <file>` supplies a JSON manifest, and `--dry-run` checks and prints it without probing or writing.

The CLI probes use the same disposable Git repository and cost four small requests when workspace writes are enabled, or two with `--no-write-probe` (which skips P2 and P3 and leaves the agent read-only). Add extra candidate rule filenames, one per line, to `~/.mux/rule-files.txt` (or `$MUX_HOME/rule-files.txt`); lines may contain `#` comments. Run `jackalope agents doctor` after CLI updates to report invalid manifests and mark changed fingerprints unverified, then re-onboard with `jackalope agents add <id> --force`.

After CLI onboarding, you may add or edit a subscription surface in `~/.mux/allocation.toml` (for example, `ratings = { review = "STRONG" }`) and inspect `jackalope routes`. For an imaginary stdin CLI, run `jackalope agents add acme-cli --interactive`, choose `stdin`, and enter the flags shown by its help. For an imaginary argument CLI, run `jackalope agents add foo-agent --interactive`, choose `arg`, and enter a supported long prompt flag such as `--prompt`. These names and flags are examples; use the installed CLI's actual help.

### Workflow format v2

In **Library > Workflows**, select a workflow and click **Start** beside the dropdown. The adjacent **Jobs** section shows the latest jobs first, with the task or workflow step, status, agent, access, isolation, and target folder when available. Click **Approve** on a job awaiting approval to authorize its access and request a run. If the run request fails, Jackalope displays the server error and the approved job stays visible.

Saved v2 workflows are Markdown files in the configured workflows folder (by default `.jackalope/workflows`). Front matter has `name`, `description`, and `format: jackalope-steps-v2`. Under `## Steps`, put one fenced `toml` block per step, containing exactly one single-line `step = { ... }` inline table. For example:

````markdown
---
name: Review and implement
description: Two reviews feed an implementation
format: jackalope-steps-v2
---

## Steps

```toml
step = { id = "inspect", name = "Inspect", description = "Inspect the code", task = "analysis", access = "read-only", requires = [] }
```

```toml
step = { id = "review", name = "Review", description = "Review the risks", task = "review", access = "read-only", requires = [] }
```

```toml
step = { id = "implement", name = "Implement", description = "Apply the findings", task = "implementation", access = "workspace", requires = ["inspect", "review"], agent = "codex" }
```
````

Each step has an `id` of 1–32 lowercase letters, digits or hyphens; a one-line `name` of 1–80 characters; a one-line `description` of 1–240 characters; and a known `task`. `access` defaults to `read-only`; `workspace` requires a task permitted by `canWrite` and runs in an isolated Git worktree with approval. `requires` defaults to an empty array and lists earlier step IDs. Independent read-only steps can run in parallel; dependent steps wait for prerequisites. Optional `agent` pins a provider ID; a pinned workspace agent must support workspace writes. Omit it to use routing.

Validation identifies the step and rejects: no steps or more than 50; invalid or duplicate IDs; missing, multiline, or overlong names or descriptions; unknown tasks or access; a workspace task without write permission; a non-array or non-string `requires` list; unknown dependency IDs, cycles, or dependencies on later steps; unknown pinned agents or pinned agents without workspace-write support. Invalid or extra text outside the fenced TOML blocks, malformed TOML, and blocks without a single inline step table are also rejected. The existing v1 and plain Markdown workflow behavior is unchanged.

### Your subscriptions (`allocation.toml`)

`jackalope routes [--json] [--allocation <file>]` prints the effective order and its source. An explicit `--allocation` wins. Otherwise the loader checks `$MUX_HOME/allocation.toml` when `MUX_HOME` is set, or `~/.mux/allocation.toml` when it is not; if that file is absent, it uses `kit/ALLOCATION.toml`. Setting `MUX_HOME` does not additionally check the home directory.

Each `[[subscription]]` has a unique lowercase `id`, optional `label`, `tier` (`paid` or `free`) and `headroom` (`STRONG`, `FAIR`, `WEAK`). Each `[[surface]]` has a unique `id`, `subscription` referencing a subscription ID, `kind` (`cli` or `manual`), optional `label` and `url`, and an inline `ratings` table keyed by task names. IDs start with a lowercase letter or digit and contain only lowercase letters, digits and hyphens (maximum 48 characters). Ratings rank `TOP > STRONG > FAIR > WEAK`; `NONE` or a missing rating excludes the surface. Ties use higher headroom, then paid before free, then surface declaration order. Optional `[routes]` arrays override generated orders for named tasks.

Optional `[tasks]` adds custom task types, for example `write_tests = { label = "Write tests", writes = true }`. An ID matches `^[a-z][a-z0-9_]{0,31}$` and cannot reuse a built-in task ID. `label` is required and has 1–60 characters; `writes` is an optional boolean, defaulting to false. `jackalope routes` lists custom tasks too. `canWrite` permits workspace writes for the built-in `implementation`, `scaffold`, and `frontend` tasks and custom tasks with `writes = true`.

Optional `[packet_roles]` uses bare role keys and inline tables, for example `pitch = { template = "my-pitch", account_role = "pitcher" }`. Role keys use lowercase letters, digits and underscores, start with a letter, and are at most 32 characters. `account_role` is optional and defaults to the role key; it may also contain hyphens. The template must exist in `CHAT_PREAMBLES.md`. Defaults map `review` to `claude-review`/`reviewer`, `write` to `claude-writing`/`writer`, `scout` to `grok-scout`/`scout`, and `research` to `gemini-chat-request`/`researcher`. `mux packet <role>` selects an uncapped manual chat account with the mapped role; `--account <id>` narrows the selection. Provider-specific preferences fall back to generic preferences.

For example, this complete file describes Claude Pro CLI, Gemini free web chat, and Aider using a local Ollama model. Configure the actual CLIs and model separately; allocation is routing metadata.

```toml
[[subscription]]
id = "claude-pro"
label = "Claude Pro"
tier = "paid"
headroom = "FAIR"

[[subscription]]
id = "gemini-free"
label = "Gemini Free"
tier = "free"
headroom = "WEAK"

[[subscription]]
id = "ollama-local"
label = "Local Ollama"
tier = "free"
headroom = "STRONG"

[[surface]]
id = "claude"
subscription = "claude-pro"
kind = "cli"
label = "Claude CLI"
ratings = { implementation = "TOP", research = "STRONG", review = "TOP" }

[[surface]]
id = "gemini-web"
subscription = "gemini-free"
kind = "manual"
label = "Gemini web"
url = "https://gemini.google.com/app"
ratings = { research = "TOP", review = "FAIR" }

[[surface]]
id = "aider"
subscription = "ollama-local"
kind = "cli"
label = "Aider with local Ollama model"
ratings = { implementation = "STRONG", review = "TOP" }
```

With no `[routes]`, the result is `research: gemini-web -> claude`, `implementation: claude -> aider`, and `review: aider -> claude -> gemini-web`; other task routes are empty. Aider wins the review tie on headroom.

### Mux engines and accounts

Mux resolves engine IDs through the same trusted registry; an agent in that registry with an executable headless adapter can be an engine, with Codex and agy built in. Mux account provider IDs and roles are free-form within their validation patterns; a role is required only for `chat-manual`. Caps match `account.provider` exactly to the engine ID. Add an entry for each added engine to `cost_unit_weights` in `ROUTING.md` for meaningful cost estimates.

### 5.3 Where Jackalope keeps things

All per-project state lives in `<project>/.jackalope/`:

| Path | Contents |
|---|---|
| `layout.json` | Current layout. Written atomically with a `.bak` copy. |
| `saved-layouts.json` | Named layouts. |
| `agents/` | Your agent manifests. |
| `*.db` | Local job and ledger state (SQLite). |

Jackalope blocks its own file API from reading `.jackalope`, `.git` and secret-style files (`.env*`, keys). Do not hand-edit state files while the app is running.

### 5.4 Keyboard shortcuts

All rebindable in **Settings → Keybindings**.

| Shortcut | Action |
|---|---|
| `Ctrl + T` | New terminal pane |
| `Ctrl + P` | New empty pane |
| `Ctrl + Z` / `Ctrl + Y` | Undo / redo layout change |
| `Alt + F` | Find in focused pane |
| `Alt + S` | Settings |
| `Alt + Space` | Back to the active project |
| `Shift + Tab` | Cycle projects |
| `Tab` | Cycle through open terminals |
| `Alt + Z` | Zoom / restore focused pane (`Ctrl + Z` also restores) |
| `Shift + A` | Cycle active agents |
| `Shift + C` | Focus chat input |
| `F1` | Open this guide |

### 5.5 Command line

```text
jackalope status [--json] [--cwd <dir>]     Profile, git status, agent count
jackalope agents [--json] [--cwd <dir>]     List built-in and custom agents
jackalope routes [--json] [--allocation <file>]  Show effective task routes
jackalope verify [--cwd <dir>]              Run verify_command from jackalope.toml
jackalope handoff <file> [--out <path>]     Make a secret-redacted handoff packet
jackalope guide [--json]                    Print path to docs/GUIDE.md
jackalope serve [--port <n>] [--cwd <dir>]  Start the loopback server without the desktop shell
```

### 5.6 Read-only status view

`/status` is a read-only page served on loopback. To view it from another machine, tunnel the **same port number**:

```bash
ssh -L 4177:127.0.0.1:4177 <host>
```
Then open `http://127.0.0.1:4177/status`. The server only accepts requests addressed to `127.0.0.1`, so a plain LAN address will not work.

### 5.7 Updating Jackalope

Jackalope has no installer and **never** downloads, installs, pulls, or runs updates by itself.

**Update check:** By default, **Settings → About & Updates → Check for updates (once a day)** is on. At most once every 24 hours (and when you click **Check now**), the local server sends a single plain `GET` request to `https://api.github.com/repos/Thoughtformer/jackalope/releases/latest` with `User-Agent: Jackalope/<version>`, no token, no user data, and no identifiers — GitHub sees only your IP address, nothing else. Turning the toggle off stops all update requests.

When a newer stable release exists, a compact **Jackalope** pill appears in the top bar (separate from the **herdr-core** pill). Clicking it shows release notes and manual instructions for your install type:

- **Git clone install:** Close Jackalope first, then run in PowerShell:
  ```powershell
  git -C <repo> checkout main
  git -C <repo> pull --ff-only origin main
  pwsh -NoProfile -File <repo>\desktop\build.ps1
  ```
- **Release ZIP install:** Download the new ZIP from the GitHub release page, close Jackalope, extract it to a new folder, and launch it. Your settings, layouts-by-range, and backups live in your user data folder and are kept.

You can check your current version, install type, Node version, `herdr-core` version, and data folders at any time in **Settings → About & Updates**, and use **Copy details** to copy a bug-report summary with `%USERPROFILE%` redacted.

## 6. Safety and trust

- **Local only.** The server binds to `127.0.0.1`. Access needs a per-launch session (a one-time sign-in link or an HttpOnly cookie).
- **Your permissions.** Terminals and agents run as you. They can do whatever you can.
- **Preview runs your code.** The Node preview executes the project's own module. Only preview projects you trust.
- **Merge guards.** Before a result is kept or committed, Jackalope blocks protected paths, paths outside `owned_paths`, results that fail `verify_command`, and text that looks like a provider key, token or private key. This is a safety net, not a sandbox.
- **Verify is yours.** `verify_command` runs your tests. If a result changes the tests themselves, review that diff by hand.
- **Chats and terms of service.** Jackalope launches official CLIs and docks your own browser sessions. It does not scrape APIs, automate web logins or pool credentials. You are responsible for following each provider's terms.
- **Not affiliated** with Anthropic, OpenAI, Google, xAI or Microsoft.

## 7. Troubleshooting

| Symptom | Likely cause and fix |
|---|---|
| App will not start | Check `node -v` is 24 or newer, and `pwsh -v` works on Windows. |
| Windows warns about the app | The executable is unsigned. Choose "More info → Run anyway" if you trust the download. Verify the SHA-256 from the release page. |
| Blank window | Install the WebView2 Runtime. |
| Terminal is basic | Install herdr-core for a full terminal. On Linux/macOS, a terminal that only accepts submitted commands means herdr-core (`hc`) isn't installed. |
| "Missing or invalid workspace token" | Open the one-time `/auth` link again, or restart the app. |
| Port already in use | Pass `--port <n>` to `jackalope serve`. |
| Commit fails with "Author identity unknown" | Set a git identity: `git config --global user.name "…"` and `git config --global user.email "…"`. |
| Codex says the workspace is read-only on Windows | Jackalope ignores Codex user config when it launches the CLI and defaults to the unelevated Windows sandbox. Set `JACKALOPE_CODEX_WINDOWS_SANDBOX` to `elevated` if your machine already uses that setup, `unelevated` to select the default explicitly, or `none` to omit the explicit Windows mode. Restart Jackalope after changing it. The requested read-only or workspace-write scope stays in effect. |
| Verify says it timed out | `verify_command` has a 60 s limit. Use a faster subset for the guard check. |
| A guard blocked a merge | Read the message: it names the rule and the file. Adjust `protected_paths` or `owned_paths` in `jackalope.toml`, or change the result. |
| Desktop window frame or snapping misbehaves | Set `JACKALOPE_NATIVE_FRAME=1` in your environment before launching the desktop app to fall back to the standard Windows title bar and borders (the custom web window buttons are hidden automatically). |
| Brief console/terminal flash when launching desktop app | Run `pwsh -NoProfile -File desktop\verify-no-console-flash.ps1` to measure both `Open JACKALOPE Desktop.lnk` and `output\desktop\Jackalope.Desktop.exe` over 20 s and report any visible console window, its parent process, and duration. Rebuild with `pwsh -NoProfile -File desktop\build.ps1` (after closing Jackalope) to refresh the stable exe and repair any pinned Jackalope taskbar shortcut. |
| Taskbar or shortcut icon shows wrong or stale theme colors | Jackalope generates deterministic themed icons into `%LOCALAPPDATA%\Jackalope\icons\<theme>-<chroma>.ico` (tracked in `%LOCALAPPDATA%\Jackalope\icon-settings.json`) and updates the running window icon (`WM_SETICON` + `RelaunchIconResource`) and shortcuts live on theme/chroma changes. If Windows still caches an old pinned taskbar icon, unpin Jackalope from the taskbar, launch Jackalope, and re-pin it from the running taskbar button. |

### Desktop window snapping checklist (Windows)

Because OS window snapping cannot be verified in headless CI, check these manually after building `desktop\build.ps1`:

- `Win+Left` and `Win+Right` snap to left/right halves; `Win+Up` maximizes without covering the taskbar; `Win+Down` restores and then minimizes.
- Dragging the title bar to the left, right, or top monitor edge snaps or maximizes; dragging away restores cleanly.
- `Win+Z` and hovering the maximize button show the Windows 11 Snap Layouts flyout; clicking the maximize button toggles maximize/restore.
- Double-clicking the title bar toggles maximize/restore; resizing works from every edge and corner.
- `Alt+Space` opens the system menu; taskbar click minimizes and restores with remembered window size.
- Moving and maximizing on a second monitor with different DPI scaling respects that monitor's work area and keeps hit-testing aligned.

### What is in the ZIP

The Windows release ZIP (`jackalope-v<version>-win-x64.zip`) is self-contained for a clean Windows 11 machine:

- `Jackalope.Desktop.exe` and the WebView2 SDK loader DLLs (`Microsoft.Web.WebView2.Core.dll`, `Microsoft.Web.WebView2.WinForms.dll`, `WebView2Loader.dll`).
- `runtime\node\` — a pinned, SHA-256-verified Windows x64 Node.js LTS distribution (`node.exe`, `npm`, `npx`, and `runtime\node\LICENSE`). Jackalope resolves `runtime\node\node.exe` first, falling back to `node.exe` >= 24 on `PATH` for git-clone installs. When bundled Node is active, `runtime\node` and `%LOCALAPPDATA%\Jackalope\tools` are prepended to `PATH` for Jackalope's own server and terminals only (never modifying your system/user `PATH` or registry).
- Application code (`src/`, `public/`, `bin/`, `kit/`, `agents/`, `browser-skin/`, `docs/`), `package.json`, `LICENSE`, and `THIRD_PARTY_NOTICES.md`.

### Jackalope without Git

Git is optional for starting Jackalope. If Git is not installed on your machine, Jackalope launches normally and lets you browse files, open terminals, run guided setup, and chat with your helpers. Features that rely on Git—**Changes**, **Compare**, commit history in **Ledger** and **Activity**, isolated worktrees, and branch/commit steps—display a plain inline notice with an **Install Git** button instead of failing.

You can install Git from guided setup, any degraded pane, or **Settings → About & Updates**:
- When **winget** is available, Jackalope shows the exact `winget install --id Git.Git -e --source winget --accept-package-agreements --accept-source-agreements` command for your consent before running it.
- When **winget** is unavailable, Jackalope links to `https://git-scm.com/download/win` with step-by-step instructions.
- After installation, click **Check again** (or let the one-click install finish): Jackalope checks standard Windows Git locations (`%ProgramFiles%\Git\cmd`, `%ProgramFiles(x86)%\Git\cmd`, `%LOCALAPPDATA%\Programs\Git\cmd`) and updates its own process `PATH` without restarting or touching your system `PATH` or registry.

### If Jackalope will not start

Jackalope writes a rotated startup log (with your profile path redacted as `%USERPROFILE%`, no tokens or secrets) to `%LOCALAPPDATA%\Jackalope\logs\startup.log`. If a prerequisite is missing or the local server fails to start, Jackalope displays a plain-language dialog with **Copy details** (and **Open the download page** when a runtime download is needed):

- **WebView2 Runtime missing:** Click **Open the download page** to install the Microsoft Edge WebView2 Evergreen Runtime (`https://developer.microsoft.com/microsoft-edge/webview2/`), then reopen Jackalope.
- **Node.js missing or too old:** On a release ZIP install, re-extract the entire ZIP so `runtime\node\node.exe` is present. On a git clone, install Node.js 24 or newer.
- **Local server failed to start:** Review the log tail in the dialog (or click **Copy details**), close any stray Jackalope processes, and reopen the app.

### Updating the pinned Node.js version

1. Pick a Windows x64 Node.js LTS release >= 24 from `https://nodejs.org/dist/` and copy the `node-v<version>-win-x64.zip` SHA-256 hash from that release's `SHASUMS256.txt`.
2. Update `version`, `url`, and `sha256` in `desktop/node-runtime.json`.
3. Rebuild with `pwsh -NoProfile -File desktop\package-release.ps1` (downloads are cached in `%LOCALAPPDATA%\Jackalope\build-cache` and fail closed on any SHA-256 mismatch).

## 8. For agents reading this file

- Repository facts: Node ESM, zero npm runtime dependencies, tests with `npm test` (`node --test`).
- Task routing comes from `allocation.toml`.
- Do not edit: `.jackalope/`, `.git/`, `jackalope.toml` (unless the task says so), lockfiles, `.github/`, `public/vendor/`.
- Before reporting done: run the project's `verify_command` (`jackalope verify`).
- New files are scanned for secrets at commit time. Never write keys, tokens or `.env` content into the repository.
- Resume commands must match the agent's `resumePattern` exactly. Do not append shell operators.
- State lives in `.jackalope/`. It is private to the app.
- For multi-agent roles, the seeded `Plan > Build > Verify > Review` workflow, and file-based / `hc` delegation, see [docs/TEAM.md](TEAM.md).

## 9. Feedback

This is the first release. New features and plans will appear in the repository over time.

Questions, bugs, concerns and suggestions are all welcome: **thoughtformerstudio@proton.me**
