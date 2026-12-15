# Clean-Machine Test (Windows Sandbox)

Use this kit to test the J.A.C.K.A.L.O.P.E. release ZIP on a fresh, disposable Windows 11 desktop with no Node.js, no agent CLIs, and no existing Jackalope settings. Everything inside Windows Sandbox is erased when you close the sandbox window.

## 1. Enable Windows Sandbox (one-time host setup)

**Requirements:** Windows 11 Pro, Enterprise, or Education (64-bit), at least 8 GB host RAM recommended (the sandbox config allocates 6144 MB), and hardware virtualization enabled.

1. **BIOS / UEFI virtualization:** Make sure hardware virtualization (**Intel VT-x** / **AMD-V** / **SVM Mode**) is enabled in your machine's BIOS/UEFI firmware. You can verify in Task Manager → Performance → CPU → *Virtualization: Enabled*.
2. **Enable the Windows Sandbox feature:** Open an **Administrator** PowerShell window and run:

   ```powershell
   Enable-WindowsOptionalFeature -Online -FeatureName 'Containers-DisposableClientVM' -All
   ```

3. **Reboot:** Restart Windows when prompted to finish enabling the feature.

## 2. Run the Clean-Machine Test

1. Build the release ZIP into `output\release\` (skip if already built for the commit you are testing):

   ```powershell
   pwsh -NoProfile -File desktop\package-release.ps1
   ```

2. Generate the ready-to-launch `.wsb` file in `%TEMP%`:

   ```powershell
   pwsh -NoProfile -File desktop\make-clean-machine-test.ps1
   ```

3. Double-click the generated `%TEMP%\jackalope-clean.wsb` file (or run `Start-Process "$env:TEMP\jackalope-clean.wsb"`).
4. Wait a few seconds after the sandbox desktop appears. `sandbox-setup.ps1` runs automatically and:
   - Extracts the release ZIP from the read-only `Downloads` mapping into `Desktop\Jackalope Test (v)` (a path with spaces and parentheses).
   - Opens `Desktop\Jackalope Test (v)` in File Explorer.
   - Writes `Desktop\environment.txt` with the sandbox's Windows version, PATH tools (`node`, `git`, `npm`, `claude`, `codex`, `agy`, `gh`), WebView2 runtime version, default browser, default terminal setting, and free disk space.
   - Does **not** launch Jackalope—you double-click `Jackalope.Desktop.exe` like a brand-new user.

> **Host safety:** Both mapped folders (`Downloads` and `JackalopeTestScripts`) are mapped **read-only**. Nothing in the sandbox can modify your host repo or release folder.

---

## 3. Clean-Machine Checklist

Before starting, open `Desktop\environment.txt` and keep its facts handy for the final results table.

### 1. Double-click the exe, no console flash, window appears
- Double-click `Jackalope.Desktop.exe` inside `Desktop\Jackalope Test (v)`.
- Confirm no black console/terminal window flashes and the app responds (either main window or prerequisite dialog).
- **Result:** `[ ] Pass  [ ] Fail`
- **What I saw:**
  >

### 2. Missing-prerequisite experience
- If Node.js (or WebView2 / anything else) is missing on this clean machine, check what happens when you double-click `Jackalope.Desktop.exe`.
- Does the app explain what is missing in plain words with a one-click fix or a clear link—not a raw exception/stack trace or a blank window?
- *(If Node.js >= 24 is missing and blocks launch, note what you saw here, then install Node.js >= 24 inside the sandbox so you can continue items 3–12.)*
- **Result:** `[ ] Pass  [ ] Fail`
- **What I saw:**
  >

### 3. Welcome and guided setup run with no CLI knowledge
- Launch Jackalope on the clean machine and walk through the Welcome dialog and guided first-run setup without opening a terminal or running any CLI commands manually.
- Confirm every step is clear, choices highlight cleanly, and finishing/applying completes without errors or getting stuck.
- **Result:** `[ ] Pass  [ ] Fail`
- **What I saw:**
  >

### 4. Agent detection shows "not installed" honestly
- Check guided setup and **Accounts → Agents**.
- Confirm Claude Code, Codex, and Antigravity are all reported honestly as **Not installed** (no false "Ready" or "Already added" states).
- **Result:** `[ ] Pass  [ ] Fail`
- **What I saw:**
  >

### 5. One-click install of Claude Code, Codex, and Antigravity
- Try the one-click install for each of **Claude Code**, **Codex**, and **Antigravity**.
- Confirm the consent dialog shows the **exact command** before running anything, and note whether each install succeeds (or gives a clear, honest manual-install fallback if a prerequisite like `npm` is missing).
- **Result:** `[ ] Pass  [ ] Fail`
- **What I saw:**
  >

### 6. Sign-in handoff for one agent
- Trigger sign-in for one installed agent from Jackalope.
- Confirm the sign-in handoff opens cleanly (you may stop at the sign-in page—no need to enter real credentials; everything in the sandbox is erased on close).
- **Result:** `[ ] Pass  [ ] Fail`
- **What I saw:**
  >

### 7. Window snaps, maximizes, and resizes like a normal window
- Drag the title bar to snap left/right, use `Win+Left` / `Win+Right` / `Win+Up`, hover over the maximize button for Snap Layouts (or press `Win+Z`), and resize from all edges/corners.
- **Result:** `[ ] Pass  [ ] Fail`
- **What I saw:**
  >

### 8. Themed taskbar icon follows theme and chroma; pin works
- Switch theme and chroma in Settings and verify the taskbar/window icon updates to match.
- Right-click the running Jackalope icon on the taskbar and click **Pin to taskbar**; close the app and relaunch from the pinned taskbar icon.
- **Result:** `[ ] Pass  [ ] Fail`
- **What I saw:**
  >

### 9. Settings, layouts, and backups survive close and reopen
- Change a setting (e.g., theme/chroma), save a layout, and make a routing/config change that creates a backup.
- Close Jackalope completely, reopen `Jackalope.Desktop.exe` inside the same sandbox session, and confirm the settings, saved layout, and backups are still there.
- **Result:** `[ ] Pass  [ ] Fail`
- **What I saw:**
  >

### 10. Settings → About & Updates shows version, install type, and Check now works
- Open **Settings → About & Updates**.
- Confirm the displayed version matches the release ZIP, install type shows **release ZIP** (not repo/git), and clicking **Check now** completes cleanly without errors.
- **Result:** `[ ] Pass  [ ] Fail`
- **What I saw:**
  >

### 11. No files or paths of the developer machine appear anywhere
- Check **Settings → About & Updates** (including **Copy details**), logs/dialogs, saved layouts, and the extracted folder contents.
- Confirm no developer username, `C:\Projects\...`, or host-machine paths appear anywhere.
- **Result:** `[ ] Pass  [ ] Fail`
- **What I saw:**
  >

### 12. Closing the app leaves no stray `node` processes
- Close Jackalope normally, wait 3 seconds, then open Task Manager (or run `Get-Process node -ErrorAction SilentlyContinue` in PowerShell inside the sandbox).
- Confirm no stray `node.exe` processes remain.
- **Result:** `[ ] Pass  [ ] Fail`
- **What I saw:**
  >

### 13. No Git installed: clean startup, clear notices, and one-click Git install
- Confirm `environment.txt` shows `git` is missing, then launch `Jackalope.Desktop.exe`.
- Confirm the app starts and opens the Welcome dialog without crashing, Git-dependent panes (**Changes**, **Compare**, **Ledger**) show a plain inline notice with an **Install Git** button (no error stack or blank pane), and guided setup / **Settings → About & Updates** offer the consent-gated **Install Git** flow (showing the exact `winget` command or the Git download page fallback).
- **Result:** `[ ] Pass  [ ] Fail`
- **What I saw:**
  >

### 14. Guided setup Apply: live progress, sign-in wait, independent retries, honest finish, and chat panel
- Run guided setup through Step 11 (**Set it up**) with agents and browser chats selected.
- Confirm the overall progress bar (`X of Y done`), per-item plain phase + elapsed time, and split **Install** / **Connect** steps work without timing out during browser sign-in (**Open again** and **Continue, I'll sign in later** are shown), one failure never leaves a stale lock blocking other agents, **Try again** / **Copy details** / **Open log folder** work, routing saves cleanly even with 0 or 1 ready agents, a chat panel is auto-added for selected browser chats, and any unfinished item shows **Almost there: N thing(s) need attention** (never "all set").
- **Result:** `[ ] Pass  [ ] Fail`
- **What I saw:**
  >

### 15. Separate per-agent locks, install logs, true agent sign-in status, disabled-without-agent controls, and progress mascot
- Confirm installs run before sign-ins without blocking each other, clicking **Try again** on an already-installed agent marks it Done (or attaches if still installing), `%LOCALAPPDATA%\Jackalope\logs\install-*.log` is written and selected by **Open log folder**, Accounts shows true status (`Not installed` / `Installed, sign-in needed` / `Installed` / `Signed in`) with row and `...` menu **Sign in**, agent-dependent controls (Skills, Compare, Workflows, Routing, Dogies) are disabled with the Settings > Agents note when 0 agents are installed and re-enable automatically once one is installed, and the 28px progress bar shows the full animated running jackalope sprite (still frame under reduced motion) staying inside the bar at 0% and 100%.
- **Result:** `[ ] Pass  [ ] Fail`
- **What I saw:**
  >

### 16. First-run polish: Default Dark theme, Skills note, 1-row Step 12, closing Sign-in & Agent handbook panels, and install auto-advance
- Confirm a fresh install starts in **Default Dark** (no CRT green or green flash on splash, Welcome, wizard, or launch/taskbar icon), Step 7 (**Skills**) shows the plain Library > Skills note with no Yes/No question when 0 agents are installed, Git/install steps auto-detect and auto-advance with no manual **Check again** button (showing the fallback link only after ~15s if missing), Step 12 shows one heading (**Setting everything up for you...**), one automatic row per agent/item (no **Connect** rows, no warnings for unsigned-in agents), a closing **Sign in to your agents** panel with live-polled status pills, one compact **Sign in** button each (browser for Claude Code/Codex, visible terminal pane running `agy login` for Antigravity), and one **I'll do this later** button, plus the optional **Agent handbook** panel (**Copy path**, **Open folder**, **Open guide**, **Next**) matching `JACKALOPE-AGENT-HANDBOOK.md` at the ZIP root and the matching **Settings → Help & Documentation** entries.
- **Result:** `[ ] Pass  [ ] Fail`
- **What I saw:**
  >

---

## 4. Final Results Table (Copy Back)

Copy and paste the block below (plus `Desktop\environment.txt`) when reporting your test run:

```markdown
### Clean-Machine Test Results
- **Release ZIP:** `jackalope-v0.3.1-win-x64.zip`
- **Windows / WebView2 / Node (from environment.txt):** `<paste summary>`

| # | Check | Result | Notes |
|---|-------|--------|-------|
| 1 | Double-click exe, no console flash, window appears | Pass / Fail | |
| 2 | Missing-prerequisite experience (plain words + link/fix) | Pass / Fail | |
| 3 | Welcome & guided setup with no CLI knowledge | Pass / Fail | |
| 4 | Agent detection shows "not installed" honestly | Pass / Fail | |
| 5 | One-click install (Claude Code, Codex, Antigravity + exact command consent) | Pass / Fail | |
| 6 | Sign-in handoff for one agent | Pass / Fail | |
| 7 | Window snaps, maximizes, and resizes normally | Pass / Fail | |
| 8 | Themed taskbar icon follows theme/chroma + pin works | Pass / Fail | |
| 9 | Settings, layouts, and backups survive close/reopen | Pass / Fail | |
| 10 | Settings > About & Updates (version, release ZIP, Check now) | Pass / Fail | |
| 11 | No developer-machine files or paths appear anywhere | Pass / Fail | |
| 12 | Closing app leaves no stray node processes | Pass / Fail | |
| 13 | No Git installed (clean start, inline notices, Install Git flow) | Pass / Fail | |
| 14 | Guided setup Apply (progress, sign-in wait, no stale lock, routing, chat auto-add, honest finish) | Pass / Fail | |
| 15 | Separate locks, install logs, true agent status + Sign in, 0-agent disabled controls, animated 28px mascot progress bar | Pass / Fail | |
| 16 | Default Dark theme, 0-agent Skills note, 1-row Step 12 + closing Sign-in panel, Antigravity terminal `agy login`, install auto-advance | Pass / Fail | |
```
