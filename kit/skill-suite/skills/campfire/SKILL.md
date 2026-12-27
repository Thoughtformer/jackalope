---
name: campfire
description: Turns what went wrong or slow into a check or a one-line rule so it does not happen again. Use after a task or session, when the same mistake or correction happens twice, or when asked for a retro or lessons learned.
---

# Campfire

Keep few lessons, and make them hold.

## 1. Gather
From this session and `.agent/learnings.md`: mistakes, corrections from the user, checks that failed late (CI, the user's machine), time lost finding things. Evidence only; none is a fine answer. Open the checks that should have caught each one: can they fail at all, and do they run where the mistake was made?

## 2. Keep what will recur
A lesson earns a place when it happened twice, or once with real damage (data, money, trust). A one-off gets one line in `.agent/learnings.md`.

## 3. Choose the strongest form that fits
1. **Make it impossible**: a type, a default, a removed option, a guard in the code.
2. **Make it fail**: a test, lint rule, hook or CI step. Look for one that already exists but is not wired up.
3. **Point to it**: one line saying where the answer is.
4. **Say it**: an instruction, only for what a check cannot judge and an agent would not do by default. Instruction files cost every session and project overviews rarely help, so remove a stale line for each one added.

## 4. Propose
At most 3, worst first: what happened, the change, its form, its cost. **Wait for the user's choice.** Then make the chosen change, and show a check failing on the old mistake before calling it done. A check that never failed is unproven.

## 5. Record
One line per lesson in `.agent/learnings.md`: what happened, what now stops it.
