'use node'

import {
  COPY_ATTACHMENT_TOOL_NAME,
  READ_ATTACHMENT_TOOL_NAME,
  READ_MCP_OUTPUT_TOOL_NAME,
} from '@cv/core/const'
import { contextNoteSegments } from '@cv/core/context-notes'
import { selectedBuiltinTools } from '@cv/core/tool-capabilities'
import {
  TOOL_CONTEXT_POLICY_VERSION,
  canReplayToolContext,
} from '@cv/core/tool-context'
import type { MessageRole } from '@cv/core/types/roles'
import { block } from '@cv/core/utils/blocks'
import { settleUnansweredToolParts } from '@cv/core/utils/tool-parts'
import type { UIMessage } from 'ai'

import { internal } from '../../_generated/api'
import type { ActionCtx } from '../../_generated/server'
import type { MessageWithParts } from '../messageContents'
import { buildPrompts } from '../prompt/prompts'
import { rememberWireCalls } from '../tool/dispatchTransport'
import type { ToolReplay } from '../tool/sessionTools'
import { programHistory, programHistoryTools } from '../workspaceProgram/history'
import { activeAttachmentMessages } from './attachmentHistory'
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

export { collectApprovalNotes } from './historyApprovals'
export { collectRespondedApprovalNotes } from './historyApprovals'
export { insertApprovalNoteMessages } from './historyApprovals'
export { removeOrphanToolCalls } from './historyTools'
export { representMessage } from './historySenders'
export { prefixSenderName } from './historySenders'
export { insertReplyQuote } from './historySenders'

type ProviderHistoryOptions = {
  toolNames?: string[]
  manifestVersion?: number
  contextId?: string
  replay?: ToolReplay
  historyRows?: MessageWithParts[]
  trim?: TrimHistoryOptions
}

export async function buildProviderHistory(
  ctx: ActionCtx,
  data: StreamContext,
  remainingPrompts: Parameters<typeof buildPrompts>[0],
  {
    toolNames,
    manifestVersion,
    contextId = data.sessionCache?.tools?.contextId,
    replay,
    historyRows,
    trim,
  }: ProviderHistoryOptions = {},
) {
  const historyAgent = {
    ...data.agent,
    ...data.sessionCache?.historyPresentation,
  }
  const rows =
    historyRows ??
    (await ctx.runQuery(internal.streams._getProviderHistory, {
      streamId: data.stream._id,
      generation: data.stream.generation,
    }))

  if (replay) {
    for (const row of rows) rememberWireCalls(row.parts, replay)
    rememberWireCalls(data.output.parts, replay)
  }

  const names =
    toolNames ??
    data.sessionCache?.tools?.names ??
    selectedBuiltinTools(data.agent.tools)
  const version =
    manifestVersion ??
    data.sessionCache?.tools?.version ??
    TOOL_CONTEXT_POLICY_VERSION
  const history = contextNoteSegments(
    rows.filter((message) =>
      canReplayToolContext(message, names, data.agent._id, version, contextId),
    ),
  )
  const activeMediaMessages = activeAttachmentMessages(
    history,
    data.stream.omitActiveMedia
      ? undefined
      : data.stream.contextBoundaryMessageId,
  )
  const readerEnabled = names.includes(READ_ATTACHMENT_TOOL_NAME)
  const archivedKindFor = await readArchivedAuthorKinds(
    ctx,
    data.stream.sessionId,
    history,
    historyAgent,
  )

  const messages: UIMessage[] = []
  for (const message of history) {
    const { role, parts: original } = representMessage(
      message,
      historyAgent,
      await resolveParts(ctx, message.parts, message.role, {
        mediaActive: activeMediaMessages.has(message._id),
        readerEnabled,
        copyEnabled: names.includes(COPY_ATTACHMENT_TOOL_NAME),
        toolMediaActive:
          !data.stream.omitActiveMedia &&
          message._id === data.stream.state.processingMessageId,
      }),
      archivedKindFor(message.sender),
    )
    const parts = role === 'assistant' ? programHistory(original) : original
    messages.push({
      id: message._id,
      role: role as MessageRole,
      parts:
        message._id === data.stream.state.processingMessageId
          ? parts
          : (settleUnansweredToolParts(parts) as UIMessage['parts']),
    })
  }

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

  const [
    { convertToModelMessages },
    { shellHistoryTools },
    { attachmentHistoryTools },
    { mcpHistoryTools },
    { readFileHistoryTools },
  ] = await Promise.all([
    import('ai'),
    import('../tool/shell'),
    import('../tool/attachments'),
    import('../tool/mcpOutput'),
    import('../tool/readFileOutput'),
  ])

  let modelMessages = await convertToModelMessages(attributed, {
    ignoreIncompleteToolCalls: true,
    // Maps shell outputs so replayed history never contains terminal scrollback
    tools: {
      ...programHistoryTools(),
      ...shellHistoryTools(),
      ...attachmentHistoryTools(),
      ...readFileHistoryTools(),
      ...mcpHistoryTools(
        attributed,
        data.stream.omitActiveMedia,
        names.includes(READ_MCP_OUTPUT_TOOL_NAME),
      ),
    },
  })
  modelMessages = removeOrphanToolCalls(modelMessages)

  const mediaNote = data.stream.omitActiveMedia
    ? ({
        role: 'system',
        content: block(
          'attachment-error',
          'The provider rejected the media in this response. Continue with the available text and metadata.' +
            (names.includes(READ_MCP_OUTPUT_TOOL_NAME)
              ? ' Use read_mcp_output to retrieve full MCP output.'
              : ''),
        ),
      } as const)
    : undefined
  if (trim) {
    modelMessages = await trimProviderHistory(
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
    )
  } else {
    modelMessages = insertApprovalNoteMessages(modelMessages, approvalNotes)
  }

  if (mediaNote) modelMessages.push(mediaNote)
  return buildPrompts(remainingPrompts, modelMessages, (value) => value)
}
