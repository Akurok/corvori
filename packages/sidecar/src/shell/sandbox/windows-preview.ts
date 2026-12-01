import { type ContainerRequest, spawn } from '@microsoft/mxc-sdk/v1'
import { readFile } from 'node:fs/promises'
import type { Readable, Writable } from 'node:stream'
import { finished } from 'node:stream/promises'

/** Drain output through EOF, or close the native pipe if its reader exits. */
function forward(source: Readable | null, output: Writable) {
  if (!source) return

  let disconnected = false
  output.on('error', () => {
    disconnected = true
    source.destroy()
  })

  source.pipe(output, { end: false })
  return finished(source, { cleanup: true }).catch((error) => {
    if (!disconnected) throw error
  })
}

const request: ContainerRequest = JSON.parse(
  await readFile(process.argv[2], 'utf8'),
)
const child = await spawn(request)
const stop = () => child.kill()
const input = child.standardInput
try {
  if (input) {
    process.stdin.pipe(input).on('error', () => process.stdin.unpipe(input))
  }
  const stdout = forward(child.standardOutput, process.stdout)
  const stderr = forward(child.standardError, process.stderr)
  process.on('SIGTERM', stop)
  const [result] = await Promise.all([child.wait(), stdout, stderr])
  process.exitCode = result.exitCode
} finally {
  if (input) process.stdin.unpipe(input)
  process.stdin.pause()
  process.off('SIGTERM', stop)
  child.dispose()
}
