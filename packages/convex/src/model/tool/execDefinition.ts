'use node'

import { normalizeToolDescription } from '@cv/core/approval-presentation'
import * as ToolNames from '@cv/core/tool-names'
import { TOOL_DESCRIPTIONS } from '@cv/core/types/tool-descriptions'
import { EXEC_LIMITS } from '@cv/core/workspace/exec'
import { z } from 'zod'

import { ToolError } from '../../errors'
import { missingToolMessage, TOOL_RUNTIME_UNAVAILABLE, TOOL_UNAVAILABLE } from './lookupErrors'
import { findToolName, providerToolName, type ToolDefinition } from './manifest'
import type { SessionTools } from './sessionTools'

const execInputSchema = z.strictObject({
  desc: z.string().optional().describe(
    'Short one-line summary of what the script does. Pass this first.',
  ),
  code: z.string().min(1).max(EXEC_LIMITS.source),
  structured: z.boolean().optional(),
})

const listTool = {
  description: TOOL_DESCRIPTIONS[ToolNames.LIST_TOOL_NAME],
  inputSchema: z.strictObject({}),
}

const infoTool = {
  description: TOOL_DESCRIPTIONS[ToolNames.INFO_TOOL_NAME],
  inputSchema: z.strictObject({ name: z.string().min(1) }),
}

const discovery = {
  [ToolNames.LIST_TOOL_NAME]: listTool,
  [ToolNames.INFO_TOOL_NAME]: infoTool,
}

const execWireDefinitions: ToolDefinition[] = [
  {
    name: ToolNames.EXEC_TOOL_NAME,
    description: TOOL_DESCRIPTIONS[ToolNames.EXEC_TOOL_NAME],
    inputSchema: JSON.stringify(
      z.toJSONSchema(execInputSchema, { target: 'draft-7' }),
    ),
  },
  ...Object.entries(discovery).map(([name, { description, inputSchema }]) => ({
    name,
    description,
    inputSchema: JSON.stringify(
      z.toJSONSchema(inputSchema, { target: 'draft-7' }),
    ),
  })),
]

export function execDefinitions(frozen: ToolDefinition[], enabled = frozen.length > 0) {
  return enabled ? [...frozen, ...execWireDefinitions] : frozen
}

/** Builds discovery handlers and the exec contract owned by the stream engine. */
export async function createExecTools(
  getRuntime: () => Promise<SessionTools | undefined>,
) {
  const { tool } = await import('ai')
  return {
    [ToolNames.EXEC_TOOL_NAME]: tool({
      description: TOOL_DESCRIPTIONS[ToolNames.EXEC_TOOL_NAME],
      inputSchema: z.preprocess(normalizeToolDescription, execInputSchema),
    }),
    [ToolNames.LIST_TOOL_NAME]: tool({
      ...listTool,
      execute: async input =>
        discoverExecTool(await getRuntime(), ToolNames.LIST_TOOL_NAME, input),
    }),
    [ToolNames.INFO_TOOL_NAME]: tool({
      ...infoTool,
      execute: async input => {
        const definition = await discoverExecTool(
          await getRuntime(),
          ToolNames.INFO_TOOL_NAME,
          input,
        )
        // Convex reserves $-prefixed object keys in the persisted tool result.
        return JSON.stringify(definition)
      },
    }),
  }
}

/** Reads the current contracts for both provider and QuickJS discovery calls. */
export async function discoverExecTool(
  runtime: SessionTools | undefined,
  toolName: string,
  input: unknown,
) {
  if (!runtime) throw new ToolError(TOOL_RUNTIME_UNAVAILABLE)
  const definitions = runtime.discovery ?? runtime.current.definitions ?? []

  if (toolName === ToolNames.LIST_TOOL_NAME) {
    if (!definitions.length) throw new ToolError('No tools are enabled')
    listTool.inputSchema.parse(input)
    return definitions.map(({ name, description }) => ({
      name: providerToolName(name),
      description: description?.split('\n')[0]?.slice(0, 240),
    }))
  }

  const { name } = infoTool.inputSchema.parse(input)
  const definition = definitions.find(entry => providerToolName(entry.name) === name)
  if (!definition) {
    if (ToolNames.EXEC_TOOLS.some(tool => tool === name)) {
      throw new ToolError('This tool has no discoverable definition.')
    }
    const message = findToolName(runtime.current, name)
      ? TOOL_UNAVAILABLE
      : missingToolMessage(name, runtime.frozen)
    throw new ToolError(message)
  }
  await runtime.assertAccess(definition.name)
  return {
    name,
    description: definition.description,
    inputSchema: JSON.parse(definition.inputSchema),
  }
}
