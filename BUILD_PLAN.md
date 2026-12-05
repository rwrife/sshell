# sshell — Cross-Platform Ephemeral Secure Shell

`sshell` is a zero-dependency, cross-platform CLI tool that launches a fast, isolated Linux shell (`unkernel` over WebAssembly) mounted to your current working directory. All filesystem mutations happen in memory; the host disk is never modified until you review the diff and explicitly commit the changes.

## 1. Core Design Goals

- **Instant & Daemonless**: Boots a real Linux kernel in under a second with no Docker daemon, hypervisor setup, or root privileges.
- **Ephemeral by Default**: All file creations, edits, renames, and deletions inside the shell are captured in an in-memory Copy-on-Write (CoW) layer.
- **Explicit Commit Workflow**: Exiting the shell displays a summary of changes (with optional unified diffs) and prompts before writing anything back to the host.
- **Offline by Default**: Network access is disabled unless explicitly enabled via `--net`.
- **True Cross-Platform Binaries**: Identical behavior on macOS, Linux, and Windows, distributed as standalone executables via Node.js Single Executable Applications (SEA).
- **Pluggable Engine**: Decouples the CLI, CoW filesystem, and commit engine from the sandbox backend so a native micro-VM (e.g., `libkrun`) can be added later.

## 2. Architecture Overview

1. **CLI & TTY Layer (`src/cli.ts`)**: Parses flags, puts the host terminal into raw mode, forwards resize events, and restores terminal state cleanly on exit.
2. **Copy-on-Write Filesystem (`src/fs/overlay-fs.ts`)**: Implements `unkernel`'s `Fs` interface. Reads fall through to the host directory (`nodeFs`), while all writes and deletes are intercepted in `MemoryFs` + a tombstone set.
3. **Sandbox Backend (`src/backend/`)**: Boots the guest OS (`unkernel`), mounts `OverlayFs` at `/work`, and wires the guest PTY to host stdin/stdout.
4. **Diff & Commit Engine (`src/fs/diff.ts`, `src/fs/commit.ts`)**: Extracts dirty state from `OverlayFs` on exit, generates colored diffs, validates paths against traversal/symlink escapes, and atomically applies approved changes to the host disk.

## 3. CLI Specification

```text
Usage: sshell [options] [-- <command...>]

Options:
  --distro <name>     Guest Linux distro: alpine (default) | debian
  --net               Enable host networking inside the sandbox (off by default)
  --dry-run           Show diff on exit, never prompt to commit
  --auto-discard      Exit immediately without prompting; discard all changes
  --workdir <path>    Host directory to mount (defaults to current working directory)
  -v, --version       Print version
  -h, --help          Show help
```

## 4. Phased Implementation Plan

- **Phase 0**: Repository & Toolchain Setup (`package.json`, `tsconfig.json`, TypeScript, Vitest, esbuild, `unkernel`).
- **Phase 1**: Interactive Shell Wrapper (`SandboxBackend`, `UnkernelBackend`, TTY raw mode & resize forwarding).
- **Phase 2**: Cross-Platform Copy-on-Write Filesystem (`OverlayFs` over `nodeFs` + `MemoryFs` + tombstones, POSIX/host path normalization).
- **Phase 3**: Diffing, Security & Explicit Commit Engine (change collection, interactive review & unified diffs, symlink/traversal guards, atomic writes).
- **Phase 4**: Standalone Binaries & CI/CD (esbuild CJS bundle, `sea-config.json`, GitHub Actions CI & 3-OS SEA release pipeline).
- **Phase 5 (v2 Roadmap)**: Native micro-VM backend (`LibkrunBackend`), selective per-file commit, snapshot/resume.
