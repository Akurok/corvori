import { assertPersonalScope, selectFileWorkspace } from '@cv/core/workspace/personal'
import { isScopedPath } from '@cv/core/workspace/scoped-path'
import { stat } from 'node:fs/promises'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { z } from 'zod'

import { isOutside } from './access'
import { withFilesystemOperation, workspaceContextSchema } from './context'
import { assertFileContentAccess } from './file-access'
import { resolveFileToolPath, selectFileToolScope } from './file-path'
import { requireWorkspace } from './resolve-workspace'

export const resolveAliasesSchema = z.object({
  sessionId: z.string(),
  workspaceId: z.string(),
  workspace: workspaceContextSchema,
  paths: z.array(z.string()),
  allowedPaths: z.array(z.string()).optional(),
  inspect: z.boolean().optional(),
  allowUnscoped: z.boolean().optional(),
  approvedSensitivePath: z.string().optional(),
  unrestrictedFiles: z.boolean().optional(),
  inspectSensitive: z.boolean().optional(),
})

type Input = z.infer<typeof resolveAliasesSchema>
type Scope = Omit<Input, 'paths'>

/** Resolve an explicit scope with the same authority as a built-in file tool. */
export async function resolveAlias(input: Scope, alias: string) {
  if (!isScopedPath(alias)) throw new Error('Expected a scoped filesystem path')
  return resolvePath(input, selectFileWorkspace(input.workspace, alias), alias)
}

async function resolvePath(
  input: Scope,
  selected: Scope['workspace'],
  filePath: string,
  allowOutsideWorkspace = false,
) {
  const workspace = await requireWorkspace(input.sessionId, input.workspaceId, selected)
  const target = await resolveFileToolPath(
    workspace.root,
    filePath,
    input.allowedPaths,
    workspace.roots,
    workspace.grantRoot,
    allowOutsideWorkspace,
  )
  assertPersonalScope(selected, target.absolutePath)
  return { selected, workspace, target }
}

async function resolveFileTarget(input: Scope, filePath: string) {
  const scoped = selectFileToolScope({ workspace: input.workspace, filePath })
  return resolvePath(input, scoped.workspace, scoped.filePath, input.inspect)
}

/** Resolve a batch under the project and personal-folder transition guards. */
export function resolveAliases(input: Input) {
  return withFilesystemOperation(input,
    () => Promise.all(input.paths.map(filePath => resolveTarget(input, filePath))))
}

async function resolveTarget(input: Scope, filePath: string) {
  const unscoped = input.allowUnscoped && !isScopedPath(filePath)
  const { selected, workspace, target } = unscoped
    ? await resolveFileTarget(input, filePath)
    : await resolveAlias(input, filePath)
  if (target.forbidden && !target.allowed && !input.inspect) {
    throw new Error(`Path requires an explicit grant: ${filePath}`)
  }
  await assertFileContentAccess({
    ...input,
    approvedSensitivePath: input.inspectSensitive
      ? target.absolutePath
      : input.approvedSensitivePath,
  }, target)
  const targetPath = target.absolutePath
  // Use a stable root even when a copy will create missing parent directories.
  const rootPath = unscoped
    ? workspace.roots.find(root => !isOutside(root, targetPath))
      ?? path.parse(targetPath).root
    : workspace.root
  const { dev, ino } = await stat(rootPath)
  const homeId = selected.fileScope === 'agent'
    ? selected.agentHome?.homeId ?? selected.agentHome?.agentId
    : undefined
  return {
    path: targetPath,
    uri: pathToFileURL(targetPath).href,
    root: { path: rootPath, dev, ino, homeId },
    authority: [
      selected.fileScope,
      rootPath,
      dev,
      ino,
      selected.folderId,
      selected.revision,
      selected.agentHome?.homeId,
      selected.agentHome?.revision,
    ],
  }
}
