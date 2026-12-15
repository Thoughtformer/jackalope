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

## Documented Non-Interactive Agent Commands and Capability Mapping

Before each run, the harness writes the full task prompt to `.benchmark/TASK.md` inside the throwaway worktree (excluded from git diff metrics via `.gitignore` and path filters) and delivers it using each agent's verified-working mechanism:
- **Claude Code & Codex:** full formatted task prompt on **stdin** (`.benchmark/TASK.md` is also written, but neither agent depends on reading it).
- **Antigravity (`agy`):** short prompt attached directly to `--print="Follow the instructions in .benchmark/TASK.md and then stop."` so `--print` reads `.benchmark/TASK.md`.

The fixture also seeds a minimal single-turn `AGENTS.md` so personal plan-first instructions never cause an agent to stop after writing a plan file.

Target capability sets:
- **Write tasks (`workspace-write`):** read files, edit files inside the throwaway worktree, and run only `node --test ...` (no network, no other shell commands).
- **Read-only tasks (`read-only`):** read files only (no edits, no shell commands).

Bypass flags (`--bare`, `--dangerously-skip-permissions`, `--dangerously-bypass-approvals-and-sandbox`) are never used, and credential files are never read.

| Agent | Read-only command | Workspace-write command | Prompt delivery | Capability gap (`capabilityGap`) |
|---|---|---|---|---|
| **Claude Code** (`claude-code`) | `claude --print --output-format json --safe-mode --no-session-persistence --permission-mode plan --permission-prompts none --tools Read,Glob,Grep --allowedTools Read,Glob,Grep` | `claude --print --output-format json --safe-mode --no-session-persistence --permission-mode acceptEdits --permission-prompts none --tools Read,Edit,Write,Glob,Grep,Bash --allowedTools "Read,Edit,Write,Glob,Grep,Bash(node --test *)"` | `stdin` | None (`Matched`) |
| **Codex** (`codex`) | `codex exec --sandbox read-only --ephemeral --ignore-rules -c "developer_instructions=..." --json -` | `codex exec --sandbox workspace-write --ephemeral --ignore-rules -c "developer_instructions=..." --json -` | `stdin` | Write: permits general local shell commands inside workspace; Read-only: permits read-only shell commands (`Not like-for-like`) |
| **Antigravity** (`antigravity`) | `agy --output-format json --mode plan --sandbox --disable-slash-commands --print="<short-prompt>"` | `agy --output-format json --mode accept-edits --sandbox --disable-slash-commands --print="<short-prompt>"` | `--print=` + `.benchmark/TASK.md` | Write: no documented per-command tool allowlist flag (`Not like-for-like`); Read-only: none (`Matched`) |

Whenever an agent has a non-null `capabilityGap`, `results.jsonl` records it and `ratings-proposal.md` flags those rows as **Not like-for-like** with a Capability Gaps legend instead of silently comparing unequal setups. Inspect exact final arguments before spending any quota with `--dry-run`.

### Preflight Gate and Invalid Runs

Before running any benchmark task, `run.mjs` runs a **preflight check** for each selected agent using the exact same command builder and prompt delivery path as real runs:
- **Write check** (for agents with write tasks): creates `preflight.txt` containing `PREFLIGHT_OK` and replies `PREFLIGHT_OK`.
- **Read check** (for agents with read-only tasks): reads `preflight-read.txt` and replies its first line (`PREFLIGHT_READ_OK`).

If an agent fails preflight (non-zero exit, timeout, usage/argument error, policy block, missing output, or missing file), it is **skipped for the whole run** with its stderr printed clearly, while remaining agents continue. If no agent passes preflight, the runner exits non-zero without running any tasks.

Any real task run that exits non-zero in under 2 seconds or outputs a CLI usage/argument error or sandbox policy/read-only block is recorded as `invalid: harness error` in `results.jsonl`, **excluded from ratings**, and listed under **Invalid Runs (Excluded from Ratings)** in `ratings-proposal.md`.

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

1. **Judge rotation (default / `--judge auto`):**
   ```sh
   node scripts/benchmark/score.mjs output/benchmark/<run-id>
   ```
   (If `<run-id>` is omitted, `score.mjs` auto-detects the latest folder under `output/benchmark/` that contains `results.jsonl`.)
   - Builds `scoring-packet.json` (random `Candidate-*` labels, agent names/tells stripped, acceptance-neutral task description + rubric) and `blind-key.json` (author + contributing judges, never shown to any judge).
   - Runs a lightweight read-only preflight for each available agent (`claude-code`, `codex`, `antigravity`); if an agent fails preflight or is unavailable, rotation continues with the rest.
   - Scores every candidate blind with **every available agent that did NOT author it** (up to 2 judges per candidate) through the same read-only command builder and delivery path in `agents.mjs` (in a fresh `git init` temp folder so Codex read-only sandbox trusts it).
   - Parses a single JSON object containing integer `0–5` rubric item scores and a one-line `reason`, averages across judges, and retries once on failed/unparsable output before excluding that judge for that candidate (excluded judges and single-judge cells are noted in `ratings-proposal.md`).
   - Prints progress (`Scoring candidate N of M`) while scoring.
2. **Single-judge mode (`--judge <agent>`):**
   ```sh
   node scripts/benchmark/score.mjs output/benchmark/<run-id> --judge codex
   ```
   Scores only the candidates that `<agent>` did **not** author (skips own candidates and reports how many were skipped; never self-scores).
3. **Manual scoring (`--manual`):**
   ```sh
   node scripts/benchmark/score.mjs output/benchmark/<run-id> --manual
   ```
   Prepares `scoring-packet.json`, `blind-key.json`, and `manual-scoring-sheet.md` without calling any judge CLI.

## Proposing and Applying Ratings

Generate the summary table and proposed `allocation.toml` diff:

```sh
node scripts/benchmark/report.mjs output/benchmark/<run-id>
```

(If `<run-id>` is omitted, `report.mjs` auto-detects the latest folder under `output/benchmark/` that contains `results.jsonl`.)

This writes:
- `output/benchmark/<run-id>/ratings-proposal.md` — plain **Summary** at the top (e.g. `claude-code review: TOP -> STRONG (n=4, rubric 4.5)` or `No changes: all cells provisional`), per-task-type and per-agent **Pass rate** and **Acceptance score** columns, median wall time, median diff size, median rubric score (marking `(1 judge)` cells), `n`, proposed tier, **Task Type to Rating Key Mapping**, **Excluded Judges**, **Invalid Runs (Excluded from Ratings)**, and **Timed-Out Runs**.
- `output/benchmark/<run-id>/allocation-ratings.diff` — real unified diff with 2 lines of context showing **only** changed rating lines (empty when nothing qualifies).

### Rating rule

- **Graded vs. binary pass rate:** graded tasks (`code-review`, `explain-code`, and any task with a fractional `acceptanceScore`) use the mean `acceptanceScore` as `passRate`; other tasks use binary `acceptancePassed`. Both **Pass rate** and **Acceptance score** columns are shown.
- `composite = 0.7 * passRate + 0.3 * (rubricScore / 5)` (or `passRate` when no rubric applies).
- `>= 0.85` → `TOP`, `>= 0.70` → `STRONG`, `>= 0.50` → `FAIR`, else `WEAK`.
- Ties break by median wall time.
- **Provisional rule:** any cell with `n < 3` is marked **provisional**, is **never** promoted to `TOP` (capped at `STRONG`), and is **never** included in `allocation-ratings.diff` or written by `--apply`.

### Applying to `allocation.toml`

`report.mjs` never modifies `allocation.toml` by default. To apply a proposal:

```sh
node scripts/benchmark/report.mjs output/benchmark/<run-id> --apply
```

It edits **only** the qualifying non-provisional rating values in place inside your existing `allocation.toml` (preserving all comments, blank lines, ordering, and inline-table formatting byte-for-byte), prompts for explicit `"yes"` confirmation on the terminal, writes a timestamped backup via Jackalope's atomic allocation writer, and prints the backup path. You can undo at any time with **Restore previous** in **Accounts → CLI providers → Advanced: task routing (optional)**.
