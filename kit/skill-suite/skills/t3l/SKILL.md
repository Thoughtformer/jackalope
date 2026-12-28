---
name: t3l
description: "Toe the line: get every connected agent in this project to carry on where it left off, after a restart, a reboot, a usage reset or a pause. Use when the user says t3l, toe the line, or asks to resume or continue all agents."
---

# t3l (toe the line)

Needs the [Jackalope](https://github.com/Thoughtformer/jackalope) app, whose `hc` command reads and writes the agent terminals. Run from the project folder, in the Orchestrator's terminal.

1. **Plan:** `node "<this skill's folder>/t3l.mjs"`. It names one action per agent: `resume` (pane is back at a shell), `continue` (agent is idle), or `skip` with the reason.
2. **Act:** the same command with `--go`. It resumes, waits, looks again, then sends the carry-on message.
3. **Confirm** with `hc read <pane>` for each agent that was sent something.
4. **Your own turn:** reread `.agent/checkpoint.md` and continue your work.
5. **Report** to the user: who is continuing, who is skipped and why, and any `NEEDS PANE: <agent>` (the user opens it, then run again).

Never press a key on a permission, trust, purchase or model-switch prompt, never use `hc send --force`, and never start an agent with `hc run --bg`. A skipped agent stays skipped until the user acts.
