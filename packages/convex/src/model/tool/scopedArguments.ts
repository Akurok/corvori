import type { FolderWorkspace } from '@cv/core/types/workspace'

import { internal } from '../../_generated/api'
import type { Id } from '../../_generated/dataModel'
import type { ActionCtx } from '../../_generated/server'
import type { StreamExecutionArgs } from '../../validators/streams'
import { postSidecar } from '../sidecar'
import { resolvePersonalWorkspace } from '../skills/runtime'
import { filesystemWorkspace } from './sessionFilesystem'

type Workspace = {
  sessionId: Id<'sessions'>
  workspaceId: string
  workspace: FolderWorkspace
  sessionFilesOnly: boolean
}

export async function liveScopedWorkspace(
  ctx: ActionCtx,
  execution: StreamExecutionArgs,
  allowSessionOnly?: boolean,
): Promise<Workspace> {
  const live = await ctx.runQuery(
    allowSessionOnly
      ? internal.streams._getAttachmentFilesystemContext
      : internal.streams._getFilesystemContext,
    execution,
  )
  const sessionFilesOnly = !('agent' in live)
  const project = sessionFilesOnly
    ? undefined
    : await resolvePersonalWorkspace(live.agent, live.workspace)
  const workspace = filesystemWorkspace({
    _id: live.rootId,
    workspace: project,
  })
  return {
    sessionId: live.rootId,
    workspaceId: workspace.workspaceId,
    workspace,
    sessionFilesOnly,
  }
}

type ResolvedPath = {
  path: string
  uri: string
  authority: unknown
  root: { path: string; dev: number; ino: number; homeId?: string }
}

type PathOptions = {
  allowedPaths?: string[]
  inspect?: boolean
  allowUnscoped?: boolean
  unrestrictedFiles?: boolean
  inspectSensitive?: boolean
  approvedSensitivePath?: string
}

export async function resolveScopedArguments(
  ctx: ActionCtx,
  execution: StreamExecutionArgs,
  paths: string[],
  allowedPaths?: string[],
  inspection?: Pick<PathOptions, 'inspect' | 'inspectSensitive'>,
) {
  const workspace = await liveScopedWorkspace(ctx, execution)
  return resolveFilesystemArguments(workspace, paths, { allowedPaths, ...inspection })
}

export function resolveFilesystemArguments(
  { sessionFilesOnly, ...workspace }: Workspace,
  paths: string[],
  options: PathOptions,
) {
  return postSidecar<ResolvedPath[]>('/workspace/resolve-aliases', {
    ...workspace,
    paths,
    ...options,
    ...(sessionFilesOnly
      && { allowedPaths: undefined, inspect: false, unrestrictedFiles: false }),
  })
}
