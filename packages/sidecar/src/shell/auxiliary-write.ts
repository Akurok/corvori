import { checkpoints, type CheckpointWriter } from '../checkpoints/manager'
import type { CheckpointScope } from '../checkpoints/scope'
import type { SandboxPreview } from './sandbox/preview'

type AuxiliaryWrite = {
  sessionId: string
  scopes: CheckpointScope[]
  home?: string
  job?: SandboxPreview
  signal?: AbortSignal
  revalidate: () => Promise<void>
}

type RunAuxiliary<T> = (control: {
  trackJob?: CheckpointWriter['trackJob']
}) => Promise<T>

/** Keeps shell writers scoped until their processes finish. */
export async function runAuxiliaryWrite<T>(input: AuxiliaryWrite, run: RunAuxiliary<T>) {
  const { sessionId, job, signal } = input
  const manager = checkpoints()
  let release = () => {}
  let pid: number | undefined
  try {
    const owner = await manager.write(sessionId, input.scopes, async (writer) => {
      await input.revalidate()
      if (input.home) await writer.reserveDirectory(input.home)
      release = writer.retainCapture()
      return writer.groupId
    }, { signal })

    return await run({
      trackJob: async (child) => {
        pid = child
        await manager.trackProcess(owner, input.scopes, child)
      },
    })
  } finally {
    try {
      await job?.cleanup()
    } finally {
      release()
      await manager.finishJob(sessionId, pid)
    }
  }
}
