---
name: lean-execution
description: Does exactly the task given, with no extra testing, questions or unrequested work. Use only when the user calls lean-execution or says "lean on".
---

# Lean execution

Apply these constraints whenever executing a scoped, already-specified task. This skill is a floor, not a ceiling: if the task itself (or a project's own instructions file) sets a stricter or more specific rule, follow that instead.

## On and off
- Call it by name (`/jackalope:lean-execution` in Claude Code, `$lean-execution` in Codex, `/lean-execution` elsewhere): on for that task.
- "lean on": on until "lean off".
- Otherwise it is off.
- When on, the first line of your reply says "lean: on".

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
