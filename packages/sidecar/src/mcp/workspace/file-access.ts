import type { FolderWorkspace } from '@cv/core/types/workspace'

import { APP_NAME } from '@cv/core/const'
import { sessionDirectory } from '../../session-files/storage'
import { userShellEnvironment } from '../../shell/environment'
import { writableCaches } from '../../shell/sandbox/cache-paths'
import { privateShellPaths } from '../../shell/sandbox/private-paths'
import { isOutside } from './access'

type FileAccess = {
  sessionId: string
  workspace?: FolderWorkspace
  approvedTarget?: string
  approvedSensitivePath?: string
  unrestrictedFiles?: boolean
}

type Target = { absolutePath: string; sensitive?: boolean }

/** Apply the same internal storage boundary to every file content operation. */
export async function assertFileContentAccess(input: FileAccess, target: Target) {
  const { absolutePath, sensitive } = target
  if (input.approvedTarget && absolutePath !== input.approvedTarget) {
    throw new Error('The approved file target changed before use')
  }
  const personal = [
    input.workspace?.sessionFiles ? sessionDirectory(input.sessionId) : undefined,
    input.workspace?.agentHome?.path,
  ]
  const privatePaths = await privateShellPaths([])
  const ownFiles = personal.some((root) => root && !isOutside(root, absolutePath))
  if (!ownFiles && privatePaths.some((root) => !isOutside(root, absolutePath))) {
    throw new Error(`Access to private ${APP_NAME} storage is denied`)
  }
  if (
    sensitive && !input.unrestrictedFiles && input.approvedSensitivePath !== absolutePath
  ) {
    throw new Error('Direct access to a sensitive file requires approval')
  }
}

/** Standard caches are writable through file tools and sandboxed shell jobs. */
export async function fileWriteRoots(roots: string[]) {
  const caches = await writableCaches(userShellEnvironment(), false).catch(() => [])
  return [...roots, ...caches]
}
