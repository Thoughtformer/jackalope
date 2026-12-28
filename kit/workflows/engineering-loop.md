---
name: "Engineering loop (Align > Spec > Tickets > Build > Verify > Review > Accept > Learn)"
description: "Full path: Align, [Explore], [Prototype+handoff], Spec, Tickets, Build, Verify, Review, Accept, Learn. Small specified path: Scope, Build, Verify, Review, Accept, Learn (skip others with reason)."
format: "jackalope-steps-v2"
version: 4
---
## Steps

```toml
step = { id = "align", name = "Align", description = "Need full path: align, spec, tickets, build, verify, review; small path: scope, build, verify, review. Fix root causes, subtract first, prove it works. Exit: clear intent. Skills: grilling; user-only grill-with-docs, never claimed by agent.", task = "requirements", access = "read-only", requires = [] }
```

```toml
step = { id = "explore", name = "Explore [conditional]", description = "Conditional, else skip with reason. Entry: facts missing about code or its history. Exit: cited findings in .agent/findings.md. Skill: tracker (or user-only pstack how/why if the user prefers).", task = "research", access = "read-only", requires = ["align"] }
```

```toml
step = { id = "prototype", name = "Prototype + handoff [conditional]", description = "Conditional: disposable prototype only if discussion cannot settle a decision (else skip with reason). Entry: question. Exit: evidence + decision. Skills: prototype; user-only handoff is started by user, never claimed by agent.", task = "analysis", access = "read-only", requires = ["explore"] }
```

```toml
step = { id = "spec", name = "Spec", description = "Capture product shape (small path: skip with reason). Exit: user-approved spec. Skill: blaze; new module boundaries: two shapes, pick one, no arena. User-only to-spec or pstack architect only if the user asks.", task = "architecture", access = "read-only", requires = ["prototype"] }
```

```toml
step = { id = "tickets", name = "Tickets", description = "Slice spec into task files. Non-builder checks: acceptance_paths, jackalope gate freeze. exercise_command names the real product check. User approves. Skill: blaze; user-only to-tickets, never claimed by agent.", task = "architecture", access = "read-only", requires = ["spec"] }
```

```toml
step = { id = "build", name = "Build", description = "Implement one unblocked ticket inside owned_paths. Exit: minimal diff + .agent/results/<id>.md (<=15 lines). Declare any stand-in in the result file. Skill: tdd for behavior changes; no git writes.", task = "implementation", access = "workspace", requires = ["tickets"] }
```

```toml
step = { id = "verify", name = "Verify", description = "Run frozen acceptance_paths and exercise_command on the real product. Never accept an undeclared stand-in. Exit: pass/fail counts for the current diff.", task = "testing", access = "read-only", requires = ["build"] }
```

```toml
step = { id = "review", name = "Review", description = "Reviewer uses the user's words, the diff and the repo; result file only after findings. Exit: <=8 or accept. Skill: showdown (or code-review). Solo: --self. Risky: second reviewer of another maker; combine findings, do not vote.", task = "review", access = "read-only", requires = ["verify"] }
```

```toml
step = { id = "learn", name = "Learn", description = "Before jackalope gate, add one friction/cause or improvement (or none) to .agent/learnings.md. Skill: campfire. Same problem twice: propose a check or script, not more instructions; user approves.", task = "writing", access = "read-only", requires = ["review"] }
```

```toml
step = { id = "accept", name = "Accept", description = "Run jackalope gate <id> (needs gate verify, gate review, full-path gate approve spec/tickets, and .agent/learnings.md line) before committing owned_paths with attribution.", task = "architecture", access = "read-only", requires = ["learn"] }
```
