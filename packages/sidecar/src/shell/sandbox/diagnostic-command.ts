import { SandboxManager, type SandboxRuntimeConfig } from '@anthropic-ai/sandbox-runtime'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { preparePreview } from './preview'

const execute = promisify(execFile)

type ProbeInvocation = {
  command: string
  commandId: string
  cwd: string
  shell: string
  filesystem: SandboxRuntimeConfig['filesystem']
}

/** Prepare a bounded diagnostic invocation using the selected backend's native transport. */
export async function prepareProbeCommand(input: ProbeInvocation) {
  const { command, commandId, cwd, shell, filesystem } = input
  const timeout = 30_000

  if (process.platform === 'win32' || process.platform === 'darwin') {
    // Exercise the same native policy, process transport and per-job tags as the sidecar.
    const preview = await preparePreview({
      sessionId: commandId,
      workspaceId: commandId,
      command,
      cwd,
      shell,
    }, [cwd])

    return async () => {
      try {
        const { file, args, env } = preview.prepared
        const options = {
          cwd: preview.prepared.cwd ?? cwd,
          env,
          timeout,
          windowsHide: true,
        }
        const { stdout, stderr } = await execute(file, args, options)
        await preview.publish?.()
        return { stdout, stderr, status: 0, tag: preview.tag }
      } catch (error) {
        const failure = error as {
          code?: number
          stdout?: string
          stderr?: string
        }
        if (typeof failure.code !== 'number') throw error
        return {
          stdout: failure.stdout ?? '',
          stderr: failure.stderr ?? '',
          status: failure.code,
          tag: preview.tag,
        }
      } finally {
        await preview.cleanup()
      }
    }
  }

  const { argv, env } = await SandboxManager.wrapWithSandboxArgv(
    command,
    shell,
    { filesystem },
    undefined,
    cwd,
    { commandId },
  )

  return async () => {
    try {
      const { stdout, stderr } = await execute(argv[0], argv.slice(1), {
        env,
        cwd,
        timeout,
        windowsHide: true,
      })
      return { stdout, stderr, status: 0 }
    } catch (error) {
      // The wrapper argv may contain transient proxy credentials.
      const failure = error as {
        code?: string | number
        stdout?: string
        stderr?: string
      }
      if (typeof failure.code !== 'number') {
        // eslint-disable-next-line preserve-caught-error -- execFile's error contains the proxy credentials in argv.
        throw new Error(
          `Native diagnostic failed to start or timed out (${
            failure.code ?? 'signal'
          })`,
        )
      }
      return {
        stdout: failure.stdout ?? '',
        stderr: failure.stderr ?? '',
        status: failure.code,
      }
    }
  }
}
