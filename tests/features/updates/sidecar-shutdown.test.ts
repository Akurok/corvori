import { test } from 'bun:test'
import { join } from 'node:path'
import { resolveNodeBinary } from '~/scripts/sidecar'

test('sidecar shutdown closes streams and drains subsystems under Node', async () => {
  const { outputs } = await Bun.build({
    entrypoints: [join(import.meta.dir, 'sidecar-shutdown.node.ts')],
    target: 'node',
    packages: 'external',
  })

  const child = Bun.spawn([resolveNodeBinary(), '--input-type=module', '-'], {
    stdin: outputs[0],
    stdout: 'pipe',
    stderr: 'pipe',
    timeout: 5000,
  })
  const [code, stdout, stderr] = await Promise.all([
    child.exited,
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
  ])
  if (code !== 0) {
    throw new Error(
      `Node shutdown tests exited with code ${code}\n${stdout}${stderr}`,
    )
  }
}, 10_000)
