import { mkdir, realpath, stat } from 'node:fs/promises'
import { isAbsolute, join } from 'node:path'

import { canonicalPath, isOutside } from '../../mcp/workspace/access'

function standardCaches(env: NodeJS.ProcessEnv) {
  const home = env.HOME!
  const caches = [
    '.bun/install/cache',
    '.cargo/registry',
    '.cargo/git',
    '.gradle/caches',
    '.m2/repository',
  ].map(path => join(home, path))
  if (process.platform === 'win32') {
    const local = env.LOCALAPPDATA ?? join(home, 'AppData', 'Local')
    const tools = [
      'ms-playwright',
      'npm-cache',
      'pip/Cache',
      'uv/cache',
      'Yarn/Cache',
      'electron/Cache',
    ]
    return [...caches, ...tools.map(directory => join(local, directory))]
  }
  caches.push(join(home, '.cache'), join(home, '.npm'))
  const xdg = env.XDG_CACHE_HOME
  if (xdg && isAbsolute(xdg)) caches.push(xdg)
  if (process.platform === 'darwin') caches.push(join(home, 'Library', 'Caches'))
  return caches
}

/** A missing or unusable cache must not disable unrelated jobs. */
async function cacheDirectory(path: string, home: string, create: boolean) {
  try {
    const root = await canonicalPath(path)
    if (!isOutside(root, home)) return
    if (create) await mkdir(root, { recursive: true })
    else {
      const info = await stat(root).catch((error: NodeJS.ErrnoException) => {
        if (error.code !== 'ENOENT') throw error
      })
      if (info && !info.isDirectory()) return
    }
    return root
  } catch {
    return
  }
}

/** Use persistent cache locations, with individual tool directories on Windows. */
export async function writableCaches(env: NodeJS.ProcessEnv, create = true) {
  const home = await realpath(env.HOME!)
  const paths = [...new Set(standardCaches(env))]
  const roots = await Promise.all(paths.map(path => cacheDirectory(path, home, create)))
  return [...new Set(roots.filter(root => root !== undefined))]
}
