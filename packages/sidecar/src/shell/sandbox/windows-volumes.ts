import { execFile } from 'node:child_process'
import { join } from 'node:path'
import { promisify } from 'node:util'

const execute = promisify(execFile)
const DRIVE_ROOT_PATTERN = /^[ \t]*([a-z]:\\)[ \t]*\r?$/gim

const NTFS_DRIVES = `
foreach ($drive in [IO.DriveInfo]::GetDrives()) {
  if ($drive.IsReady -and $drive.DriveType -eq 'Fixed' -and $drive.DriveFormat -eq 'NTFS') {
    [Console]::WriteLine($drive.Name)
  }
}
`
let cached: { mounts: string; ntfs: Promise<string[]> } | undefined

/** Mount only volumes known to the Windows mount manager in BaseContainer. */
export async function mountedDrives() {
  const system = join(process.env.SystemRoot!, 'System32')
  // Session-specific network mappings and SUBST letters can pass stat() but
  // do not exist when the kernel creates the process security environment.
  const { stdout } = await execute(join(system, 'mountvol.exe'), [], {
    cwd: system,
    windowsHide: true,
    timeout: 5000,
  })
  const letters = Array.from(stdout.matchAll(DRIVE_ROOT_PATTERN), m => m[1]!)
  if (cached?.mounts !== stdout) {
    const shell = join(system, 'WindowsPowerShell/v1.0/powershell.exe')
    const ntfs = execute(shell, [
      '-NoProfile',
      '-NonInteractive',
      '-Command',
      NTFS_DRIVES,
    ], {
      cwd: system,
      windowsHide: true,
      timeout: 15000,
    }).then(result =>
      letters.filter(drive =>
        result.stdout.toUpperCase().split(/\r?\n/).includes(drive.toUpperCase())
      )
    )
    cached = { mounts: stdout, ntfs }
    void ntfs.catch(() => {
      if (cached?.ntfs === ntfs) cached = undefined
    })
  }
  return cached.ntfs
}
