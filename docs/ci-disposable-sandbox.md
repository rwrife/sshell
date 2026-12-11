# Disposable Vesyx sandboxes in CI (GitHub Actions)

This guide provides a starting point for running a command in a disposable
Vesyx sandbox in GitHub Actions.

## What this workflow does

- **Exit status propagation**: the guest command's exit code is returned to the
  job.
- **Discarded sandbox changes**: `--dry-run` prints a change summary and diff
  rather than committing the overlay to the checkout.
- **Artifact capture**: stdout (including guest output and change summaries),
  stderr, and exit code are uploaded with `if: always()` when available.
- **Offline-first execution**: `--no-net` blocks guest egress for untrusted code.

## Supported environments

The example workflow runs on:

- `ubuntu-latest`
- `macos-latest`
- `windows-latest` (through `shell: bash`)

## Example workflow

Copy [`examples/ci/github-actions-disposable-sandbox.yml`](../examples/ci/github-actions-disposable-sandbox.yml)
to `.github/workflows/` in your repository. It installs Vesyx from the pinned
v0.1.0 release commit, then writes a sample file in `/work`; adapt the guest
command to your project. The default Alpine guest does not include Node.js or
your host's installed tools. If your command needs additional tools, prepare a
suitable preset or image, and account for any downloads needed before running
offline.

## Security guidance for secrets and untrusted code

- For untrusted pull requests (especially forks), do **not** inject secrets into
  the job, checkout, mounted workspace, or guest environment. The guest can
  read mounted files, and it can put their contents into logs or artifacts.
- The example disables persisted checkout credentials and never runs the
  pull request's installation scripts on the host. Review all other host steps
  before using the workflow with untrusted changes.
- On trusted branches only, pass explicitly selected variables with `--env NAME`
  when required. Values passed to a guest are visible to its processes and may
  appear in their output, diffs, or artifacts. Do not put secret values in CLI
  arguments.
- Keep untrusted commands on `--no-net`; move to `--net=local` or `--net=full`
  only for explicit, reviewed dependency/network needs.
- Treat uploaded logs and diffs as untrusted and potentially sensitive. The
  sandbox reduces exposure; it is not a guarantee against all VM escapes or
  resource exhaustion. Use disposable runners and appropriate access controls.

## Caching and cleanup notes

- The workflow caches base images in `~/.cache/unkernel` and preset layers in
  `~/.cache/vesyx/layers` (the example itself does not use a preset). When
  `XDG_CACHE_HOME` is set, cache its corresponding directories instead.
  Share caches only between jobs with compatible trust levels.
- `--no-net` controls the guest; the host may still download the base image on
  first use. Prefill the image cache if the host must also run offline.
- Vesyx one-shot runs are disposable by design: with `--dry-run` or
  `--auto-discard`, sandbox filesystem changes are not committed back to host
  files.
