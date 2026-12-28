# Recommended workflow: <change name>

One skill per step. Skip a step only by writing why. `/jackalope:name` in Claude Code, `$name` in Codex, `/name` elsewhere; Matt Pocock's are `/mattpocock-skills:name` and pstack's `/pstack:name` in Claude Code.

| Step | Skill | Done when | Notes for this change |
|---|---|---|---|
| Where am I | `trailhead` | one next step is named | |
| New idea only | `kindling` | one-page brief, with what you will not build | |
| Goal and scope | `roundup` (with Pocock `grilling`) | who, why, scope and success are written | |
| Missing fact | `tracker` (outside docs: Pocock `research`) | answer with sources | |
| One open design question | Pocock `prototype` | decided, prototype thrown away | |
| Spec and tasks | `blaze` | you approved the spec, then the tasks | |
| Anything people see | `uiux-recall`, then `antlers` | a direction you picked | |
| Build | Pocock `tdd` (hard bug: `diagnosing-bugs`) | tests pass | |
| Prove it | the task's exercise command | the real product did it | |
| Review | `showdown` (a second agent on a team) | no proven finding left | |
| Ship | Pocock `pr` | merged | |
| Learn | `campfire`; `uiux-improve` for design | a check or rule, if one is earned | |

## Only when the risk is worth the cost (you type these)
- Several designs should compete: pstack `arena`.
- A risky change should be attacked by other models: pstack `interrogate`.
- "What else could this break?": pstack `blast-radius`.

## Who does what
| | One agent | Team |
|---|---|---|
| Plan (`roundup`, `blaze`) | the agent | Planner |
| Facts (`tracker`, `research`) | the agent | Explorer |
| Build (`tdd`) | the agent | Builder |
| Review (`showdown`) | a fresh session, marked self-review | Reviewer from another maker |
| Git, gate, `campfire` | the agent | Planner / Orchestrator |

## Do not combine
pstack `poteto-mode`, `swarm`, `software-factory` and Pocock `implement-spec` run their own teams. Use one of those, or this table with Jackalope orchestration, not both.

## Worked example: show context use on an agent's terminal header
1. `trailhead`: existing app, small change.
2. `roundup`: who reads it, when it turns amber, which agents, is compacting in scope?
3. `tracker`: how each agent reports its context, and where the usage bars are drawn.
4. `blaze`: today nothing; after `ctx 63%`; a user's own status line stays unchanged; verify with `node --test test/context-meter.test.mjs`. Tasks: read the figure, start agents with it, draw it, test it.
5. `uiux-recall`, `antlers`: a short label in the header, not a second usage bar.
6. `tdd`: first failing test is "another status line is never replaced".
7. Run the verify command, then look at a real pane.
8. `showdown` against the spec.
9. `pr`, then `campfire` if a check was missing.
