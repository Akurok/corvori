# Corvori Desktop

Choose a package for your operating system and CPU from the
[release assets](https://github.com/danji6/corvori/releases). The release
workflow targets Apple silicon Macs (DMG), Windows x64 (EXE) and Linux x64
(AppImage). Check the [verification notes](desktop-verification.md) before deploying.

- On macOS, open the disk image, copy Corvori to Applications and launch the copy.
- On Windows, run the installer and open Corvori from the Start menu.
- On Linux, save the AppImage in a permanent location, mark it executable and
  open it. Register it for login again if you move it.

**Use this computer** starts a local server. First launch deploys the database
functions and can take longer. Create the first account on the host before
turning on sharing. Local setup works offline. Provider connections, release
checks and other external services need network access.

**Connect to a server** accepts the frontend origin, for example
`https://app.example.com`. Leave out paths, credentials, query strings and
fragments. Each remote origin has separate browser storage. Remote mode uses
the server's web client and starts no local services. Complete ChatGPT provider
setup on the server computer because the callback uses its loopback interface.

Drag the session title or the empty space beside it to move the window.
The sidebar buttons share that row with the system window controls. Each
sidebar shows a divider only while expanded. Older remote clients get a
separate drag area until the server is updated. On Windows and Linux, press
**Alt** to reveal the app menu.

Use **Settings → General** for local desktop preferences. In remote mode use
the desktop menu or tray for desktop settings and **Change server**. Changing
away from local stops this app's server and disconnects LAN clients. You can
cancel before shutdown. If the destination fails, retry, edit the address or
choose this computer. Disconnecting leaves the remote server running.

Closing normally keeps work running. Use **Open Corvori**, launch the app
again or click its Dock icon to return. Linux can minimize to the taskbar.
Choose **Quit** to stop local services. Launch at login and start minimized
are separate options, both off initially. Setup and errors stay visible.

## Profiles

Desktop and terminal start use the same profile for the current OS user.

| Platform | Default profile |
| --- | --- |
| macOS | `~/Library/Application Support/Corvori` |
| Windows | `%LOCALAPPDATA%\Corvori` |
| Linux | `$XDG_CONFIG_HOME/Corvori` or `~/.config/Corvori` |

The **Open folder** button reveals `data/`. Its parent is the default profile.
Keep the whole profile and any backups private.

| Path in profile | Contents |
| --- | --- |
| `data/convex.sqlite3`, `data/storage/` | Accounts, sessions, functions and files |
| `data/sidecar/` | Local service and workspace state |
| `.env.local` | Instance identity, authentication secrets and service configuration |
| `provider-auth/` | Provider registrations and sign-ins |
| `settings.json` | Desktop preferences, last server and LAN setting |
| `desktop/`, `desktop-dev/` | Installed and development Electron browser storage |
| `data.lock`, `data.owner.json` | Coordination files managed by the runner |

Use an absolute `CORVORI_PROFILE_DIR` in the launch environment for isolated
testing. `CHAT_DATA_DIR` overrides just the data directory. Relative data paths
resolve from the selected profile or dev checkout. Use the same overrides for
both launchers and maintenance. Never point dev at a regular workspace.
`./dev.sh` and `.\dev.ps1` use checkout-local `.env.local`, `.data/` and
`.data/provider-auth/`. The source Electron command uses the regular server
with a separate browser profile.

## Moving an existing installation

The first regular launch starts fresh unless you copy your data. There is no
automatic import. The checkout still serves as the development profile.

1. Quit Desktop from the menu, stop terminal and dev launchers, and wait for
   their services to exit. Back up the entire old installation including
   hidden files, its provider registrations and any existing destination.
   Keep the backup somewhere private outside the workspace.
2. Create the profile for your OS and an empty `data/` beneath it. If you have
   already started a fresh profile, preserve it separately. Never merge two
   databases. Copy the **contents** of the old `.data/` into `data/`, including
   all database files, `storage/` and `sidecar/`. Omit build products, caches,
   logs, helper downloads and old release or update staging.
3. Copy the corresponding identity settings from the old checkout's
   `.env.local` to the new profile's `.env.local`. Preserve `INSTANCE_SECRET`,
   `BETTER_AUTH_SECRET`, `SIDECAR_SECRET` and the matching
   `CONVEX_INSTANCE_NAME` if configured. The runner derives the admin key.
   Review custom ports, signup and URL settings separately. Remove obsolete
   path and host overrides. Never paste secrets into a command, issue or log.
4. Copy the old provider registration directory into the profile's
   `provider-auth/`. The legacy default was `~/.config/corvori/provider-auth`
   under the home directory, including on macOS and Windows. If you used a
   custom `CORVORI_AUTH_DIR`, copy that directory's contents instead.
   On case-insensitive volumes check whether both paths already refer to the
   same folder. You can also sign in to providers again.
5. Launch one current version, sign in again and check recent sessions, an
   attachment and the provider connection. Keep the original backup. Use a
   fresh checkout for development if the old tree still holds production data.

## Network settings

| Service | Desktop or start | Dev | Override |
| --- | ---: | ---: | --- |
| Frontend | 4173 | 5173 | `FRONTEND_PORT` |
| Convex | 3210 | 4210 | `CONVEX_PORT` |
| HTTP actions and sign-in | 3211 | 4211 | `CONVEX_SITE_PORT` |
| Sidecar | 3212 | 4212 | `SIDECAR_PORT` |
| Dashboard | Off | 6791 | `CONVEX_DASHBOARD_PORT` |

The regular launchers share **Allow access from other devices**. Confirm the
restart in General to persist it. Cancel leaves the running bindings unchanged.
If a restart fails, use **Retry with sharing off**. Terminal `--lan` and
`--local-only` override the saved value for one run. Explicit `FRONTEND_HOST`
and `CONVEX_INTERFACE` take priority independently, so check both listeners
in General or the startup log. Remove those overrides to let the toggle control
both. `--expose` changes origin trust separately.

Sharing changes loopback (`127.0.0.1`) to all IPv4 interfaces (`0.0.0.0`),
including VPNs. Keep the sidecar on loopback. Restrict firewall access to
trusted devices and the first three ports. Copy the appropriate private
address from General. Plain HTTP leaves passwords, sessions and conversations
open to interception. Desktop asks before connecting to private IPv4 HTTP
addresses in 10/8, 172.16/12 or 192.168/16. In this mode insecure service
requests are limited to that host's frontend and ports 3210 and 3211.
Use [HTTPS](https.md) for other service ports, hostnames, split hosts or
public access. Use a valid certificate and the final frontend origin.
Plain HTTP lacks secure-context notifications. Desktop restricts web
permission requests and asks before opening HTTPS links in your browser.

## Updates and recovery

Review the release notes from the sidebar or General. **Later** keeps the
release available. **Update and restart** downloads and verifies the package.
If work is active or its status is uncertain, you can still cancel before
stopping services. Closing after cancellation will not install the package.
A local update stops services, snapshots the workspace and hands off to the
installer. A remote update affects only the desktop app. For manual updates,
quit, back up the profile and install the matching desktop release over the
old app. Unsigned macOS and Windows builds use this path.

Local desktop backups live beside the data directory as
`data.backup-<timestamp>/`. Keep only completed backups with a final
`snapshot.json` as restore candidates. Verify the recorded data directory and
release against the intended profile and launcher. Stop both launchers, back
up the current state and restore the database files, release state, storage
and sidecar into an empty data directory. Restore the matching `.env.local`
and `provider-auth/` beside it. Keep newer data separately. Start the matching
release and verify accounts and attachments before removing any backup.

A newer pending or completed database release blocks an older launcher. Use
the same or a newer build to resume. Never delete the release marker or
generate new secrets to work around an unreadable database. Downloaded source
updates stage code in `build/update/` and database state in `data/update/`.
Use `./start.sh --rollback` only with the matching source installation and
snapshot. Git checkouts need a manual code update.

If another launcher owns this profile, reopen it or quit it first. Desktop
can offer to open a verified terminal server in the browser. For an occupied
port, stop the conflicting service yourself or change the configured port.
Do not delete lock files while services are alive. For missing runtime files,
reinstall the application while preserving the profile.

## Build and release checks

Use a clean checkout, the Bun version in `versions.json` and Node 24.
Run `bun install --frozen-lockfile` then `bun run desktop` for the development
shell. Use `bun run desktop:stage` and `bun run desktop:package --staged`
on each target. Linux needs the matching sandbox helper archive from the
workflow in `.data/sandbox-helpers/`. The output is in `build/desktop/release/`.
The runner, CLI, services, workers and native dependencies live in
`resources/runtime/` outside the Electron archive.

The release workflow installs or mounts each package before running the native,
runtime and window checks in `scripts/desktop/`. The runtime check uses a fresh
home, a restricted executable path and loopback ports 18310–18312 and 18473.
The window check uses ports 19310–19312 and 19473. Run the runtime check again
with external traffic blocked and loopback available. Verify the release on a
clean host before advertising support. Inspect installed files for private
data, test an upgrade with pending migrations, interrupt startup, check login
items and the tray, exercise a second LAN device and verify backup recovery.

Configure the workflow's macOS and Windows certificate and password secrets
for signing. macOS notarization also requires Apple ID, app-specific password
and team ID secrets. Keep the signed macOS companion ZIP and matching update
metadata together. Its uppercase extension protects legacy source installers.
Final checksums cover the combined source and desktop assets after packaging.
