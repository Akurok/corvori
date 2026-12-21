import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { buildSidecar, resolveNodeBinary } from '~/scripts/sidecar'

let packaged: ReturnType<typeof buildSidecar> | undefined

/** Start the packaged Node sidecar with a fresh authority and wait until its HTTP server answers. */
export async function nativeShellSidecar(
  directory: string,
  mode?: 'pipe' | 'pty',
  options?: { cwd: string; node?: string },
) {
  const entry = await (packaged ??= buildSidecar())
  const reservation = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    fetch: () => new Response(),
  })
  const port = reservation.port!
  reservation.stop(true)
  const url = 'http://127.0.0.1:' + port
  const home = await mkdtemp(join(tmpdir(), 'cv-shell-home-'))
  const child = Bun.spawn([options?.node ?? resolveNodeBinary(), entry], {
    cwd: options?.cwd,
    env: {
      CHAT_DATA_DIR: join(dirname(entry), '../..'),
      HOME: home,
      ...(process.platform === 'win32' && {
        ProgramFiles: process.env.ProgramFiles,
        SystemRoot: process.env.SystemRoot,
        LOCALAPPDATA: join(home, 'AppData', 'Local'),
        USERPROFILE: home,
        TEMP: process.env.TEMP,
        TMP: process.env.TMP,
      }),
      PATH: process.env.PATH,
      TMPDIR: process.env.TMPDIR,
      SIDECAR_SECRET: 'corvori-test-sidecar-credential',
      MCP_PORT: String(port),
      CHAT_SIDECAR_DATA_DIR: directory,
      ...(mode && { CHAT_JOB_MODE: mode }),
    },
    stdout: 'ignore',
    stderr: 'inherit',
  })
  const close = async () => {
    child.kill()
    await child.exited
    await rm(home, { recursive: true, force: true })
  }
  for (let i = 0; i < 100; i++) {
    if (child.exitCode !== null) break
    if (
      await fetch(url + '/health')
        .then((r) => r.ok)
        .catch(() => false)
    ) {
      return { url, home, close }
    }
    await Bun.sleep(50)
  }
  await close()
  throw new Error('Packaged shell sidecar did not start')
}
