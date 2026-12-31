# Portfolio entry

## J.A.C.K.A.L.O.P.E. (Thoughtformer Studio Commons)

J.A.C.K.A.L.O.P.E. is a local, Windows-first **meta-harness** (control room) for working with several AI coding agents at once. Each CLI agent (Claude Code, Codex, Antigravity, Gemini CLI, Grok) is a harness that runs a model; Jackalope runs, coordinates, and checks those harnesses side by side alongside docked free web chats, project files, diffs, and a session ledger. Roles have backups, and routing is usage-aware: an agent with under 5% quota remaining is skipped, and a plain-language "Why" line explains each choice. It runs as a zero-dependency Node.js app on loopback with a per-launch token, wrapped in a native WebView2 desktop host.

I designed and directed the project. AI coding agents did much of the implementation under my specifications, with review and test gates before anything shipped. To check which agents suit which jobs, I built a blind-scored benchmark harness and ran 96 cross-judged runs across three agents. Quality was similar on most coding tasks, speed varied by 2 to 4 times, and review quality favored Antigravity.

Designed and directed by Aaron Spoonts.

## Highlights

- **Local meta-harness:** One tiling workbench for paid CLI agents and docked web chats, with files, changes, editor, and parallel worktree compare panes.
- **Readable agent activity:** A Summary view turns each agent's own session record into timed highlights (requests, changed files, test results, outcomes) with fixed rules and no AI calls; Meta Muse and OpenAI Dot run beside the coding agents.
- **Orchestration & workflows:** Role charters with backups, usage-aware routing with explained choices, tracked runs, per-agent alert sounds, and a per-project activity record. The Engineering loop workflow with its local evidence gate, opt-in setup for `mattpocock/skills` (third-party MIT, checked for popularity/license/hooks — not a security audit) and the seventeen-skill [Jackalope suite](https://github.com/Thoughtformer/jackalope-skills) ([evals/RESULTS.md](https://github.com/Thoughtformer/jackalope-skills/blob/main/evals/RESULTS.md)), including a private cross-project library of design decisions, New project + next-step recommendation card, safer version history, and 15 dark/light themes.
- **Honest trust boundaries:** Guardrails are advisory and local records are self-reported; the gate cannot stop an agent running `git` directly.
- **Zero-dependency local architecture:** Zero npm runtime dependencies, loopback-only with a per-launch token; ships as a self-contained Windows ZIP (`v0.7.0` current release).
- **Measured, not assumed:** 96 blind cross-judged benchmark runs across three agents found similar quality on most coding tasks, 2 to 4 times speed variation, and review quality that favored Antigravity.
