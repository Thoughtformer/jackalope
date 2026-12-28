---
name: scout
description: Refreshes what Jackalope knows about each agent and model from a fixed list of trusted sources, then proposes changes to team roles, task routing and model suggestions. Use after a new model or agent appears, when ratings are over 60 days old, before a release, or when asked which model or agent should do a job.
---

# Scout

Same sources, read the same way. Propose; the user decides.

## 1. Collect
Read [sources.json](references/sources.json). Run `node scripts/collect.mjs` from this skill's folder for the scores. Read the other sources by hand. Record for each: reachable or not, and the date of its newest data. Never fill a gap from memory.

## 2. Verify
Every figure comes from a raw file or a page you opened. Every quote is copied exactly and checked against its page (`scripts/check-sources.mjs` in the Jackalope repository, where present). Drop what fails. Ask a model from a different maker to challenge any change to who leads or reviews.

## 3. Compare
For each model the user has connected, against the one now used for that job:
- **Costs more:** suggest only with level A data for both models on that kind of work, and a gap larger than both margins.
- **Costs less:** suggest when the score is not measurably worse.
- **No data:** say so and suggest nothing. A maker's page may place a newly connected agent in a first role, labelled as the maker's claim.
- **The user's own results** on their projects count, and outrank a benchmark for the same job.
State how the test differs from the user's setting (effort, subscription plan). Score, cost and time are shown side by side.

## 4. Propose
A short table: change, current, proposed, evidence, source date. Include source trust changes under the rules in sources.json. **Stop and wait.** Apply only what is approved.

## 5. Record
Update the ratings file with its date, and append one line per change to `CHANGES.md` beside it: what changed, why, which source. Revisit earlier changes that real use has contradicted.
