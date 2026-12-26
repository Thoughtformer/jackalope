---
name: tuneup
description: Assesses and cleans up an existing or messy project safely, with before and after proof. Use when taking over a codebase, when a project feels tangled or fragile, or when the user asks to audit, tidy, refactor or strengthen it.
---

# Tuneup

Change nothing until step 5.

## 1. Baseline
Run what already exists (tests, build, lint) and record results, size and what cannot run. Write `.agent/checkup.md`.

## 2. Map
Observe it running, then read tests, then trace code from the entry points. Note what it does, the main parts, and why odd parts exist (`how`, `why`).

## 3. Find the hot spots
Rank files by how often they change times how hard they are to follow (`git log` counts and size). Add risks: secrets, data loss, security, missing backups.

## 4. Rank
At most 8 findings, each with evidence (file and line), cost of leaving it, effort, payoff. Include `improve-codebase-architecture` results if available. The user picks.

## 5. Pin, then change
For each pick: write tests that record what the code does **now**, quirks included. Then small reversible steps, removing before adding, keeping the project working after each. Replace large parts gradually behind a stable edge, not in one rewrite.
Behavior changes and bug fixes are separate steps the user approves.

## 6. Compare and guard
Re-run the baseline; show before and after. Turn each repeated mistake into a test, lint rule or check.
Done when every picked finding is fixed or reported as not fixed, with the comparison shown.
