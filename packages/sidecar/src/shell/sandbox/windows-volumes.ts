import { execFile } from 'node:child_process'
import { join } from 'node:path'
import { promisify } from 'node:util'

const execute = promisify(execFile)
const DRIVE_ROOT_PATTERN = /^[ \t]*([a-z]:\\)[ \t]*\r?$/gim
const MOUNT_POINT_PATTERN = /^[a-z]:\\(?:.*\\)?$/i

const NTFS_DRIVES = `
foreach ($drive in [IO.DriveInfo]::GetDrives()) {
  if ($drive.IsReady -and $drive.DriveType -eq 'Fixed' -and $drive.DriveFormat -eq 'NTFS') {
    [Console]::WriteLine($drive.Name)
  }
}
`
let cached: { mounts: string; ntfs: Promise<string[]> } | undefined

/** Distinguish supported grants from the mount points that need default denies. */
export async function mountedVolumes() {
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
  const denied = stdout.split(/\r?\n/).map((line) => line.trim()).filter(
    (line) => MOUNT_POINT_PATTERN.test(line),
  )
  const drives = await cached.ntfs
  const allowed = new Set(drives.map((drive) => drive.toUpperCase()))
  return { drives, denied: denied.filter((path) => !allowed.has(path.toUpperCase())) }
}
