# J.A.C.K.A.L.O.P.E. Agent Handbook

*Target version: `0.3.2` (`package.json`). Audience: coding agents (Claude Code, Codex, Antigravity, or any file-capable model) helping a person configure, customize, or troubleshoot Jackalope.*

## Read this first

1. **What Jackalope is:** A local, zero-npm-dependency, Windows-first workbench (`Node.js >= 24` ESM + WinForms/WebView2 host `Jackalope.Desktop.exe`) that coordinates CLI coding agents and docked browser chats in one window.
2. **Golden Rule 1 — Privacy:** NEVER read, print, copy, or transmit credential, token, OAuth, or keyring files (`~/.codex/auth.json`, Claude auth/keychain files, Antigravity auth/keyring entries, or personal `accounts.toml`).
3. **Golden Rule 2 — Consent & Safety:** NEVER click/approve a trust or permission prompt for the person, NEVER add permission-bypass flags unless explicitly requested per project, and NEVER edit an agent's own config/trust files (`~/.codex/*`, `~/.claude/*`, etc.) without explicit consent.
4. **Golden Rule 3 — Minimal Reversible Edits:** Read the target file first, make the smallest valid change, show the diff, verify with documented checks, and rely on Jackalope's atomic backups (never delete backups).
5. **Where app files live:** Release ZIP root has `Jackalope.Desktop.exe`, `JACKALOPE-AGENT-HANDBOOK.md`, `runtime/node/`, `src/`, `public/`, `kit/`, `docs/`. Git clone has `docs/AGENT-HANDBOOK.md`.
6. **Where user data lives (Windows):** `%LOCALAPPDATA%\Jackalope\` (logs, themed icons, update cache, per-user Codex npm tools), `<install-dir>\.jackalope\` (`workspace.db`, `control.db`, `layout.json`, `saved-layouts.json`), and `%USERPROFILE%\.mux\` (`accounts.toml`, `allocation.toml`, `agents\`, `backups\`).
7. **Where project files live:** `<project>\jackalope.toml` and `<project>\.jackalope\activity.jsonl` (git-ignored).
8. **How to ask the person:** Ask before any irreversible action, ambiguous routing/role change, or external install; state the exact command or file change in plain language first.
9. **Not yet implemented:** Measured ratings from past task outcomes (ratings are provisional), dynamic re-ranking by remaining usage above the 5% block threshold, and native Linux/macOS desktop apps.
10. **Human guide:** Point people to `docs/GUIDE.md` (in-app **F1**).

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
| Update check cache | `%LOCALAPPDATA%\Jackalope\update-check.json` | `$XDG_DATA_HOME/jackalope/update-check.json` |
| Per-user Codex npm prefix | `%LOCALAPPDATA%\Jackalope\tools\` | Standard npm global prefix |
| App state DBs & layouts | `<install-dir>\.jackalope\workspace.db`, `control.db`, `layout.json`, `saved-layouts.json` | Same relative to app root |
| Managed chat profiles | `<install-dir>\.jackalope\chat-profiles\<browser>\<account>\` | Windows desktop host only |
| Mux accounts & routing | `%USERPROFILE%\.mux\accounts.toml`, `allocation.toml` | `$MUX_HOME` or `~/.mux/` |
| Config backups (last 20) | `%USERPROFILE%\.mux\backups\` | `$MUX_HOME/backups/` |
| Trusted global agent manifests | `%USERPROFILE%\.mux\agents\<id>.json` | `$MUX_HOME/agents/` |
| Claude rate-limit cache | `%USERPROFILE%\.mux\claude-rate-limits.json` | `$MUX_HOME/claude-rate-limits.json` |
| Built-in agent catalog & manifests | `kit/AGENT_CATALOG.json`, `agents/*.json` | Same |
| Starter roles, layouts, rules | `kit/roles/*.md`, `kit/layouts/*.json`, `kit/layouts/index.json`, `kit/AGENTS.md` | Same |
| Per-project profile, gate & activity | `<project>\jackalope.toml`, `<project>\.jackalope\gate\<id>.json`, `<project>\.jackalope\activity.jsonl` | Same |

Override the user data directory with `JACKALOPE_USER_DATA_DIR`; override the mux directory with `MUX_HOME`.

---

## 2. Config schemas and parser-verified examples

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

```toml
# handbook-example:jackalope.toml
verify_command = ["npm", "test"]
protected_paths = [".env*", "package-lock.json", "jackalope.toml"]
owned_paths = ["src/**", "public/**", "test/**"]
```

### 2.3 Role file (`kit/roles/*.md` or Library role)

```markdown
<!-- handbook-example:role.md -->
# Builder

Writes new features, fixes bugs, and adds focused tests inside `owned_paths`.

## Rules
- Stay within assigned `owned_paths`.
- Never run git write commands; hand finished diffs to Planner / Checker.
```

### 2.4 Workflow v2 (`jackalope-steps-v2`)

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

### 2.6 Theme JSON (import/export for `public/theme-editor.mjs`)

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
    "line-strong": "#536176",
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

### 2.7 Preferences payload (`preference.save` in `src/control.mjs`)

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
- `npm run export:layout -- <name>` — Export cleaned starter layout (`scripts/export-layout.mjs`)
- `npm run test:ui` — Headless Edge UI proof (`node test/ui-features-proof.mjs`)

### 3.4 In-app control actions (`POST /api/control`, `src/control.mjs`)

- **Agents & onboarding:** `agents.catalog`, `agents.list`, `agents.signIn`, `agents.add.start`, `agents.add.status`, `agents.add.active`, `agents.add.confirmSignedIn`, `agents.add.reopenSignIn`, `agents.add.cancel`, `agents.change`, `agents.reverify`, `agents.disable`
- **Allocation & routing:** `allocation.routesSave`, `allocation.backups`, `allocation.restore`, `routing.explain`, `preference.save`, `preference.resolveRoute`
- **Git & verification:** `git.status`, `git.recheck`, `git.install`, `git.commit`, `git-diff`, `profile.load`, `baseline`, `syntax`
- **Roles, workflows, skills:** `roles.list`, `roles.save`, `roles.assign`, `roles.delete`, `workflow.read`, `workflow.save`, `workflow.requirements`, `workflow.start`, `skills.library`, `skills.catalog`, `skills.catalogDescribe`, `skills.create`, `skills.save`, `skills.describe`, `skills.duplicate`, `skills.delete`, `skills.import`, `skills.install`, `skills.uninstall`, `skills.vet`, `skills.libraryImport`, `skills.libraryExport`, `skills.libraryInstall`
- **Jobs, compare, ledger, usage, theme:** `job.create`, `job.run`, `job.approve`, `job.signoff`, `job.verify`, `job.cancel`, `job.resume`, `job.followup`, `job.handoff`, `job.import`, `job.repair`, `job.attachSession`, `race.start`, `race.list`, `race.keep`, `race.discard`, `ledger.timeline`, `note.add`, `chat.ask`, `theme.read`, `usage.record`, `usage.crossings`, `usage.handoff`, `claude.statusline.enable`, `claude.statusline.disable`, `claude.statusline.repair`
- **Workbench tools (`src/workbench.mjs`):** `tool.openLogFolder`, `tool.openHandbookFolder`, `tool.openExternal`, `tool.changes`, `tool.terminalStart`, `tool.terminalInput`, `tool.herdrVersion`

---

## 4. Recipes for common requests

1. **Add an agent:** Use in-app **Accounts → Add an agent** (one-click consent for `claude-code`, `codex`, `agy`), or for custom CLIs run `node bin/jackalope.mjs agents add <id> --binary <bin> --dry-run` first, review the manifest, then run without `--dry-run`.
2. **Give one agent two roles:** In guided setup (**Want to give your helpers jobs?**) or **Library → Roles**, assign the same agent to multiple roles. Note: when 2+ ready agents exist, Reviewer must differ from Builder (`validateRoleAssignments`).
3. **Change routing:** Use **Accounts → CLI providers → Advanced: task routing (optional)**, or call `allocation.routesSave` / edit `[routes]` in `%USERPROFILE%\.mux\allocation.toml` (auto-backed up) and verify with `node bin/jackalope.mjs routes --json`.
4. **Make a new workflow:** Open **Library → Workflows → + Create** (or save a `jackalope-steps-v2` file in the configured workflows folder). Editing the shipped starter workflow creates a copy automatically.
5. **Save or export a layout:** Right-click any tab header → **Save Layout**. To export a personal-data-free starter layout from `.jackalope/saved-layouts.json`, run `npm run export:layout -- <name>`.
6. **Change the theme:** Open **Settings → Appearance**, pick a preset (fresh default is **Default Dark**, `#68b8ff`) or adjust tokens / **Logo Chroma**. Saved themes (including **Green CRT Theme**) are never overwritten on upgrade.
7. **Restore a backup:** Open **Accounts → CLI providers → Advanced: task routing (optional) → Restore previous**, or invoke `allocation.backups` + `allocation.restore`.
8. **Check for updates:** Open **Settings → About & Updates → Check now** (or inspect `GET /api/about`). Updates are always manual: download the new ZIP or `git pull --ff-only origin main` + `pwsh -NoProfile -File desktop\build.ps1`.
9. **Explain an error:** Check Section 5 below, inspect `%LOCALAPPDATA%\Jackalope\logs\startup.log` or the latest `install-*.log`, and cite the exact error code/message to the user.

---

## 5. Status pills, logs, and error codes

### Status pills (`public/app.mjs` & closing Sign-in panel)
- **Signed in** (`ready` / `signed_in`): installed and documented status command returned signed in (`claude auth status`, `codex login status`, `agy login --status`).
- **Installed, sign-in needed** / **Needs sign-in** (`needs_signin` / `sign_in_needed`): binary found, status command reported not signed in.
- **Installed** (`installed`): binary found, agent has no documented CLI status command.
- **Installing** (`installing`): per-agent install lock is active.
- **Unknown** (`unknown`): 4-second status probe timed out or could not determine state.
- **Not set up** (`installed_unverified`): binary found, manifest not yet verified.
- **Not installed** (`not_installed`): binary not on `PATH` or `knownPaths`.
- **Check failed** (`failed`) / **Disabled** (`disabled`).

### Log files
- `%LOCALAPPDATA%\Jackalope\logs\startup.log` — Desktop host startup & bundled-Node resolution log (redacted, rotated).
- `%LOCALAPPDATA%\Jackalope\logs\install-<agent>-<timestamp>.log` — Redacted per-run install logs (pruned to last 20; secrets and `%USERPROFILE%` stripped).

### Error codes
- `git-missing` (HTTP `409`): Git is not installed; Git-only actions (**Changes**, **Compare**, **Ledger**) return `git-missing` until Git is installed (`git.install` / `git.recheck`).
- `onboarding-busy` (HTTP `409`): Another install/connect run holds the lock for that agent (`activeRun` includes `runId` and `phaseLabel`; `agents.add.cancel` clears it).
- `400` / `404` / `501`: Missing consent or invalid input (`400`), unknown agent/run (`404`), unavailable terminal/host capability (`501`).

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
- **NEVER** approve a trust, consent, or permission prompt on the person's behalf.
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

## 9. FAQ and troubleshooting index

- **Why are Skills / Workflows / Compare / Routing greyed out?** 0 agents are detected. Install at least one agent; controls unlock automatically without restart.
- **Why did Antigravity open a terminal instead of a browser?** `agy login` signs in inside its own terminal session and caches tokens in the OS keyring (`agy login --status` checks status with exit 0/1; `agy --help` writes to `stderr`).
- **Why did Windows SmartScreen warn on `Jackalope.Desktop.exe`?** The binary is currently unsigned; verify the SHA-256 checksum on GitHub Releases, then choose **More info → Run anyway**.
- **Console flash at launch?** Verify with `pwsh -NoProfile -File desktop\verify-no-console-flash.ps1`; all background probes use `windowsHide: true` and disable agent auto-updaters.
- **Window snapping or custom frame issue?** Launch with `JACKALOPE_NATIVE_FRAME=1` to use the standard Windows title bar.
- **Clean-machine verification:** Follow `docs/CLEAN-MACHINE-TEST.md` and run `pwsh -NoProfile -File desktop\make-clean-machine-test.ps1`.
- **Not yet implemented:** Measured ratings from past task outcomes, dynamic re-ranking by remaining usage above the 5% threshold, Sandcastle unattended integration, and native Linux/macOS desktop shells.
- **Engineering loop & gate (`src/gate.mjs`, `bin/jackalope.mjs`):** Projects with `[team] workflow = "engineering-loop"` receive `.agent/workflow.md` and use `jackalope gate <id>` (`gate verify`, `gate approve`, `gate review`; records in `.jackalope/gate/<id>.json`). Viewing in the **Tasks** dialog is read-only. Approvals ask for confirmation (typed `approve` in an interactive terminal, or the confirmed browser button); this is not proof a person did it, since an agent with an interactive shell could type it. Agents must never approve. When `[team] enabled = false`, gate exits `2` (`not checked`) and writes nothing. Limits: no git hooks (cannot block raw `git commit`/`hc`), self-reported IDs, forgeable local files, already-briefed sessions keep instructions until restarted. Unverified: Codex/Antigravity live skill command forms, live Claude `/mattpocock-skills:<skill>` send, light/`forced-colors` switch visuals, custom `workflowsFolder` for `.agent/workflow.md`, and a full-path pilot with real user approvals.
