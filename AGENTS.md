# Agent development guidelines

## Test environment

Use a test environment with **1 CPU core and 2 GB of RAM** by default for all
test scenarios. Any scenario requiring different resources must explicitly
document the override and its reason.

## Feature development

Build all new features in isolated Git worktrees stored in the repository's
`.worktrees/` folder. Create a dedicated branch and worktree for each feature,
and run development commands from that worktree rather than the main checkout.

The `.worktrees/` folder must remain ignored by Git.
