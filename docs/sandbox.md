# Sandbox

Corvori runs commands in an offline sandbox and limits writes to the workspace,
approved paths, and a temporary directory. Any limitations of this system will
be listed here.

## Linux

On Linux, Bubblewrap is used. Linux releases bundle the required helpers for x64 and
arm64. On systems that restrict user namespaces, an administrator may need to
allow Bubblewrap to use them.

## macOS

The built-in Seatbelt sandbox is used through `sandbox-exec`.

## Windows

Corvori tries MXC first. Its workspace, sidecar data and temporary files need
mounted NTFS volumes. If it fails the startup check, it tries Docker Desktop
in Linux container mode if it's installed. This requires pulling the following
image before starting the server:

```sh
docker pull docker.io/library/node:24.22.3-bookworm
```

## Pipelines

In normal mode, a saved prefix grants its matching command host filesystem and
network access. A granted stage can receive paths or content from an earlier
stage. Other stages run offline in the workspace sandbox.

Corvori supports literal pipelines in sh, bash, zsh and Windows cmd.exe. It also
checks installed dash, ksh and fish on Unix, and Windows PowerShell 5.1 and
PowerShell 7 under MXC. Rebuild and restart the sidecar after updating it.
Qualified engines and their versions appear in `/shell/info`.

Adjacent PowerShell stages with the same permissions share live objects. Across
permissions, Corvori streams scalar values, arrays and property records. File
and directory snapshots include Name, FullName, Extension, LastWriteTime and
PSIsContainer. Files also include Length. A record can contain up to 1 MiB.
Unsupported expressions use the ordinary whole-job policy. Windows PowerShell
5.1 also keeps a mixed pipeline together when a native command uses `2>&1`,
because redirected errors include the original source line and can affect the
whole pipeline's exit status. If a running stage
produces an unsupported object, the job reports the boundary and retains its
output. An approved one-time retry starts the original pipeline from the beginning.
