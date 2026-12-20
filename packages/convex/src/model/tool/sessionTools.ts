'use node'

import * as ToolNames from '@cv/core/tool-names'
import { isExecTool, pendingExecScript } from '@cv/core/workspace/exec'
import type { ToolExecutionOptions, ToolSet } from 'ai'

import { internal } from '../../_generated/api'
import type { ActionCtx } from '../../_generated/server'
import { ToolError } from '../../errors'
import type { ShellHostReview } from '../../lib/tool/shellHostApproval'
import type { ShellPathReview } from '../../lib/tool/shellPathApproval'
import { generateId } from '../../lib/utils'
import type { StreamExecutionArgs } from '../../validators/streams'
import type { StreamContext } from '../stream/types'
import { compactDefinitions, frozenDefinitions, toolDefinitions } from './definitions'
import { createExecTools, execDefinitions } from './execDefinition'
import { providerToolName, type ToolDefinition, type ToolManifest } from './manifest'
import { guardMcpApproval } from './mcpApproval'
import { createMcpDefinitionCache, type McpDefinitionBlobCache, type McpDefinitionLoadOptions } from './mcpDefinition'
import type { ShellSandboxPolicy } from './shellPolicyNote'

export type ToolReplay = {
  wireDefinitions: ToolDefinition[]
}

export type SessionTools = ToolReplay & {
  shellHostReviews?: Map<string, ShellHostReview>
  shellPolicy?: ShellSandboxPolicy
  shellPathReviews?: Map<string, ShellPathReview>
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
  blobCache?: McpDefinitionBlobCache,
): Promise<ToolReplay> {
  const definitionOptions: McpDefinitionLoadOptions = {
    authorized: new Set(),
    blobCache,
  }
  return {
    wireDefinitions: wireDefinitions(
      await frozenDefinitions(ctx, frozen, execution, definitionOptions),
    ),
  }
}

function wireDefinitions(definitions: ToolDefinition[]) {
  const native = definitions
    .filter(({ name }) => !ToolNames.isPlanDraftTool(name))
    .map(definition => ({
      ...definition,
      name: providerToolName(definition.name),
    }))
  return execDefinitions(native, definitions.length > 0)
}

type ToolPreparation = {
  shellHostReviews: Map<string, ShellHostReview>
  shellPolicy: (policy: ShellSandboxPolicy) => void
  shellPathReviews: Map<string, ShellPathReview>
  ctx: ActionCtx
  data: StreamContext
  manifest: ToolManifest
  shellWindowDeadline?: number
  definitionOptions: McpDefinitionLoadOptions
}

const MUTATING_FILE_TOOLS = new Set<string>([
  ToolNames.WRITE_FILE_TOOL_NAME,
  ToolNames.EDIT_FILE_TOOL_NAME,
  ToolNames.SHELL_TOOL_NAME,
  ToolNames.COPY_ATTACHMENT_TOOL_NAME,
])

/** Builds live execution policies while capturing provider definitions only once. */
export async function prepareSessionTools(
  ctx: ActionCtx,
  data: StreamContext,
  manifest: ToolManifest,
  shellWindowDeadline?: number,
  prepareChanges?: () => Promise<void>,
  blobCache?: McpDefinitionBlobCache,
): Promise<SessionTools> {
  let shellPolicy: ShellSandboxPolicy | undefined
  const shellHostReviews = new Map<string, ShellHostReview>()
  const shellPathReviews = new Map<string, ShellPathReview>()
  const definitionOptions: McpDefinitionLoadOptions = {
    authorized: new Set(),
    blobCache: blobCache ?? createMcpDefinitionCache(),
  }
  const tools = await currentTools({
    shellHostReviews,
    shellPolicy: (policy) => {
      shellPolicy = policy
    },
    shellPathReviews,
    ctx,
    data,
    manifest,
    shellWindowDeadline,
    definitionOptions,
  })
  const definitions = await toolDefinitions(tools)

  const current = {
    ...manifest,
    definitions: compactDefinitions(manifest, definitions),
  }

  const verifiedAccess = new Set<string>()
  const assertAccess = accessAssertion(ctx, data, current, verifiedAccess)

  const saved = data.sessionCache?.tools
  const openBatch = data.output.parts.some(unsettledTool)
  const frozen = selectFrozenManifest(saved, manifest, definitions, openBatch)

  const frozenContracts = await frozenDefinitions(
    ctx,
    frozen,
    {
      streamId: data.stream._id,
      generation: data.stream.generation,
    },
    definitionOptions,
  )
  const runtime: SessionTools = {
    shellHostReviews,
    shellPolicy,
    shellPathReviews,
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
  runtime.tools = await executionTools(
    tools,
    frozenContracts,
    assertAccess,
    verifiedAccess,
    prepareChanges,
  )
  return runtime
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
  shellHostReviews,
  shellPolicy,
  shellPathReviews,
  ctx,
  data,
  manifest,
  shellWindowDeadline,
  definitionOptions,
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
      shellPathReviews,
      shellHostReviews,
      shellPolicy,
      taskInvocation: !!data.stream.taskRunId,
      mcpDefinitionOptions: definitionOptions,
      execution: {
        streamId: data.stream._id,
        generation: data.stream.generation,
      },
    },
  )
}

function accessKey(name: string, toolCallId: string) {
  return `${name}:${toolCallId}`
}

function accessAssertion(
  ctx: ActionCtx,
  data: StreamContext,
  manifest: ToolManifest,
  verifiedAccess: Set<string>,
): SessionTools['assertAccess'] {
  return async (name, toolCallId) => {
    await ctx.runQuery(internal.streams._assertToolAccess, {
      streamId: data.stream._id,
      generation: data.stream.generation,
      name,
      manifest,
    })
    if (toolCallId) verifiedAccess.add(accessKey(name, toolCallId))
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
  verifiedAccess: Set<string>,
  prepareChanges?: () => Promise<void>,
) {
  const [{ tool, jsonSchema }, { z }] = await Promise.all([
    import('ai'),
    import('zod'),
  ])

  const current = Object.fromEntries(
    Object.entries(tools).map(([name, definition]) => [
      name,
      guardToolAccess(
        name,
        definition,
        assertAccess,
        verifiedAccess,
        MUTATING_FILE_TOOLS.has(name) ? prepareChanges : undefined,
      ),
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
  verifiedAccess: Set<string>,
  prepareChanges?: () => Promise<void>,
): ToolSet[string] {
  const { execute, needsApproval } = definition
  if (!execute || isExecTool(name)) return definition
  const gate = async (
    input: unknown,
    options: ToolExecutionOptions<unknown>,
  ) => {
    const key = options?.toolCallId
      ? accessKey(name, options.toolCallId)
      : undefined
    if (!key || !verifiedAccess.has(key)) {
      await assertAccess(name, options?.toolCallId)
    }
    const needed = typeof needsApproval === 'function'
      ? await needsApproval(input, options)
      : !!needsApproval
    if (key && needed) verifiedAccess.delete(key)
    return needed
  }
  const verifyBeforeExecute = async (options: ToolExecutionOptions<unknown>) => {
    const key = options?.toolCallId
      ? accessKey(name, options.toolCallId)
      : undefined
    if (key && verifiedAccess.delete(key)) return
    await assertAccess(name)
  }
  const guarded: typeof execute =
    name === ToolNames.SHELL_TOOL_NAME || name === ToolNames.SHELL_OUTPUT_TOOL_NAME
      ? async function*(input, options) {
        await verifyBeforeExecute(options)
        if (prepareChanges) await prepareChanges()
        yield* execute(input, options) as AsyncIterable<unknown>
      }
      : async (input, options) => {
        await verifyBeforeExecute(options)
        if (prepareChanges) await prepareChanges()
        return execute(input, options)
      }
  return guardMcpApproval({
    ...definition,
    needsApproval: gate,
    execute: guarded,
  })
}
