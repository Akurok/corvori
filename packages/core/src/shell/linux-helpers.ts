import { accessSync, constants, statSync } from 'node:fs'
import { join } from 'node:path'

export const linuxHelperNames = ['bwrap'] as const

export function linuxHelperCache(dataDir: string, arch: string) {
  return join(dataDir, 'sandbox-helpers', `linux-${arch}`)
}

export function linuxHelperAsset(arch: string) {
  return `sandbox-helpers-linux-${arch}.tgz`
}

/** Find Bubblewrap without searching the job's PATH. */
export function linuxHelpersIn(directory: string) {
  const bwrap = join(directory, linuxHelperNames[0])
  try {
    if (!statSync(bwrap).isFile()) return
    accessSync(bwrap, constants.X_OK)
  } catch {
    return
  }
  return { bwrap }
}

export function linuxSandboxHelpers(vendor: string, dataDir: string) {
  const { arch } = process
  return (
    linuxHelpersIn(join(vendor, `linux-${arch}`)) ??
    linuxHelpersIn(linuxHelperCache(dataDir, arch)) ??
    linuxHelpersIn('/usr/bin')
  )
}
