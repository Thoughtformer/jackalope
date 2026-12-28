---
name: antlers
description: Designs, critiques and polishes user interfaces with a distinct art direction. Use when building or changing any screen, app, site, dashboard or component, when UI looks generic, cluttered, glitchy or unclear, or before shipping UI.
---

# Antlers

Make it distinct, legible, calm, and true to what the product is doing.

## 1. Brief
- Who is looking, where, and the one thing they came to do.
- Three things the user likes and one they dislike. Ask; do not guess.
- Write every layout instruction the user gave as a numbered checklist, in their words. It is the spec.
- Existing UI: read its tokens and screens first. Refine by default; redesign only when asked.

## 2. Direction
Run `uiux-recall` first: earlier decisions are the starting point, not a house style.
Read [directions.md](references/directions.md). Propose two or three directions that differ in structure and type, not just color, each with a named subject from the product's own world. Show them as quick mockups. The user picks.
Record in `DESIGN.md`: direction, color tokens, type scale, spacing step, radii, motion, what this design never does.

## 3. Build
Read [lessons.md](references/lessons.md). Every color, font and space comes from a token. Real content in every view. Use `frontend-design` (sites) or `interface-design` (tools) if installed.

## 4. Prove it
Read [checks.md](references/checks.md). Screenshot the running UI and look at the pictures; code that reads correctly often renders wrong. Test with worst-case data.

## 5. Critique
A different agent, or a fresh session, scores design coherence, originality, craft and usability from screenshots, each 1-5 with evidence. Weight coherence and originality highest; any score under 3 fails. Tick the step 1 checklist line by line.
At most 3 rounds, then show the user the best round, which may not be the last.
When the user accepts, have `uiux-improve` record what made it better.

## Done
Every checklist line met, every check passed or named as not met, screenshots shown to the user.
