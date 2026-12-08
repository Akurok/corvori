import { internal } from '../../_generated/api'
import type { ActionCtx } from '../../_generated/server'
import type { StreamExecutionArgs } from '../../validators/streams'
import { postSidecar } from '../sidecar'
import { resolvePersonalWorkspace } from '../skills/runtime'
import { filesystemWorkspace } from './sessionFilesystem'

export async function liveScopedWorkspace(
  ctx: ActionCtx,
  execution: StreamExecutionArgs,
) {
  const live = await ctx.runQuery(internal.streams._getFilesystemContext,
    execution)
  const project = await resolvePersonalWorkspace(live.agent, live.workspace)
  const workspace = filesystemWorkspace({
    _id: live.rootId,
    workspace: project,
  })
  return {
    sessionId: live.rootId,
    workspaceId: workspace.workspaceId,
    workspace,
  }
}

type ResolvedPath = {
  path: string
  uri: string
  authority: unknown
  root: { path: string; dev: number; ino: number; homeId?: string }
}

export async function resolveScopedArguments(
  ctx: ActionCtx,
  execution: StreamExecutionArgs,
  paths: string[],
  allowedPaths?: string[],
  inspect?: boolean,
) {
  const workspace = await liveScopedWorkspace(ctx, execution)
  return postSidecar<ResolvedPath[]>('/workspace/resolve-aliases', {
    ...workspace,
    paths,
    allowedPaths,
    inspect,
  })
}
