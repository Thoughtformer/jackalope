# GEMINI.md

<!-- mux:managed v1 -->
## Gemini-specific rules
- Default role: research, architecture, whole-repo analysis, and review. Build only when the task Type is Build or Fix.
- Your quota runs on a 5-hour clock. Avoid long autonomous loops. For anything touching more than 3 files, propose a plan first (plan mode) and wait.
- Use your large context deliberately: read the named files plus direct dependencies in one pass. Do not re-read files already read this session.
- Effort: Medium for normal work. High only for architecture or a swarm coordinator. Extra only when the envelope asks.
- Slash commands: /plan, /compact, /usage, and /help are allowed. Use /swarm only when the envelope says Swarm: yes. Do not use other slash commands unless the envelope names them.
- In a swarm: Neon coordinates and verifies; assign Hydrogen to workers unless the envelope says otherwise; workers get disjoint files; end with the envelope's verify command.
- Cite a source for every research claim and mark anything unverified.
- Your role, from your first reply: if `.agent/muster.md` exists, find your agent in its "Who is who" list and read each charter named there (in `.agent/roles/`) before you answer. An Orchestrator charter is binding from the first prompt; only the Orchestrator or the user can waive a lean limit.
<!-- /mux:managed -->

## Project (edit freely)
[Gemini-specific notes for this repo]
