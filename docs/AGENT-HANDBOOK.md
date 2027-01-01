# J.A.C.K.A.L.O.P.E. Agent Handbook

*Target version: `0.7.1` (`package.json`). Audience: coding agents (Claude Code, Codex, Antigravity, Gemini CLI, Grok, Aider, local models, or any file-capable model) helping a person configure, customize, or troubleshoot Jackalope.*

## Read this first

1. **What Jackalope is:** A local, zero-npm-dependency, Windows-first **meta-harness** (`Node.js >= 24` ESM + WinForms/WebView2 host `Jackalope.Desktop.exe`) that runs, coordinates, and checks AI coding agent harnesses and docked browser chats in one window.
2. **Golden Rule 1 — Privacy:** NEVER read, print, copy, or transmit credential, token, OAuth, or keyring files (`~/.codex/auth.json`, Claude auth/keychain files, Antigravity auth/keyring entries, or personal `accounts.toml`).
3. **Golden Rule 2 — Consent & Safety:** NEVER click/approve a trust, gate, or permission prompt for the person, NEVER add permission-bypass flags unless explicitly requested per project, and NEVER edit an agent's own config/trust files (`~/.codex/*`, `~/.claude/*`, etc.) without explicit consent.
4. **Golden Rule 3 — Minimal Reversible Edits:** Read the target file first, make the smallest valid change, show the diff, verify with documented checks, and rely on Jackalope's atomic backups (never delete backups).
5. **The person's working style always wins:** Jackalope never forces a workflow or multi-agent setup. Match how the person wants to work (Section 0): solo, several agents, local models, or no workflow at all.
6. **Where app files live:** Release ZIP root has `Jackalope.Desktop.exe`, `JACKALOPE-AGENT-HANDBOOK.md`, `runtime/node/`, `src/`, `public/`, `kit/`, `docs/`. Git clone has `docs/AGENT-HANDBOOK.md`.
7. **Where user data lives (Windows):** `%LOCALAPPDATA%\Jackalope\` (logs, themed icons, update cache, staged updates, per-user Codex npm tools), `<install-dir>\.jackalope\` (`workspace.db`, `control.db`, `layout.json`, `saved-layouts.json`, `skills-offer.json`), and `%USERPROFILE%\.mux\` (`accounts.toml`, `allocation.toml`, `agents\`, `backups\`).
8. **Where project files live:** `<project>\jackalope.toml`, `<project>\.jackalope\activity.jsonl`, `<project>\.jackalope\gate\<id>.json`, and `<project>\.agent\` (scratch; git-ignored).
9. **How to ask the person:** Ask before any irreversible action, ambiguous routing/role change, or external install; state the exact command or file change in plain language first.
10. **Human guide:** Point people to `docs/GUIDE.md` (in-app **F1**).

---

## 0. Choosing how to work (any agents, any style)

| Style | Setup | Key settings / commands |
|---|---|---|
| **No workflow (plain workbench)** | Use terminals, files, editor, changes, diffs, and docked chats freely; skip roles and gates. | Set `[team] enabled = false` in `jackalope.toml` (or switch **Orchestration** off in Dogies / Project team). Layouts: `focus` or `flow-state`. |
| **Working alone (1 agent)** | One agent does all work; optional `engineering-loop` with self-review in a fresh session. | `jackalope gate review <id> --by <agent> --standards pass --spec pass --self` (allowed only when 1 agent holds every role and backup). Layout: `solo`. |
| **Several agents (team + backups)** | Assign roles (`orchestrator`, `planner`, `builder`, `explorer`, `reviewer`) with backups; Reviewer must differ from Builder when 2+ agents are ready. | **Project team → Use recommended team → Save → Muster team**; tell Orchestrator `muster`. Use `compare` pane (2–4 parallel Git worktrees) or `mux task --swarm` (3+ disjoint owned paths). |
| **Local models (`ollama`, `lmstudio`)** | Run through Codex (`codex --oss --local-provider ollama|lmstudio`); share Codex's skill installs. | Requires Codex plus `ollama` or `lms` server. Small models may struggle with multi-step workflows; keep tasks narrow. |

---

## 1. File and folder map

| Purpose | Release ZIP / Windows path | Git clone / Linux-macOS note |
|---|---|---|
| Agent handbook | `<install-dir>\JACKALOPE-AGENT-HANDBOOK.md` (and `docs\AGENT-HANDBOOK.md`) | `<repo>\docs\AGENT-HANDBOOK.md` |
| User guide | `<install-dir>\docs\GUIDE.md` | `<repo>\docs\GUIDE.md` |
| Bundled Node.js 24 LTS | `<install-dir>\runtime\node\node.exe` | Uses system `node` >= 24 |
| Desktop host binary | `<install-dir>\Jackalope.Desktop.exe` | `<repo>\output\desktop\Jackalope.Desktop.exe` (via `desktop/build.ps1`) |
| Startup & install logs | `%LOCALAPPDATA%\Jackalope\logs\startup.log`, `install-<agent>-<ts>.log` | `$XDG_DATA_HOME/jackalope/logs/` |
| Themed window/taskbar icons | `%LOCALAPPDATA%\Jackalope\icons\<theme>-<chroma>.ico`, `icon-settings.json` | `$XDG_DATA_HOME/jackalope/icons/` |
| Update cache & staged updates | `%LOCALAPPDATA%\Jackalope\update-check.json`, `updates\pending.json`, `updates\<ver>\`, `updates\backup-<ver>\` | `$XDG_DATA_HOME/jackalope/` (one-click apply is Windows ZIP desktop only) |
| Per-user Codex npm prefix | `%LOCALAPPDATA%\Jackalope\tools\` | Standard npm global prefix |
| App state DBs & layouts | `<install-dir>\.jackalope\workspace.db`, `control.db`, `layout.json`, `saved-layouts.json`, `skills-offer.json` | Same relative to app root |
| Managed chat profiles | `<install-dir>\.jackalope\chat-profiles\<browser>\<account>\`, `desktop-workbench\` | Windows desktop host only |
| Mux accounts & routing | `%USERPROFILE%\.mux\accounts.toml`, `allocation.toml`, `backups\` (last 20), `agents\` | `$MUX_HOME` or `~/.mux/` |
| Claude rate-limit cache | `%USERPROFILE%\.mux\claude-rate-limits.json` | `$MUX_HOME/claude-rate-limits.json` |
| Built-in agent catalog & manifests | `kit/AGENT_CATALOG.json`, `agents/*.json` (`claude`, `codex`, `agy`, `gemini`, `grok`, `aider`, `ollama`, `lmstudio`) | Same |
| Starter roles, workflows, layouts, rules | `kit/roles/*.md` (+ `kit/ROLE_COMMON.md`), `kit/workflows/*.md`, `kit/layouts/*.json`, `kit/AGENTS.md` | Same |
| Per-project profile, gate & activity | `<project>\jackalope.toml`, `<project>\.jackalope\gate\<id>.json`, `<project>\.jackalope\activity.jsonl`, `<project>\.agent\` | Same |

Override the user data directory with `JACKALOPE_USER_DATA_DIR`; override the mux directory with `MUX_HOME`.

---

## 2. Capabilities, schemas, and parser-verified examples

### 2.1 `allocation.toml` (`%USERPROFILE%\.mux\allocation.toml`)

> **TOML parser note:** Keep `allocation.toml` simple: use inline tables with bare keys (e.g. `ratings = { implementation = "STRONG" }`), avoid `[x.y]` sub-tables under `[[array]]` entries, and avoid quoted keys inside inline tables.

```toml
# handbook-example:allocation.toml
version = 1

[[subscription]]
id = "claude"
label = "Claude Pro"
tier = "paid"
headroom = "STRONG"

[[subscription]]
id = "codex"
label = "ChatGPT Plus"
tier = "paid"
headroom = "STRONG"

[[surface]]
id = "claude-code"
kind = "cli"
subscription = "claude"
label = "Claude Code"
ratings = { architecture = "TOP", review = "STRONG", implementation = "FAIR" }

[[surface]]
id = "codex"
kind = "cli"
subscription = "codex"
label = "Codex"
ratings = { implementation = "TOP", testing = "STRONG", review = "FAIR" }

[routes]
architecture = ["claude-code", "codex"]
implementation = ["codex", "claude-code"]
review = ["claude-code", "codex"]
```

### 2.2 `jackalope.toml` (`<project>\jackalope.toml`)

Top-level keys: `verify_command`, `owned_paths`, `protected_paths`, `agents`, `layout`. Optional `[team]` keys: `enabled` (default `true`), `workflow` (`"engineering-loop"` or `"plan-build-verify-review"`), `orchestrator`, `planner`, `builder`, `explorer`, `reviewer`, `backup` (table), `routes` (table).

```toml
# handbook-example:jackalope.toml
verify_command = ["npm", "test"]
protected_paths = [".env*", "package-lock.json", "jackalope.toml"]
owned_paths = ["src/**", "public/**", "test/**"]
```

### 2.3 Role file (`kit/roles/*.md` or Library role)

Shipped roles: `orchestrator`, `planner-checker`, `builder`, `explorer`, `reviewer` (all include `kit/ROLE_COMMON.md` lean block; waivers only via `Lean waivers:` from the user or Orchestrator in `.agent/tasks/<id>.md`).

```markdown
<!-- handbook-example:role.md -->
# Builder

Writes new features, fixes bugs, and adds focused tests inside `owned_paths`.

## Rules
- Stay within assigned `owned_paths`.
- Never run git write commands; hand finished diffs to Planner / Checker.
```

### 2.4 Workflow v2 (`jackalope-steps-v2`)

Shipped workflows (`kit/workflows/`): `engineering-loop` (default for new starter `jackalope.toml`; gated by `jackalope gate`) and `plan-build-verify-review`.

```json
{
  "handbookExample": "workflow-v2",
  "version": "jackalope-steps-v2",
  "name": "Plan > Build > Verify > Review",
  "steps": [
    { "id": "plan", "task": "architecture", "access": "read-only" },
    { "id": "build", "task": "implementation", "access": "workspace-write", "requires": ["plan"] },
    { "id": "verify", "task": "testing", "access": "read-only", "requires": ["build"] },
    { "id": "review", "task": "review", "access": "read-only", "requires": ["verify"] }
  ]
}
```

### 2.5 Saved layout JSON (`.jackalope/saved-layouts.json` / `kit/layouts/*.json`)

- **10 pane kinds (`src/workbench.mjs`):** `empty`, `terminal` (ConPTY via `herdr-core` or pipe fallback; `Alt+F` scrollback finder; inline image/GIF strip), `files` (scoped tree, Explorer, import), `editor` (UTF-8, 1 MiB cap), `chat` (docked browser chats on Windows desktop: ChatGPT, Claude, Gemini, Grok, NotebookLM), `changes` (Git status, secret-safe commit, `initVersionHistory`), `log-editor` (diff + inline edit toggle), `preview` (HTML/CSS/JS or Node.js iframe + selector check), `compare` (2–4 parallel Git worktrees + `verify_command`), `ledger` (searchable per-Range timeline).
- **7 starter layouts (`kit/layouts/`):** `flow-state` (default), `solo`, `crew`, `review-desk`, `face-off`, `think-tank`, `focus`. 20-step undo/redo (`Ctrl+Z`/`Ctrl+Y`).

```json
{
  "handbookExample": "layout.json",
  "name": "starter-pair",
  "description": "Files beside one terminal tab",
  "version": 1,
  "layout": {
    "direction": "right",
    "ratio": 30,
    "children": [
      { "id": "00000000-0000-4000-8000-000000000201", "kind": "files" },
      {
        "id": "00000000-0000-4000-8000-000000000202",
        "tabs": [
          { "id": "00000000-0000-4000-8000-000000000203", "kind": "terminal", "label": "Builder" }
        ],
        "active": "00000000-0000-4000-8000-000000000203"
      }
    ]
  }
}
```

### 2.6 Theme JSON (`public/theme-editor.mjs`)

**15 contrast-checked presets (`test/theme-contrast.test.mjs`):** 12 dark (`default-dark`, `green-crt`, `high-contrast`, `midnight`, `herdr-inspired`, `synthwave`, `cyberpunk-neon`, `nord`, `dracula`, `tokyo-night`, `high-desert`, `observatory`) and 3 light (`field-notebook`, `daylight`, `risograph`). Light themes adapt `colorScheme`, terminal ANSI palettes (`public/terminal-theme.mjs`), and light-well icon tinting (`src/themed-icon.mjs`). Supports **Logo Chroma** and JSON/GPL/HEX/TXT palette import/export.

```json
{
  "handbookExample": "theme.json",
  "name": "Default Dark",
  "colors": {
    "background": "#111318",
    "surface": "#1a1d24",
    "surface-raised": "#252a34",
    "well": "#0c0e12",
    "line": "#384150",
    "line-strong": "#5c6b82",
    "ink": "#e7edf5",
    "muted": "#a6b3c5",
    "olive": "#7fafd9",
    "phosphor": "#68b8ff",
    "phosphor-bright": "#a5d6ff",
    "phosphor-dim": "#173047",
    "phosphor-ink": "#071521",
    "attention": "#ffd166",
    "problem": "#ff928a"
  },
  "logo": "#68b8ff"
}
```

### 2.7 Preferences payload (`preference.save`, `src/control.mjs`)

`#preferences-form` keys: `audible`, `desktopNotifications`, `autoSwitch`, `splash`, `terminalPredictions`, `warnSecretPaste`, `warnRiskyPaste`, `riskyPasteLineThreshold` (2–100, default 6), `showPermissionBypassBadge`, `showAwayDigest`, `showDogieRunTime`, `showAgentHoursCounter`, `chatBrowser`, plus `checkForUpdates` and `routes`.

```json
{
  "handbookExample": "preferences.json",
  "preferences": {
    "autoSwitch": true,
    "checkForUpdates": true,
    "splash": true,
    "warnSecretPaste": true,
    "warnRiskyPaste": true,
    "riskyPasteLineThreshold": 6,
    "routes": {
      "architecture": ["claude-code", "codex"],
      "implementation": ["codex", "claude-code"],
      "review": ["claude-code", "codex"]
    }
  }
}
```

### 2.8 Project creation, recommendations, sounds, skills, keybindings, and updater
- **Ranges `+`:** **Open existing** (`#range-form`) or **New project** (`#new-project-dialog` → `tool.projectCreate`: creates folder, registers Range, runs `initVersionHistory`, runs onboarding; rejects path separators, `..`, reserved Windows names, trailing dots/spaces, non-empty folders).
- **Post-onboarding next-step card (`src/project-recommend.mjs`):** Read-only check in order: `.agent/journey.md` → `trailhead`; empty/scaffold-only → `kindling`; no git + disorder (`copy`, `_old`, `.bak`, or >8 loose top-level source files) → `corral`; no git or real uncommitted changes → `backtrail`; clean git repo → `tuneup`. Never auto-runs; shows `/jackalope:<skill>` (Claude), `$<skill>` (Codex), `/<skill>` (others), and **Dismiss**.
- **Alerts & 8 per-agent sounds (`public/alerts.mjs`, `src/alert-sounds.mjs`):** Sounds + border flashes (<= 3 flashes/s), per-event (`finished`, `attention`, `quota`) custom sound upload (<= 512 KiB, <= 10 s), volume slider, and 8 distinct per-agent attention sounds (`claude`, `codex`, `agy`, `gemini`, `grok`, `aider`, `ollama`, `lmstudio`).
- **Keybindings (`public/keybindings.mjs`):** 12 rebindable shortcuts with conflict detection (`Ctrl+T`, `Ctrl+P`, `Ctrl+Z`, `Ctrl+Y`, `Alt+S`, `Alt+Space`, `Shift+Tab`, `Tab`, `Shift+A`, `Shift+C`, `Alt+F`, `Alt+Z`) + `F1` Guide.
- **Skill packs (`src/skill-install.mjs`, `src/skill-status.mjs`):** Three optional, highly recommended packs, ticked in Library > Skills > More skill packs or in the one-time offer (`skills-offer.json` v3); only missing ones install, with each agent's own installer. `mattpocock/skills` and `pstack` (`cursor/plugins`, folder `pstack`) are third-party MIT (not security audited); `Thoughtformer/jackalope-skills` has `trailhead`, `kindling`, `roundup`, `corral`, `backtrail`, `tuneup`, `antlers`, `lean-execution`, `blaze` (spec and tasks), `tracker` (how/why with evidence), `showdown` (review), `campfire` (lessons into checks); a copy older than 0.3.0 counts as missing and is updated. pstack auto-installs for Claude Code, Codex and Antigravity; Grok Build reads Claude Code's copy; Gemini CLI is skipped (`tdd`/`teach` would overwrite Matt Pocock's). `ollama`/`lmstudio` follow `codex`; Aider has no skill system. Jackalope path: `trailhead`, `kindling`/`roundup`, `blaze`, build, `showdown`, `campfire`; `tracker` for how/why. Use Matt Pocock or pstack equivalents only when the person asks or Orchestration is off; some pstack modes proceed without asking, and the person's approvals still bind you.
- **One-click updater (`src/update-check.mjs`, `src/update-download.mjs`, `src/update-public-key.mjs`, `desktop/UpdateApply.cs`):** Daily opt-out `GET` check; never automatic. On Windows ZIP desktop installs (starting with updates **after v0.5.0**, when `UPDATE_PUBLIC_KEY` is non-empty and `JACKALOPE_HOST_PID` is set), **Update now** calls authenticated `POST /api/update/download` + `POST /api/update/status`, fetches `SHA256SUMS.txt`, `SHA256SUMS.sig`, and `jackalope-v<ver>-win-x64.zip` over HTTPS from allowlisted GitHub hosts (`github.com`, `objects.githubusercontent.com`, `release-assets.githubusercontent.com`), verifies Ed25519 signature then SHA-256 (300 MB cap, 60 s inactivity timeout), writes `<userDataDir>/updates/pending.json`, and shows **Restart to update** with running jobs + open agent terminals and **Cancel**. Confirming posts `{ action: 'update.apply' }`. `Jackalope.Desktop.exe --apply-update` re-verifies the ZIP, backs up `.jackalope` (leaving out browser profile folders `desktop-workbench` and `chat-profiles`) and replaced files to `updates\backup-<oldVersion>`, shows a progress window while applying (takes about a minute), extracts over `<appDir>` without writing inside `.jackalope`, cleans removed files via `release-manifest.json`, verifies server ready, and rolls back automatically on failure (with journal recovery on power loss). `v0.4.0` users update by hand or reinstall; git clones keep `git pull` + `desktop/build.ps1`.

---

## 3. Supported commands and control actions

### 3.1 `jackalope` CLI (`bin/jackalope.mjs`)

| Command | Purpose | Example |
|---|---|---|
| `jackalope status [--json] [--cwd <dir>]` | Project profile, git status, agent count | `node bin/jackalope.mjs status --json` |
| `jackalope agents [--json] [--cwd <dir>]` | List built-in + custom agents | `node bin/jackalope.mjs agents --json` |
| `jackalope agents add <id> [flags]` | Onboard custom agent (`--binary`, `--provider`, `--label`, `--from`, `--interactive`, `--force`, `--dry-run`, `--no-write-probe`) | `node bin/jackalope.mjs agents add my-agent --dry-run` |
| `jackalope agents doctor` | Check onboarded agents for version/flag drift | `node bin/jackalope.mjs agents doctor` |
| `jackalope routes [--json] [--allocation <f>]` | Show effective task routes and their source | `node bin/jackalope.mjs routes --json` |
| `jackalope verify [--cwd <dir>]` | Run `verify_command` from `jackalope.toml` | `node bin/jackalope.mjs verify` |
| `jackalope tell <terminal>[,<terminal>] "<message>" [--cwd <folder>] [--wait] [--timeout <s>]` | Message one or more agents, checking the pane and confirming the start. Messages over 500 characters or with line breaks are saved under the sender's `.agent/messages/` and shared by file. Old Tell files are removed after seven days | `node bin/jackalope.mjs tell myproj-codex "Read .agent/tasks/t1.md"` |
| `jackalope skills [install [pack...]]` | Show or install the packs `jackalope`, `mattpocock`, `pstack` | `node bin/jackalope.mjs skills` |
| `jackalope gate <id> \| verify \| approve \| review` | Local evidence gate for `engineering-loop` tasks (`--self` for 1-agent teams) | `node bin/jackalope.mjs gate verify t1` |
| `jackalope handoff <file> [--out <path>]` | Produce a secret-redacted handoff packet | `node bin/jackalope.mjs handoff .agent/note.md` |
| `jackalope guide [--json]` | Print path to `docs/GUIDE.md` | `node bin/jackalope.mjs guide --json` |
| `jackalope claude-statusline` | Read Claude Code statusLine JSON on stdin and cache `rate_limits` | Configured via Accounts consent toggle |
| `jackalope serve [--port <n>] [--cwd <dir>]` | Start loopback browser workbench server | `node bin/jackalope.mjs serve` |

### 3.2 `mux` CLI (`src/mux/cli.mjs`)

Subcommands: `install`, `init`, `doctor`, `route`, `ledger`, `import-reply`, `accounts`, `task`, `help`.

### 3.3 `npm` scripts (`package.json`)

- `npm start` — Start loopback server (`node src/server.mjs`)
- `npm test` — Full `node:test` suite
- `npm run check:baseline` — Runtime integrity check (`node src/check-baseline.mjs`)
- `npm run check:hygiene` — Repository hygiene check (`node scripts/check-repo-hygiene.mjs`)
- `npm run export:layout -- <name>` — Export cleaned starter layout (`scripts/export-layout.mjs`)
- `npm run test:ui` — Headless Edge UI proof (`node test/ui-features-proof.mjs`)
- `npm run sandcastle` — Optional Sandcastle helper

### 3.4 In-app control actions (`POST /api/control`, `src/control.mjs`) and HTTP routes (`src/server.mjs`)

- **HTTP endpoints (loopback `127.0.0.1`, session cookie or `X-Jackalope-Token`):** `GET /api/about`, `/api/workspace`, `/api/status`, `/api/control`, `/api/mux-chat`, `/api/docs/welcome`, `/api/docs/guide`, `/api/terminal-image`; `POST /api/control`, `/api/mux-chat`, `/api/update/download`, `/api/update/status`.
- **Agents & onboarding:** `agents.catalog`, `agents.list`, `agents.signIn`, `agents.add.start`, `agents.add.status`, `agents.add.active`, `agents.add.confirmSignedIn`, `agents.add.reopenSignIn`, `agents.add.cancel`, `agents.change`, `agents.reverify`, `agents.disable`
- **Allocation & routing:** `allocation.routesSave`, `allocation.backups`, `allocation.restore`, `routing.explain`, `preference.save`, `preference.resolveRoute`
- **Git & verification:** `git.status`, `git.recheck`, `git.install`, `git.commit`, `git-diff`, `profile.load`, `baseline`, `syntax`
- **Roles, workflows, skills:** `roles.list`, `roles.save`, `roles.assign`, `roles.delete`, `workflow.read`, `workflow.save`, `workflow.requirements`, `workflow.start`, `skills.library`, `skills.catalog`, `skills.catalogDescribe`, `skills.create`, `skills.save`, `skills.describe`, `skills.duplicate`, `skills.delete`, `skills.import`, `skills.install`, `skills.uninstall`, `skills.vet`, `skills.libraryImport`, `skills.libraryExport`, `skills.libraryInstall`
- **Jobs, compare, ledger, usage, theme:** `job.create`, `job.run`, `job.approve`, `job.signoff`, `job.verify`, `job.cancel`, `job.resume`, `job.followup`, `job.handoff`, `job.import`, `job.repair`, `job.attachSession`, `race.start`, `race.list`, `race.keep`, `race.discard`, `ledger.timeline`, `note.add`, `chat.ask`, `theme.read`, `usage.record`, `usage.crossings`, `usage.handoff`, `claude.statusline.enable`, `claude.statusline.disable`, `claude.statusline.repair`
- **Workbench tools (`src/workbench.mjs`):** `tool.openLogFolder`, `tool.openHandbookFolder`, `tool.openExternal`, `tool.changes`, `tool.initVersionHistory`, `tool.projectCreate`, `tool.projectRecommend`, `tool.terminalStart`, `tool.terminalInput`, `tool.herdrVersion`, `tool.skillsStatus`, `tool.skillsInstall`, `tool.skillsDismiss`, `tool.stageViewGet`, `tool.gateApprove`, `tool.teamGet`, `tool.teamSave`, `tool.muster`, `tool.alertSoundList`, `tool.alertSoundSet`

---

## 4. Recipes for common requests

1. **Work with no workflow:** Toggle **Orchestration** off in the Dogies sidebar (or set `[team] enabled = false` in `jackalope.toml`), pick `focus` or `flow-state` layout, and use terminals/files/chats directly.
2. **Work solo with one agent:** Assign that agent in **Project team** (or skip team setup). If using `engineering-loop`, review in a fresh session and pass `--self` to `jackalope gate review`.
3. **Work with several agents:** Open **Project team → Use recommended team → Save → Muster team**, then tell the Orchestrator `muster`. Note: when 2+ ready agents exist, Reviewer must differ from Builder. Use **Compare** for 2–4 parallel worktrees or `mux task --swarm` for 3+ disjoint owned paths.
   Each team project also gets `.agent/skills.md` (source `kit/SKILLS.md`): which skill fits each step, what to borrow from Matt Pocock's and pstack packs, and which skills only the person can start. Read it before choosing a skill. It does not apply with orchestration off.
4. **Use local models (`ollama` / `lmstudio`):** Ensure Codex plus `ollama` or `lms` is installed, then pick **Ollama (local)** or **LM Studio (local)** in **Accounts** (they share Codex's skills).
5. **Add a custom agent:** Use **Accounts → Add an agent** for built-ins, or run `node bin/jackalope.mjs agents add <id> --binary <bin> --dry-run`, inspect the manifest, then run without `--dry-run`.
6. **Change routing:** Use **Accounts → CLI providers → Advanced: task routing (optional)**, or call `allocation.routesSave` / edit `[routes]` in `%USERPROFILE%\.mux\allocation.toml` (auto-backed up) and verify with `node bin/jackalope.mjs routes --json`.
7. **Make a new workflow:** Open **Library → Workflows → + Create** (or save a `jackalope-steps-v2` file in the configured workflows folder). Editing a shipped starter creates a copy automatically.
8. **Save or export a layout:** Right-click any tab header → **Save Layout**. To export a personal-data-free starter layout from `.jackalope/saved-layouts.json`, run `npm run export:layout -- <name>`.
9. **Change theme or sounds:** Open **Settings → Appearance** (15 presets, including light themes `field-notebook`, `daylight`, `risograph`; **Logo Chroma**) or **Settings → Alerts & flourishes** (8 per-agent sounds, custom uploads).
10. **Restore a backup:** Open **Accounts → CLI providers → Advanced: task routing (optional) → Restore previous**, or invoke `allocation.backups` + `allocation.restore`.
11. **Check for or apply updates:** Open **Settings → About & Updates → Check now** (or `GET /api/about`). On Windows ZIP desktop installs after `v0.5.0` (with signing key enabled), click **Update now** → **Restart to update** (~1 min with progress window). `v0.4.0` users update by hand or reinstall; git clones run `git pull --ff-only origin main` + `pwsh -NoProfile -File desktop\build.ps1`.
12. **Explain an error:** Check Section 5 below, inspect `%LOCALAPPDATA%\Jackalope\logs\startup.log` or the latest `install-*.log`, and cite the exact error code/message.

---

## 5. Status pills, safety limits, logs, and error codes

### Status pills (`public/app.mjs` & closing Sign-in panel)
- **Signed in** (`ready` / `signed_in`): installed and documented status command returned signed in (`claude auth status`, `codex login status`, `agy login --status`).
- **Installed, sign-in needed** / **Needs sign-in** (`needs_signin` / `sign_in_needed`): binary found, status command reported not signed in.
- **Installed** (`installed`): binary found, agent has no documented CLI status command.
- **Installing** (`installing`): per-agent install lock is active.
- **Unknown** (`unknown`): 4-second status probe timed out or could not determine state.
- **Not set up** (`installed_unverified`): binary found, manifest not yet verified.
- **Not installed** (`not_installed`): binary not on `PATH` or `knownPaths`.
- **Check failed** (`failed`) / **Disabled** (`disabled`).

### Safety limits
- **Run limits:** max 4 concurrent jobs, 60 job starts/hour, 90 min/job, "Stop all runs" kill switch.
- **Quota routing:** skips agents at or below 5% remaining; favors headroom above 30%; Usage modes `Saver`, `Balanced`, `Max`.
- **Secrets & pastes:** Version history (`src/git-workspace.mjs`) excludes private segments (`.env*`, `.git`, `.jackalope`, `.ssh`, `.aws`, etc.) and commit guards scan diffs for secrets (`src/guards.mjs`). Terminal paste guard warns on secrets and multi-line pastes (default >= 6 lines).

### Log files
- `%LOCALAPPDATA%\Jackalope\logs\startup.log` — Desktop host startup & bundled-Node resolution log (redacted, rotated).
- `%LOCALAPPDATA%\Jackalope\logs\install-<agent>-<timestamp>.log` — Redacted per-run install logs (pruned to last 20; secrets and `%USERPROFILE%` stripped).

### Error codes
- `git-missing` (HTTP `409`): Git is not installed; Git-only actions (**Changes**, **Compare**, **Ledger**) return `git-missing` until Git is installed (`git.install` / `git.recheck`).
- `onboarding-busy` (HTTP `409`): Another install/connect run holds the lock for that agent (`activeRun` includes `runId` and `phaseLabel`; `agents.add.cancel` clears it).
- `400` / `403` / `404` / `501`: Missing consent or invalid input (`400`), missing token or ineligible self-update (`403`), unknown agent/run (`404`), unavailable terminal/host capability (`501`).

---

## 6. Safe-edit procedure

1. **Read first:** Inspect the exact file before proposing or applying edits.
2. **Smallest change:** Edit only the specific keys/lines needed; preserve unrelated settings and comments.
3. **Automatic backups:** Jackalope writes timestamped backups (keeping 20) under `%USERPROFILE%\.mux\backups\` before modifying `allocation.toml` and uses atomic temp-file + `.bak` writes for `.jackalope/` JSON files.
4. **Show the diff:** Present the exact diff to the person before or immediately after editing.
5. **Verify:** Run `npm run check:baseline`, `node bin/jackalope.mjs routes --json` (for routing edits), or targeted `node --test test/<file>.test.mjs`.
6. **Restore if needed:** Use **Restore previous** in **Accounts** or `allocation.restore` with the backup filename from `allocation.backups`.

---

## 7. NEVER rules

- **NEVER** read, print, search, or copy credential/token/OAuth/keyring files (`~/.codex/auth.json`, Claude auth/keychain files, Antigravity auth/keyring entries).
- **NEVER** approve a trust, consent, gate, or permission prompt on the person's behalf.
- **NEVER** pass permission-bypass flags (`--dangerously-skip-permissions`, `claude --bare`, etc.) or disable sandboxing unless the person explicitly configured it for that project.
- **NEVER** force-push, rewrite git history, or delete backups in `%USERPROFILE%\.mux\backups\`.
- **NEVER** edit an agent's own config/trust files (`%USERPROFILE%\.codex\*`, `~/.claude/*`, etc.) unless the person explicitly asks and confirms the exact change.
- **NEVER** use `innerHTML` in Jackalope UI code (DOM nodes + `textContent` only) or add runtime npm dependencies.

---

## 8. How and when to ask the person

Ask a short, plain-language question before acting when:
- A request is ambiguous (for example, which agent should be Builder vs Reviewer, or which theme/layout to change).
- An action installs software, modifies git history/branches, or deletes user data (layouts, roles, skills).
- An agent needs sign-in: tell the person to click **Sign in** in **Accounts** or the closing setup panel (browser for Claude Code/Codex; visible terminal pane running `agy login` for Antigravity).

---

## 9. FAQ, troubleshooting index, and honest limits

- **Why are Skills / Workflows / Compare / Routing greyed out?** 0 agents are detected. Install at least one agent; controls unlock automatically without restart.
- **Why did Antigravity open a terminal instead of a browser?** `agy login` signs in inside its own terminal session and caches tokens in the OS keyring (`agy login --status` checks status with exit 0/1; `agy --help` writes to `stderr`).
- **Why did Windows SmartScreen warn on `Jackalope.Desktop.exe`?** The binary is currently unsigned; verify the SHA-256 checksum on GitHub Releases, then choose **More info → Run anyway**.
- **Console flash at launch?** Verify with `pwsh -NoProfile -File desktop\verify-no-console-flash.ps1`; all background probes use `windowsHide: true` and disable agent auto-updaters.
- **Window snapping or custom frame issue?** Launch with `JACKALOPE_NATIVE_FRAME=1` to use the standard Windows title bar.
- **Clean-machine verification:** Follow `docs/CLEAN-MACHINE-TEST.md` and run `pwsh -NoProfile -File desktop\make-clean-machine-test.ps1`.
- **Advisory guardrails:** Merge/commit guards and `jackalope gate` are advisory safety nets, not an OS sandbox. No git hooks are installed, so the gate cannot stop raw `git commit` or `hc`; agent IDs and local `.jackalope/gate/*.json` / `.agent/learnings.md` / `.jackalope/activity.jsonl` files are self-reported and forgeable by any local process. Already-briefed sessions keep prior instructions until restarted.
- **Untested / unverified:** Grok Build and local models (`ollama`, `lmstudio`) on real installs (built from docs/unit tests); live CLI skill command forms for Codex and Antigravity; live Claude `/mattpocock-skills:<skill>` send; visual check of the Orchestration switch under a native Windows high-contrast theme; custom `workflowsFolder` for `.agent/workflow.md`; full-path pilot with real user approvals; Sandcastle unattended integration.
- **Platform gaps (Linux / macOS):** Browser workbench (`npm start` / `jackalope serve`) and CLI work on Node >= 24; native desktop host, docked web chats, tray/toast notifications, file clipboard copy, and one-click ZIP updater are **Windows-only** (macOS is not covered by CI).
