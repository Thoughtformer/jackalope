# J.A.C.K.A.L.O.P.E. — Product Status

Snapshot: 2026-12-06. For chronological change history, see git log (`git log --oneline`).

## 1. Core v1 (Shipped & Verified)
| Feature | Implementation | Verification |
|---|---|---|
| Loopback server + session auth | `src/server.mjs` (`127.0.0.1`, Host/Origin checks, `HttpOnly; SameSite=Strict` cookie + `X-Jackalope-Token`, single-use `/auth` bootstrap) | `test/workspace.test.mjs`, `npm run test:ui` |
| Desktop host (`Jackalope.Desktop.exe`) | `desktop/WorkbenchHost.cs`, `desktop/build.ps1`, `desktop/package-release.ps1` | `test/desktop-host.test.mjs`, builds & auto-prunes cleanly |
| Tiling workbench, pane tree, undo/redo (20 steps) | `public/pane-tree.mjs`, `public/ui-tools.mjs` | `test/pane-tree.test.mjs`, `npm run test:ui` |
| Named layouts (Save / Load / Delete / Reset) & crash-safe storage | `src/workbench.mjs`, `src/control.mjs`, `src/store.mjs`, `src/mux/router.mjs` (`schemaVersion: 1`, `PRAGMA user_version = 1`, `.bak` + `.corrupt`) | `test/workbench.test.mjs`, `test/store.test.mjs`, `test/mux-handoff.test.mjs` |
| Terminals (`herdr-core` ConPTY + pipe fallback) | `src/workbench.mjs`, `src/core-stream.mjs`, `public/pane-terminal.mjs`, `public/terminal-theme.mjs` | `test/workbench.test.mjs` |
| Scoped Files, Editor, Changes, Log Editor, Explorer/Clipboard | `src/workbench.mjs`, `public/pane-files.mjs`, `public/pane-changes.mjs`, `public/terminal-media.mjs` | `test/workbench.test.mjs`, `test/pane-changes.test.mjs`, `npm run test:ui` |
| `Alt + F` deep pane finder | `src/workbench.mjs` (`tool.findFiles`), `public/pane-finder.mjs` | `npm run test:ui` |
| Theme Editor (10 presets), Logo Chroma, Terminal ANSI mapping | `public/theme-editor.mjs`, `public/terminal-theme.mjs`, `public/style.css` | `test/theme-editor.test.mjs`, `npm run test:ui` |
| Customizable Keybindings + conflict prompt | `public/keybindings.mjs`, `src/control.mjs` | `test/keybindings.test.mjs`, `npm run test:ui` |
| Inline terminal image/GIF strip + lightbox | `src/server.mjs` (`/api/terminal-image`), `public/terminal-media.mjs` | `test/workspace.test.mjs` (token, `nosniff`, CSP, SVG attachment, `tmpdir` escape) |
| Windows CI workflow | `.github/workflows/ci.yml` (`windows-latest`, Node 24) | Local steps verified (`tsc` 10 modules, `build.ps1`, `npm test` 67/67, `test:ui`) |

## 2. Power-User / Experimental
- **Docked Web Chat Accounts & Compact Skins**: `desktop/WorkbenchHost.cs` + `browser-skin/` — docks managed Chrome/Edge profiles into chat panes. Provider DOM selectors in `browser-skin/` are subject to upstream web-UI changes; Original (unskinned) toggle is provided as fail-closed fallback.
- **Mux Orchestration & Task Envelopes**: `src/mux/*` (`envelope.mjs`, `router.mjs`, `ledger.mjs`, `handoff.mjs`) — covered by unit tests (`npm test`), intended for advanced multi-agent workflows.
- **Quota Tracking & Task Routing**: `src/control.mjs`, `src/providers.mjs` — tracks per-provider windows and routes/warns around caps via manual handoffs; users are responsible for complying with each provider's Terms of Service.

## 3. Legacy / Compatibility (Retained for Test Coverage)
- **`/api/notes` and `/api/jobs` HTTP routes** (`src/server.mjs`): UI entry points were retired in favor of the tiling workbench; endpoints remain for backward compatibility and `test/workspace.test.mjs`.
- **Runtime integrity checker** (`src/check-baseline.mjs`): verifies zero-npm-dependency `package.json`, `src/allocation-data.json`, `kit/VERSION`, and vendored xterm (`npm run check:baseline`).

## 4. Known Non-Goals (Current Release)
- Native desktop shell on macOS / Linux (browser-only loopback mode + headless `jackalope` CLI run cross-platform on Node >= 24 and are CI-tested on `ubuntu-latest`; native WebView2 shell is Windows 10/11 x64 only).
- Full IDE language-server / AST code editor (Editor pane is intentionally a fast plain-text editor).
- Code-signed MSI installer (currently distributed via `desktop/package-release.ps1` ZIP bundle).
