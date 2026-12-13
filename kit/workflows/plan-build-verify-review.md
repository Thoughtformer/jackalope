---
name: "Plan > Explore > Build > Verify > Review > Accept"
description: "Planner plans and writes tasks; Explorer answers codebase questions and handles docs/wide refactors; Builder implements features/bugfixes/tests; Verify runs; independent Reviewer checks diffs; Planner does final acceptance."
format: "jackalope-steps-v2"
version: 2
---
## Steps

```toml
step = { id = "plan", name = "Plan", description = "Planner writes the plan and .agent/tasks/<id>.md with acceptance criteria, owned paths, verify command, and any codebase questions.", task = "architecture", access = "read-only", requires = [] }
```

```toml
step = { id = "explore", name = "Explore", description = "Explorer answers codebase questions, researches, and proposes wide refactors or docs when the plan asks questions.", task = "analysis", access = "read-only", requires = ["plan"] }
```

```toml
step = { id = "build", name = "Build", description = "Builder implements features, bugfixes, and tests inside owned paths on an isolated branch/worktree (Explorer may run in parallel for docs/refactor tasks on separate owned paths) and writes <=15-line .agent/results/<id>.md.", task = "implementation", access = "workspace", requires = ["explore"] }
```

```toml
step = { id = "verify", name = "Verify", description = "Run the project verify command and record pass/fail counts; block merge if verification fails.", task = "testing", access = "read-only", requires = ["build"] }
```

```toml
step = { id = "review", name = "Review", description = "Independent Reviewer checks git diff against acceptance criteria and .agent/results/<id>.md (different agent than Builder when >= 2 agents are configured).", task = "review", access = "read-only", requires = ["verify"] }
```

```toml
step = { id = "accept", name = "Accept", description = "Planner performs the final acceptance check against .agent/results/<id>.md and review findings; approve merge only if verify passed.", task = "architecture", access = "read-only", requires = ["review"] }
```
