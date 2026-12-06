# Architecture Decisions

Key engineering decisions and overrides to `docs/MUX_SPEC.md`.

1. **Engines**: Headless `mux` automation targets `agy` and `codex`. Interactive workbench provider detection and task-routing preferences also support `gemini`, `claude`, and `grok` CLIs (`src/providers.mjs`, `docs/task-routing-preferences.md`).
2. **Rule files**: `agy` loads `AGENTS.md` and `GEMINI.md` as separate rule blocks without expanding `@./AGENTS.md`, so `kit/GEMINI.md` holds Gemini-only rules without duplicating `AGENTS.md`.
3. **Observability**: Quota and usage tracking relies on real CLI structured output (`agy --output-format json|stream-json`, `codex exec --json`, `codex app-server`), falling back to user-recorded observations for manual web chats.
4. **Zero npm dependencies**: Built on Node.js >= 24 ESM and `node:test` with no runtime npm dependencies. Small dedicated parsers handle YAML front matter, the TOML subset, and JSON; `src/providers.mjs` and `src/control.mjs` are reused directly.
5. **Windows-first**: Uses `path.join`, quoted paths with spaces, and PowerShell 7 (`pwsh`) rather than POSIX shell utilities.
6. **Slash commands**: `kit/GEMINI.md` whitelists `/plan`, `/compact`, `/usage`, and `/help`; `/swarm` is allowed only when a task envelope explicitly enables it.
7. **Desktop host & docked chats**: The workbench runs as a loopback web UI hosted by `desktop/WorkbenchHost.cs` (C# WinForms + WebView2) or a standalone browser. Each chat account uses a dedicated JACKALOPE-managed Chrome/Edge profile (`browser_profile`). In desktop mode, `WorkbenchHost.cs` docks managed browser windows into chat panes with an optional fail-closed compact skin (`browser-skin/`); in standalone browser mode or Original mode, accounts open in separate browser profiles without touching page content.
8. **Session auth**: All `/api/*` endpoints require either a per-launch `X-Jackalope-Token` header or an `HttpOnly; SameSite=Strict` `jackalope_session` cookie (delivered via `CoreWebView2.CookieManager` in desktop mode or a single-use `/auth?n=<nonce>` bootstrap link in standalone browser mode). The token is never embedded in unauthenticated HTML or inherited by child processes.
9. **Project commands**: `npm test` (unit/integration), `npm run test:ui` (headless Edge UI proof), `npm run check:baseline` (runtime integrity check), `npm start` (loopback server), and `pwsh -NoProfile -File desktop/build.ps1` (desktop host build).
10. **Runtime stack**: Retain the Node.js loopback server, zero-build ESM frontend, and C# WebView2 host for v1. Revisit a single-binary Go/Rust rewrite only if cross-platform or zero-Node distribution becomes a requirement.
