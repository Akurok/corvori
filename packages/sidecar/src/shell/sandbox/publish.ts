import { checkpoints } from '../../checkpoints/manager'
import type { DockerPublisher } from './docker-projection'

/** Publishes a private job's already-discovered changes in a single write claim. */
export function publishWorkspaceChanges(
  sessionId: string,
  groupId: string | null,
  publish: DockerPublisher,
  signal?: AbortSignal,
) {
  return publish(undefined,
    (targets, apply) =>
      checkpoints().write(sessionId, targets, (writer) => {
        signal?.throwIfAborted()
        return apply(writer.trackFile, signal)
      }, { captureGroupId: groupId, signal }))
}
