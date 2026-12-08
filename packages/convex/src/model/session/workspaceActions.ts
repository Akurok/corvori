'use node'

import type { FolderWorkspace, WorkspaceFileLink, WorkspaceLinkSnapshot } from '@cv/core/types/workspace'
import { WORKSPACE_BINARY_LINK_REASON, WORKSPACE_TEXT_LIMIT_REASON } from '@cv/core/workspace/files'
import { isCompleteTextSnapshot } from '@cv/core/workspace/snapshot'

import { api, internal } from '../../_generated/api'
import type { Id } from '../../_generated/dataModel'
import type { ActionCtx } from '../../_generated/server'
import { authorizeAdmin } from '../../functions'
import type { ApprovalMode } from '../../validators/approvals'
import type { SessionMode } from '../../validators/sessionModes'
import { resolvePersonalWorkspace } from '../skills/runtime'
import { filesystemWorkspace } from '../tool/sessionFilesystem'

export async function createSession(
  ctx: ActionCtx,
  args: {
    activeAgentId?: Id<'agents'>
    folderId?: Id<'sessionFolders'>
    mode?: SessionMode
    approvalMode?: ApprovalMode
  },
): Promise<{ sessionId: Id<'sessions'> }> {
  return ctx.runMutation(api.sessions.create, args)
}

export async function listDirectories(
  ctx: ActionCtx,
  args: { path?: string; showHidden?: boolean },
): Promise<{
  path: string
  parent?: string
  entries: Array<{ name: string; path: string }>
}> {
  await authorizeAdmin(ctx)
  return postWorkspaceSidecar('/workspace/list-directories', {
    path: args.path,
    showHidden: args.showHidden,
  })
}

export async function listWorkspaceFiles(
  ctx: ActionCtx,
  args: { sessionId: Id<'sessions'> },
): Promise<{ files: string[]; truncated: boolean }> {
  const scope = await workspaceLinkScope(ctx, args.sessionId)
  return postWorkspaceSidecar('/workspace/list-files', scope)
}

export async function listFilesByRoot(
  ctx: ActionCtx,
  args: { root: string },
): Promise<{ files: string[]; truncated: boolean }> {
  await authorizeAdmin(ctx)
  return postWorkspaceSidecar('/workspace/list-files-by-root', {
    root: args.root,
  })
}

/**
 * Read a linked file's contents for context injection.
 * Called only from an authorized action.
 */
export async function readWorkspaceFileLink(args: {
  sessionId: Id<'sessions'>
  workspaceId: string
  workspace?: FolderWorkspace
  path: string
}): Promise<WorkspaceFileLink> {
  return postWorkspaceSidecar('/workspace/read-file', args)
}

type ResolvedFileLink = {
  path: string
  snapshot?: WorkspaceLinkSnapshot<Id<'_storage'>>
}

/**
 * Resolve `@path` mentions against the workspace. Every link is snapshotted
 * here: text and directories inline, binaries by reference into storage.
 */
export async function resolveFileLinks(
  ctx: ActionCtx,
  args: { sessionId: Id<'sessions'>; paths: string[] },
): Promise<ResolvedFileLink[]> {
  const scope = await workspaceLinkScope(ctx, args.sessionId)

  const unique = [...new Set(args.paths)]
  const results = await Promise.allSettled(
    unique.map(async (path) => {
      const link = await readWorkspaceFileLink({
        ...scope,
        path,
      })
      return {
        path: link.path,
        snapshot: snapshotFileLink(link),
      }
    }),
  )

  return results.flatMap((result) =>
    result.status === 'fulfilled' ? [result.value] : [],
  )
}

function snapshotFileLink(
  link: WorkspaceFileLink,
): WorkspaceLinkSnapshot<Id<'_storage'>> {
  if (link.kind === 'binary') {
    return {
      kind: 'skipped',
      path: link.path,
      reason: WORKSPACE_BINARY_LINK_REASON,
    }
  }
  if (link.kind === 'text' && !isCompleteTextSnapshot(link)) {
    return {
      kind: 'skipped',
      path: link.path,
      reason: WORKSPACE_TEXT_LIMIT_REASON,
    }
  }
  return link
}

async function workspaceLinkScope(
  ctx: ActionCtx,
  sessionId: Id<'sessions'>,
) {
  const identity = await authorizeAdmin(ctx)
  const scope = await ctx.runQuery(internal.sessions._getWorkspaceContext, {
    sessionId,
    subject: identity.subject,
  })
  const project = scope.agent
    ? await resolvePersonalWorkspace(scope.agent, scope.workspace)
    : scope.workspace
  const workspace = filesystemWorkspace({
    _id: scope.rootId,
    workspace: project,
  })
  return {
    sessionId: scope.rootId,
    workspaceId: workspace.workspaceId,
    workspace,
  }
}

async function postWorkspaceSidecar<T>(path: string, body: unknown) {
  const { postSidecar } = await import('../sidecar')
  return postSidecar<T>(path, body)
}
