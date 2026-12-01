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
