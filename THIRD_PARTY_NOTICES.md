# Third-Party Notices

J.A.C.K.A.L.O.P.E. is licensed under the MIT License (`LICENSE`, Copyright (c) 2026 Thoughtformer Studio Commons).

## Vendored Components

### xterm.js
- **Files**: `public/vendor/xterm.mjs`, `public/vendor/xterm.css`
- **License**: MIT — full license text is included at `public/vendor/xterm-LICENSE.txt`.
- **Source**: https://github.com/xtermjs/xterm.js

## Build-Time / Release-Only Components (Windows Desktop ZIP)

### Node.js
- **Files (in compiled Windows release ZIP only; not committed to Git)**: `runtime/node/` (`node.exe`, `npm`, `npx`, and supporting runtime files)
- **License**: MIT — full license text is included at `runtime/node/LICENSE` inside the release ZIP (downloaded and SHA-256 verified during `desktop/package-release.ps1` from `desktop/node-runtime.json`).
- **Source**: https://nodejs.org/

### Microsoft Edge WebView2 SDK
- **Files (in compiled Windows release ZIP only; not committed to Git)**: `Microsoft.Web.WebView2.Core.dll`, `Microsoft.Web.WebView2.WinForms.dll`, `WebView2Loader.dll`
- **License**: Microsoft Edge WebView2 SDK License (downloaded during `desktop/build.ps1` from NuGet).

### PowerShell
- **Files (in the Windows release ZIP only; not committed to Git)**: `runtime/pwsh/`, including `pwsh.exe` and supporting runtime files.
- **License**: MIT — the PowerShell license and third-party notices are included at `runtime/pwsh/LICENSE.txt` and `runtime/pwsh/ThirdPartyNotices.txt`.
- **Source**: https://github.com/PowerShell/PowerShell/releases/tag/v7.6.11. The official archive is SHA-256 verified during packaging.

## Optional External Tools (Not Bundled)

### herdr-core (`hc.exe`)
- **Usage**: Optional external ConPTY terminal bridge spoken to over its documented stdin/stdout wire protocol (`src/core-stream.mjs`). Not bundled in this repository or in release archives.
- **License**: Apache-2.0
- **Source**: https://github.com/herdrdev/herdr-core/releases/latest
