import { accessSync, constants, statSync } from 'node:fs'
import { join } from 'node:path'

export const linuxHelperNames = ['bwrap', 'rg', 'socat'] as const

export function linuxHelperCache(dataDir: string, arch: string) {
  return join(dataDir, 'sandbox-helpers', `linux-${arch}`)
}

export function linuxHelperAsset(arch: string) {
  return `sandbox-helpers-linux-${arch}.tgz`
}

/** Find a complete set of executables without searching the job's PATH. */
export function linuxHelpersIn(directory: string) {
  const paths = linuxHelperNames.map((name) => join(directory, name))
  try {
    for (const path of paths) {
      if (!statSync(path).isFile()) return
      accessSync(path, constants.X_OK)
    }
  } catch {
    return
  }
  const [bwrap, ripgrep, socat] = paths
  return { bwrap, ripgrep, socat }
}

export function linuxSandboxHelpers(vendor: string, dataDir: string) {
  const { arch } = process
  return (
    linuxHelpersIn(join(vendor, `linux-${arch}`)) ??
    linuxHelpersIn(linuxHelperCache(dataDir, arch)) ??
    linuxHelpersIn('/usr/bin')
  )
}
