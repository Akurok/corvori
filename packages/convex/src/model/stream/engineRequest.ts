'use node'

import type { ModelMessage } from '@ai-sdk/provider-utils'
import { ATTACHMENT_CLIPS_TOTAL_BYTES } from '@cv/core/attachment-embedding'
import { usableContextWindow } from '@cv/core/discovered-model'

import { internal } from '../../_generated/api'
import { error } from '../../errors'
import {
  effectiveAgentSelection,
  unavailableModelOverride,
} from '../agent/modelOverride'
import { withRecalledMemories } from '../memory/recall'
import type { PromptItem } from '../prompt/prompts'
import { appendOperationMessages, applyPromptCaching } from '../provider/cache'
import { getProviderOptions, supportsAttachmentClips } from '../provider/options'
import { findCredentialsForModel } from '../provider/providers'
import type { ClipEmbedding } from './attachmentHistory'
import { buildSessionLogBody, patchSessionLogBody } from './engineLog'
import type { PreparedStepTools, StepContext } from './engineTools'
import {
  type ProviderHistorySnapshot,
  readHistorySnapshot,
} from './historySnapshot'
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

  const { remainingPrompts, ...prefix } = built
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
  return { ...request, ...transport, clipWarnings: clips.warnings }
}

export type PreparedProviderRequest = NonNullable<
  Awaited<ReturnType<typeof prepareProviderRequest>>
>

async function prepareRequestPrefix(
  { ctx, execution, data }: StepContext,
  { contextWindow, trimContext }: StepModel,
  { names, manifest, replay }: PreparedStepTools,
  { promptItems, operationMessages, historySnapshot, clips }: RequestInput & {
    clips: ClipEmbedding
  },
) {
  const historyRows = await readHistorySnapshot(
    ctx,
    execution,
    historySnapshot ?? {},
    () => ctx.runMutation(internal.streams._handoff, execution),
  )
  if (!historyRows) return null

  return buildProviderPrefix(ctx, data, promptItems, {
    clips,
    manifest,
    toolNames: names,
    replay,
    trimWindow: trimContext ? contextWindow : undefined,
    operationMessages,
    historyRows: await withRecalledMemories(ctx, execution, data, historyRows),
  })
}

async function configureProviderRequest(
  step: StepContext,
  { modelId, reasoningEffort, credentials }: StepModel,
  prefix: Parameters<typeof resolveStreamCacheId>[2],
) {
  const { ctx, execution } = step
  const cacheDiagnostics = await prepareCacheDiagnostics(step, credentials)

  // Apply logging after replay filtering for more accuracy
  const requestLog: { body?: string } = {}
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
      observeTransport: cacheDiagnostics?.observeTransport,
      onRequest: async (body) => {
        requestLog.body = body
        await patchSessionLogBody(ctx, {
          body: buildSessionLogBody({ requestBody: body }),
          execution,
        })
      },
    },
  )
  return { resolved, requestLog, cacheDiagnostics }
}

async function prepareCacheDiagnostics(
  { ctx, execution, data }: StepContext,
  credentials: StepModel['credentials'],
) {
  const { createCacheDiagnostics } = await import('./cacheDiagnostics')
  if (credentials?.providerId === 'openai' && credentials.auth === 'chatgpt') {
    return createCacheDiagnostics(ctx, {
      execution,
      messageId: data.stream.state.processingMessageId,
      attempt: data.stream.attempt,
      credentials,
    })
  }
  if (data.stream.providerContinuity) {
    await ctx.runMutation(internal.streams._clearProviderContinuity, execution)
  }
}
