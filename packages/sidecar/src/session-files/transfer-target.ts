import { parseScopedPath } from '@cv/core/workspace/scoped-path'
import { lstat } from 'node:fs/promises'
import path from 'node:path'
import { z } from 'zod'

import { assertPlainPath, inside } from '../agent-files/storage'
import { sessionFilePath } from './storage'

export const transferTargetSchema = z.object({
  sessionId: z.string(),
  operationId: z.string(),
  path: z.string(),
  binding: z.object({
    path: z.string(),
    authority: z.string(),
    root: z.object({
      path: z.string(),
      dev: z.number(),
      ino: z.number(),
      homeId: z.string().optional(),
    }),
  }).optional(),
})

export type TransferTarget = z.infer<typeof transferTargetSchema>

/** Use the original authorized target and reject substituted directories. */
export async function resolveTransferTarget(input: TransferTarget) {
  if (!input.binding) return sessionFilePath(input.sessionId, input.path)

  const parsed = parseScopedPath(input.path)
  const { path: target, root } = input.binding
  if (
    !parsed.explicit || parsed.scope === 'session' || !path.isAbsolute(target)
    || !path.isAbsolute(root.path) || !inside(root.path, target)
    || target === root.path
  ) throw new Error('Invalid attachment transfer target')

  await assertPlainPath(root.path)
  const current = await lstat(root.path)
  if (
    !current.isDirectory() || current.dev !== root.dev
    || current.ino !== root.ino
  ) throw new Error('Attachment transfer root changed')

  await assertPlainPath(target)
  return target
}
