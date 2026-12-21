# Desktop verification record

Local pre-release build of Corvori 0.12.1, 2026-12-21.
All accounts, credentials and workspaces used in these checks were disposable.
No release was published.

| Target | Artifact | Result |
| --- | --- | --- |
| macOS arm64 | `Corvori-0.12.1-mac-arm64.dmg` | Unsigned local test build, mounted read-only |
| Windows x64 | NSIS EXE | Workflow configured, no local result |
| Linux x64 | AppImage | Workflow configured, no local result |

The original DMG tested before the custom titlebar change had SHA-256
`7ac898c1368a2239fba207435ae80a05bc21fb5fa7691dff2e4175dc9d9728d6`.
The rebuilt unsigned DMG with the custom titlebar passed `hdiutil verify`
and has SHA-256
`a810fefde13ba69fb2e34b78c6b7dad565719cb19922338ecb370a7a6b535d63`.
Rebuild and checksum final assets after signing.

## Observations

- The rebuilt packaged app passed the Electron window smoke test. Both
  sidebar toggles stayed inside the usable titlebar area as the sidebars
  opened and closed. Native macOS clicks also opened each collapsed sidebar
  in a disposable profile.
- The mounted runtime ran under macOS network restrictions with outbound IP
  traffic denied except loopback. The app supplied Bun, Node, Convex and its
  CLI. The runner used an empty home and system-only PATH. This was an
  isolated run on a development Mac. A clean machine remains a release check.
- Created a first account, session and message with a text attachment.
  Verified the frontend download byte for byte, restarted, signed in and read
  the session and attachment again. The activity endpoint reported idle.
- Marked a populated schema deployment as interrupted. The next boot repeated
  the migration deployment and returned to strict validation. Restored a
  desktop snapshot into an empty data directory with its matching identity,
  signed in and read the attachment. This release's migration list is empty,
  so this exercises resumption and recovery without a data transformation.
- Tested terminal runner → packaged Electron → terminal runner using one
  profile. Both directions preserved the session and attachment. The running
  instance rejected concurrent start and prune attempts with different ports.
- Two simultaneous backends on custom ports issued distinct regular and dev
  session and Convex JWT cookies. Signing out of dev preserved the regular
  account in a shared Playwright cookie jar. This used the deployment helpers
  without starting the development hot reload process or Docker dashboard.
- The mounted app rejected public HTTP, displayed a simulated HTTPS origin
  without the desktop bridge or local database and switched to local setup.
  The window test used an Electron protocol fixture. It did not contact a
  production server. After signup the test waited for pending Convex writes
  to settle, reloaded, opened General, enabled Start minimized and cancelled
  LAN sharing. The packaged native checks exercised image processing,
  a pseudoterminal and the macOS Seatbelt probe.
- The mounted runtime had no matching environment files, SQLite databases,
  provider registrations or settings files in the filename scan. The app
  closed cleanly. A second packaged process reopened a hidden window and
  exited. The test did not click the physical tray icon.
- A diagnostic that abruptly terminated the entire Electron process group
  left three services running. They were stopped after identifying their
  package paths. The final build separates the runner into its own Unix
  process group. Forcing the parent to exit during migration startup then
  released the profile and all four ports.
- Update flow tests covered deferral, cancellation when work appears during
  download, download or backup failure, retry and installation order. Source
  tests covered archive selection, snapshot and rollback. This unsigned Mac
  build used fixture release metadata to exercise failed, up-to-date and
  available checks and defer the manual install prompt. No signed update
  was installed. A simulated Cancel response to the private HTTP warning
  kept the launcher open without a local database.

## Remaining release checks

Run the release workflow on all three native platforms. Verify signing,
notarization, OS login settings, service failure, actual tray availability
and Windows process drainage. Use a second device to validate firewall
behavior, sharing changes, approved private HTTP connections, live chat,
uploads and provider sign-in. Test a real HTTPS deployment,
certificate failure, a signed upgrade with a nonempty migration and a matching
older build's refusal to open the upgraded profile. Check the update prompt
in both sidebar widths and themes with keyboard navigation.
