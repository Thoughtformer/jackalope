import { run, claudeCode } from "@ai-hero/sandcastle";
import { docker } from "@ai-hero/sandcastle/sandboxes/docker";

// Run with: npm run sandcastle
// Each run gets its own branch and worktree, so the host checkout is never edited.
// The project has no runtime dependencies, so there is no install hook.
const result = await run({
  agent: claudeCode("opus"),
  sandbox: docker(),
  branchStrategy: { type: "branch", branch: `sandcastle/run-${Date.now()}` },
  promptFile: "./.sandcastle/prompt.md",
});

console.log(`Branch: ${result.branch}`);
if (result.preservedWorktreePath) console.log(`Review the changes in: ${result.preservedWorktreePath}`);
