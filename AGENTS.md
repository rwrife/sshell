# Agent development guidelines

## Test environment

Use a test environment with **1 CPU core and 2 GB of RAM** by default for all
test scenarios. Any scenario requiring different resources must explicitly
document the override and its reason.

## Cross-platform tests

CI runs the full suite on **Windows, macOS, and Linux**. Tests must not depend on
host POSIX tools: never spawn `/bin/sh`, `bash`, or other Unix binaries on the
host. Run shell logic inside a guest VM (`SandboxSession.exec`, `sshell vm exec`)
instead. `test/portability.test.ts` enforces this. Before reporting a change as
done, confirm the PR's Windows CI job passes, not just local runs.

## Feature development

Build all new features in isolated Git worktrees stored in the repository's
`.worktrees/` folder. Create a dedicated branch and worktree for each feature,
and run development commands from that worktree rather than the main checkout.

The `.worktrees/` folder must remain ignored by Git.
