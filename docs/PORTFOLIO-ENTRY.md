# Portfolio entry

## J.A.C.K.A.L.O.P.E. (Thoughtformer Studio Commons)

J.A.C.K.A.L.O.P.E. is a local, Windows-first control room for working with several AI coding agents at once. Paid command-line agents (Claude Code, Codex, Antigravity) and free docked web chats sit side by side with project files, diffs and a session ledger. Roles have backups, and routing is usage-aware: an agent with under 5% quota remaining is skipped, and a plain-language "Why" line explains each choice. It runs as a zero-dependency Node.js app on loopback with a per-launch token, wrapped in a native WebView2 desktop host.

I designed and directed the project. AI coding agents did much of the implementation under my specifications, with review and test gates before anything shipped. To check which agents suit which jobs, I built a blind-scored benchmark harness and ran 96 cross-judged runs across three agents. Quality was similar on most coding tasks, speed varied by 2 to 4 times, and review quality favored Antigravity.

Designed and directed by Aaron Spoonts.

## Highlights

- One window for paid CLI agents and docked free web chats, with files, changes and editor panes.
- Usage-aware routing with backups per role; agents under 5% remaining are skipped and each choice is explained.
- A ledger of which agent did what, plus a guided first-run setup.
- Zero npm runtime dependencies, loopback-only with a per-launch token; ships as a self-contained Windows ZIP.
- Measured, not assumed: 96 blind cross-judged benchmark runs across three agents found similar quality on most coding tasks, 2 to 4 times speed variation, and review quality that favored Antigravity.
