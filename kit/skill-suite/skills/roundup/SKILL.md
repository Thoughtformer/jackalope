---
name: roundup
description: Asks the questions that decide whether a build succeeds, in rounds, each with a recommended answer. Use before writing a spec or design, or when a request is missing who, why, scope or success.
---

# Roundup

## Rules
- Look up facts yourself (files, docs, history). Ask only for decisions.
- Ask a question only when different answers would build different things. Otherwise assume, and list the assumption.
- Ask in rounds: every question whose prerequisites are settled, at most 5, numbered, each with your recommended answer worded so "yes" accepts it.
- Offer concrete choices with what each costs. Plain words.
- If the `grilling` skill is available, run its interview using the coverage below.

## Coverage
Mark each settled, assumed or not relevant:
users and their job; success measure; in scope and **not** in scope; main flows; what happens when things fail; data, privacy and security; platforms and devices; look, feel and liked references; accessibility; integrations; money and running cost; deadline; who maintains it and how it ships.

## Done
Every line is marked, and no open answer would change what gets built. Write `.agent/decisions.md` (decision, choice, reason) and the assumptions. Wait for the user to confirm before acting on it.
