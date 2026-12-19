# Portfolio entry

## J.A.C.K.A.L.O.P.E. (Thoughtformer Studio Commons)

J.A.C.K.A.L.O.P.E. is a local, Windows-first control room for working with several AI coding agents at once. Paid command-line agents (Claude Code, Codex, Antigravity) and free docked web chats sit beside project files, diffs and a session ledger. Roles have backups and routing is usage-aware: an agent under 5% remaining quota is skipped, and a plain-language Why line explains each choice. It can also run one task in several agents in isolated Git worktrees, verify each, and apply the winner. It is a zero-dependency Node.js app on loopback with a per-launch token, shipped with a WebView2 desktop host.

I designed and directed the project. AI coding agents did much of the implementation under my specifications, with review and test gates before anything shipped. To learn which agents suit which jobs, I built a blind-scored benchmark harness and ran 96 cross-judged runs across three agents. Quality was similar on most coding tasks, speed varied by 2 to 4 times, and review quality favored Antigravity.

Designed and directed by Aaron Spoonts.

## Highlights

- One window for paid CLI agents and docked free web chats, with files, changes and editor panes.
- Usage-aware routing with backups per role; agents under 5% remaining are skipped and each choice is explained.
- Parallel worktree compare with per-worktree verification and merge guards (protected paths, secret scanning).
- Zero npm runtime dependencies, loopback only, per-launch token; ships as a self-contained Windows ZIP.
- Measured, not assumed: 96 blind cross-judged benchmark runs across three agents found similar quality on most coding tasks, 2 to 4 times speed variation, and review quality that favored Antigravity.
