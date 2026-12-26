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
| lean-execution | Do exactly the task, no extras | `/jackalope:lean-execution` | `$lean-execution` | `/lean-execution` |

In any agent you can also just ask in words ("run trailhead"). Local models run through Codex. MIT.

Ideas drawn from, in our own words: Shape Up (appetite, no-gos), Feathers (tests that pin current behaviour), Nielsen Norman usability heuristics, WCAG 2.2, Anthropic's skill and frontend-harness guidance, obra/superpowers, addyosmani/agent-skills, phuryn/pm-skills.

Install: `claude plugin marketplace add <this folder>` then `claude plugin install jackalope@jackalope`; Codex: `codex plugin marketplace add` / `codex plugin add jackalope@jackalope`; Antigravity: `agy plugin install <this folder>`; Gemini: `gemini skills install <this folder> --path skills`; Grok: `grok plugin install <this folder> --trust` (untested).
