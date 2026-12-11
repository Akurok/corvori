import { type PreparedShell, type ShellEnvironment, spawnShellPipes } from '../../shell/launch'
import { killProcessTree } from '../../shell/system-shell'

const MAX_COMMAND_BYTES = 100_000
const TRUNCATED_MARKER = '\n[truncated]\n'

type Command = {
  command: string
  cwd: string
  timeoutSeconds: number
  signal?: AbortSignal
  environment?: ShellEnvironment
  prepared?: PreparedShell
  trackJob?: (pid?: number) => Promise<void>
}

export async function runCommand(
  { command, cwd, timeoutSeconds, signal, environment, prepared, trackJob }: Command,
) {
  return new Promise<{ exitCode: number | null; output: string }>(
    (resolve, reject) => {
      signal?.throwIfAborted()
      const child = spawnShellPipes(
        { prepared, command, cwd, environment },
        'ignore',
      )

      let output = ''
      let killed = false
      let startError: Error | undefined

      const append = (chunk: Buffer) => {
        output = appendCommandOutput(output, chunk)
      }

      const kill = () => {
        killed = true
        killProcessTree(child.pid, () => child.kill())
      }

      const timeout = setTimeout(kill, timeoutSeconds * 1000)
      const onAbort = () => kill()
      const registered = trackJob?.(child.pid).catch((error: unknown) => {
        kill()
        return { error }
      })

      child.stdout?.on('data', append)
      child.stderr?.on('data', append)

      signal?.addEventListener('abort', onAbort, { once: true })

      child.once('error', (error) => {
        startError = error
      })

      child.once('close', async (exitCode) => {
        clearTimeout(timeout)

        signal?.removeEventListener('abort', onAbort)

        const text = output.trim() || '(no output)'

        const failure = await registered
        if (failure) {
          reject(failure.error)
        } else if (startError) {
          reject(startError)
        } else if (killed) {
          reject(new Error(`Command timed out or was aborted\n\n${text}`))
        } else if (exitCode && exitCode !== 0) {
          reject(new Error(`${text}\n\nCommand exited with code ${exitCode}`))
        } else {
          resolve({ exitCode, output: text })
        }
      })
    },
  )
}

export function appendCommandOutput(output: string, chunk: Buffer | string) {
  return truncateCommandOutput(output + chunk.toString())
}

export function truncateCommandOutput(output: string) {
  if (output.length <= MAX_COMMAND_BYTES) return output

  const available = MAX_COMMAND_BYTES - TRUNCATED_MARKER.length
  const headLength = Math.ceil(available / 2)
  const tailLength = Math.floor(available / 2)

  return `${output.slice(0, headLength)}${TRUNCATED_MARKER}${output.slice(-tailLength)}`
}
