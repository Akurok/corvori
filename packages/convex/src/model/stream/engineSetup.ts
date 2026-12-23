'use node'

import { isAttachmentClip } from '@cv/core/attachment-embedding'
import { hasFilesystemTools, hasSessionFileTools } from '@cv/core/tool-capabilities'

import type { ActionCtx } from '../../_generated/server'
import { error } from '../../errors'
import { sharedSessionId } from '../../lib/subagent'
import type { StreamExecutionArgs } from '../../validators/streams'
import { unavailableModelOverride } from '../agent/modelOverride'
import { startSpeculativeRecall } from '../memory/recall'
import { hasSavedTitle } from '../messages'
import type { CacheableRequest } from '../provider/cache'
import type { ProviderOptions } from '../provider/options'
import type { McpDefinitionBlobCache } from '../tool/mcpDefinition'
import { hasToolResultMedia } from '../tool/mcpOutput'
import { filesystemWorkspace } from '../tool/sessionFilesystem'
import type { SessionTools, ToolReplay } from '../tool/sessionTools'
import type { SessionRequestLog } from './engineLog'
import { prepareOperationMessages, prepareStepPrompts } from './enginePrompts'
import { type PreparedProviderRequest, prepareProviderRequest } from './engineRequest'
import { type ChangesTracker, type PreparedStepTools, prepareStepTools, publishStepToolContext, readStepContext, type StepContext } from './engineTools'
import type { ProviderHistorySnapshot } from './historySnapshot'
import type { StreamContext } from './types'

// Keep the action's input type independent of Convex's generated API.
export type PreparedStreamStep =
  & CacheableRequest
  & Pick<StreamContext, 'stream' | 'agent' | 'output'>
  & {
    clipWarnings: string[]
    manualCompactionQueued: boolean
    modelId?: string
    contextWindow?: number
    trimContext: boolean
    outputTokens?: number
    workspace: StreamContext['session']['workspace']
    workspaceSessionId: StreamContext['session']['_id']
    planMode: boolean
    modeChanged?: boolean
    isSubagent: boolean
    needsTitle: boolean
    resolved: ProviderOptions
    requestLog: SessionRequestLog
    tools: SessionTools['tools']
    toolChoice?: 'none'
    toolRuntime?: SessionTools
    toolReplay: ToolReplay
    hasActiveMedia: boolean
    ensureChangesPrepared?: () => Promise<boolean>
    hasChangeSet?: () => boolean | undefined
  }

export async function prepare(
  ctx: ActionCtx,
  execution: StreamExecutionArgs,
  historySnapshot?: ProviderHistorySnapshot,
  windowDeadline?: number,
  initialContext?: StreamContext,
  changes?: ChangesTracker,
  mcpDefinitions?: McpDefinitionBlobCache,
): Promise<PreparedStreamStep | null> {
  const step = await readStepContext(
    ctx,
    execution,
    windowDeadline,
    initialContext,
    changes,
    mcpDefinitions,
  )
  if (!step) return null
  const { modelOverride } = step.data.agent
  if (modelOverride && step.data.overrideModel?.available === false) {
    error(unavailableModelOverride(modelOverride.modelId), 409)
  }

  const prefetchedRecall = startSpeculativeRecall(ctx, step.data)
  const tools = await prepareStepTools(step)
  if (!tools) return null

  const prompts = await prepareStepPrompts(step, tools)
  if (!prompts) return null
  if (!(await publishStepToolContext(step, tools))) return null

  const operationMessages = await prepareOperationMessages(step, prompts)
  if (operationMessages === null) return null

  const request = await prepareProviderRequest(step, tools, {
    promptItems: prompts.items,
    operationMessages,
    historySnapshot,
    prefetchedRecall,
  })
  if (!request) return null

  return buildPreparedStep(step, tools, request)
}

function buildPreparedStep(
  { data, invokesTools, ensureChangesPrepared, hasChangeSet }: StepContext,
  { names, runtime, replay, capturesFiles }: PreparedStepTools,
  request: PreparedProviderRequest,
): PreparedStreamStep {
  const planMode = data.session.mode === 'plan'
  const { snapshotPlanMode, model, ...providerRequest } = request
  const { modelId, contextWindow, trimContext, credentials } = model
  return {
    ...providerRequest,
    stream: data.stream,
    manualCompactionQueued: data.manualCompactionQueued,
    modelId,
    contextWindow,
    trimContext,
    outputTokens: credentials?.model?.outputTokens,
    agent: data.agent,
    output: data.output,
    workspace: invokesTools && (hasFilesystemTools(names) || hasSessionFileTools(names))
      ? filesystemWorkspace(data.session)
      : data.session.workspace,
    workspaceSessionId: sharedSessionId(data.session),
    planMode,
    modeChanged: Boolean(runtime) && planMode !== snapshotPlanMode,
    isSubagent: !!data.session.parent,
    needsTitle: data.stream.command.kind === 'invoke'
      && !hasSavedTitle(data.session),
    tools: runtime?.tools ?? {},
    // Anthropic keys its message cache on tool choice even for read-only replay.
    toolChoice: invokesTools || credentials?.providerId === 'anthropic'
      ? undefined
      : 'none',
    toolRuntime: runtime,
    toolReplay: replay,
    ensureChangesPrepared: capturesFiles ? ensureChangesPrepared : undefined,
    hasChangeSet,
    hasActiveMedia: hasToolResultMedia(request.messages)
      || request.messages.some((message) =>
        message.role === 'user' && Array.isArray(message.content)
        && message.content.some((part) =>
          part.type === 'file' && isAttachmentClip(part.mediaType)
        )
      ),
  }
}
