import { lstat, realpath } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join, relative, sep } from 'node:path'
import { fileURLToPath } from 'node:url'

import { isOutside } from '../../mcp/workspace/access'
import type { ShellEnvironment } from '../launch'
import { linuxPaths, macosWorker } from './preview-platform'
import { SandboxScopeError } from './scope-error'
import { windowsWorker } from './windows-request'

async function validateHostPaths(roots: string[]) {
  const temporary = await realpath(tmpdir())
  const helpers: string[] = []

  for (const path of [
    '/usr/bin',
    '/bin',
    '/usr/lib',
    '/usr/local/bin',
    '/opt/homebrew/bin',
  ]) {
    helpers.push(path, await realpath(path).catch(() => path))
  }

  for (const root of roots) {
    const overlapsHelper = helpers.some(
      (path) => !isOutside(root, path) || !isOutside(path, root),
    )
    if (!isOutside(root, temporary) || overlapsHelper) {
      throw new SandboxScopeError(
        root,
        'a host tool or the system temporary directory',
      )
    }
  }
}

function runtimePaths() {
  const runtime = (process.versions.bun && process.env.NODE_BINARY)
    || process.execPath
  const linux = process.platform === 'linux' ? linuxPaths() : undefined
  const moduleDirectories = createRequire(import.meta.url).resolve.paths(
    '@anthropic-ai/sandbox-runtime',
  )
  return [
    runtime,
    fileURLToPath(import.meta.url),
    ...(moduleDirectories ?? []),
    ...Object.values(linux ?? {}),
    ...(process.platform === 'win32' ? [windowsWorker()] : []),
    ...(process.platform === 'darwin' ? [macosWorker()] : []),
  ]
}

/** Pin runtime paths, including writable branches that could replace a symlink. */
async function runtimeWriteDenials(roots: string[]) {
  const denials = new Set<string>()
  for (const path of runtimePaths()) {
    const canonical = await realpath(path).catch(() => undefined)
    if (!canonical) continue
    for (const root of roots) {
      for (const target of new Set([path, canonical])) {
        if (!isOutside(target, root)) denials.add(root)
        else if (!isOutside(root, target)) {
          if (process.platform !== 'win32' && path === canonical) {
            denials.add(target)
            continue
          }
          const entry = join(root, relative(root, target).split(sep)[0]!)
          // A writable parent can replace a symlink even if its target is pinned.
          denials.add((await lstat(entry)).isSymbolicLink() ? root : entry)
        }
      }
    }
  }
  return [...denials]
}

export async function sandboxRoots(
  paths: string[],
  environment?: ShellEnvironment,
) {
  await validateHostPaths(paths)
  await Promise.all(paths.map(async (path) => {
    const resolved = await realpath(path)
    if (isOutside(path, resolved) || isOutside(resolved, path)) {
      throw new SandboxScopeError(path, 'a path that changed before launch')
    }
  }))
  const unique = [...new Set(paths)]
  const roots = unique.filter(
    (root) => !unique.some((other) => other !== root && !isOutside(other, root)),
  )
  const personal = [environment?.SESSION_DIR, environment?.AGENT_DIR].filter(
    (path): path is string => !!path && unique.includes(path),
  )
  return { roots, personal, runtimeReadOnly: await runtimeWriteDenials(roots) }
}
