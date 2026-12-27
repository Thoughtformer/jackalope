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
step = { id = "tickets", name = "Tickets", description = "Slice the spec into .agent/tasks/<id>.md with Path, Builder, Blocked by, Owned paths, Stage lines; user approves. Skill: blaze (user-only to-tickets if the user prefers, never claimed by agent).", task = "architecture", access = "read-only", requires = ["spec"] }
```

```toml
step = { id = "build", name = "Build", description = "Implement one unblocked ticket inside owned_paths. Entry: approved .agent/tasks/<id>.md with clear blockers. Exit: minimal diff + .agent/results/<id>.md (<=15 lines). Skill: tdd for behavior changes; no git writes.", task = "implementation", access = "workspace", requires = ["tickets"] }
```

```toml
step = { id = "verify", name = "Verify", description = "Run configured project verify command in Jackalope; never accept an unsupported claim. Entry: Builder result. Exit: recorded pass/fail counts for current diff.", task = "testing", access = "read-only", requires = ["build"] }
```

```toml
step = { id = "review", name = "Review", description = "Independent Reviewer runs the checks and proves findings against task and standards. Exit: <=8 or accept. Skill: showdown (or code-review). Solo: fresh session, --self. Risky (auth, money, data loss): ask before a second reviewer.", task = "review", access = "read-only", requires = ["verify"] }
```

```toml
step = { id = "learn", name = "Learn", description = "Before jackalope gate, add one friction/cause or improvement (or none) to .agent/learnings.md. Skill: campfire. Same problem twice: propose a check or script, not more instructions; user approves.", task = "writing", access = "read-only", requires = ["review"] }
```

```toml
step = { id = "accept", name = "Accept", description = "Run jackalope gate <id> (needs gate verify, gate review, full-path gate approve spec/tickets, and .agent/learnings.md line) before committing owned_paths with attribution.", task = "architecture", access = "read-only", requires = ["learn"] }
```
