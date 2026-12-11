# ROUTING.md
For the mux tool and the owner. Agents never load this file (it would cost context). The TOML block is the machine-readable config; everything else explains it.

## Principles
1. Escalate only when it is expected to cost less than more attempts at the cheaper tier.
2. Never retry cold. Every retry or escalation starts from the failure report.
3. One retry per tier at most.
4. Parallel and swarm are off by default and need an explicit envelope flag.
5. Prefer the engine with quota headroom; switch engines instead of waiting.
6. Measure everything (ledger). Replace these defaults with your own numbers.

## Expected cost to success
For a task type and tier, over the last `ledger_window` rows:
  ECS(tier) = median(cost_units) / max(success_rate, 0.2)
Escalate now (skip the retry) when ECS(next tier) < ECS(current tier). With fewer than `min_ledger_rows` rows, use the static rules instead: retry once at the same tier with the failure report, then escalate.

cost_units = quota_delta_percent if known, else (turns + tool_calls/2 + minutes/2) * engine weight.

## Swarm criteria (all must hold)
- 3 or more independent subtasks on disjoint files
- one machine-checkable verify command
- Neon (high) coordinates; Hydrogen workers; Neon verifier
Never for Fix, Explore, or single-file work.

## Review before merge (Level 4)
Send a review packet to the Claude reviewer before merging changes touching `review_required.path_globs`, or after any architectural change.

```toml
[defaults]
retry_per_tier = 1
cold_retry = false
escalation_requires = "failure_report"
auto_escalate = false          # false = ask the human (one keypress) with the cost numbers
parallel = false
swarm = false
ledger_window = 20
min_ledger_rows = 5
packet_max_chars = 12000
cost_unit_weights = { codex = 1.0, agy = 1.0 }   # tune from the ledger

[caps]                          # per task type; halt and ask when hit
Build   = { max_turns = 30, max_tool_calls = 80, max_minutes = 30 }
Fix     = { max_turns = 15, max_tool_calls = 40, max_minutes = 15 }
Explore = { max_turns = 20, max_tool_calls = 50, max_minutes = 20 }
Review  = { max_turns = 5,  max_tool_calls = 15, max_minutes = 10 }

# Any agent with an executable headless adapter (codex and agy built in).
# Account caps match the account provider id to the engine id.
[engines.codex]
cmd = "codex"                   # flags: -m <model>, -c model_reasoning_effort="<effort>"
tiers = [
  { name = "sol-medium",  model = "gpt-6.2-sol",   effort = "medium" },
  { name = "sol-high",    model = "gpt-6.2-sol",   effort = "high" },
  { name = "astra-high",  model = "gpt-6.2-astra", effort = "high" },
]

[engines.agy]
cmd = "agy"                     # flags: --model <model>, --effort <low|medium|high|xhigh|max>
tiers = [
  { name = "hydrogen",    model = "gemini-4-hydrogen-medium" },
  { name = "neon-medium", model = "gemini-4-neon-medium" },
  { name = "neon-high",   model = "gemini-4-neon-high" },
  { name = "neon-xhigh",  model = "gemini-4-neon-xhigh" },
]

[routes]                        # first = default engine:tier, second = overflow engine
Build   = ["codex:sol-medium", "agy:neon-medium"]
Fix     = ["codex:sol-medium", "agy:neon-medium"]
Explore = ["agy:neon-medium",  "codex:sol-medium"]
Review  = ["chat:claude-reviewer", "agy:neon-medium"]

[pre_route]                     # skip straight here when the signal is detected
trivial       = "agy:hydrogen"
architectural = "agy:neon-high"
hardest_bug   = "codex:astra-high"

[swarm]
min_independent_subtasks = 3
requires_verify_command = true
coordinator = "agy:neon-high"
worker_tier = "hydrogen"

[review_required]
path_globs = ["**/auth/**", "**/payment*/**", "**/migrations/**", "**/*delete*/**"]
```
