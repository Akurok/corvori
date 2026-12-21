import { execFile } from 'node:child_process'
import { promisify } from 'node:util'

import { preparePreview } from './preview'

const execute = promisify(execFile)

type ProbeInvocation = {
  command: string
  commandId: string
  cwd: string
  shell: string
}

/** Prepare a bounded diagnostic through the production launcher. */
export async function prepareProbeCommand(
  { command, commandId, cwd, shell }: ProbeInvocation,
) {
  const preview = await preparePreview({
    sessionId: commandId,
    workspaceId: commandId,
    command,
    cwd,
    shell,
    allowSandboxNetworkAccess: false,
  }, [cwd])
  return async () => {
    try {
      const { file, args, env } = preview.prepared
      const { stdout, stderr } = await execute(file, args, {
        cwd: preview.prepared.cwd ?? cwd,
        env,
        timeout: 30_000,
        windowsHide: true,
      })
      return { stdout, stderr, status: 0, tag: preview.tag }
    } catch (error) {
      const failure = error as { code?: number; stdout?: string; stderr?: string }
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
