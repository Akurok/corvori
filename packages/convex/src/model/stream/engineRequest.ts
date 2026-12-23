'use node'

import type { ModelMessage } from '@ai-sdk/provider-utils'
import { ATTACHMENT_CLIPS_TOTAL_BYTES } from '@cv/core/attachment-embedding'

import { internal } from '../../_generated/api'
import type { PrefetchedRecall } from '../memory/recall'
import type { PromptItem } from '../prompt/prompts'
import { appendOperationMessages, applyPromptCaching } from '../provider/cache'
import { getProviderOptions, supportsAttachmentClips } from '../provider/options'
import type { ClipEmbedding } from './attachmentHistory'
import type { SessionRequestLog } from './engineLog'
import type { PreparedStepTools, StepContext } from './engineTools'
import { type ProviderHistorySnapshot, readHistorySnapshot } from './historySnapshot'
import type { StepModel } from './modelSettings'
import { buildProviderPrefix } from './operations'
import type { resolveStreamCacheId } from './providerCacheId'

type RequestInput = {
  promptItems: PromptItem[]
  operationMessages?: ModelMessage[]
  historySnapshot?: ProviderHistorySnapshot
  prefetchedRecall?: PrefetchedRecall
}

export async function prepareProviderRequest(
  step: StepContext,
  tools: PreparedStepTools,
  input: RequestInput,
) {
  const { ctx, execution } = step
  const snapshot = input.historySnapshot ?? {}
  const historyRows = await readHistorySnapshot(
    ctx,
    execution,
    snapshot,
    () => ctx.runMutation(internal.streams._handoff, execution),
  )
  if (!historyRows) return null

  const model = await ctx.runQuery(internal.streams._getStepModel, execution)
  if (!model) return null

  return buildProviderRequest(step, tools, input, { model, snapshot, historyRows })
}

type RequestContext = {
  model: StepModel
  snapshot: ProviderHistorySnapshot
  historyRows: NonNullable<Awaited<ReturnType<typeof readHistorySnapshot>>>
}

async function buildProviderRequest(
  step: StepContext,
  tools: PreparedStepTools,
  input: RequestInput,
  { model, snapshot, historyRows }: RequestContext,
) {
  const providerId = model.credentials?.providerId
  const clips: ClipEmbedding = {
    supported: supportsAttachmentClips(providerId),
    remainingBytes: ATTACHMENT_CLIPS_TOTAL_BYTES,
    warnings: [],
  }
  const { remainingPrompts, ...prefix } = await buildProviderPrefix(
    step.ctx,
    step.data,
    input.promptItems,
    {
      clips,
      manifest: tools.manifest,
      toolNames: tools.names,
      replay: tools.replay,
      trimWindow: model.trimContext ? model.contextWindow : undefined,
      operationMessages: input.operationMessages,
      historyRows,
      recallExecution: step.execution,
      prefetchedRecall: input.prefetchedRecall,
    },
  )
  const transport = await configureProviderRequest(step, model, {
    sessionId: step.data.stream.sessionId,
    systemPrompt: prefix.systemPrompt,
    remainingPrompts,
    wireDefinitions: tools.replay.wireDefinitions,
  })

  const request = appendOperationMessages(
    applyPromptCaching(prefix, providerId),
    input.operationMessages ?? [],
    providerId,
  )
  return {
    ...request,
    ...transport,
    model,
    snapshotPlanMode: snapshot.sessionMode === 'plan',
    clipWarnings: clips.warnings,
  }
}

export type PreparedProviderRequest = NonNullable<
  Awaited<ReturnType<typeof prepareProviderRequest>>
>

async function configureProviderRequest(
  step: StepContext,
  { modelId, reasoningEffort, credentials }: StepModel,
  prefix: Parameters<typeof resolveStreamCacheId>[2],
) {
  const { ctx, execution } = step
  const observeTransport = await prepareProviderContinuity(step, credentials)

  // Capture wire JSON in memory; persisted once when the turn settles or fails.
  const requestLog: SessionRequestLog = {}
  const resolved = await getProviderOptions(
    modelId,
    reasoningEffort,
    credentials,
    {
      placeholderResolvers: {
        cacheId: async () => {
          const { resolveStreamCacheId } = await import('./providerCacheId')
          return resolveStreamCacheId(ctx, execution, prefix)
        },
      },
      observeTransport,
      onRequest: (body) => {
        // Browser observations are available to the active model only.
        const hasBrowserData = step.data.output.parts.some(
          part => (part as { type?: string } | null)?.type === 'tool-browser',
        )
        if (!hasBrowserData) requestLog.request = body
      },
    },
  )
  return { resolved, requestLog }
}

async function prepareProviderContinuity(
  { ctx, execution, data }: StepContext,
  credentials: StepModel['credentials'],
) {
  if (credentials?.providerId === 'openai' && credentials.auth === 'chatgpt') {
    const { createProviderContinuityObserver } = await import(
      './providerContinuity'
    )
    return createProviderContinuityObserver(ctx, {
      execution,
      messageId: data.stream.state.processingMessageId,
      credentials,
    })
  }
  if (data.stream.providerContinuity) {
    await ctx.runMutation(internal.streams._clearProviderContinuity, execution)
  }
}
