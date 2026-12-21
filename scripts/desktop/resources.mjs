import { cp, stat } from 'node:fs/promises'
import { basename, join } from 'node:path'
import { fileURLToPath, URL } from 'node:url'

const stage = fileURLToPath(new URL('../../build/desktop/runtime/', import.meta.url))

/** The shell is bundled. Prevent discovery of the checkout's node_modules. */
export function beforeBuild() {
  return false
}

/** Builder ignores node_modules in extraResources. Preserve the staged native tree. */
export async function afterPack({ appOutDir, electronPlatformName, packager }) {
  const resources = electronPlatformName === 'darwin'
    ? join(appOutDir, packager.appInfo.productFilename + '.app', 'Contents/Resources')
    : join(appOutDir, 'resources')
  const target = join(resources, 'runtime', 'node_modules')
  await cp(join(stage, 'node_modules'), target, {
    recursive: true,
    verbatimSymlinks: true,
    filter: file => !['.bin', '.cache', '.env', '.env.local'].includes(basename(file)),
  })
  await stat(join(target, 'convex/bin/main.js'))
  if ((await stat(join(resources, 'app.asar'))).size > 5000000) {
    throw new Error('Unexpected dependencies in desktop archive')
  }
}
