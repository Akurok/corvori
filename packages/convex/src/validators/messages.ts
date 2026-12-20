import { type Infer, v } from 'convex/values'

import { rememberScopeValidator } from './approvals'
import { commandExtraValidator } from './commands'
import { linkPreviewRecord } from './linkPreviews'
import { memoryExcerpt } from './memories'
import { tokenUsageValidator } from './providers'
import { sessionModeValidator } from './sessionModes'

export const senderValidator = v.union(
  v.object({ type: v.literal('user'), id: v.id('users') }),
  v.object({ type: v.literal('agent'), id: v.id('agents') }),
)

export const messageSenderValidator = v.union(
  ...senderValidator.members,
  v.object({ type: v.literal('archived'), id: v.id('sessionAuthors') }),
)

export type MessageSender = Infer<typeof messageSenderValidator>

export function authorKey(sender: MessageSender) {
  return `${sender.type}:${sender.id}`
}

export const messageTypeValidator = v.union(
  v.literal('summary'),
  v.literal('contextReset'),
  v.literal('reminder'),
  v.literal('todo'),
  v.literal('workspace'),
  v.literal('skills'),
  v.literal('mcp'),
  v.literal('capabilities'),
  v.literal('sandbox'),
  v.literal('command'),
  v.literal('mode'),
  v.literal('presence'),
)

export const messageStatusValidator = v.union(
  v.literal('processing'),
  v.literal('done'),
)

export const messageMetaValidator = v.object({
  recalledMemories: v.optional(v.array(memoryExcerpt)),
  replayRecalledMemories: v.optional(v.literal(true)),
  duration: v.optional(v.number()),
  toolErrors: v.optional(v.array(v.string())),
  warnings: v.optional(v.array(v.string())),
  usage: v.optional(tokenUsageValidator),
  error: v.optional(v.string()),
})

export const roleValidator = v.union(
  v.literal('assistant'),
  v.literal('user'),
  v.literal('system'),
)

export const filePartValidator = v.object({
  attachmentId: v.id('attachments'),
  mediaType: v.string(),
  filename: v.optional(v.string()),
})

export const reminderExtraValidator = v.object({
  id: v.string(),
  name: v.string(),
})

export const workspaceExtraValidator = v.object({
  sessionFiles: v.optional(v.boolean()),
  capabilities: v.optional(v.array(v.string())),
  label: v.optional(v.string()), // absent when the workspace was unbound
  fingerprint: v.optional(v.string()),
  anchorMessageId: v.optional(v.id('messages')),
  anchorPartCount: v.optional(v.number()),
  contextId: v.optional(v.string()),
})

export const skillsExtraValidator = v.object({
  capabilities: v.optional(v.array(v.string())),
  fingerprint: v.string(),
  anchorMessageId: v.optional(v.id('messages')),
  anchorPartCount: v.optional(v.number()),
  anchorVersion: v.optional(v.number()),
  contextId: v.optional(v.string()),
})

export const modeExtraValidator = v.object({
  from: sessionModeValidator,
  to: sessionModeValidator,
  anchorMessageId: v.optional(v.id('messages')),
  anchorPartCount: v.optional(v.number()),
  anchorVersion: v.optional(v.number()),
  contextId: v.optional(v.string()),
  planTools: v.optional(v.boolean()),
  canAsk: v.optional(v.boolean()),
})

export const shellReportExtraValidator = v.object({
  userKilled: v.optional(v.boolean()),
})

export const presenceEventValidator = v.union(
  v.literal('joined'),
  v.literal('left'),
)

/** A participant joining or leaving, with their name at that moment. */
export const presenceExtraValidator = v.object({
  event: presenceEventValidator,
  participant: v.optional(messageSenderValidator),
  name: v.string(),
})

/** Addresses one part within a message's selected version. */
export const partAddressValidator = v.object({
  segmentIndex: v.number(),
  partIndex: v.number(),
})

export type PartAddress = Infer<typeof partAddressValidator>

export const replySelectionValidator = v.object({
  version: v.number(),
  excerpts: v.array(v.object({ part: partAddressValidator, text: v.string() })),
})

export type ReplySelection = Infer<typeof replySelectionValidator>

/** A snapshot of the message a reply quotes, taken at send time. */
export const replyQuoteValidator = v.object({
  /** Absent once the quoted message is deleted or was not copied along. */
  target: v.optional(
    v.object({
      id: v.id('messages'),
      creationTime: v.number(),
      /** The quoted text block; absent for message-wide or older replies. */
      part: v.optional(partAddressValidator),
    }),
  ),
  sender: messageSenderValidator,
  senderName: v.union(v.string(), v.null()),
  /** Excerpt text or an attachment count for a file-only message. */
  text: v.string(),
  plainText: v.optional(v.literal(true)),
  rendered: v.optional(v.literal(true)),
})

export type ReplyQuote = Infer<typeof replyQuoteValidator>

export const replyReferenceValidator = v.object({
  messageId: v.id('messages'),
  part: v.optional(partAddressValidator),
  selection: v.optional(replySelectionValidator),
})

export type ReplyReference = Infer<typeof replyReferenceValidator>

/** Indexed links for quotes in multi-reference messages. */
export const messageQuoteLinkSchema = v.object({
  messageId: v.id('messages'),
  sessionId: v.id('sessions'),
  sourceId: v.optional(v.id('messages')),
  sender: messageSenderValidator,
})

export const messageExtraValidator = v.union(
  reminderExtraValidator,
  workspaceExtraValidator,
  skillsExtraValidator,
  modeExtraValidator,
  presenceExtraValidator,
  commandExtraValidator,
  shellReportExtraValidator,
)

const workspaceTextLinkValidator = v.object({
  kind: v.literal('text'),
  path: v.string(),
  content: v.string(),
  truncated: v.boolean(),
})

const workspaceDirectoryLinkValidator = v.object({
  kind: v.literal('directory'),
  path: v.string(),
  entries: v.array(v.string()),
  truncated: v.boolean(),
})

const workspaceBinaryRefLinkValidator = v.object({
  kind: v.literal('binary-ref'),
  path: v.string(),
  storageId: v.id('_storage'),
  mediaType: v.string(),
  filename: v.string(),
})

const workspaceSkippedLinkValidator = v.object({
  kind: v.literal('skipped'),
  path: v.string(),
  reason: v.string(),
})

export const workspaceSnapshotValidator = v.union(
  workspaceTextLinkValidator,
  workspaceDirectoryLinkValidator,
  workspaceBinaryRefLinkValidator,
  workspaceSkippedLinkValidator,
)

export const sendMessageArgsValidator = v.object({
  sessionId: v.id('sessions'),
  clientSendId: v.optional(v.string()),
  attachmentSendId: v.optional(v.id('attachmentSends')),
  content: v.string(),
  role: v.optional(roleValidator),
  silent: v.optional(v.boolean()), // skips agent invocation (and eventually, notifications)
  /** The message this one replies to, quoted above its content. */
  replyToId: v.optional(v.id('messages')),
  /** A selected text block; absent for message-wide replies. */
  replyToPart: v.optional(partAddressValidator),
  /** Highlighted text from one or more blocks in the quoted message. */
  replyToSelection: v.optional(replySelectionValidator),
  replyReferences: v.optional(v.array(replyReferenceValidator)),
  attachments: v.optional(
    v.array(
      v.union(
        v.object({
          id: v.id('attachments'),
          data: v.optional(v.string()), // used for client optimistic updates
          embed: v.optional(v.boolean()),
        }),
        v.object({
          shareUrl: v.string(),
          embed: v.optional(v.boolean()),
        }),
      ),
    ),
  ),
  fileLinks: v.optional(
    v.array(
      v.object({
        path: v.string(),
        snapshot: v.optional(workspaceSnapshotValidator),
      }),
    ),
  ),
})

export type SendMessageArgs = Infer<typeof sendMessageArgsValidator>

const messageWindowEdge = v.object({
  position: v.string(),
  segmentIndex: v.number(),
  selectedVersion: v.optional(v.number()),
})

export const messagesWindowArgsValidator = v.object({
  sessionId: v.id('sessions'),
  /** A page boundary, a message to locate, or the session edge. */
  anchor: v.union(
    v.object({ position: v.string() }),
    v.object({ messageId: v.string() }),
    v.null(),
  ),
  /** Includes the anchor message by default; false starts strictly beyond it. */
  anchorInclusive: v.optional(v.boolean()),
  direction: v.union(v.literal('older'), v.literal('newer')),
  limit: v.number(),
  /** Content budget for the page. A message count fallback is used when absent. */
  budgetBytes: v.optional(v.number()),
  /**
   * Bounds the anchor message's segments. Older pages include segments up to
   * it, newer pages from it. Absent means the whole message.
   */
  anchorSegment: v.optional(v.number()),
  /** Transcript range, inclusive at lower and exclusive at upper. */
  range: v.optional(
    v.object({
      lower: v.optional(messageWindowEdge),
      upper: v.optional(messageWindowEdge),
    }),
  ),
})

export type MessageWindowArgs = Infer<typeof messagesWindowArgsValidator>

export const editMessageArgsValidator = v.object({
  messageId: v.id('messages'),
  content: v.optional(v.string()),
  removeReplyQuote: v.optional(v.literal(true)),
})

export type EditMessageArgs = Infer<typeof editMessageArgsValidator>

export const editMessagePartArgsValidator = v.object({
  messageId: v.id('messages'),
  segmentIndex: v.number(),
  partIndex: v.number(),
  text: v.string(),
  rewriteSource: v.optional(v.object({ version: v.number(), text: v.string() })),
  removeReplyQuote: v.optional(v.literal(true)),
})

export type EditMessagePartArgs = Infer<typeof editMessagePartArgsValidator>

const partSelectionValidator = v.object({
  version: v.number(),
  partCount: v.number(),
  keys: v.array(v.string()),
})

const addressedPartSelectionValidator = v.object({
  addresses: v.array(partAddressValidator),
  expected: partSelectionValidator,
})

export const deleteMessagesFromArgsValidator = v.object({
  messageId: v.id('messages'),
  from: v.optional(addressedPartSelectionValidator),
})

export type DeleteMessagesFromArgs = Infer<typeof deleteMessagesFromArgsValidator>

export const deleteMessagePartsArgsValidator = v.object({
  messageId: v.id('messages'),
  addresses: v.array(partAddressValidator),
  expected: v.optional(partSelectionValidator),
  from: v.optional(partAddressValidator),
})

export type DeleteMessagePartsArgs = Infer<typeof deleteMessagePartsArgsValidator>

export const deleteWorkGroupArgsValidator = v.object({
  selections: v.array(
    v.object({
      messageId: v.id('messages'),
      segments: v.array(addressedPartSelectionValidator),
    }),
  ),
})

export type DeleteWorkGroupArgs = Infer<typeof deleteWorkGroupArgsValidator>

export const deleteMessageAttachmentArgsValidator = v.object({
  messageId: v.id('messages'),
  address: partAddressValidator,
  expectedVersion: v.number(),
  expectedSegmentPartCount: v.number(),
  expectedFileKey: v.string(),
})

export type DeleteMessageAttachmentArgs = Infer<
  typeof deleteMessageAttachmentArgsValidator
>

export const approveToolArgsValidator = v.object({
  sessionId: v.id('sessions'),
  childSessionId: v.optional(v.id('sessions')),
  toolCallId: v.string(),
  approvalId: v.optional(v.string()),
  approved: v.boolean(),
  reason: v.optional(v.string()),
  remember: v.optional(rememberScopeValidator),
  /** Additional host prefixes selected on a working directory prompt. */
  shellPrefixes: v.optional(v.array(v.string())),
  rememberAgent: v.optional(v.object({
    agentId: v.id('agents'),
    list: v.union(v.literal('shell'), v.literal('paths')),
    values: v.array(v.string()),
  })),
  /** Note from the user, delivered to the agent alongside the response. */
  note: v.optional(v.string()),
})

export type ApproveToolArgs = Infer<typeof approveToolArgsValidator>

export const userAnswerDraftValidator = v.object({
  questionIndex: v.number(),
  selectedOptionIndices: v.optional(v.array(v.number())),
  customAnswer: v.optional(v.string()),
  note: v.optional(v.string()),
  skipped: v.optional(v.boolean()),
})

export const answerQuestionsArgsValidator = v.object({
  sessionId: v.id('sessions'),
  toolCallId: v.string(),
  answers: v.array(userAnswerDraftValidator),
})

export type AnswerQuestionsArgs = Infer<typeof answerQuestionsArgsValidator>

/** A session message and metadata for its selected content version. */
export const messageSchema = v.object({
  sessionId: v.id('sessions'),
  /** Correlates a client send with its confirmed transcript rows. */
  clientSendId: v.optional(v.string()),
  /** Sortable key for this message's place in the session transcript. */
  position: v.string(),
  sender: messageSenderValidator,
  /** Display name at insertion. Null means no name was configured. */
  senderName: v.union(v.string(), v.null()),
  role: roleValidator,
  type: v.optional(messageTypeValidator),
  status: messageStatusValidator,
  contextEligible: v.optional(v.boolean()),
  /** Excluded from search when true. */
  hidden: v.optional(v.boolean()),
  /** Extra payload keyed by `type` (see MessageExtra). */
  extra: v.optional(messageExtraValidator),
  replyTo: v.optional(replyQuoteValidator),
  replyQuotes: v.optional(v.array(replyQuoteValidator)),
  /** Last transcript row represented by a completed summary. */
  summaryBoundaryCreationTime: v.optional(v.number()),
  selectedVersion: v.number(),
  versionCount: v.number(),
  /** Marks a message that may have an associated file-change checkpoint. */
  hasChanges: v.optional(v.boolean()),
  /** Mutable tail while processing; lets history queries skip hot content. */
  activeSegmentIndex: v.optional(v.number()),
  /** Metadata accumulated in a full turn for the selected version. */
  metadata: v.optional(messageMetaValidator),
})

/** One segment of a message version's content (split by the byte cap). */
export const messageContentSchema = v.object({
  /** Previous text for the transcript only, kept with the tool's segment. */
  memorySnapshots: v.optional(v.array(v.object({
    callId: v.string(),
    text: v.string(),
  }))),
  memoryWrites: v.optional(v.array(v.object({ callId: v.string(), id: v.string() }))),
  promptEvaluationId: v.optional(v.id('promptEvaluations')),
  messageId: v.id('messages'),
  /** Denormalized for the search index filter. */
  sessionId: v.id('sessions'),
  /** The version of this message, starting from 1. */
  version: v.number(),
  /** This segment's index, starting from 0. Gaps allowed after part deletion. */
  segmentIndex: v.number(),
  parts: v.array(v.any()),
  /** Cached serialized size of the segment's client-facing transcript parts. */
  transcriptSizeBytes: v.optional(v.number()),
  /** Reserved store numbers keyed by exec cell and call sequence. */
  execResultReservations: v.optional(
    v.record(v.string(), v.record(v.string(), v.number())),
  ),
  pathApprovalBindings: v.optional(v.array(v.object({
    toolCallId: v.string(),
    fingerprint: v.string(),
  }))),
  linkPreviews: v.optional(v.array(linkPreviewRecord)),
  linkPreviewGeneration: v.optional(v.number()),
  /** This segment's slice of the turn metadata. */
  metadata: v.optional(messageMetaValidator),
  searchText: v.optional(v.string()),
})

/** An expiring indication that a user is composing a message. */
export const typingSchema = v.object({
  sessionId: v.id('sessions'),
  userId: v.id('users'),
  expiresAt: v.number(),
})

/** A stored tool output linked to its stream and message. */
export const offloadedOutputSchema = v.object({
  streamId: v.id('streams'),
  messageId: v.id('messages'),
  storageId: v.id('_storage'),
})
