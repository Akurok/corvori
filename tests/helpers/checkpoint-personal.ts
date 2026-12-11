import { withAgentHome } from '@cv/core/workspace/personal'
import { managedHome } from '@cv/sidecar/agent-files/storage'
import * as checkpointModule from '@cv/sidecar/checkpoints/manager'
import type { BeginCapture } from '@cv/sidecar/checkpoints/types'
import { createApp } from '@cv/sidecar/main'
import { spyOn } from 'bun:test'
import { mkdir } from 'node:fs/promises'
import path from 'node:path'

import { checkpointFixture } from './turn-checkpoints'

export async function checkpointPersonalFixture(
  cleanup: string[],
  teardown: Array<() => void>,
) {
  const f = await checkpointFixture(cleanup)
  const manager = f.manager
  const previous = process.env.CHAT_SIDECAR_DATA_DIR
  process.env.CHAT_SIDECAR_DATA_DIR = path.join(f.root, 'sidecar-data')
  const mock = spyOn(checkpointModule, 'checkpoints').mockReturnValue(manager)
  teardown.push(() => {
    mock.mockRestore()
    if (previous === undefined) delete process.env.CHAT_SIDECAR_DATA_DIR
    else process.env.CHAT_SIDECAR_DATA_DIR = previous
  })
  const home = {
    ownerId: 'owner',
    agentId: 'agent',
    path: managedHome('owner', 'agent'),
    revision: 0,
  }
  await mkdir(home.path, { recursive: true })
  const first = {
    ...f.begin,
    sessionId: 'scheduled',
    workspace: { ...withAgentHome(f.begin.workspace, home), sessionFiles: true },
  }
  const second = {
    groupId: 'interactive',
    participantId: 'interactive',
    sessionId: 'interactive',
    workspace: { ...withAgentHome(undefined, home), sessionFiles: true },
  }
  return { ...f, manager, first, second, home, app: createApp((_, next) => next()) }
}

export function context(turn: BeginCapture) {
  return {
    sessionId: turn.sessionId,
    workspaceId: turn.workspace.workspaceId,
    workspace: turn.workspace,
  }
}

export function finish(turn: BeginCapture) {
  return { ...turn, checkpointId: turn.groupId, root: true }
}

export function restore(turn: BeginCapture) {
  return {
    ...context(turn),
    checkpointId: turn.groupId,
    operationId: 'undo',
    revision: 0,
    direction: 'revert' as const,
    allowedPaths: [],
  }
}
