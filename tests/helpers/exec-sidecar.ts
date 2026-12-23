import { rm, symlink, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { createTempDirectory } from './temp-directory'

/** Boots the packaged sidecar on an ephemeral port with a disposable data directory. */
export async function startExecSidecar() {
  const dir = await createTempDirectory('corvori-exec-')
  const secret = crypto.randomUUID()
  const data = join(dir, 'data')
  const env = {
    ...process.env,
    CHAT_DATA_DIR: data,
    CORVORI_BUILD_ROOT: data,
    CHAT_SIDECAR_DATA_DIR: data,
    MCP_PORT: '0',
    SIDECAR_SECRET: secret,
  }
  let server: ReturnType<typeof Bun.spawn> | undefined
  async function close() {
    server?.kill()
    await server?.exited
    await rm(dir, { recursive: true, force: true })
  }
  try {
    const build = Bun.spawn([
      process.execPath,
      '--no-env-file',
      '-e',
      "import {buildSidecar} from './scripts/sidecar'; await buildSidecar()",
    ], { env, stdout: 'ignore', stderr: 'inherit' })
    if (await build.exited !== 0) {
      throw new Error('Workspace sidecar build failed')
    }
    await symlink(resolve('node_modules'), join(dir, 'node_modules'), 'dir')
    await writeFile(join(dir, 'package.json'), '{"type":"module"}')
    const proc = Bun.spawn(['node', join(data, 'build/sidecar/main.js')], {
      cwd: dir,
      env,
      stdout: 'pipe',
      stderr: 'inherit',
    })
    server = proc
    const reader = proc.stdout.getReader()
    const { value } = await reader.read()
    reader.releaseLock()
    const port = Number(
      /Local server running on http:\/\/localhost:(\d+)/.exec(
        new TextDecoder().decode(value),
      )?.[1],
    )
    if (!port) throw new Error('Workspace sidecar failed to listen')
    return { url: 'http://127.0.0.1:' + port, dir, secret, close }
  } catch (error) {
    await close()
    throw error
  }
}
