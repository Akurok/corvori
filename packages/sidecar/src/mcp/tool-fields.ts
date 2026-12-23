import { editFileFields as editFileInput, readFileFields as readFileInput, writeFileFields as writeFileInput } from '@cv/core/types/workspace-tools'
import { z } from 'zod'

import { workspaceContextSchema } from './workspace/context'

const fileAccessFields = {
  requirePathGrant: z.literal(true).optional(),
  allowedPaths: z.array(z.string()).optional(),
  allowOutsideWorkspace: z.boolean().optional(),
  approvedTarget: z.string().optional(),
  approvedSensitivePath: z.string().optional(),
  unrestrictedFiles: z.boolean().optional(),
}

const workspaceFields = {
  sessionId: z.string(),
  workspaceId: z.string(),
  workspace: workspaceContextSchema,
}

export const readFileFields = {
  ...workspaceFields,
  ...readFileInput,
  ...fileAccessFields,
} as const

export const writeFileFields = {
  ...workspaceFields,
  ...writeFileInput,
  ...fileAccessFields,
} as const

export const editFileFields = {
  ...workspaceFields,
  ...editFileInput,
  ...fileAccessFields,
} as const

export const shellFields = {
  ...workspaceFields,
  command: z.string(),
  cwd: z.string().optional(),
  allowedPaths: z.array(z.string()).optional(),
  timeout: z.number().optional(),
  allowSandboxNetworkAccess: z.boolean().optional(),
} as const
