# AGENTS.md

Contributor and coding-agent guide for J.A.C.K.A.L.O.P.E.

## Commands
- **Install**: none (zero runtime npm dependencies; Node >= 24 ESM)
- **Targeted test**: `node --test test/<file>.test.mjs`
- **Full test suite**: `npm test`
- **Runtime integrity check**: `npm run check:baseline`
- **Headless Edge UI proof (Windows)**: `npm run test:ui`
- **Build Windows desktop host**: `pwsh -NoProfile -File desktop/build.ps1`
- **Start loopback server**: `npm start`

## Boundaries
- Never edit `.env*`, `.jackalope/`, `public/vendor/`, lockfiles, or `jackalope.toml` unless explicitly requested.
- Never commit secrets, tokens, or compiled `.exe`/`.dll`/`.zip` artifacts.
- Keep `src/` and `public/` dependency-free (Node >= 24 built-ins only) and Windows-first (`path.join`, quoted paths with spaces).

## Reference
- Full user and agent documentation: `docs/GUIDE.md` (or run `jackalope guide`).
- Architecture decisions: `docs/DECISIONS.md`.
