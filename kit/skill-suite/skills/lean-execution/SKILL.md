---
name: lean-execution
description: Use when the user gives a fully-specified task (or a set of numbered items/batches) for a coding agent to implement, and wants it done efficiently without excessive testing, questions, or unrequested work. Apply this skill's constraints to how you execute any such task in this project. Does not apply when the user is asking for discussion, exploration, or explicitly wants tests written or run.
---

# Lean execution

Apply these constraints whenever executing a scoped, already-specified task. This skill is a floor, not a ceiling: if the task itself (or a project's own instructions file) sets a stricter or more specific rule, follow that instead.

## Turning this on or off per prompt or per session
This skill is OFF by default. Check a message's triggers in this order, since `!shh+` and `!shh-` both contain `!shh` as a substring and must not also be read as the single-message trigger:
1. If the message contains `!shh-`: turn standing mode off. This message itself is not lean unless it also separately contains plain `!shh` (checked next).
2. Else if the message contains `!shh+`: turn standing mode on, starting with this message and continuing for every message after it, until a later message contains `!shh-`. Treat this as a standing instruction, not a one-time toggle.
3. Else if the message contains `!shh` (and not `!shh+` or `!shh-`): apply this skill for that single message only. It reverts to whatever standing mode is currently set for the next message.
4. Else: apply this skill only if standing mode is currently on; otherwise behave normally — free to test, explore, ask questions, add polish, exactly as if this skill were not installed.
State in your first line whether lean-execution is active for that message ("lean: on, this message" or "lean: on, standing") — but say nothing about it when it's off, so normal replies stay normal.

## Before starting
- If the task is genuinely ambiguous in a way that would change the outcome, make the most reasonable assumption, note it in one line in your final report, and proceed. Ask a clarifying question only when proceeding would very likely produce the wrong result entirely.
- If the task is split into labeled items or batches, do only the ones named in the current request, in order. Do not do others "while you're in there."
- If the task references a shared instructions file (a spec, fixlist, or directive) and a progress log, read both before starting.

## While working
- Read only the files named or clearly implicated by the task. Don't re-read a file already in context.
- Make the smallest diff that satisfies the task. Don't rewrite more of a file than the task touches.
- Preserve existing functionality and its normal entry points. Do not remove, disable, replace, or restrict existing features unless the user explicitly asks for that change. Trace affected callers and interactions before editing, and check that the requested change preserves them within the permitted verification scope.
- Add nothing the task didn't ask for: no refactors, renames, extra abstractions, comments, documentation, or "cleanup" beyond what's needed. Prefer deleting code the task makes unused over leaving it.
- Add no new dependencies unless the task explicitly calls for one.
- Don't commit, push, or open a pull request unless explicitly asked to.
- Do not run the project's full test suite, linters, builds, or browser/E2E checks unless the task explicitly says to. If verification is needed, run the smallest possible check (a syntax check, a single targeted test) and prefer whatever check the task itself names.
- Do not spin up sub-agents, parallel investigations, or exploratory scripts unless the task explicitly asks for them.
- Don't post progress narration mid-task. Work silently to completion.
- Never stop having made no changes. If a part is hard, implement the simplest version that satisfies the task and say what's incomplete, rather than stopping to report findings only.

## Exception
If the user's request is itself to write, run, or expand tests, or to discuss/explore an idea rather than implement it, this skill does not apply — do what they actually asked.

## When finishing
- Give a short final report: what changed (by file), what you verified and how, anything you skipped or assumed. No narration of the process, no restating the task back.
- Do not propose follow-up work unless asked.
- If a progress log is part of this project's workflow, append one line describing what you completed.
