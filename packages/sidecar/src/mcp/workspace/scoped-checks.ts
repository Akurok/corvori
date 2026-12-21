import type { PathCheckResult } from '@cv/core/workspace/path-policy'
import { assertPersonalScope } from '@cv/core/workspace/personal'
import { parseScopedPath, scopedDisplayPath } from '@cv/core/workspace/scoped-path'
import { dirname } from 'node:path'
import { z } from 'zod'

import { checkPaths } from './check-paths'
import { workspaceContextSchema } from './context'
import { fileWriteRoots } from './file-access'
import { selectFileToolScope } from './file-path'
import { assertInside } from './paths'
import { requireWorkspace } from './resolve-workspace'

export const checkPathsSchema = z.strictObject({
  sessionId: z.string(),
  workspaceId: z.string(),
  workspace: workspaceContextSchema,
  paths: z.array(z.string()),
  allowedPaths: z.array(z.string()).optional(),
})

type CheckInput = z.infer<typeof checkPathsSchema>

/** Resolve literal file tool targets against their selected workspace. */
export async function checkScopedPaths(input: CheckInput): Promise<PathCheckResult> {
  const result: PathCheckResult = {
    complete: true,
    resolved: [],
    uncovered: [],
  }
  for (const filePath of input.paths) {
    appendResult(result, await checkFilePath(input, filePath))
  }
  return result
}

async function checkFilePath(input: CheckInput, candidate: string) {
  const { workspace: selected, filePath } = selectFileToolScope({
    workspace: input.workspace,
    filePath: candidate,
  })
  const workspace = await requireWorkspace(
    input.sessionId,
    input.workspaceId,
    selected,
  )
  const parsed = parseScopedPath(filePath)
  const checked = await checkPaths(
    workspace.root,
    { paths: [parsed.path], allowedPaths: input.allowedPaths, literal: true },
    await fileWriteRoots(workspace.roots),
    workspace.grantRoot,
  )
  const canonical = canonicalGrants(checked)
  for (const item of checked.resolved) {
    if (parsed.explicit) assertInside(workspace.root, item.absolutePath)
    assertPersonalScope(selected, item.absolutePath)
    item.path = scopedDisplayPath(filePath, item.path)
    item.writeDirectory = dirname(item.absolutePath)
  }
  return canonical
}

function canonicalGrants(result: PathCheckResult): PathCheckResult {
  const { resolved, uncovered } = result
  return {
    ...result,
    uncovered: uncovered.map(
      (value) => resolved.find((item) => item.path === value)?.absolutePath ?? value,
    ),
  }
}

function appendResult(target: PathCheckResult, source: PathCheckResult) {
  target.complete &&= source.complete
  target.resolved.push(...source.resolved)
  target.uncovered = [...new Set([...target.uncovered, ...source.uncovered])]
}
