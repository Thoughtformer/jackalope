---
name: "Engineering loop (Align > Spec > Tickets > Build > Verify > Review > Accept > Learn)"
description: "Full path: Align, [Explore], [Prototype+handoff], Spec, Tickets, Build, Verify, Review, Accept, Learn. Small specified path: Scope, Build, Verify, Review, Accept, Learn (skip others with reason)."
format: "jackalope-steps-v2"
version: 2
---
## Steps

```toml
step = { id = "align", name = "Align", description = "Required stages, full path: align, spec, tickets, build, verify, review; small path: scope, build, verify, review. Exit: clear intent. Skills: grilling; user-only grill-with-docs is started by user, never claimed by agent.", task = "requirements", access = "read-only", requires = [] }
```

```toml
step = { id = "explore", name = "Explore [conditional]", description = "Conditional: map existing code and domain when facts are missing (else skip with reason). Entry: open questions. Exit: cited findings in .agent/findings.md or result note.", task = "research", access = "read-only", requires = ["align"] }
```

```toml
step = { id = "prototype", name = "Prototype + handoff [conditional]", description = "Conditional: disposable prototype only if discussion cannot settle a decision (else skip with reason). Entry: question. Exit: evidence + decision. Skills: prototype; user-only handoff is started by user, never claimed by agent.", task = "analysis", access = "read-only", requires = ["explore"] }
```

```toml
step = { id = "spec", name = "Spec", description = "Capture resolved product shape (small path: skip with reason). Entry: aligned intent and evidence. Exit: user-approved spec artifact. Skill: user-only to-spec is started by user, never claimed by agent.", task = "architecture", access = "read-only", requires = ["prototype"] }
```

```toml
step = { id = "tickets", name = "Tickets", description = "Slice spec into .agent/tasks/<id>.md with lines: Path: full|small, Builder: <agent>, Blocked by: <ids>, Owned paths: <paths>, Stage: <name> | done|skipped | <evidence or reason>. User-only to-tickets is started by user.", task = "architecture", access = "read-only", requires = ["spec"] }
```

```toml
step = { id = "build", name = "Build", description = "Implement one unblocked ticket inside owned_paths. Entry: approved .agent/tasks/<id>.md with clear blockers. Exit: minimal diff + .agent/results/<id>.md (<=15 lines). Skill: tdd for behavior changes; no git writes.", task = "implementation", access = "workspace", requires = ["tickets"] }
```

```toml
step = { id = "verify", name = "Verify", description = "Run configured project verify command in Jackalope; never accept an unsupported claim. Entry: Builder result. Exit: recorded pass/fail counts for current diff.", task = "testing", access = "read-only", requires = ["build"] }
```

```toml
step = { id = "review", name = "Review", description = "Independent Reviewer checks pinned diff against standards and spec separately. Entry: passing verify. Exit: ranked findings (<=8) or accept; findings loop to Build. Solo: fresh session, --self. Skill: code-review.", task = "review", access = "read-only", requires = ["verify"] }
```

```toml
step = { id = "learn", name = "Learn", description = "Record one brief friction/cause or improvement candidate (or none) in .agent/learnings.md before running jackalope gate. Entry: accepted review. Exit: learning line appended to .agent/learnings.md.", task = "writing", access = "read-only", requires = ["review"] }
```

```toml
step = { id = "accept", name = "Accept", description = "Run jackalope gate <id> (needs gate verify, gate review, full-path gate approve spec/tickets, and .agent/learnings.md line) before committing owned_paths with attribution.", task = "architecture", access = "read-only", requires = ["learn"] }
```
