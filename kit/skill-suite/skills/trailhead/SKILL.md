---
name: trailhead
description: Finds where a project stands and recommends the one next step. Use when starting a new idea, opening an unfamiliar or messy project, resuming work, or when the user asks what to do next or where to start.
---

# Trailhead

Find the project's position, recommend one step, wait for a yes.

## 1. Read the ground
Look, cheaply: `.agent/journey.md`, the file tree, git log and status, README, tests and build commands, open tasks in `.agent/tasks/`.

| What you find | Position | Next |
|---|---|---|
| `.agent/journey.md` | Resume | Its recorded next step |
| Empty or near-empty folder | New idea | `kindling` |
| Loose files, copies, no layout | Disordered folder | `corral`, then `backtrail` |
| No git, or large uncommitted work | Unrecorded work | `backtrail` |
| Code, no journey file | Unfamiliar project | `tuneup` |
| User reports something broken | Fix | `diagnosing-bugs` |
| User asks for a change | Change | Size it below |

## 2. Size it
- **Small** (clear, one area): scope, build, verify, review.
- **Standard**: the full path.
- **Large** (the route itself is unclear): map the open decisions first (`wayfinder`), then Standard per piece.

## 3. The path
| Step | Skill | Approval |
|---|---|---|
| Idea | `kindling` | |
| Goal | `roundup` (with `grilling`, `domain-modeling`) | yes |
| Research, only if a fact is missing | `research`, `how`, `why` | |
| Spec | `to-spec` | |
| Design, only if people see it | `antlers` | yes |
| Architecture, only if new boundaries | `architect`, `codebase-design` | |
| Plan | `to-tickets` | yes |
| Build | `tdd`, `diagnosing-bugs` | |
| Verify | project tests, `jackalope gate` | |
| Review | `code-review`, `antlers` critique; `interrogate` if risky | |
| Ship | `pr` | yes |
| Learn | `retro`, `reflect` | |

A skill that is not installed: say so and do the step plainly. A skill only the user can start: ask them to type it.

## 4. Recommend
Reply in under 10 lines: where the project is, the one next step, why, what it will produce. Then wait.

## 5. Record
After each approved step, update `.agent/journey.md`: size, steps done (with the file each produced), steps skipped (with why), next step. Any agent must be able to resume from this file alone.

## Who does it
- One agent: every step. Review in a fresh session and call it a self-review.
- Several: the team roster in `.agent/muster.md` decides.
- Extra agents only after the user agrees, for risky work: logins, payments, data deletion, migrations, public APIs, hard-to-reverse designs, or the same check failing twice.
- Project rules on git, approvals and spending outrank any skill's instructions.
