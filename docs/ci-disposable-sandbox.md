# Disposable Vesyx sandboxes in CI (GitHub Actions)

This guide provides a reusable workflow for running untrusted or high-risk
commands inside an isolated Vesyx sandbox in CI while preserving host safety.

## What this workflow guarantees

- **Exit status propagation**: the guest command's exit code is returned to the
  job.
- **No host writes by default**: `--dry-run` prevents writes to the checkout and
  captures a unified diff instead.
- **Artifact capture**: stderr logs, exit code, and dry-run change summaries are
  uploaded with `if: always()`.
- **Offline-first execution**: `--no-net` blocks guest egress for untrusted code.

## Supported environments

The example workflow runs on:

- `ubuntu-latest`
- `macos-latest`
- `windows-latest` (through `shell: bash`)

## Example workflow

Copy [`examples/ci/github-actions-disposable-sandbox.yml`](../examples/ci/github-actions-disposable-sandbox.yml)
into your repository and adapt the guest command.

## Security guidance for secrets and untrusted code

- For untrusted pull requests (especially forks), do **not** inject secrets into
  the job or guest environment.
- Only pass specific secrets on trusted branches, and only when required.
- Keep untrusted commands on `--no-net`; move to `--net=local` or `--net=full`
  only for explicit, reviewed dependency/network needs.

## Caching and cleanup notes

- The workflow uses `actions/cache` for `~/.vesyx/images` and
  `~/.cache/vesyx` to speed up repeat runs.
- Vesyx one-shot runs are disposable by design: with `--dry-run` or
  `--auto-discard`, sandbox filesystem changes are not committed back to host
  files.
