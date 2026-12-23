'use node'

import { stableStringify } from '@cv/core/stable-json'
import { hasFilesystemTools, selectedBuiltinTools } from '@cv/core/tool-capabilities'
import { contextEnabled } from '@cv/core/tool-context'
import * as ToolNames from '@cv/core/tool-names'
import { hasPendingYield } from '@cv/core/utils/yield'
import { isScriptChild, pendingExecScript } from '@cv/core/workspace/exec'

import { internal } from '../../_generated/api'
import type { Id } from '../../_generated/dataModel'
import type { ActionCtx } from '../../_generated/server'
import { ToolError } from '../../errors'
import { minRole } from '../../lib/roles'
import type { StreamExecutionArgs } from '../../validators/streams'
import { sidecarDefaultShell } from '../sidecar'
import { resolvePersonalWorkspace } from '../skills/runtime'
import { type PreparedAvailability, prepareToolAvailability } from '../tool/availability'
import { capabilitySource } from '../tool/capabilitySource'
import { resolveToolManifest } from '../tool/manifest'
import type { McpDefinitionBlobCache } from '../tool/mcpDefinition'
import { prepareSessionTools, prepareToolReplay, type SessionTools } from '../tool/sessionTools'
import { isApprovedToolAwaitingExecution } from './lifecycleProgress'
import { isPendingSleep } from './sleep'
import { prepareToolContext } from './toolContext'
import type { StreamContext } from './types'

export type ChangesTracker = {
  preparedMessageId?: Id<'messages'>
  inFlight?: Promise<boolean>
}

export type StepContext = {
  ctx: ActionCtx
  execution: StreamExecutionArgs
  data: StreamContext
  invokesTools: boolean
  selectedTools: string[]
  windowDeadline?: number
  changes: ChangesTracker
  mcpDefinitions?: McpDefinitionBlobCache
  ensureChangesPrepared: () => Promise<boolean>
  hasChangeSet: () => boolean | undefined
}

export async function readStepContext(
  ctx: ActionCtx,
  execution: StreamExecutionArgs,
  windowDeadline?: number,
  initialContext?: StreamContext,
  changes: ChangesTracker = {},
  mcpDefinitions?: McpDefinitionBlobCache,
): Promise<StepContext | null> {
  let data = initialContext
    ?? (await ctx.runQuery(internal.streams._getContext, execution))
  if (!data) return null

  const invokesTools = ['invoke', 'retry'].includes(data.stream.command.kind)
  const selectedTools = selectedBuiltinTools(data.agent.tools)
  const observesToolkits = (invokesTools || !data.sessionCache)
    && !!data.toolkitCount
    && (contextEnabled('mcp', selectedTools)
      || selectedTools.includes(ToolNames.LIST_SKILLS_TOOL_NAME))
    && minRole(data.invoker.role, 'admin')
  if (observesToolkits) {
    const { observeLinkedToolkits } = await import('../toolkits/actions') // prettier-ignore
    const invalidated = await observeLinkedToolkits(
      ctx,
      execution,
      data.hasToolkitAccess ? data.toolkits : undefined,
    )
    if (invalidated.length) {
      data = await ctx.runQuery(internal.streams._getContext, execution)
      if (!data) return null
    }
  }

  return createStepContext({
    ctx,
    execution,
    data,
    invokesTools,
    selectedTools,
    windowDeadline,
    changes,
    mcpDefinitions,
  })
}

function createStepContext(
  base: Omit<StepContext, 'ensureChangesPrepared' | 'hasChangeSet'>,
): StepContext {
  const { ctx, execution, data, changes } = base
  if (
    data.changeSetPhase === 'unavailable'
    && data.changeSetMessageId === data.stream.state.processingMessageId
  ) {
    changes.preparedMessageId = data.stream.state.processingMessageId
  }
  return {
    ...base,
    ensureChangesPrepared: () => ensureStepChanges(ctx, execution, data, changes),
    hasChangeSet: () =>
      changes.preparedMessageId !== undefined ? true : data.hasChangeSet,
  }
}

export async function prepareStepTools(step: StepContext) {
  const { ctx, execution, data, invokesTools } = step
  const { current, availability, personalWorkspaceResolved } = await readLiveTools(step)
  const capturesFiles = capturesFileChanges(step)
  if (
    capturesFiles
    && data.changeSetPhase === 'queued'
    && !(await step.ensureChangesPrepared())
  ) {
    return null
  }

  const onMutate = capturesFiles
    ? () => ensureMutatingChanges(step)
    : undefined
  const frozen = data.sessionCache?.tools
  const prepared = invokesTools || !frozen
    ? await prepareSessionTools(
      ctx,
      data,
      current,
      step.windowDeadline,
      onMutate,
      step.mcpDefinitions,
    )
    : undefined
  const manifest = prepared?.frozen ?? frozen!
  const runtime = invokesTools ? prepared : undefined
  if (runtime) runtime.refreshLiveTools = liveToolRefresh(step, runtime)
  const { wireDefinitions } = prepared
    ?? (await prepareToolReplay(ctx, manifest, execution, step.mcpDefinitions))

  return {
    names: current.names,
    manifest,
    runtime,
    replay: { wireDefinitions },
    availability,
    capturesFiles,
    personalWorkspaceResolved,
    builtTools: !!prepared,
  }
}

function capturesFileChanges(
  { data, invokesTools, selectedTools }: StepContext,
) {
  return invokesTools && minRole(data.invoker.role, 'admin')
    && selectedTools.some(name =>
      [
        ToolNames.WRITE_FILE_TOOL_NAME,
        ToolNames.EDIT_FILE_TOOL_NAME,
        ToolNames.SHELL_TOOL_NAME,
        ToolNames.TASK_TOOL_NAME,
        ToolNames.SEND_MESSAGE_TOOL_NAME,
      ].includes(name)
    )
}

async function readLiveTools(step: StepContext) {
  const { ctx, data } = step
  const { defaultShell, personalWorkspaceResolved } = await prepareWorkspaceAndShell(step)
  const availability = await prepareToolAvailability(ctx, data)
  const current = resolveToolManifest({
    ...data,
    resources: { settings: data.settings, mcpServers: data.mcpServers },
    defaultShell,
    availability,
  })
  return { current, availability, personalWorkspaceResolved }
}

/** Rebuilds the authorized runtime when configuration changes during a batch. */
function liveToolRefresh(step: StepContext, initial: SessionTools) {
  let runtime = initial
  let source = capabilitySource(step.data)
  let refreshing: Promise<SessionTools | undefined> | undefined
  return () => {
    refreshing ??= refresh().finally(() => {
      refreshing = undefined
    })
    return refreshing
  }

  async function refresh() {
    const { ctx, execution, windowDeadline } = step
    const data = await ctx.runQuery(internal.streams._getContext, execution)
    if (!data || data.session.settings?.disabled || data.session.contextLock) {
      return undefined
    }
    const nextSource = await capabilitySource(data)
    if (nextSource !== await source) {
      const selectedTools = selectedBuiltinTools(data.agent.tools)
      const latest = createStepContext({
        ...step,
        data,
        selectedTools,
      })
      const { current } = await readLiveTools(latest)
      const onMutate = capturesFileChanges(latest)
        ? () => ensureMutatingChanges(latest)
        : undefined
      runtime = await prepareSessionTools(
        ctx,
        data,
        current,
        windowDeadline,
        onMutate,
        step.mcpDefinitions,
      )
      source = Promise.resolve(nextSource)
    }
    return runtime
  }
}

export type PreparedStepTools = NonNullable<Awaited<ReturnType<typeof prepareStepTools>>>

async function prepareWorkspaceAndShell({
  data,
  selectedTools,
  invokesTools,
}: StepContext) {
  const needsPersonalWorkspace = hasFilesystemTools(selectedTools)
    || selectedTools.includes('process_attachments')
    || selectedTools.includes(ToolNames.LIST_SKILLS_TOOL_NAME)
  const personalWorkspaceResolved = needsPersonalWorkspace
    && minRole(data.invoker.role, 'admin')
  const needsShell = (invokesTools || !data.sessionCache)
    && data.agent.tools?.includes(ToolNames.SHELL_TOOL_NAME)
    && minRole(data.invoker.role, 'admin')
  const [workspace, defaultShell] = await Promise.all([
    personalWorkspaceResolved
      ? resolvePersonalWorkspace(data.agent, data.session.workspace)
      : undefined,
    needsShell ? sidecarDefaultShell() : undefined,
  ])
  if (personalWorkspaceResolved) data.session.workspace = workspace
  return { defaultShell, personalWorkspaceResolved }
}

/** Coalesces lazy checkpoint startup across parallel mutating calls in one action. */
async function ensureStepChanges(
  ctx: ActionCtx,
  execution: StreamExecutionArgs,
  data: StreamContext,
  tracker: ChangesTracker,
) {
  const messageId = data.stream.state.processingMessageId
  if (tracker.preparedMessageId === messageId) return true
  if (tracker.inFlight) return tracker.inFlight

  const run = (async () => {
    const { prepareChanges } = await import('../changes/actions')
    const ready = await prepareChanges(ctx, execution, data)
    if (ready) tracker.preparedMessageId = messageId
    return ready
  })().finally(() => {
    tracker.inFlight = undefined
  })

  tracker.inFlight = run
  return run
}

async function ensureMutatingChanges(step: StepContext) {
  if (!(await step.ensureChangesPrepared())) {
    throw new ToolError('Workspace capture was interrupted; try again shortly.')
  }
}

export async function publishStepToolContext(
  step: StepContext,
  { availability, names, runtime, personalWorkspaceResolved }: PreparedStepTools,
) {
  const { ctx, execution, data } = step
  const parts = data.output.parts
  const settling = parts.some(pendingExecScript)
    || parts.some(part => !isScriptChild(part) && isApprovedToolAwaitingExecution(part))
    || parts.some(isPendingSleep) || hasPendingYield(parts)
  if (runtime && settling) return true

  if (runtime && !(await publishCapabilities(step, runtime, availability))) {
    return false
  }

  return prepareToolContext(
    ctx,
    execution,
    data,
    names,
    runtime?.frozen.contextId,
    availability,
    personalWorkspaceResolved,
    runtime?.shellPolicy,
  )
}

async function publishCapabilities(
  { ctx, execution, data }: StepContext,
  runtime: SessionTools,
  availability: PreparedAvailability,
) {
  const source = await capabilitySource(data)
  // A new turn can replay a different history even with the same tool cache.
  const capabilitiesChanged = !data.stream.skillAvailability
    || source !== data.sessionCache?.capabilitySource
    || stableStringify(runtime.current)
      !== stableStringify(data.sessionCache?.effectiveTools)
    || availability.source !== data.stream.skillCatalogSource
  if (!capabilitiesChanged) return true

  const accepted = await ctx.runMutation(
    internal.streams._prepareCapabilities,
    {
      ...execution,
      source,
      manifest: runtime.current,
      contextId: runtime.frozen.contextId!,
      skillCatalogSource: availability.source,
      skillAvailability: { skills: !!availability.skills },
    },
  )
  if (!accepted) await ctx.runMutation(internal.streams._handoff, execution)
  return accepted
}
