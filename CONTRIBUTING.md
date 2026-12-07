# Contributing to J.A.C.K.A.L.O.P.E.

- **Runtime**: Node.js >= 24 (ESM), zero runtime npm dependencies.
- **Run tests**: `npm test` (unit/integration), `npm run check:baseline` (integrity), and `npm run test:ui` (Windows headless Edge UI proof).
- **Build desktop host (Windows)**: `pwsh -NoProfile -File desktop/build.ps1`.
- **Protected paths**: Do not modify `.github/`, `jackalope.toml`, lockfiles, or `public/vendor/` unless the issue specifically calls for it.
- **Security**: Never commit keys, tokens, `.env*` files, or local `.jackalope/` state.
