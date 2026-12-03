'use node'

import { isWorkspaceFunction, PROGRAM_LIMITS, PROGRAM_TOOL } from '@cv/core/workspace/program'
import type { ToolDefinition } from './manifest'

const schema = {
  type: 'object' as const,
  properties: {
    code: {
      type: 'string' as const,
      minLength: 1,
      maxLength: PROGRAM_LIMITS.source,
    },
  },
  required: ['code'],
  additionalProperties: false,
}

/** Projects current workspace contracts onto the provider's single JavaScript tool. */
export function programDefinitions(frozen: ToolDefinition[], current = frozen) {
  const ordinary = frozen.filter(({ name }) =>
    !isWorkspaceFunction(name) && name !== PROGRAM_TOOL
  )
  const workspace = current.filter(({ name }) => isWorkspaceFunction(name))
  if (!workspace.length) return ordinary
  const description = [
    'Run an async JavaScript function body. Await tools.NAME(args) and return a compact JSON result. File images are forwarded automatically.',
    'Use Promise.all or Promise.allSettled for independent operations. Await dependent actions and edits to the same file. Each call uses normal tool approvals. Denial rejects its promise.',
    'Read results are text or image metadata. Shell results contain status, text, exitCode and job references. Workspace functions available:',
    ...workspace.map(tool =>
      `tools.${tool.name}: ${
        tool.description ?? ''
      }\nInput: ${tool.inputSchema}`
    ),
  ].join('\n')
  return [...ordinary, {
    name: PROGRAM_TOOL,
    description,
    inputSchema: JSON.stringify(schema),
  }]
}

/** The stream engine owns execution after the SDK validates the provider call. */
export async function createProgramTool(description: string) {
  const [{ tool }, { z }] = await Promise.all([import('ai'), import('zod')])
  return tool({
    description,
    inputSchema: z.strictObject({
      code: z.string().min(1).max(PROGRAM_LIMITS.source),
    }),
  })
}
