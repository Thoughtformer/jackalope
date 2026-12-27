---
name: showdown
description: Reviews a change against what was asked and reports only findings backed by evidence. Use to review work, a branch or a diff, before accepting, committing or shipping, or when an agent says it is done.
---

# Showdown

A claim counts when something shows it. Review changes no product code.

## 1. Pin
The diff (default: since the base branch, plus uncommitted and new files), and what was asked: task file, spec or the user's words. Empty diff: say so and stop.

## 2. Prove the work
Run the project's checks yourself, the same ones CI runs, type checks included. A builder's "tests pass" is a claim, not a result. Then exercise the real thing the change is for: start it, click it, call it. A test that only reads source text, or mocks the thing under test, proves nothing about behaviour.
Run nothing that installs, sends, deletes or spends outside a throwaway folder; check what a test can reach before running it.

## 3. Two passes, kept apart
- **Asked**: each acceptance check is met, missing or wrong. Note anything built that was not asked.
- **Sound**: bugs, data loss, security, broken callers, project standards. Read the callers before calling something broken. Look for what was removed as well as added.

## 4. Try to kill each finding
For every candidate, run the smallest thing that would show it: a failing case, a command, an input. Then label it:
- **Proven**: you ran it and saw it fail. Give the command and output.
- **Suspected**: could not run it. Say what would settle it.
Drop what the run disproves. Style notes that a tool enforces are dropped too.

## 5. Report
Verdict first: **accept**, **fix** or **cannot tell**. Then at most 8 findings, worst first: label, `file:line`, what goes wrong for whom, evidence. End with **Not checked**.

## Who reviews
Best: a different agent, ideally a different model family, in a fresh session. Alone: a fresh session, called a self-review. For logins, payments, data deletion, migrations or public APIs, ask before adding a second reviewer. Fixes go back to the builder; re-run the failed cases afterwards.
