'use node'

import { contextNoteSegments } from '@cv/core/context-notes'
import { selectedBuiltinTools } from '@cv/core/tool-capabilities'
import { canReplayToolContext, TOOL_CONTEXT_POLICY_VERSION } from '@cv/core/tool-context'
import * as ToolNames from '@cv/core/tool-names'
import type { MessageRole } from '@cv/core/types/roles'
import { block } from '@cv/core/utils/blocks'
import { settleUnansweredToolParts } from '@cv/core/utils/tool-parts'
import type { UIMessage } from 'ai'

import { internal } from '../../_generated/api'
import type { ActionCtx } from '../../_generated/server'
import { sharedSessionId } from '../../lib/subagent'
import type { StreamExecutionArgs } from '../../validators/streams'
import { convertRecallHistory, planRecall, type PrefetchedRecall, recallForReply, retainedRecall } from '../memory/recall'
import type { MessageWithParts } from '../messageContents'
import { buildPrompts } from '../prompt/prompts'
import { browserHistoryTools } from '../tool/browser'
import { execHistory, execHistoryTools } from '../workspaceExec/history'
import { activeAttachmentMessages, type ClipEmbedding } from './attachmentHistory'
import { collectApprovalNotes } from './historyApprovals'
import { insertApprovalNoteMessages } from './historyApprovals'
import { resolveParts } from './historyContent'
import { insertReplyQuote } from './historySenders'
import { representMessage } from './historySenders'
import { prefixSenderName } from './historySenders'
import { readArchivedAuthorKinds } from './historySenders'
import { removeOrphanToolCalls } from './historyTools'
import { type TrimHistoryOptions, trimProviderHistory } from './trimHistory'
import type { StreamContext } from './types'
import { workspacePathTools } from './workspaceContext'

export { collectApprovalNotes } from './historyApprovals'
export { collectRespondedApprovalNotes } from './historyApprovals'
export { insertApprovalNoteMessages } from './historyApprovals'
export { representMessage } from './historySenders'
export { prefixSenderName } from './historySenders'
export { insertReplyQuote } from './historySenders'
export { removeOrphanToolCalls } from './historyTools'

type ProviderHistoryOptions = {
  clips?: ClipEmbedding
  toolNames?: string[]
  manifestVersion?: number
  contextId?: string
  historyRows?: MessageWithParts[]
  recallExecution?: StreamExecutionArgs
  prefetchedRecall?: PrefetchedRecall
  trim?: TrimHistoryOptions
}

export async function buildProviderHistory(
  ctx: ActionCtx,
  data: StreamContext,
  remainingPrompts: Parameters<typeof buildPrompts>[0],
  {
    clips,
    toolNames,
    manifestVersion,
    contextId = data.sessionCache?.tools?.contextId,
    historyRows,
    recallExecution,
    prefetchedRecall,
    trim,
  }: ProviderHistoryOptions = {},
) {
  const historyAgent = {
    ...data.agent,
    ...data.sessionCache?.historyPresentation,
  }
  const rows = historyRows
    ?? (await ctx.runQuery(internal.streams._getProviderHistory, {
      streamId: data.stream._id,
      generation: data.stream.generation,
    }))

  const names = toolNames
    ?? data.sessionCache?.tools?.names
    ?? selectedBuiltinTools(data.agent.tools)
  const version = manifestVersion
    ?? data.sessionCache?.tools?.version
    ?? TOOL_CONTEXT_POLICY_VERSION
  const hasWorkspacePaths = workspacePathTools(data, names).length > 0
  const history = contextNoteSegments(
    rows.filter((message) =>
      canReplayToolContext(
        message,
        names,
        data.agent._id,
        version,
        contextId,
        hasWorkspacePaths,
      )
    ),
  )
  const activeMediaMessages = activeAttachmentMessages(
    history,
    data.stream.contextBoundaryMessageId,
  )
  const readerEnabled = names.includes(ToolNames.READ_ATTACHMENT_TOOL_NAME)
  const copyEnabled = names.includes(ToolNames.COPY_ATTACHMENT_TOOL_NAME)
  const [
    archivedKindFor,
    { convertToModelMessages },
    { shellHistoryTools },
    { attachmentHistoryTools, expireAttachmentToolPart },
    { mcpHistoryTools },
    { readFileHistoryTools },
  ] = await Promise.all([
    readArchivedAuthorKinds(ctx, data.stream.sessionId, history, historyAgent),
    import('ai'),
    import('../tool/shell'),
    import('../tool/attachments'),
    import('../tool/mcpOutput'),
    import('../tool/readFileOutput'),
  ])

  const resolvedParts = await resolveHistoryParts(ctx, history, {
    activeMediaMessages,
    clips,
    readerEnabled,
    copyEnabled,
    omitMedia: data.stream.omitActiveMedia,
    processingMessageId: data.stream.state.processingMessageId,
    expireAttachmentToolPart,
  })

  const messages: UIMessage[] = history.map((message, index) => {
    const { role, parts: original } = representMessage(
      message,
      historyAgent,
      resolvedParts[index],
      archivedKindFor(message.sender),
    )
    const omitToolMedia = data.stream.omitActiveMedia
      || message._id !== data.stream.state.processingMessageId
    const parts = role === 'assistant'
      ? execHistory(original, omitToolMedia)
      : original
    return {
      id: message._id,
      role: role as MessageRole,
      parts: message._id === data.stream.state.processingMessageId
        ? parts
        : (settleUnansweredToolParts(
          parts.filter(part => part.type !== 'tool-browser'),
        ) as UIMessage['parts']),
    }
  })

  const attributed = messages.map((message, index) => {
    const stored = history[index]
    // Inject quotes after attribution so literal reply tags stay sender text.
    const parts = prefixSenderName(
      message,
      stored,
      historyAgent,
      archivedKindFor(stored.sender),
    )
    return {
      ...message,
      parts: insertReplyQuote({ ...message, parts }, stored),
    }
  })
  const approvalNotes = collectApprovalNotes(attributed)

  // Maps shell outputs so replayed history never contains terminal scrollback.
  const tools = {
    ...execHistoryTools(),
    ...shellHistoryTools(),
    ...attachmentHistoryTools(ctx),
    ...readFileHistoryTools(),
    ...(names.includes(ToolNames.BROWSER_TOOL_NAME) && browserHistoryTools(
      {
        sessionId: sharedSessionId(data.session),
        agentId: data.agent._id,
        owner: data.stream.state.processingMessageId,
      },
      data.stream.omitActiveMedia,
    )),
    ...mcpHistoryTools(
      attributed,
      data.stream.omitActiveMedia,
      names.includes(ToolNames.READ_MCP_OUTPUT_TOOL_NAME),
    ),
  }
  const recall = recallExecution && planRecall(data, history)
  const converted = await convertRecallHistory(attributed, recall,
    rows => convertToModelMessages(rows, { ignoreIncompleteToolCalls: true, tools }))
  let modelMessages = removeOrphanToolCalls(converted.messages)
  const sandboxNote = history.map(message => message.type).lastIndexOf('sandbox')
  const policyParts = sandboxNote >= 0 ? attributed[sandboxNote]?.parts : undefined
  const policy = policyParts?.find(part => part.type === 'text')?.text
  const currentPolicy = policy
    ? [...modelMessages].reverse().find(message =>
      message.role === 'system' && message.content === policy
    )
    : undefined

  const mediaNote = data.stream.omitActiveMedia
    ? ({
      role: 'system',
      content: block(
        'attachment-error',
        'The provider rejected the media in this response. Continue with the available text and metadata.'
          + (names.includes(ToolNames.READ_MCP_OUTPUT_TOOL_NAME)
            ? ' Use read_mcp_output to retrieve full MCP output.'
            : ''),
      ),
    } as const)
    : undefined
  let remainingTokens: number | undefined
  if (trim) {
    const trimmed = await trimProviderHistory(
      modelMessages,
      {
        ...trim,
        messages: [
          ...buildPrompts(remainingPrompts, [], (value) => value),
          ...trim.messages,
          ...(mediaNote ? [mediaNote] : []),
        ],
      },
      approvalNotes,
      converted,
      currentPolicy,
    )
    modelMessages = trimmed.messages
    remainingTokens = trimmed.remainingTokens
  } else {
    modelMessages = insertApprovalNoteMessages(modelMessages, approvalNotes)
  }

  if (recall && recallExecution) {
    const retained = retainedRecall(modelMessages, converted.notes)
    modelMessages = retained.messages
    if (retained.pendingIndex !== undefined) {
      const note = await recallForReply(
        ctx,
        recallExecution,
        data.agent._id,
        recall,
        retained.seen,
        remainingTokens,
        data.memorySearchIndex,
        prefetchedRecall,
      )
      if (note) modelMessages.splice(retained.pendingIndex, 0, note)
    }
  }

  if (mediaNote) modelMessages.push(mediaNote)
  return buildPrompts(remainingPrompts, modelMessages, (value) => value)
}

type ResolveHistoryPartsOptions = {
  activeMediaMessages: ReadonlySet<string>
  clips?: ClipEmbedding
  readerEnabled: boolean
  copyEnabled: boolean
  omitMedia?: boolean
  processingMessageId?: string
  expireAttachmentToolPart: (part: unknown) => unknown
}

/** Resolves independent history messages in parallel while preserving clip order. */
async function resolveHistoryParts(
  ctx: ActionCtx,
  history: MessageWithParts[],
  {
    activeMediaMessages,
    clips,
    readerEnabled,
    copyEnabled,
    omitMedia,
    processingMessageId,
    expireAttachmentToolPart,
  }: ResolveHistoryPartsOptions,
) {
  const resolved = new Array<UIMessage['parts']>(history.length)
  const parallelTasks: Promise<void>[] = []
  const orderedClipIndices: number[] = []

  const optionsFor = (message: MessageWithParts, mediaActive: boolean) => ({
    mediaActive,
    omitMedia,
    clips,
    readerEnabled,
    copyEnabled,
    toolMediaActive: !omitMedia && message._id === processingMessageId,
  })

  for (let index = 0; index < history.length; index++) {
    const message = history[index]
    const mediaActive = activeMediaMessages.has(message._id)
    if (clips && mediaActive) {
      orderedClipIndices.push(index)
      continue
    }
    parallelTasks.push(
      resolveParts(
        ctx,
        message.parts,
        message.role,
        optionsFor(message, mediaActive),
        expireAttachmentToolPart,
      ).then((parts) => {
        resolved[index] = parts
      }),
    )
  }

  const orderedClips = (async () => {
    for (const index of orderedClipIndices) {
      const message = history[index]
      resolved[index] = await resolveParts(
        ctx,
        message.parts,
        message.role,
        optionsFor(message, true),
        expireAttachmentToolPart,
      )
    }
  })()

  await Promise.all([...parallelTasks, orderedClips])
  return resolved
}
