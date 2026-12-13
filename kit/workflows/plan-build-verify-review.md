---
name: "Plan > Build > Verify > Review"
description: "Planner writes tasks and acceptance criteria; builder implements on an isolated branch/worktree; verify runs; reviewer checks diffs before merge."
format: "jackalope-steps-v2"
version: 1
---
## Steps

```toml
step = { id = "plan", name = "Plan", description = "Write .agent/tasks/<id>.md with goal, acceptance criteria, owned paths, verify command, max effort/size, and branch name.", task = "architecture", access = "read-only", requires = [] }
```

```toml
step = { id = "build", name = "Build", description = "Implement the task on an isolated branch/worktree inside owned paths and write <=15-line .agent/results/<id>.md.", task = "implementation", access = "workspace", requires = ["plan"] }
```

```toml
step = { id = "verify", name = "Verify", description = "Run the project verify command and record pass/fail counts; block merge if verification fails.", task = "testing", access = "read-only", requires = ["build"] }
```

```toml
step = { id = "review", name = "Review", description = "Review git diff against acceptance criteria and .agent/results/<id>.md; approve merge only if verify passed.", task = "review", access = "read-only", requires = ["verify"] }
```
