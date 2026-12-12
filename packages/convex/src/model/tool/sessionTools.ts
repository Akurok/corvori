'use node'

import { PLAN_TOOL_TOGGLE } from '@cv/core/const'
import * as ToolNames from '@cv/core/tool-names'
import { isExecTool, pendingExecScript } from '@cv/core/workspace/exec'
import type { ToolExecutionOptions, ToolSet } from 'ai'

import { internal } from '../../_generated/api'
import type { ActionCtx } from '../../_generated/server'
import { ToolError } from '../../errors'
import { generateId } from '../../lib/utils'
import type { StreamExecutionArgs } from '../../validators/streams'
import type { StreamContext } from '../stream/types'
import { compactDefinitions, frozenDefinitions, toolDefinitions } from './definitions'
import { createExecTools, execDefinitions } from './execDefinition'
import { providerToolName, type ToolDefinition, type ToolManifest } from './manifest'
import { guardMcpApproval } from './mcpApproval'

export type ToolReplay = {
  wireDefinitions: ToolDefinition[]
}

export type SessionTools = ToolReplay & {
  rejectedCalls: Map<string, { name: string; input: unknown }>
  frozen: ToolManifest
  current: ToolManifest
  tools: ToolSet
  assertAccess: (name: string, toolCallId?: string) => Promise<void>
  /** Uncompacted, model-visible schemas from the live tool implementations. */
  discovery?: ToolDefinition[]
  refreshLiveTools?: () => Promise<SessionTools | undefined>
}

/** Loads provider definitions without constructing executable tools. */
export async function prepareToolReplay(
  ctx: ActionCtx,
  frozen: ToolManifest,
  execution: StreamExecutionArgs,
): Promise<ToolReplay> {
  return {
    wireDefinitions: wireDefinitions(
      await frozenDefinitions(ctx, frozen, execution),
    ),
  }
}

function wireDefinitions(definitions: ToolDefinition[]) {
  const native = definitions.filter(({ name }) =>
    !ToolNames.isPlanDraftTool(name) && !ToolNames.isLegacyPlanModeTool(name)
  )
  return execDefinitions(native.map(definition => ({
    ...definition,
    name: providerToolName(definition.name),
  })),
    native.length > 0 || definitions.some(({ name }) => ToolNames.isPlanDraftTool(name)))
}

type ToolPreparation = {
  ctx: ActionCtx
  data: StreamContext
  manifest: ToolManifest
  shellWindowDeadline?: number
}

/** Builds live execution policies while capturing provider definitions only once. */
export async function prepareSessionTools(
  ctx: ActionCtx,
  data: StreamContext,
  manifest: ToolManifest,
  shellWindowDeadline?: number,
): Promise<SessionTools> {
  const tools = await currentTools({
    ctx,
    data,
    manifest,
    shellWindowDeadline,
  })
  const definitions = await toolDefinitions(tools)

  const current = {
    ...manifest,
    definitions: compactDefinitions(manifest, definitions),
  }

  const legacy = legacyApprovals(data)
  const assertAccess = accessAssertion(ctx, data, current)

  const saved = data.sessionCache?.tools
  const openBatch = data.output.parts.some(unsettledTool)
  const frozen = selectFrozenManifest(saved, manifest, definitions, openBatch)

  const frozenContracts = await frozenDefinitions(ctx, frozen, {
    streamId: data.stream._id,
    generation: data.stream.generation,
  })
  const runtime: SessionTools = {
    wireDefinitions: wireDefinitions(frozenContracts),
    rejectedCalls: new Map(),
    discovery: definitions,
    frozen,
    current,
    assertAccess,
    tools,
  }
  if (definitions.length) {
    Object.assign(tools, await createExecTools(() => liveToolRuntime(runtime)))
  }
  if (legacy.size) {
    const context = { ctx, sessionId: data.session._id }
    const { createEnterPlanModeTool, createExitPlanModeTool } = await import('./plan')
    if (legacy.has(ToolNames.ENTER_PLAN_MODE_TOOL_NAME)) {
      tools[ToolNames.ENTER_PLAN_MODE_TOOL_NAME] = await createEnterPlanModeTool(context)
    }
    if (legacy.has(ToolNames.EXIT_PLAN_MODE_TOOL_NAME)) {
      tools[ToolNames.EXIT_PLAN_MODE_TOOL_NAME] = await createExitPlanModeTool(context)
    }
  }
  runtime.tools = await executionTools(tools, frozenContracts, assertAccess)
  return runtime
}

function legacyApprovals(data: StreamContext) {
  const names = new Set<string>()
  if (
    data.session.parent || !data.agent.tools?.includes(PLAN_TOOL_TOGGLE)
    || data.invoker.role !== 'admin'
  ) {
    return names
  }
  for (const part of data.output.parts) {
    const value = part as {
      type?: string
      state?: string
      approval?: { approved?: boolean }
    }
    const name = value.type?.replace(/^tool-/, '') ?? ''
    if (
      value.state === 'approval-responded' && value.approval?.approved
      && ToolNames.isLegacyPlanModeTool(name)
    ) names.add(name)
  }
  return names
}

/** Refreshes the tool manifest before discovery or a nested call. */
export async function liveToolRuntime(runtime: SessionTools | undefined) {
  return runtime?.refreshLiveTools ? runtime.refreshLiveTools() : runtime
}

function pathApprovedCallIds(parts: unknown[]) {
  const ids = new Set<string>()
  for (const part of parts) {
    const saved = part as {
      state?: string
      approval?: { source?: string }
      toolCallId?: string
    }
    if (
      saved?.state === 'approval-responded' && saved.approval?.source === 'path'
      && saved.toolCallId
    ) {
      ids.add(saved.toolCallId)
    }
  }
  return ids
}

async function currentTools({
  ctx,
  data,
  manifest,
  shellWindowDeadline,
}: ToolPreparation) {
  const { getEnabledTools } = await import('./build')
  return getEnabledTools(
    manifest,
    { ...data.session, toolApprovals: data.toolApprovals },
    { settings: data.settings, mcpServers: data.mcpServers },
    {
      ctx,
      autoApprove: data.agent.autoApprove,
      shellWindowDeadline,
      omitActiveMedia: data.stream.omitActiveMedia,
      messageId: data.output._id,
      messageCreatedAt: data.output._creationTime,
      agentId: data.agent._id,
      invokedBy: data.stream.invokedBy,
      pathApprovedCalls: pathApprovedCallIds(data.output.parts),
      taskInvocation: !!data.stream.taskRunId,
      execution: {
        streamId: data.stream._id,
        generation: data.stream.generation,
      },
    },
  )
}

function accessAssertion(
  ctx: ActionCtx,
  data: StreamContext,
  manifest: ToolManifest,
): SessionTools['assertAccess'] {
  return async (name, toolCallId) => {
    await ctx.runQuery(internal.streams._assertToolAccess, {
      streamId: data.stream._id,
      generation: data.stream.generation,
      name,
      manifest,
      legacyCallId: ToolNames.isLegacyPlanModeTool(name) ? toolCallId : undefined,
    })
  }
}

function selectFrozenManifest(
  saved: ToolManifest | undefined,
  manifest: ToolManifest,
  definitions: ToolDefinition[],
  openBatch: boolean,
) {
  if (
    saved && (
      openBatch || Boolean(saved.names.length) === Boolean(definitions.length)
    )
  ) return saved
  return captureManifest(manifest, definitions)
}

function unsettledTool(value: unknown) {
  if (pendingExecScript(value)) return true
  const part = value as { state?: string; type?: string }
  return part.type?.startsWith('tool-') && (
    part.state === 'approval-requested' || part.state === 'approval-responded'
  )
}

function captureManifest(
  manifest: ToolManifest,
  definitions: ToolDefinition[],
): ToolManifest {
  return {
    ...manifest,
    contextId: generateId(),
    names: definitions.map(({ name }) => name),
    definitions: compactDefinitions(manifest, definitions),
  }
}

async function executionTools(
  tools: ToolSet,
  definitions: ToolDefinition[],
  assertAccess: SessionTools['assertAccess'],
) {
  const [{ tool, jsonSchema }, { z }] = await Promise.all([
    import('ai'),
    import('zod'),
  ])

  const current = Object.fromEntries(
    Object.entries(tools).map(([name, definition]) => [
      name,
      guardToolAccess(name, definition, assertAccess),
    ]),
  )

  for (const definition of definitions) {
    if (Object.hasOwn(current, definition.name)) continue
    current[definition.name] = tool({
      description: definition.description,
      inputSchema: jsonSchema(JSON.parse(definition.inputSchema)),
      execute: async (): Promise<unknown> => {
        throw new ToolError('Tool is no longer enabled')
      },
    })
  }

  current[ToolNames.DISPATCH_ERROR_TOOL] = tool({
    inputSchema: z.object({ error: z.string() }),
    execute: async ({ error }): Promise<unknown> => {
      throw new ToolError(error)
    },
  })

  return current
}

/** Rechecks authorization after suspension while retaining synchronous streaming iterables. */
function guardToolAccess(
  name: string,
  definition: ToolSet[string],
  assertAccess: SessionTools['assertAccess'],
): ToolSet[string] {
  const { execute, needsApproval } = definition
  if (!execute || isExecTool(name)) return definition
  const gate = async (
    input: unknown,
    options: ToolExecutionOptions<unknown>,
  ) => {
    await assertAccess(name, options.toolCallId)
    return typeof needsApproval === 'function'
      ? needsApproval(input, options)
      : !!needsApproval
  }
  const guarded: typeof execute =
    name === ToolNames.SHELL_TOOL_NAME || name === ToolNames.SHELL_OUTPUT_TOOL_NAME
      ? async function*(input, options) {
        await assertAccess(name, options.toolCallId)
        yield* execute(input, options) as AsyncIterable<unknown>
      }
      : async (input, options) => {
        await assertAccess(name, options.toolCallId)
        return execute(input, options)
      }
  return guardMcpApproval({
    ...definition,
    needsApproval: gate,
    execute: guarded,
  })
}
