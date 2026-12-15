# Measuring Your Agents (Benchmark Harness)

Jackalope ships a repeatable, zero-dependency benchmark harness so you can measure **Claude Code**, **Codex**, and **Antigravity** on real coding tasks and replace provisional routing ratings with measured ones.

Results are written to `output/benchmark/<run-id>/` (git-ignored) and are never committed to the repository.

## Layout

| Path | Purpose |
|---|---|
| `scripts/benchmark/run.mjs` | Main runner CLI (`--dry-run`, `--resume`, timeouts, budget & usage caps) |
| `scripts/benchmark/agents.mjs` | Documented non-interactive command builders, CLI metric parsing, log redaction |
| `scripts/benchmark/score.mjs` | Blind scoring packet builder (`scoring-packet.json`, `manual-scoring-sheet.md`) and non-author judge runner |
| `scripts/benchmark/report.mjs` | Aggregation table, `ratings-proposal.md`, `allocation-ratings.diff`, and confirmation-gated `--apply` |
| `kit/benchmark/fixture.mjs` | Deterministic zero-dependency Node fixture generator (fresh git repo per run) |
| `kit/benchmark/acceptance.mjs` | Hidden acceptance checks run outside the agent worktree |
| `kit/benchmark/tasks.json` | 16 built-in tasks (8 task types × 2 variants) |
| `kit/benchmark/rubrics/*.md` | 1–5 rubrics for subjective tasks (`code-review`, `explain-code`, `docs`, `refactor`) |
| `kit/benchmark/custom-tasks.example.json` | Example format for your own tasks (always copied to a throwaway folder, never run in place) |

## Task Types and Variants

Every built-in task runs in a fresh, deterministic temp copy of a zero-dependency Node project (`node:test`) with its own `git init` commit. Hidden acceptance tests live in `kit/benchmark/acceptance.mjs` and are never placed inside the agent's workspace.

| Task type | Variants | Mode | Verification |
|---|---|---|---|
| `bug-fix` | `v1`, `v2` | `workspace-write` | Hidden `node:test` acceptance suite (off-by-one / null edge case) |
| `feature-with-tests` | `v1`, `v2` | `workspace-write` | Hidden `node:test` acceptance suite for specified function behavior |
| `refactor` | `v1`, `v2` | `workspace-write` | Hidden `node:test` suite + blind rubric (`kit/benchmark/rubrics/refactor.md`) |
| `write-tests` | `v1`, `v2` | `workspace-write` | `node --test --experimental-test-coverage` line coverage threshold |
| `explain-code` | `v1`, `v2` | `read-only` | 5-question answer key + blind rubric (`kit/benchmark/rubrics/explain-code.md`) |
| `code-review` | `v1`, `v2` | `read-only` | 5 planted issues precision/recall + blind rubric (`kit/benchmark/rubrics/code-review.md`) |
| `docs` | `v1`, `v2` | `workspace-write` | Checklist verification + blind rubric (`kit/benchmark/rubrics/docs.md`) |
| `debug-failing-test` | `v1`, `v2` | `workspace-write` | Hidden `node:test` suite for non-obvious seeded test failure |

### Custom tasks

Pass `--custom-tasks <path>` pointing to a JSON file shaped like `kit/benchmark/custom-tasks.example.json`. Each custom task specifies a `sourceDir`, `prompt`, and `verifyCommand`. The harness copies `sourceDir` into a fresh throwaway temp directory (skipping `.git` and `node_modules`) and never modifies your original folder.

## Documented Non-Interactive Agent Commands

Each agent runs one task at a time inside its own throwaway copy using its documented non-interactive mode and the least permissive documented setting needed for the task. Bypass flags (`--bare`, `--dangerously-skip-permissions`) are never used, and credential files are never read.

| Agent | Read-only command | Workspace-write command | Prompt delivery |
|---|---|---|---|
| **Claude Code** (`claude-code`) | `claude --print --output-format json --permission-mode plan` | `claude --print --output-format json --permission-mode acceptEdits` | `stdin` |
| **Codex** (`codex`) | `codex exec --sandbox read-only --json -` | `codex exec --sandbox workspace-write --json -` | `stdin` |
| **Antigravity** (`antigravity`) | `agy --print --output-format json --mode plan --sandbox` | `agy --print --output-format json --mode accept-edits --sandbox` | `stdin` |

Inspect the exact commands before spending any quota with `--dry-run`.

## Safety Limits

- **`--max-minutes-per-task <n>`** (default `10`): hard wall-clock timeout per task. On timeout, the harness kills the entire process tree (`taskkill /PID <pid> /T /F` on Windows, `windowsHide: true`).
- **`--budget-minutes <n>`**: total wall-clock cap for the whole run. Stops cleanly before starting a new task once reached.
- **`--min-usage-left <pct>`** (default `15`): skips an agent if its remaining usage is below the threshold. Reads only Jackalope's local `~/.mux/claude-rate-limits.json` snapshot when present—never credential files.
- **`--dry-run`**: prints every planned task and exact command line without launching any agent.
- **`--resume <run-id>`**: skips `(taskId, round, agent)` runs already recorded in `output/benchmark/<run-id>/results.jsonl`.
- **Redacted logs**: `%USERPROFILE%` paths and token-shaped strings are redacted before writing logs under `output/benchmark/<run-id>/logs/`. Tokens and cost are recorded only when reported in the CLI's own JSON output (otherwise `null`, never estimated).

## Recommended First Run

Start with a `--dry-run` preview, then run a small bounded slice (2 task types, 1 variant, 1 round, 30-minute total budget; typical wall time **10–20 minutes**):

```sh
# 1. Preview exact commands without running any agent
node scripts/benchmark/run.mjs --agents claude-code,codex,antigravity --types bug-fix,code-review --variants v1 --rounds 1 --budget-minutes 30 --dry-run

# 2. Run the bounded first slice
node scripts/benchmark/run.mjs --agents claude-code,codex,antigravity --types bug-fix,code-review --variants v1 --rounds 1 --budget-minutes 30
```

To build non-provisional ratings (`n >= 3` per cell), run at least 2 variants × 2 rounds (`n = 4`) across the task types you care about, using `--resume <run-id>` across sessions if needed.

## Blind Scoring (Subjective Tasks)

For `code-review`, `explain-code`, `docs`, and `refactor`:

1. Prepare an anonymized packet (random `Candidate-*` labels, agent names and tells stripped):
   ```sh
   node scripts/benchmark/score.mjs output/benchmark/<run-id>
   ```
   This writes `scoring-packet.json`, `blind-key.json`, and `manual-scoring-sheet.md`.
2. Score either:
   - **Manually:** fill in `manual-scoring-sheet.md` and save `scores.json`, or
   - **With a non-author judge agent:**
     ```sh
     node scripts/benchmark/score.mjs output/benchmark/<run-id> --judge claude-code
     ```
     The scorer **refuses** if the judge authored any candidate in the packet (an agent never scores its own output).

## Proposing and Applying Ratings

Generate the summary table and proposed `allocation.toml` diff:

```sh
node scripts/benchmark/report.mjs output/benchmark/<run-id>
```

This writes:
- `output/benchmark/<run-id>/ratings-proposal.md` — per-task-type and per-agent pass rate, median wall time, median diff size, median rubric score, `n`, and proposed tier.
- `output/benchmark/<run-id>/allocation-ratings.diff` — line diff against your current `allocation.toml` (formatted with inline tables and bare keys compatible with Jackalope's TOML parser).

### Rating rule

- `composite = 0.7 * passRate + 0.3 * (rubricScore / 5)` (or `passRate` when no rubric applies).
- `>= 0.85` → `TOP`, `>= 0.70` → `STRONG`, `>= 0.50` → `FAIR`, else `WEAK`.
- Ties break by median wall time.
- **Provisional rule:** any cell with `n < 3` is marked **provisional** and is **never** promoted to `TOP` (capped at `STRONG`).

### Applying to `allocation.toml`

`report.mjs` never modifies `allocation.toml` by default. To apply a proposal:

```sh
node scripts/benchmark/report.mjs output/benchmark/<run-id> --apply
```

It prompts for explicit `"yes"` confirmation on the terminal, writes a timestamped backup via Jackalope's atomic allocation writer, and prints the backup path. You can undo at any time with **Restore previous** in **Accounts → CLI providers → Advanced: task routing (optional)**.
