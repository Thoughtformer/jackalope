---
name: backtrail
description: Builds a clean, honest git history for a project that was never under version control or is only partly committed. Use before the first commit or push of existing work, or when uncommitted work needs organizing into commits.
---

# Backtrail

Commit nothing until the user approves the plan.

## 1. Check
- Existing commits stay as they are. Plan only what is uncommitted.
- Keep `.agent/` out of git: it holds local working notes.
- Scan for secrets, personal data and large binaries. Anything found goes into `.gitignore` or gets resolved with the user first. Do not print secret values.

## 2. Trace
Gather evidence of how the project grew: file dates, changelogs, notes, version strings, numbered or "old" copies, dependencies between parts.

## 3. Plan
Write `.agent/history-plan.md`: ordered commits, each with its exact files and message. Order by what depends on what: setup, core, features, tests, docs. Each commit should leave a sensible state. Wait for approval.

## 4. Commit
Stage each commit's exact files by name. Use the real current date and the user's configured identity. The history is a reconstruction, so say so: the first commit message states "History reconstructed from existing files", and `docs/HISTORY.md` records the evidence for the order and what is inferred. Backdating or invented intermediate versions would be a false record.

## 5. Verify
Working tree clean or every remaining file explained; tracked files match the folder; secrets absent from all commits. Show `git log --stat`.

## 6. Hand over
Offer a remote, private by default, and push only on a clear yes. State the habit from here: one branch per task, one commit per working change.
