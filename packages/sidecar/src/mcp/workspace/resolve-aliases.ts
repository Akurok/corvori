import { assertPersonalScope, selectFileWorkspace } from '@cv/core/workspace/personal'
import { isScopedPath } from '@cv/core/workspace/scoped-path'
import { stat } from 'node:fs/promises'
import { pathToFileURL } from 'node:url'
import { z } from 'zod'

import { withFilesystemOperation, workspaceContextSchema } from './context'
import { resolveFileToolPath } from './file-path'
import { requireWorkspace } from './resolve-workspace'

export const resolveAliasesSchema = z.object({
  sessionId: z.string(),
  workspaceId: z.string(),
  workspace: workspaceContextSchema,
  paths: z.array(z.string()),
  allowedPaths: z.array(z.string()).optional(),
  inspect: z.boolean().optional(),
})

type Input = z.infer<typeof resolveAliasesSchema>
type Scope = Omit<Input, 'paths'>

/** Resolve an explicit scope with the same authority as a built-in file tool. */
export async function resolveAlias(input: Scope, alias: string) {
  if (!isScopedPath(alias)) throw new Error('Expected a scoped filesystem path')
  const selected = selectFileWorkspace(input.workspace, alias)
  const workspace = await requireWorkspace(input.sessionId, input.workspaceId,
    selected)
  const target = await resolveFileToolPath(
    workspace.root,
    alias,
    input.allowedPaths,
    workspace.roots,
    workspace.grantRoot,
  )
  assertPersonalScope(selected, target.absolutePath)
  return { selected, workspace, target }
}

/** Resolve a batch under the project and personal-folder transition guards. */
export function resolveAliases(input: Input) {
  return withFilesystemOperation(input,
    () => Promise.all(input.paths.map(async (alias) => {
      const { selected, workspace, target } = await resolveAlias(input, alias)
      if (target.forbidden && !target.allowed && !input.inspect) {
        throw new Error(`Path requires an explicit grant: ${alias}`)
      }
      const root = await stat(workspace.root)
      return {
        path: target.absolutePath,
        uri: pathToFileURL(target.absolutePath).href,
        root: {
          path: workspace.root,
          dev: root.dev,
          ino: root.ino,
          homeId: selected.fileScope === 'agent'
            ? selected.agentHome?.homeId ?? selected.agentHome?.agentId
            : undefined,
        },
        authority: [
          selected.fileScope,
          workspace.root,
          root.dev,
          root.ino,
          selected.folderId,
          selected.revision,
          selected.agentHome?.homeId,
          selected.agentHome?.revision,
        ],
      }
    })))
}
