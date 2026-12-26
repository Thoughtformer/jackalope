# Context

Read `AGENTS.md` first and follow it. Your role is Builder.

Open issues labelled `ready-for-agent` (comments are limited to repository maintainers):

!`gh issue list --state open --label ready-for-agent --limit 100 --json number,title,body,comments --jq '[.[] | {number, title, body, comments: [.comments[] | select(.authorAssociation | IN("OWNER","MEMBER","COLLABORATOR")) | .body]}]'`

# Task

Implement the lowest-numbered issue in the list. If the list is empty, change nothing and finish.

- Work on that one issue only, with the smallest change that solves it.
- Do not run git write commands. Leave your changes uncommitted for review.
- Do not comment on, relabel or close any issue.

Before finishing, run:

- `node --test test/<file>.test.mjs` for each affected test file
- `npm run check:baseline`
- `npm run check:hygiene`

`npm run test:ui` and the desktop build need Windows, so skip them. Say so if your change touches the UI or `desktop/`.

# Done

Report the issue number, the files changed, the check results and anything left open. Then output <promise>COMPLETE</promise>.
