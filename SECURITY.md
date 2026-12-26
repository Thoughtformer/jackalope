# Security Policy

## Reporting a Vulnerability

Please report security issues privately to **thoughtformerstudio@proton.me** instead of opening a public GitHub issue.

Include:
- Steps to reproduce (or a minimal proof-of-concept).
- Affected file(s) and version (`package.json` or release tag).
- Impact assessment (e.g., loopback auth bypass, path escape, token leak).

## Security Model Summary

- J.A.C.K.A.L.O.P.E. binds exclusively to `127.0.0.1` with a per-launch random session token (`HttpOnly; SameSite=Strict` cookie or `X-Jackalope-Token` header) and strict `Host`/`Origin` checks.
- Terminals, agents, and the Node preview run locally with your OS user permissions. Only open and preview projects you trust.
- Unattended agent execution is enabled only by manifests in the built-in folder or `~/.mux/agents` (never from a project folder), onboarding probes run in a throwaway repository, and provider credentials are stripped from agent environments.
- Merge and commit guards (protected paths, `owned_paths`, secret scanning, verify-before-merge) are a safety net, not an OS sandbox.

## Verifying a release

Releases are built by GitHub Actions from the tagged commit (`.github/workflows/release.yml`), not on a developer machine. Each release includes a `SHA256SUMS.txt` file and signed build provenance.

1. **Check the checksum** (PowerShell), comparing the result with the line in `SHA256SUMS.txt`:

   ```powershell
   (Get-FileHash .\jackalope-v<version>-win-x64.zip -Algorithm SHA256).Hash.ToLower()
   ```

2. **Check the provenance** with the GitHub CLI. This proves the zip was produced by this repository's release workflow:

   ```powershell
   gh attestation verify .\jackalope-v<version>-win-x64.zip --repo Thoughtformer/jackalope
   ```

The executable is not Authenticode-signed (code-signing certificates are paid), so Windows SmartScreen may show an "unrecognized app" warning on first run. The checks above are how to confirm a download is genuine.
