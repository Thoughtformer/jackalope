# Changelog

All notable changes to J.A.C.K.A.L.O.P.E. are documented in this file.

## [Unreleased]

- Click a file name or web address in any terminal to open it. Right-click a file for **Open file** and **Show file in Explorer**. Files that could run a program are shown in their folder instead of opened.
- Files that Muse sends are downloaded to `Downloads\muse` and opened. Files that Dot sends open when there is a copy on this PC; otherwise Jackalope says so and offers to open the ChatGPT app, because Codex cannot download them itself. Before, right-clicking one gave "was not found in this Range".
- The moving light on an agent that needs you goes out as soon as you answer and no longer flashes again afterwards, or while you move through the choices. Answering with a single key such as **y** or **1** now counts as an answer, like Enter.
- Agents hand work to each other faster: one `jackalope tell` step sends the message and confirms the other agent started, instead of three or more. If the other agent leaves the message unsent in its input box, as Codex often does, Jackalope presses Enter within about a second. It does not press Enter if you have typed something there. Long messages are passed as a small file so they always arrive whole. It can message several agents at once, and it stops and tells you when one is waiting for your answer. Muster your team again to give open projects the new instructions.

## [0.7.1] - 2026-12-31

**Updating:** Settings → About & Updates → Update now. **New install or reinstall:** [step-by-step guide](https://github.com/Thoughtformer/jackalope/blob/main/docs/INSTALL.md).

- Switching projects while skills install no longer makes a successful installation look like a failure.
- Summary finds live Muse, Gemini and Antigravity conversations in large histories and waits 30 seconds before retrying a failed check.
- Closing a pane soon after starting Codex keeps its conversation: undo the close (Ctrl+Z) and choose **Resume**. Closing Jackalope that soon keeps it too.

## [0.7.0] - 2026-12-31

**Updating:** Settings → About & Updates → Update now. **New install or reinstall:** [step-by-step guide](https://github.com/Thoughtformer/jackalope/blob/main/docs/INSTALL.md).

Highlights: setup is one screen that suggests your team, each job runs on a model that suits it, and Summary no longer freezes typing.

- Updating a suggested team keeps your workflow, other roles and backups unless a backup now holds that same job.
- Switching projects clears the previous team suggestion and stops setup from saving it in the wrong folder.
- Groups with many terminal tabs refresh more smoothly.
- Summary checks no longer freeze typing in other terminals while matching a conversation.
- If Jackalope cannot check your agents, setup says so and offers **Check again**, and no longer reports a working agent as gone.
- Closing a basic terminal always stops its program, even when its input had already failed.
- Setup suggests a team a little faster.
- Setup is one screen instead of twelve steps. Jackalope finds your agents, suggests a team in one sentence, and **Start working** does the rest.
- With one subscription, each job now runs on a model that suits it, in its own pane. For ChatGPT: Astra leads and reviews, Sol builds, Luna researches. With more subscriptions, the jobs are spread over them.
- When another agent signs in, or one in your team stops being available, Jackalope suggests a new team. Nothing changes until you accept.
- After an agent is installed, its Sign in button glows so you know what to do next.
- Jackalope's own skills are added during setup. Other skill packs are one click away in Library > Skills > More skill packs.
- The lead agent now knows that Dot and muse.ai each have their own Linux computer in the cloud, what to use it for, and what never to send there.
- Agents run full test sets on GitHub when a project already has checks there, so your PC stays fast.
- Panes are named after their job, such as Codex · Builder, and keep that job and model when you reopen them.
- Setup no longer says Ollama and LM Studio are on your computer when only Codex is.
- The team-rules question waits until setup is finished instead of opening on top of it.
- When Jackalope cannot write to a folder, it now names the folder and the reason instead of "Workspace request failed".

## [0.6.1] - 2026-12-31

**Updating:** Settings → About & Updates → Update now. The download is bigger (about 160 MB) because PowerShell 7 is now inside. **New install or reinstall:** [step-by-step guide](https://github.com/Thoughtformer/jackalope/blob/main/docs/INSTALL.md).

Highlights: the full first-run setup is back, Jackalope is much lighter, shells work without installing PowerShell 7, and closed chats no longer keep running.

- Jackalope is much lighter while panes are waiting for you: the glow looks the same but uses about a quarter of the processor time it did.
- A chat's browser can no longer be left running. Windows now ends it if the chat is closed while opening, fails to open, or Jackalope itself stops unexpectedly.
- Closing a chat pane, or removing its project, now quits the chat's browser. Before, each closed chat (such as muse.ai or Dot) kept about eight browser processes running unseen until Jackalope closed.
- Tasks: a task that is reopened with new work shows as in progress again until a new result arrives, instead of staying done.
- The glow around a pane that needs you now appears and clears almost at once, instead of a couple of seconds late.
- First launch opens the full setup wizard again: pick a project folder, connect agents (Muse Code, muse.ai and Dot stay optional), then recommend roles, routing and workflow from helpers that are actually ready. If herdr-core is missing, setup says so and links to the download. Skipping still leaves a Finish setup bar that reopens the wizard.
- Setup now lists Grok Build and local models, and marks Gemini CLI as unavailable for personal Google accounts.
- The Windows download now includes PowerShell 7, so shells work without installing it separately. An installed PowerShell 7 is still used when available.
- Accounts and Settings scroll again. While the "No agent is open yet" or workflow upgrade bar was showing, the bottom of both pages was cut off.

## [0.6.0] - 2026-12-30

**Updating:** Settings → About & Updates → Update now. **New install or reinstall:** [step-by-step guide](https://github.com/Thoughtformer/jackalope/blob/main/docs/INSTALL.md).

Highlights: a **Summary** view for every agent that shows what was asked, changed and tested, Muse and Dot support, a simpler first run, a context window meter, and a clearer Tasks screen.

### Added

- A one-page install guide (`docs/INSTALL.md`) for first install, update, reinstall and starting over.
- **Ctrl+A** in an agent terminal selects what you have typed. Press Backspace or Delete to remove it, or type to replace it.
- Terminal text is colored by who wrote it: your text, agent replies, code and command output, skill calls and tool calls. The colors follow your theme, and **Settings → Appearance → Terminal Text Colors** changes any of them.
- **Attach files…** in a terminal's right-click menu adds pictures, sounds or other files and types their names into the input box. The size limit rose from 1 MB to 5 MB.
- Dragging the mouse selects text in every terminal, including agents that use the mouse, and **Ctrl+C** copies the selection. To click something inside an agent's own screen, hold **Alt**. The mouse wheel works as before.
- **Summary** now opens in **Highlights**: your requests, the files changed, test results, failures and what came of it, with times. **Show all** lists every step.
- **Meta Muse** (muse.ai) and **OpenAI Dot** can be added as web chats, so you use their own pages inside Jackalope while their terminal panes connect them to your other agents.
- Team instructions and the guide now say how an Orchestrator talks with muse.ai and reads its chat. Muster the team again to add this to an existing project.
- The agent list and pane headers show your dot's name instead of "Codex" in a Codex dot pane, and a muse.ai pane shows your agent's name too, for example "Wren".
- muse.ai's full-screen app now takes its colors from your Jackalope theme. A theme change applies the next time you start it.
- **Reopen recent** and the Resume button bring a Codex dot pane back as your dot, and open the dot chat for you.
- muse.ai now opens in its full-screen app when Jackalope launches it, instead of the plain line-by-line chat.
- In the Summary view, a question or permission prompt is no longer cut off: the pane shows the whole terminal until you answer, then returns to the summary.
- A pane waiting for your answer now glows even when Jackalope did not recognize which agent is in it, for example one started from a script.
- Terminal panes can now show pictures (sixel and kitty), for example the ones a Codex dot sends. This adds the official xterm.js image add-on and allows WebAssembly on Jackalope's own page.
- Each pane can have its own background color: right-click it and choose **Pane options > Change Pane BG Color**. It sits on top of the theme and is saved with the layout.
- On Windows, pictures from muse.ai now show inside its full-screen app, with the download line still under each one. This applies to terminals opened by Jackalope, where they are drawn sharply. Files over 10 MB are not previewed.
- **Summary** now words actions in plain English, for example "Ran the tests: all 12 passed" or "Looked through 4 files". Click a line to see the exact command or file. It uses fixed rules on your PC, with no AI calls; commands it does not recognize are shown as written.
- **Live | Summary** now covers open-weight models and every supported harness: **Ollama** and **LM Studio** local models (through Codex), **Muse Code** (attached when both workspace and live process match), **Gemini CLI**, and **Aider** summarize their local session records (saying plainly if a record is unreadable); **muse.ai** (`muse-cli chat`) summarizes conversation turns locally from the pane (`Name: ...`, `Muse: ...`, and `Muse is thinking...` as `running`) without polling Meta's servers; and custom CLI agents show a cleaned-up pane summary that drops prompts, borders, and spinners.
- **Live | Summary** toggle on every running agent terminal (including agents started by hand in a plain shell, tabs, splits, and zoomed panes): **Summary** shows a live-updating plain list of one-line bullets in plain English with a dot in each agent's colour, marks in-progress steps as `running` and updates them to done or `failed` in place when session logs report it, preserves scroll position while scrolled up, keeps the bottom rows of the same live terminal open underneath for typing and prompts, expands detail and highlights matching terminal text on click, and jumps to that spot in **Live** via right-click **Go to in session**.
- Terminal sessions can provide a summary of prompts, actions, and messages from supported agent records, including Grok Build. An Antigravity pane is tied to a conversation only when both the workspace and a live process match.
- **Connect** for Muse Code and muse.ai (first run and add-agent): one click installs if needed, walks you through sign-in, and opens the pane. muse.ai is unofficial: you sign in at https://muse.ai/ in your own browser (Chrome, Edge, Brave, Firefox and similar) and Jackalope copies that login for `muse-cli`; if one browser cannot be used it tries another, and you can cancel setup. Muse Code uses `muse login`. Jackalope never types or stores your password.
- **Muse Code** (`muse`) and **muse.ai** (`muse-cli chat`) can now run in terminal panes, join a project team, and receive messages from other agents through `hc`. You can add both on first run and in setup: Muse Code uses Meta’s installer; muse.ai installs pinned PyPI `muse-cli` 0.3.39 (needs Python) and copies your muse.ai login as above.
- A **Quad** starter layout: four panes in a two-by-two grid, for watching four agents at once. You can pick it on first run or from Load Layout.
- First run is now four full-screen questions (project, agents, web chats, layout). When you finish, the workbench is already set up. The longer wizard is still in Settings.
- If you skip setup, a one-line card offers the next step: open an agent, or finish setup. Nothing runs by itself.
- Two design skills keep a private library of the design choices that worked, and read it before new design work.
- You can watch how full each agent's context window is for Claude Code, Codex, Grok Build and Antigravity, with amber and red warnings, plus **Compact** and **New session**.
- Grok Build now has usage bars, like the other helpers.
- An optional **Scout** team role for live web and X research, and a **Researcher** role for current data.
- Each agent has its own sound, and there is a distinct sound for finished, needs you, and quota. Sounds start on; if you already turned them off, they stay off.
- When an agent needs you, a moving glow in the **current theme colours** outlines that terminal and its row in the agent list until you click or type there.
- **Resume** and **Resume all** reopen an agent's last saved conversation. Nothing starts an agent on its own.
- Nested right-click menus on panes and tabs, so the long list of actions is easier to find.
- A **jackalope** command is available in app terminals.
- **Muster team** briefs every agent that is already open.
- Extra workflow skills: scout, toe-the-line (resume every connected agent), and a short memory of what helped or hurt orchestration.

### Changed

- Pictures in Muse now sit in their own framed section, sized to the picture, with the file name and Download line underneath.
- **Reopen recent** now offers an agent after you close its pane, not only after a restart. A closed Codex Dot can be brought back the same way.
- The Tasks screen lists every task and result, grouped by what needs you, what is in progress, and the day it finished. It updates when a result arrives. Audits and reviews show their report there. The old Skills section on that screen is gone.
- Tasks that are accepted or ready but rest on thin proof say so in the row, for example **Accepted, 2 weak points**, and list those points when you open the task. Acceptance rules are unchanged.
- Old task records from before sealing are labelled **made before sealing**, not tampered. You can **Archive old record** by hand. Records older than a week are archived automatically, at most once a day per project, and the screen says how many. A record whose seal does not check out is never archived.
- Usage bars and sliders are one solid colour that follows the selected theme as usage runs out. Grok terminals use the app theme's terminal colours.
- The Tasks screen loads much faster (it used to sit for several seconds while every task was rechecked).
- Risky work needs a second reading and an independent check. Each reviewer's own verdict is shown, not only a summary. Who did the work is taken from the live terminal, not from a name they typed.
- When a task starts, its rules are locked. You get a receipt for each change you approve. Those records are sealed; only the buttons in the app count as your decision.
- Larger teams must freeze the agreed checks and use an independent reviewer. Missing frozen checks or a planner reviewing their own work only block **high-risk** tasks.
- If files change while tests are running, Tasks says the files changed, not that the tests failed.

### Fixed

- Terminals now show full color, so agent logos, highlighted selections and bold or faded text appear as intended.
- Right-click menus and their submenus now open in front of web chats instead of sliding behind them.
- Clicking a web link that an agent shows in its terminal now opens it in your default browser. Before, nothing happened.
- A link opened from a web chat (**Ctrl+click**) now comes up on screen as a full browser window, instead of staying minimized out of sight. It opens in that chat’s own browser profile.
- Zooming a pane (**Alt+Z**) now hides the web chats in the other panes instead of leaving their windows on top. They return when you unzoom.
- **Summary** for a Claude pane that was reattached or started by hand now reads Claude's own record instead of copying the screen.
- **Summary** for a Codex dot and for muse.ai shows one line per message with its time. Other screen-based summaries keep wrapped sentences together and leave out status bars.
- Resizing the app or dragging a divider beside web chats no longer makes them flash or stutter. The chat page takes its new size when you let go.
- Resizing the window by dragging its edges is much smoother.
- While Jackalope is minimized it stops drawing itself and its web chats, which saves processing power. Agents, terminals and messages keep running.
- Chat panes can be tabbed: drag one onto the middle of another chat or terminal pane.
- **Resume all** now brings back every recent agent in the Range, the same ones **Reopen recent** offers, not only those with a saved conversation. One agent that fails to start no longer stops the rest.
- Adding a chat from a pane's **+** no longer also puts a second copy of its tab in your first chat pane. Copies already there are cleared when the window reloads.
- Dismissing the "Workspace is closing" notice now keeps it away while the app closes.
- Claude Code panes no longer fill with stray picture pieces and rows of boxes. Restart the agent in an open pane to pick this up.
- Pictures in Muse now stay inside their frame and no longer leave stripes behind when you scroll.
- A display error in one terminal no longer stops updates in every pane.
- Terminal pictures now come from the selected project, skip protected and linked files, and download with their original international filenames.
- Reopening a Dot now works without a saved coding session. Team briefings skip Dots and terminals waiting for an answer.
- Projects using the same pane layout now keep their own conversations when saved or closed.
- Scrolling back no longer makes old prompts look current. Idle panes do less work, and percent signs in picture names no longer interrupt terminal updates.
- muse.ai now shows how much of its weekly limit is used and when it resets, the same figure as its Settings page.
- Muse Code now has its current and weekly usage read from `muse usage` once you have signed in with `muse login`.
- **New session** on a Grok pane now clears the context meter right away, instead of showing the old percentage until Grok's next reply.
- Installing muse.ai on Windows now also installs Bun, which its full-screen app needs. Installers also no longer fail with "Expand-Archive ... could not be loaded" when Jackalope was started from PowerShell 7.
- The Grok Build context meter can now start on Windows. Grok could not run the old command and showed "ctx not reported".
- The app no longer freezes while **Summary** is open on an Antigravity pane. It was re-checking every saved Antigravity conversation for the project each second.
- Installing Muse Code or muse.ai no longer fails with “agent already exists.” Setup also no longer treats Muse Code as signed in when it is not.
- Terminal glow now follows the host when an agent is waiting for you, stays through redraws until you click or type or the agent works again, and no longer lights up for a red context meter or a stray "(y/n)". After you answer, that same question stays quiet until a new one appears; wrapped MODEL CHANGE prompts still light up.
- **Needs you** now shows only while an agent is really waiting for your answer. It used to stay lit after you had answered, until that agent started working again.
- **Reopen recent agents** now fills the panes you already have instead of adding more. Each agent goes back to its own pane and picks up its saved conversation; new tabs are added only when there are not enough panes.
- After you compact or clear a window, the context meter drops the old number and shows **ctx reset** until the next reply.
- After Codex **New session** (`/new`), the context meter and Resume follow the new conversation, not the old one.
- Alt+Z zooms a terminal instead of blanking the workbench, and the zoom stays when the layout redraws.
- Changing or undoing a layout no longer hides running terminals. They move into the new layout. A running terminal no longer takes over a named empty slot.
- Closing the app saves conversations and closes their terminals, including when the window disappears without a clean close. A clean close has 30 seconds to finish.
- A leftover terminal from an earlier window no longer blocks new agent terminals in the limited shell.
- Codex conversations are saved again, so Resume works.
- Right-clicking a web address that wrapped onto two lines opens it as a link.
- Welcome and guide text that was meant to be a link is now a real link.
- Terminal output appears as it arrives, without long stalls.
- Damaged or unreadable task records are explained on the Tasks screen instead of crashing it. A broken project settings file no longer crashes the check.
- After the project folder moves, you can confirm the move and re-seal the records. A damaged or replaced seal key is reported instead of breaking the screen.
- The Grok helper is labelled **Grok Build**. A range can reopen its recent agents. Alert buttons line up.
- Saving a layout after a crash recovers from the backup and tells you, instead of wiping your layouts.
- Setup no longer says it succeeded when a save failed. Skipping Git no longer installs Git. A leftover process id from another program no longer blocks startup recovery.
- If contact with Jackalope is lost, a banner says so. If the server stops, you can restart.
- The old sign-in cookie is gone. Only the cookie for this run of the app is accepted, so a leftover cookie cannot unlock the app after a restart.
- Programs planted or configured inside a project folder are not run at startup. More secret-looking text is caught. Skill installs that allow it are pinned to a known commit. Folder shortcuts cannot send task files outside the project. Task, parent and account ids cannot point outside the project.
- Verify runs get the time limit you configured.

## [0.5.1] - 2026-12-26

### Added
- Four Jackalope workflow skills for turning a plan into tickets, tracing how code works, reviewing a change, and turning repeated mistakes into checks. Existing copies of the pack are updated.
- A third optional pack of workflow skills (installed automatically for Claude Code, Codex and Antigravity).
- The engineering loop now shares a few working principles, reviews risky changes more strictly, and turns repeated problems into checks. Unedited copies update in place.
- Every team project gets a short skill guide, and each agent's first message points to it: which skill to use when, and which only you can start. Press **Muster team** once to brief agents already open.
- Tick boxes for each skill pack in guided setup and in the offer to existing users, and a command to install chosen packs.

### Changed
- The welcome screen and docs describe Jackalope as a meta-harness: a workbench that runs several coding agents together, and recommend the three workflow stacks.

## [0.5.0] - 2026-12-26

### Added
- For Windows ZIP installs, **Update now** downloads a signed update, checks it, then offers **Restart to update**. It lists running jobs and open agents before restarting, and will not keep a half-downloaded file. Updates start after this version; people on 0.4.0 still update by hand or reinstall.

## [0.4.0] - 2026-12-26

### Added
- A distinct “needs you” sound for each agent.
- 15 contrast-checked themes, including light ones. Existing presets use clearer colours for attention and errors.
- **New project** under Ranges **+** (next to **Open existing**): creates a folder, adds it as a range, starts version history, and runs onboarding. Unsafe names and non-empty folders are refused.
- After setup, a dismissible card suggests one next skill (start, shape, tidy, first commit, or tune-up). Nothing auto-runs.
- Skill setup installs both the Matt Pocock skills and the Jackalope skill suite, only what each agent is missing, and offers **What's new: Jackalope skills** once to existing users.
- Local models **Ollama** and **LM Studio**, run through Codex.
- Team offers and **Use recommended team** only pick agents installed on this machine.
- One-time offer to install the Matt Pocock skills for Claude Code, Codex, Antigravity, Grok Build and Gemini CLI, plus a command to install them.
- A one-agent team can pass the evidence check with a fresh-session review, shown as **(self-review)**.
- Existing projects without a team are offered a team and the engineering loop.
- **Engineering loop** workflow and evidence check: new projects start on it; existing projects are asked once (with a backup and a way to roll back). You can check a task, run its tests, approve a step, and record a review. The compact **Tasks** dialog sits beside Orchestration: status, approve buttons for spec and tickets, and stage buttons you send only to an unblocked Claude planner (copy-only for Codex and Antigravity).
- Sliding **Orchestration** switch in the agent list and Project team (including high-contrast Windows). Saving shows a wait state and rolls back if it fails. **Off** stops new briefs and new workflow jobs, does not cancel work already running, and evidence check reports **not checked**.
- Agents are briefed automatically: each role's charter and the roster are written before launch, every agent is told to follow its charter from the first prompt, the launch message carries standing orders, and Library role assignments are saved to the project.
- Orchestration on/off at the top of Project team, per project. Off sends no role instructions and disables muster; your settings stay.
- **Muster**: one click briefs every open agent and writes the roster. The orchestrator's muster command confirms who is ready.
- Role charters name the job each role does, with deliverables and methods, a quality bar, output limits, and when to escalate. Lean limits lift only when the orchestrator or you say so in the task. Charters live in that project's own roles folder, never mixed with another project.
- Project team: an Orchestrator role, a backup agent per role when the primary is away or out of usage, and **Use recommended team**. New projects start with that team; you can change it later.
- Work sent to a role picks a model strength from the role, urgency, earlier failures, and usage left.
- README showcase: demo clip, why Jackalope, layout and colours, Windows install, and a portfolio write-up.

### Changed
- Adding accounts from two windows at once no longer fails on Windows when a lock file is being deleted.
- Swarm runs get a tool-call and turn allowance per worker. The swarm prompt no longer asks the coordinator to run the tests; Jackalope runs them afterwards.
- The Library **R** button delivers the role to the agent, not only records it.
- Routing is simpler: each kind of work has one ordered list of agents. Old fallbacks are folded in on first start. “Prompt for approval” is now **Ask me before switching agents**.
- Agents with 30% usage or less are tried after agents with more left, and get lighter models. Your saved routes and pins are never overridden.
- **Usage mode** (Saver / Balanced / Max) next to routing: Saver spares usage early; Max keeps strong models until an agent is nearly empty. Usage that resets within the hour is spent first. A warning appears when a heavy job starts with under 15% left. A swarm is suggested when there are three or more independent subtasks, a test command, and enough usage left.

### Fixed
- Starting version history keeps common secret files out of the first commit.
- Desktop: Install and guide links open in your default browser; closing a pop-out no longer shuts down the window it came from; checking Node version stops after 3 seconds; the server has 20 seconds to start.
- Large jobs can wait for a free slot and start on their own. Resuming starts waiting jobs. Swarm work actually goes to the swarm coordinator when it is worth it, and says why when it is not.
- **Stop all runs** pauses new work and stops running jobs; one click resumes. At most 4 jobs at once, 60 starts per hour, 90 minutes per job. Swarm can be switched off. Jobs past the time limit stop and keep their files.
- Sign-in only accepts plain words, so a custom agent cannot smuggle a command into the sign-in terminal. Repeat clicks are ignored for 15 seconds. Theme import only accepts real theme or palette files. Account files are locked across windows and recover from a crash. Developer tools are off (turn them on only if you mean to). Chat docking never grabs a browser window from a different profile.
- Jackalope says when the orchestrating model should move up or down, with reasons, based on the work in flight.
- Once an agent has at least 5 finished jobs of a kind on your project, a clearly better success rate (20%+) can move it ahead of an equal agent — never over a pin, a saved route, a session in progress, or remaining usage. The chosen route says when this happened.
- Isolated work that owns 3 or more separate path groups, in a project with a test command, can run as a swarm. Saver mode never swarms.
- Files Jackalope wrote at launch no longer fail the “who owns this path” check unless someone edits them later.
- Codex installs at a known version, so one-click install is the same verified build for everyone.
- Release downloads include a checksum and a signed build record. Automatic checks look for committed secrets and leftover build files.
- Terminals that kept running after a crash or force-quit are picked up again, with recent output, if their window is gone. A terminal still owned by a live window is never taken.
- If the desktop window disappears without a clean shutdown, the background server exits on its own after running jobs finish (up to 2 hours), leaves terminals running, and frees its lock and port.
- Sign-in status checks no longer pile up behind a slow agent. A second click on **Install Git** joins the running install. Checking agents continues when one is unreachable. A failed project-setup write no longer leaves a stray temp file.
- The WebView2 kit download is checked against a known hash. The launcher rebuilds when it should and waits up to 20 seconds for the server. Showcase launch quotes paths that contain spaces.
- A second window no longer logs the first one out: each window has its own session cookie.
- The routing **Usage mode** selector has a visible label.
- Usage meters recover after a slow start: an installed agent whose sign-in check failed at launch is found again within seconds.
- Layout, saved-layout and account files can no longer corrupt each other when two windows save at once. Help pages no longer expose disk paths. Requests during shutdown are refused cleanly.
- Opening a second window no longer interrupts jobs or deletes compare copies in the first. Database writes wait up to 10 seconds if another window holds the lock.
- Usage meters no longer go blank after reopening: windows that have not reset yet stay visible, marked stale, until a fresh reading arrives.
- Theme import cannot be used to read credential or settings files. The API token is compared in a way that does not leak timing.
- Codex and Antigravity usage no longer disappears in a long session: plan usage is re-read every 2 minutes. A failed read shows **Usage not reported** with the reason, not a blank row.

## [0.3.2] - 2026-12-15

### Fixed
- Docked chat tabs open reliably when you already have accounts and a browser running: each chat uses its own browser profile, the window is found within 30 seconds, and if the preferred browser fails it tries Edge, then Chrome, then the system default. Errors are in plain language, with a detailed log and **Open in full browser**.
- **Alt+Space** returns to the project page instead of opening the Windows system menu. Docked chat tabs come forward cleanly after setup or welcome closes.

### Added
- Built-in **flow-state** layout: a running PowerShell tab beside agent tabs, four chat slots, and agents you added but have not started yet shown in the agent list.
- Isolated **showcase** mode for screenshots and demos, without touching your real profile, accounts, or browser profiles.

## [0.3.1] - 2026-12-15

### Fixed
- First-run skill installs no longer fail when agents were already detected. Skills default to every eligible agent you have. Unavailable or already-installed skills are labelled, not counted as failures. Unrecoverable skill errors offer **Skip** or **Choose agents** instead of only **Try again**. Heading counts match the rows you see.
- Routing respects **Route around exhausted providers** when a job starts. If a saved route is blocked, the next listed agents are tried. The explanation of why a route was chosen matches what actually happened.

## [0.3.0] - 2026-12-15

### First-run setup
- An 11-step first-run wizard (**I'm new - help me set up** / **I know my way around - skip setup**), with matching buttons and no forced focus on either choice. Nothing is written until you Apply. One-click installs for Claude Code, Codex and Antigravity, live sign-in status, one install at a time per agent, redacted install logs, a running mascot on the progress bar, and honest finish states.
- Built-in starter layouts (flow-state, solo, crew, review-desk, face-off, think-tank, focus) with descriptions on hover, placeholder tabs and empty chat slots, and the default-dark theme and icon.
- In-app project setup (empty first commit, starter project settings, team rules), a consent dialog before opening agent terminals, a workflow-requirements pop-up, and an optional closing **Agent Handbook** panel.

### Windows desktop app
- The Windows ZIP includes a checked copy of Node.js 24, plain-language startup errors, rotated startup logs, and **Settings → About & Updates** (version, optional daily check for a new release, manual update steps).
- No console flash at launch. Native snapping, Snap Layouts and Win+Arrow work. The launcher icon matches the current logo. The app starts without Git, with one-click Git install.
- A repeatable clean-machine test kit for Windows Sandbox. Checks on GitHub run faster without dropping any of them.

### Agents and routing
- **Accounts → Agents** shows real status: Ready, Needs sign-in, Check failed, Disabled, Not set up, Not installed. One-click onboarding, fail-closed read-only checks, and per-project **Ask me** or verified auto-approve.
- Timestamped routing backups (last 20), **Restore previous**, live “why this route” notes, **Why:** lines in Activity, Claude Code plan usage (today and this week) if you opt in, optional local token totals, and the v2 starter workflow (Plan > Explore > Build > Verify > Review > Accept) with an independent reviewer and commit notes for who built, committed and reviewed.
- Terminal panes keep the right agent identity. The splash can be skipped and stays skipped. Library buttons line up. Activity's explanation lives in an info popover.

### Benchmark harness
- A repeatable benchmark of Claude Code, Codex and Antigravity on eight task types (plus your own tasks in throwaway copies), with timeouts, budgets, usage caps, and a report that marks runs that were not like-for-like or that failed the harness.
- Blind scoring by rotating judges, a graded pass rate for review and explain tasks, and a safe proposal for updating ratings (preview, confirm, backup).

### Documentation
- Rewrote the user guide to match the app, shipped an agent handbook with the ZIP, refreshed the README, and added how-it-was-built and benchmark notes.

## [0.2.0] - 2026-12-12

### Added
- Library shows a Start button beside the workflow list and a Jobs section with per-job approval.
- Add-agent onboarding, an interactive wizard, fingerprint and read/write checks, and a doctor command for drift.
- Automatic detection of each agent's rules file, with a fallback prompt, extra task types, and a report when an agent file is invalid.
- A trusted global list of agents sits between the built-in list and any project copies. A project cannot override trusted execution settings.
- Custom task types, with optional permission to write the workspace, and visible routes.
- Workflows that can depend on each other, pin agents, run read-only steps in parallel, and isolate write steps.
- Trusted per-agent rule files and optional commands that read usage.
- Configurable subscriptions, surfaces, ratings and task routes, with a routes command.
- Headless runs from the agent list; Compare only offers agents that can write the workspace; failed text runs show redacted diagnostics.
- Configurable account ids and role-keyed chat packets with custom templates.
- Confirm before pasting secrets or risky multi-line text, badges when permission checks are off, extra terminal actions, redacted scrollback export, an away digest, alert sounds and flashes, and daily agent-time counters.
- Full-colour agent logos, dialog fades, file paste and drop, and a confirm before opening something outside the range.

### Changed
- Setting up a project explains how to include agent plan files in ownership rules.
- Compare offers agents that can write the workspace; routes follow your allocation.
- Usage, rule-file delivery and fingerprints are configurable in trusted agent files; doctor reports drift and invalid entries.

### Fixed
- Codex on Windows uses the unelevated sandbox by default so workspace writes work. You can still override that.
- Compare shows redacted replies and diagnostics for each contender, including runs that change no files.
- Text-mode failures include redacted diagnostics. Onboarding reports failed probes and when you must sign in yourself.
- Built-in agent identities keep their intended launch settings.
- The agent list stays in sync after layout undo and redo. Opening a filename from a terminal opens Explorer inside the range.
- Launcher console flashes, a duplicate Range menu item, chat overlays, tab cycling and sizing, and usage-bar numbers were corrected.

### Security
- A project cannot supply trusted execution, usage, rule or fingerprint settings, or replace protected identities. Provider credentials are stripped from agent environments.

### Documentation
- Platform-support tables for browser and terminal limits, and a roadmap for native Linux and macOS desktop apps.

## [0.1.0] — 2026-12-06

### Added
- **Tiling workbench**: draggable, linkable, savable panes (terminals, docked web chat, files, editor, changes, expandable log, parallel compare, session ledger, live preview), 20-step undo/redo, and 10 CRT and modern themes.
- **Borderless Windows desktop app**: self-launching host with a theme-aware top bar, full-screen windowed launch, native toast alerts, and no console flash.
- **Parallel compare**: send one task to 2–4 agents in isolated copies, run the project's tests in each, inspect diffs side by side, and keep the winner.
- **Project profiles**, real test runs and merge guards: a repo-trusted test command with a full process-tree timeout, glob-aware protected and owned paths, secret scanning on tracked and new files, and tests before merge.
- **Built-in agents**: Codex, Claude Code, Gemini CLI, Antigravity, Grok and Aider, plus optional per-project overrides.
- **Session ledger**, headless command-line tools (status, agents, verify, handoff, guide, serve), and a read-only status page on the local machine (reachable over an SSH tunnel if you set one up).
- **First-run welcome and guide**: in-app Welcome, **F1** Guide, and a guide command.
- **Cross-platform core**: Node 24 with no extra runtime packages; Windows and Linux checks on GitHub.
