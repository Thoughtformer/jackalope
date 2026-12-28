# Which skill, when

Applies while orchestration is on (with `[team] enabled = false`, ignore this file and use any pack as written).

Call a skill as `/jackalope:name` in Claude Code, `$name` in Codex and local models, `/name` elsewhere. Use only skills you can see; if one is missing, do the step plainly and say so. Project rules on git, approvals and spending outrank any skill.

## The path: Jackalope pack first
| When | Skill |
|---|---|
| Start, resume, "what next?" | `trailhead` |
| New or vague idea | `kindling` |
| Goal, scope or success unclear | `roundup` |
| A fact about the code or its history is missing | `tracker` |
| Goal agreed, needs a spec and tasks | `blaze` |
| Anything people will see (read what worked before, first) | `uiux-recall`, then `antlers` |
| Verified work needs review | `showdown` |
| A new model or agent appeared, or which one should do a job | `scout` |
| Resume the whole team after a restart, reboot or usage reset (orchestrator) | `t3l` |
| Start of a project, and after a task, to learn how to orchestrate better (orchestrator) | `almanac` |
| A design change was accepted, or a project finished (orchestrator) | `uiux-improve` |
| Existing tangled project | `tuneup` |
| Disordered folder, then missing git history | `corral`, then `backtrail` |
| Work accepted, or a mistake repeated | `campfire` |
| The user says "lean on" | `lean-execution` |

## Reach into Matt Pocock's pack for craft we do not duplicate
You may start these yourself: `tdd` (test-first build), `diagnosing-bugs` (hard bug), `prototype` (one design question), `research` (outside docs), `grilling` and `domain-modeling` (during `roundup`), `codebase-design` (module boundaries), `pr` (pull request text), `wizard` (steps only the user can do).

## Suggest, the user starts
| Situation | Suggest |
|---|---|
| Too large or unclear to plan | `wayfinder` |
| Architecture keeps fighting changes | `improve-codebase-architecture` |
| Moving work to another session | `handoff` |
| Hard design where several attempts should compete (costs more) | pstack `arena` |
| High-risk change needing other models to attack it (costs more) | pstack `interrogate` |
| "What could this break?" | pstack `blast-radius` |
| The project has no way to prove it works | pstack `create-verification-skill` |
| Writing reads like filler | pstack `unslop` |

## One skill per step
Ours replaces `to-spec`, `to-tickets`, `code-review`, `retro`, and pstack `architect`, `how`, `why`, `reflect`. Use those originals only when the user asks by name.

`poteto-mode`, `swarm`, `software-factory` and `implement-spec` run their own orchestration. If the user starts one, say once that it will overlap this team and that orchestration can be turned off in Project team.

## Teams
The Orchestrator picks the skill and names it on a `Skill:` line in the task file. Other roles use that one, or the row above that matches their role, and start no others.
