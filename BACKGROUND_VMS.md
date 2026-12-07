# Background VM instance design

## Goals and compatibility

Support multiple optionally named Linux VM instances that outlive their launching
terminal, retain their interactive console across detach/attach, expose live state,
and preserve sshell's explicit host-filesystem commit boundary. Keep ordinary
`sshell`, Notes, `serve`, preset layers and MCP discovery behavior unchanged.

This is process-lifetime persistence, not disk-backed VM snapshots. Stopping or
losing the supervisor destroys guest RAM and uncommitted filesystem changes.

## Architecture and ownership

1. The CLI atomically reserves a private instance directory using an explicit
   name or a random `vm-<id>`. A name remains reserved until `vm rm`; there is no
   implicit attach, replacement or restart on name collisions.
2. The CLI launches a detached, hidden-on-Windows copy of the installed CLI.
   The existing launcher resolver handles Node installations, compiled bundles
   and single-executable distributions. Configuration, including forwarded
   environment values, is sent once through a private stdin pipe, then closed.
   The supervisor's stdout/stderr go to its owner-only startup diagnostic file.
3. An exclusive worker lease prevents two supervisors from claiming one
   reservation. The supervisor owns the kernel, Copy-on-Write overlay, forwards,
   one persistent PTY, and the control HTTP server for their entire lifetime.
4. Readiness is published only after boot, presets, forwards, console and control
   server initialization. The launcher checks the authenticated live status
   endpoint before reporting success. On failure or a five-minute startup timeout,
   it cleans up only its own child and preserves a failed record for diagnosis.
5. Management clients discover a private, versioned record rather than a global
   singleton. Record updates are serialized and atomically renamed. The record
   contains PID, timestamps, state, distro, mount and live connection credentials;
   runtime environment values are not persisted. CLI status omits credentials.

No system service or shared daemon is required. Each VM can fail or stop
independently, and the existing Notes/serve `session.json` is not overwritten.
Directory permissions are `0700` and file permissions `0600` on POSIX; on Windows,
the user's profile-directory ACL is the protection boundary.

## Console protocol

An authenticated HTTP upgrade on the instance's loopback control server switches
to a duplex console connection. Guest output is raw bytes; host input and resize
requests are bounded newline-delimited JSON frames. The supervisor continuously
drains PTY output, even without a client, retaining only the latest 256 KiB.

Only one console client may own input at a time. A competing attachment receives
HTTP 409. On attachment, replay precedes new output. Slow clients are disconnected
at a bounded queue size instead of stalling the guest or growing memory without
limit. Client EOF, connection loss, Ctrl+] or client termination releases only
the connection. Raw terminal mode and listeners are restored on disconnect.
Ctrl+C in a raw terminal remains guest input.

Detaching does not send EOF or a signal to the PTY. Shell variables, working
directory, jobs and foreground applications therefore survive reattachment.
When the shell/launch command itself exits, its exit code is recorded while the
VM remains warm for independent execution and filesystem management. A finished
console cannot be reattached; create a new instance for a new interactive shell.

## Lifecycle and management

| State | Meaning and allowed recovery |
| --- | --- |
| `starting` | Reserved or booting; startup owns readiness and failure cleanup. |
| `running` | Supervisor has published readiness; live API probing confirms reachability. |
| `stopped` | Supervisor completed shutdown; record may be removed. |
| `failed` | Boot/console/shutdown failed, or supervisor PID disappeared; volatile state is lost after process exit. |
| `unreachable` | Observed by status/list when a running record cannot answer authenticated requests; not a persisted success or permission to kill a PID. |

`vm status` combines the record with live CPU/RAM, network, mount, forwards and
pending-change information. `vm exec` starts a separate guest process with the
instance's launch environment and returns its stdout, stderr and exit code;
it does not inherit subsequent interactive shell-local exports.

`vm diff` and `vm commit` reuse the existing control API, conflict detection and
safe commit implementation. `vm stop` refuses pending mounted changes unless
`--discard` was explicitly supplied. Stop destroys all volatile guest state,
even when the mounted overlay is clean. Console exit does not trigger an
unattended host commit. OS termination signals necessarily discard volatile
state and emit a diagnostic.

Clients stop through the authenticated control API, not by signaling a PID read
from disk. Stale PIDs are checked for liveness, but liveness alone is not proof
of identity. An unresponsive endpoint is reported, not automatically replaced
or killed. Removal refuses live/starting instances and live owning PIDs.

## Verification

Focused tests cover CLI validation, atomic name collisions, private permissions,
generated identities, launcher independence, authenticated console access,
exclusive attachment, same-shell reconnect and resize, environment propagation,
live state, CoW diff/commit, guarded stop/discard, console exit without VM exit,
startup failure cleanup and crash detection. Existing suites cover the
underlying VM, presets, networking, filesystem isolation and control API.

## Deliberate follow-up boundaries

- Disk-backed checkpoints, reboot recovery and restart require a separate guest
  disk/overlay persistence format and explicit secret-retention policy.
- Suspend/resume, multiple consoles, read-only observers and live forwarding
  changes can build on per-instance ownership without changing the initial
  lifecycle contract.
- Persistent console transcripts, retention quotas and rotation need an opt-in
  policy; console output may contain secrets. Initial console replay is bounded
  and memory-only; `supervisor.log` contains startup/termination diagnostics.
- Named-instance MCP discovery is separate from the existing Notes/serve
  singleton and is not changed by this feature.
