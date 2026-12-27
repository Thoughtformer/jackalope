---
name: blaze
description: Turns an agreed idea or change into a short spec and small, ordered task files an agent can build and prove. Use after the goal is clear and before code, or when asked for a spec, plan, tickets or task breakdown.
---

# Blaze

Mark the trail before anyone walks it. Write no product code here.

## 1. Read before asking
Read the code the change touches, the project's glossary and decision records, and how it is tested today. Ask only what the code cannot answer and what changes the result, at most five at once, each with your recommended answer. A missing goal or user belongs to `roundup` first.

## 2. Spec
Write `.agent/spec/<slug>.md`, one page where possible:
- **Problem** and **Outcome**, in the user's words.
- **Today / After**: for existing code, only the behaviour that changes.
- **Acceptance checks**: numbered, each "when X, then Y", each provable by a command, a test or a thing to look at.
- **Assumptions**: everything you filled in yourself, so the user can strike one.
- **Constraints**: versions, limits, names and data rules, exact values.
- **Not doing**: what is left out on purpose. Ideas that arrive later go here.

## 3. Shape, only for new module boundaries
Trace every part the change touches. Sketch two shapes in a few lines each (types, signatures, who owns each piece of state). Keep the one where callers need to know least, and say why. One agent does this; extra designers need the user's yes.

**Stop. Show the spec and wait for approval.**

## 4. Slice
One task file per slice, `.agent/tasks/<id>.md`:

```
Path: full|small
Builder: <agent>
Blocked by: <ids or none>
Owned paths: <paths>
Goal: <behaviour that works when done>
Accept: <spec check numbers, restated>
Verify: <exact command, and what output means pass>
Stage: <name> | done|skipped | <evidence or reason>
```

- Each slice works end to end and can be shown alone. Prefactor first.
- Small enough for one fresh session that has only this file and the spec.
- A wide rename or retype goes expand, migrate, then remove, so checks stay passing throughout.
- Parallel tasks never share an owned path.

## 5. Check your own plan
Every acceptance check is in some task. Every task has a command that fails today and will pass when done. No "TBD", "handle errors" or "etc.": name the case. Names and types agree across tasks.

**Stop. List title, blocked-by and what each delivers; wait for approval.** Commits, issues and pushes are not part of this skill.
