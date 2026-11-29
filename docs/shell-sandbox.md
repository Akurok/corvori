# Native shell sandbox

The packaged sidecar checks that a native child can read an ordinary sibling file, write inside its workspace, and protect an ignored workspace file and outside writes. A successful check enables automatic sandboxed shell commands. Unconfigured hosts use the existing approval flow. Run `bun scripts/sidecar.ts --check-sandbox` from the installation directory to build and exercise the diagnostic. It invokes the sidecar’s Node runtime against a disposable Git repository. A successful response names the selected backend. Restart the sidecar after an update.

## Release verification

The release workflow builds static `bwrap`, `socat`, and `rg` for Linux x64 and arm64. Both app archives include the binaries and upstream sources under `packages/sidecar/vendor/linux-<arch>`. The packager checks the three executable digests on each architecture and publishes separate `sandbox-helpers-linux-<arch>.tgz` assets with SHA-256 checksums. To package locally, place the two workflow artifacts’ `linux-<arch>.tar.gz` files in `.data/sandbox-helpers` before running `bun run package`.

On Linux, the launcher and diagnostic look for a complete helper set in the sidecar vendor directory, then in `CHAT_DATA_DIR/sandbox-helpers/linux-<arch>`, then in `/usr/bin`. If none is available, the launcher downloads the matching helper archive from the latest official Corvori release and verifies its SHA-256 checksum before installing it in the cache. `--no-install` and `CORVORI_SHELL_SANDBOX_PREVIEW=0` skip the download. A host that restricts user namespaces may require an administrator to permit the helper through its OS policy.

On Windows the diagnostic checks MXC first. The launcher supplies Node 24.22.3, which supports the MXC SDK’s native Windows streams. An unsupported MXC policy or host can use the packaged `srt-win` helper after an administrator runs `node node_modules/@anthropic-ai/sandbox-runtime/dist/cli.js windows-install` from the installation directory. The diagnostic does not elevate or install the helper. On macOS it uses the system Seatbelt sandbox.

The native suite snapshots the workspace’s existing Git exclusions at each command launch. A command that was already running when a matching file appeared can retain its original view. An ordinary failure preserves its exit status and output, including when the backend cannot identify a denied operation.

## Shell execution and retries

Restart the sidecar after installing the update and start a new chat. In normal mode, ordinary workspace scripts run offline with a private temporary home. A saved command prefix can give a direct `gh pr list` or `gh issue list` invocation network access and the GitHub account credential. Literal arguments such as `--repo danji6/corvori` pass directly to the CLI. Pipelines, substitutions, and interpreter calls start offline. Set `CORVORI_GH_BINARY` in the sidecar launch environment for a trusted CLI outside the standard installation paths.

Commands may read ordinary files outside the workspace, including files in other checkouts. Private Corvori storage, the GitHub CLI configuration, and existing Git-ignored workspace entries are hidden. An authorized session or agent can access its own files. Git metadata is readable. Writes stay within the authorized workspace, path grants, and private scratch directory. The Corvori checkout follows the same workspace policy when it hosts the sidecar. The sandbox keeps the active runtime, its dependencies, and sandbox launch helpers read-only where they overlap writable roots. On macOS and Windows, use a data directory outside the checkout if shell jobs need to write to managed session or agent folders.

Plan mode keeps its launch checks and a read-only workspace. Recognized Git inspections use the system Git executable with optional locks, hooks, and filesystem monitors disabled. Evaluator and workspace MCP commands use the same filesystem and network policy. Explicit unrestricted shell mode retains host execution.

On compatible Windows 11 hosts, the packaged sidecar uses MXC after the same startup check. Normal-mode Git status works on Windows. On the tested Windows 11 MXC host, Git status fails inside a read-only Plan worktree even though Git can locate the repository. Other Windows hosts without MXC use the existing approval flow. The administrator-installed helper is available for diagnostics.

A failed sandboxed command identifies that it ran in the sandbox and shows its output and exit status. If the agent needs more access, it can request a one-time retry of the exact command and working directory and explain why. The approval card shows the command, working directory, reason, and the access granted by the retry. On macOS it also shows the blocked operation and destination when Seatbelt identifies them. A successful command that handled a denied operation finishes normally.

**Run once outside the sandbox** restarts the original command with the current user’s filesystem and network access. Work the command already performed can happen again. The original output stays in the chat. Declining leaves the command stopped. A sidecar restart, a change to the workspace revision, or a retry already spent invalidates the request.
