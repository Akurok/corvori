'use node'

import { TOOL_DESCRIPTIONS } from '@cv/core/types/tool-descriptions'
import { PROGRAM_LIMITS } from '@cv/core/workspace/program'
import * as ToolNames from '@cv/core/tool-names'
import { z } from 'zod'

import { ToolError } from '../../errors'
import type { ToolDefinition } from './manifest'
import type { SessionTools } from './sessionTools'

const executeSchema = {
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

const programWireDefinitions: ToolDefinition[] = [
  {
    name: ToolNames.EXECUTE_TOOL_NAME,
    description: TOOL_DESCRIPTIONS[ToolNames.EXECUTE_TOOL_NAME],
    inputSchema: JSON.stringify(executeSchema),
  },
  ...Object.entries(discovery).map(([name, { description, inputSchema }]) => ({
    name,
    description,
    inputSchema: JSON.stringify(
      z.toJSONSchema(inputSchema, { target: 'draft-7' }),
    ),
  })),
]

export function programDefinitions(frozen: ToolDefinition[]) {
  return frozen.length ? [...frozen, ...programWireDefinitions] : frozen
}

/** Builds discovery handlers and the execute contract owned by the stream engine. */
export async function createProgramTools(
  getRuntime: () => Promise<SessionTools | undefined>,
) {
  const { tool } = await import('ai')
  return {
    [ToolNames.EXECUTE_TOOL_NAME]: tool({
      description: TOOL_DESCRIPTIONS[ToolNames.EXECUTE_TOOL_NAME],
      inputSchema: z.strictObject({
        code: z.string().min(1).max(PROGRAM_LIMITS.source),
      }),
    }),
    [ToolNames.LIST_TOOL_NAME]: tool({
      ...listTool,
      execute: async input =>
        discoverProgramTool(await getRuntime(), ToolNames.LIST_TOOL_NAME, input),
    }),
    [ToolNames.INFO_TOOL_NAME]: tool({
      ...infoTool,
      execute: async input =>
        discoverProgramTool(await getRuntime(), ToolNames.INFO_TOOL_NAME, input),
    }),
  }
}

/** Reads the current contracts for both provider and QuickJS discovery calls. */
export async function discoverProgramTool(
  runtime: SessionTools | undefined,
  toolName: string,
  input: unknown,
) {
  if (!runtime) throw new ToolError('Tool manifest is unavailable')
  const definitions = runtime.discovery ?? runtime.current.definitions ?? []
  if (!definitions.length) throw new ToolError('No tools are enabled')

  if (toolName === ToolNames.LIST_TOOL_NAME) {
    listTool.inputSchema.parse(input)
    return definitions.map(({ name, description }) => ({
      name,
      description: description?.split('\n')[0]?.slice(0, 240),
    }))
  }

  const { name } = infoTool.inputSchema.parse(input)
  const definition = definitions.find(entry => entry.name === name)
  if (!definition) throw new ToolError('Unknown or disabled tool')
  await runtime.assertAccess(name)
  return {
    name,
    description: definition.description,
    inputSchema: JSON.parse(definition.inputSchema),
  }
}
