'use node'

import type { ModelMessage } from '@ai-sdk/provider-utils'
import { ATTACHMENT_CLIPS_TOTAL_BYTES } from '@cv/core/attachment-embedding'
import { usableContextWindow } from '@cv/core/discovered-model'

import { internal } from '../../_generated/api'
import { error } from '../../errors'
import { effectiveAgentSelection, unavailableModelOverride } from '../agent/modelOverride'
import type { PrefetchedRecall } from '../memory/recall'
import type { PromptItem } from '../prompt/prompts'
import { appendOperationMessages, applyPromptCaching } from '../provider/cache'
import { getProviderOptions, supportsAttachmentClips } from '../provider/options'
import { findCredentialsForModel } from '../provider/providers'
import type { ClipEmbedding } from './attachmentHistory'
import type { SessionRequestLog } from './engineLog'
import type { PreparedStepTools, StepContext } from './engineTools'
import { type ProviderHistorySnapshot, readHistorySnapshot } from './historySnapshot'
import { buildProviderPrefix } from './operations'
import type { resolveStreamCacheId } from './providerCacheId'
import type { StreamContext } from './types'

export function resolveStepModel(data: StreamContext) {
  const { modelOverride } = data.agent
  const { modelId, reasoningEffort } = effectiveAgentSelection(
    data.session,
    modelOverride,
  )
  const credentials = findCredentialsForModel(data.modelProviders, modelId)
  const model = credentials?.model
  if (modelOverride && (!model || model.available === false)) {
    error(unavailableModelOverride(modelOverride.modelId), 409)
  }

  return {
    modelId,
    reasoningEffort,
    credentials,
    contextWindow: usableContextWindow(model?.contextWindow),
    trimContext: model?.trimContext === true,
  }
}

export type StepModel = ReturnType<typeof resolveStepModel>

type RequestInput = {
  promptItems: PromptItem[]
  operationMessages?: ModelMessage[]
  historySnapshot?: ProviderHistorySnapshot
  prefetchedRecall?: PrefetchedRecall
}

export async function prepareProviderRequest(
  step: StepContext,
  model: StepModel,
  tools: PreparedStepTools,
  input: RequestInput,
) {
  const providerId = model.credentials?.providerId
  const clips: ClipEmbedding = {
    supported: supportsAttachmentClips(providerId),
    remainingBytes: ATTACHMENT_CLIPS_TOTAL_BYTES,
    warnings: [],
  }
  const built = await prepareRequestPrefix(step, model, tools, { ...input, clips })
  if (!built) return null

  const { remainingPrompts, snapshotPlanMode, ...prefix } = built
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
    snapshotPlanMode,
    clipWarnings: clips.warnings,
  }
}

export type PreparedProviderRequest = NonNullable<
  Awaited<ReturnType<typeof prepareProviderRequest>>
>

async function prepareRequestPrefix(
  { ctx, execution, data }: StepContext,
  { contextWindow, trimContext }: StepModel,
  { names, manifest, replay }: PreparedStepTools,
  { promptItems, operationMessages, historySnapshot, prefetchedRecall, clips }:
    & RequestInput
    & {
      clips: ClipEmbedding
    },
) {
  const snapshot = historySnapshot ?? {}
  const historyRows = await readHistorySnapshot(
    ctx,
    execution,
    snapshot,
    () => ctx.runMutation(internal.streams._handoff, execution),
  )
  if (!historyRows) return null

  const prefix = await buildProviderPrefix(ctx, data, promptItems, {
    clips,
    manifest,
    toolNames: names,
    replay,
    trimWindow: trimContext ? contextWindow : undefined,
    operationMessages,
    historyRows,
    recallExecution: execution,
    prefetchedRecall,
  })
  return { ...prefix, snapshotPlanMode: snapshot.sessionMode === 'plan' }
}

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
        requestLog.request = body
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
