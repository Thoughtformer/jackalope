# Jackalope skill suite

| Skill | Call it for | Claude Code | Codex | Antigravity, Grok |
|---|---|---|---|---|
| trailhead | Where do I start, what's next | `/jackalope:trailhead` | `$trailhead` | `/trailhead` |
| kindling | Shape a new idea | `/jackalope:kindling` | `$kindling` | `/kindling` |
| roundup | Ask me the right questions | `/jackalope:roundup` | `$roundup` | `/roundup` |
| antlers | UI/UX design and review | `/jackalope:antlers` | `$antlers` | `/antlers` |
| tuneup | Clean up an existing project | `/jackalope:tuneup` | `$tuneup` | `/tuneup` |
| corral | Organize a messy folder before git | `/jackalope:corral` | `$corral` | `/corral` |
| backtrail | Build honest git history for existing work | `/jackalope:backtrail` | `$backtrail` | `/backtrail` |
| blaze | Spec and ordered tasks after the goal is clear | `/jackalope:blaze` | `$blaze` | `/blaze` |
| tracker | How code works, or why, with evidence | `/jackalope:tracker` | `$tracker` | `/tracker` |
| showdown | Review that proves its findings | `/jackalope:showdown` | `$showdown` | `/showdown` |
| campfire | Turn repeated mistakes into checks | `/jackalope:campfire` | `$campfire` | `/campfire` |
| lean-execution | Do exactly the task, no extras | `/jackalope:lean-execution` | `$lean-execution` | `/lean-execution` |
| scout | Which model or agent should do which job | `/jackalope:scout` | `$scout` | `/scout` |
| t3l | Get every agent to carry on after a restart | `/jackalope:t3l` | `$t3l` | `/t3l` |
| almanac | What has made orchestration better or worse | `/jackalope:almanac` | `$almanac` | `/almanac` |
| uiux-recall | Design with what worked in earlier projects | `/jackalope:uiux-recall` | `$uiux-recall` | `/uiux-recall` |
| uiux-improve | Catalog the design decisions that made things better | `/jackalope:uiux-improve` | `$uiux-improve` | `/uiux-improve` |

In any agent you can also just ask in words ("run trailhead"). Local models run through Codex. MIT.

Ideas drawn from, in our own words: Shape Up (appetite, no-gos), Feathers (tests that pin current behaviour), Nielsen Norman usability heuristics, WCAG 2.2, Anthropic's skill and frontend-harness guidance, obra/superpowers, addyosmani/agent-skills, phuryn/pm-skills.

blaze, tracker, showdown and campfire are adapted from ideas in [mattpocock/skills](https://github.com/mattpocock/skills) (MIT, © Matt Pocock: to-spec, to-tickets, code-review, retro) and [pstack](https://github.com/cursor/plugins/tree/main/pstack) (MIT, © Lauren Tan: architect, how, why, prove-it-works, encode-lessons-in-structure). The originals stay available in their own packs.

Install: `claude plugin marketplace add <this folder>` then `claude plugin install jackalope@jackalope`; Codex: `codex plugin marketplace add` / `codex plugin add jackalope@jackalope`; Antigravity: `agy plugin install <this folder>`; Gemini: `gemini skills install <this folder> --path skills`; Grok: `grok plugin install <this folder> --trust` (untested).
