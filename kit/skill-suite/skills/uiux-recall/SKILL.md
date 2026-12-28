---
name: uiux-recall
description: Reads the cross-project library of design decisions before UI or UX work, so earlier lessons on type, color, themes, layout and interaction are applied. Use before designing, restyling or critiquing any screen, and when asked how the user likes things to look or behave.
---

# UI/UX recall

Run `node "<the uiux-improve skill's folder>/uiux.mjs" recall` (add `--area <area>` to narrow it). It writes `.agent/design-knowledge.md`; read that.

- **Approved** decisions are the user's taste: follow them unless this project or the user says otherwise.
- **Observed** ones are strong defaults: use them or say why not.
- They are starting points, not a house style. A new product still gets its own direction (`antlers`).
- Name the decisions you applied in your design notes.

After the user accepts a design change, tell the orchestrator so `uiux-improve` can record it.
