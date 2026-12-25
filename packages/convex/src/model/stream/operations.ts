'use node'

import type { ModelMessage } from '@ai-sdk/provider-utils'

import type { Doc } from '../../_generated/dataModel'
import type { ActionCtx } from '../../_generated/server'
import type { StreamExecutionArgs } from '../../validators/streams'
import type { PrefetchedRecall } from '../memory/recall'
import type { MessageWithParts } from '../messageContents'
import type { PromptItem } from '../prompt/prompts'
import { buildExtraInstructions, buildPromptMessages, buildSystemPrompt, mergePrompts, removeStarterPrompts, resolveCompactionPrompts, resolveImpersonationPrompts } from '../prompt/prompts'
import type { ToolManifest } from '../tool/manifest'
import type { ToolReplay } from '../tool/sessionTools'
import type { ClipEmbedding } from './attachmentHistory'
import { documentPrompt } from './documentContext'
import { buildProviderHistory } from './history'
import type { StreamContext } from './types'

export type PromptEvalResult = {
  items: PromptItem[]
  environment: Record<string, unknown>
  dirty: boolean
}

type CachePatch = {
  tools?: ToolManifest
  historyPresentation?: Doc<'sessionCache'>['historyPresentation']
}

export function createOperationPlan(
  data: StreamContext,
  manifest: ToolManifest,
) {
  const prompts = removeStarterPrompts(
    mergePrompts(
      { ...data.agent, prompts: data.prompts.own },
      data.prompts.library,
    ),
  )
  const operationPrompts = resolveOperationPrompts(data)

  return {
    evalItems: prompts,
    operationPrompts,
    snapshotPatch: (): CachePatch | null => {
      const capturesTools = manifest !== data.sessionCache?.tools
      const presentation = data.sessionCache?.historyPresentation
      if (!capturesTools && presentation) return null
      return {
        ...(capturesTools ? { tools: manifest } : {}),
        ...(presentation
          ? {}
          : { historyPresentation: historyPresentation(data) }),
      }
    },
  }
}

function historyPresentation({ agent }: StreamContext) {
  return {
    maskOtherAgents: !!agent.maskOtherAgents,
    shareUserDisplayNames: !!agent.shareUserDisplayNames,
    shareAgentDisplayNames: !!agent.shareAgentDisplayNames,
  }
}

function resolveOperationPrompts({ stream, prompts }: StreamContext) {
  const { command } = stream
  if (command.kind === 'compact') {
    return resolveCompactionPrompts(prompts.compaction)
  }
  if (command.kind === 'impersonate') {
    return resolveImpersonationPrompts(prompts.impersonation)
  }
  return []
}

type PrefixOptions = {
  manifest: ToolManifest
  toolNames: string[]
  replay: ToolReplay
  trimWindow?: number
  operationMessages?: ModelMessage[]
  historyRows?: MessageWithParts[]
  recallExecution?: StreamExecutionArgs
  prefetchedRecall?: PrefetchedRecall
  clips?: ClipEmbedding
}

/** Builds the chat prefix before adding any operation-specific instructions. */
export async function buildProviderPrefix(
  ctx: ActionCtx,
  data: StreamContext,
  prompts: PromptItem[],
  {
    manifest,
    toolNames,
    replay,
    trimWindow,
    operationMessages,
    historyRows,
    recallExecution,
    prefetchedRecall,
    clips,
  }: PrefixOptions,
) {
  const { systemPrompt: system, remainingPrompts } = buildSystemPrompt(
    prompts,
    (value) => value,
  )
  const systemPrompt = documentPrompt(system, data.activeDocument)
  const messages = await buildProviderHistory(ctx, data, remainingPrompts, {
    clips,
    toolNames,
    manifestVersion: manifest.version ?? 1,
    contextId: manifest.contextId,
    historyRows,
    recallExecution,
    prefetchedRecall,
    trim: trimWindow
      ? {
        contextWindow: trimWindow,
        systemPrompt,
        messages: operationMessages ?? [],
        enforceContextWindow: operationMessages !== undefined,
        tools: {},
        toolReplay: replay,
      }
      : undefined,
  })
  return { systemPrompt, messages, remainingPrompts }
}

export function buildOperationMessages(
  items: PromptItem[],
  command: StreamContext['stream']['command'],
) {
  const messages = buildPromptMessages(items, (value) => value)
  if (command.kind !== 'compact' && command.kind !== 'impersonate') {
    return messages
  }

  const instructions = buildExtraInstructions(command.instructions)
  if (instructions) messages.push({ role: 'user', content: instructions })
  return messages
}
