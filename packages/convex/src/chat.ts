import { paginationOptsValidator } from 'convex/server'
import { v } from 'convex/values'

import { internalMutation, internalQuery } from './_generated/server'
import { authMutation, authQuery } from './functions'
import {
  continueFinalization,
  reconcileFinishedChanges,
} from './model/changes/finalization'
import * as ChangeLocations from './model/changes/locations'
import * as Changes from './model/changes/sets'
import * as Chat from './model/chat'
import * as AttachmentSends from './model/chat/attachmentSends'
import { readReword, readRewordHistory } from './model/reword/reads'
import { getReplyAttachment } from './model/chat/replies'
import {
  publishLinkPreview,
  readLinkPreviewWork,
} from './model/linkPreviews/records'
import { beginAttachmentSendArgs } from './validators/attachmentSends'
import * as ChangesV from './validators/changes'
import {
  linkPreviewJobArgs,
  publishLinkPreviewArgs,
} from './validators/linkPreviews'
import * as V from './validators/messages'
import { rewordHistoryArgs, rewordReadArgs } from './validators/reword'
import {
  userShellFinishArgsValidator,
  userShellPatchArgsValidator,
} from './validators/shell'
import {
  activeStreamValidator,
  resolveYieldArgsValidator,
  stopStreamArgsValidator,
  yieldRequestArgsValidator,
} from './validators/streams'

export const messagesWindow = authQuery({
  args: V.messagesWindowArgsValidator.fields,
  handler: Chat.messagesWindow,
})

export const replyAttachment = authQuery({
  args: { messageId: v.id('messages') },
  handler: getReplyAttachment,
})

export const _readLinkPreviewWork = internalQuery({
  args: linkPreviewJobArgs.fields,
  handler: readLinkPreviewWork,
})

export const _publishLinkPreview = internalMutation({
  args: publishLinkPreviewArgs.fields,
  handler: publishLinkPreview,
})

export const processingMessageSegments = authQuery({
  args: { sessionId: v.id('sessions') },
  handler: Chat.processingMessageSegments,
})

export const listFirstHumanMessage = authQuery({
  args: { sessionId: v.id('sessions') },
  handler: Chat.listFirstHumanMessage,
})

export const searchMessages = authQuery({
  args: {
    sessionId: v.id('sessions'),
    term: v.string(),
    paginationOpts: paginationOptsValidator,
  },
  handler: Chat.searchMessages,
})

export const sendMessage = authMutation({
  args: V.sendMessageArgsValidator.fields,
  handler: (ctx, args) => Chat.sendMessage(ctx, args),
})

export const beginAttachmentSend = authMutation({
  args: beginAttachmentSendArgs.fields,
  handler: AttachmentSends.beginAttachmentSend,
})

export const renewAttachmentSend = authMutation({
  args: { id: v.id('attachmentSends') },
  handler: AttachmentSends.renewAttachmentSend,
})

export const discardAttachmentSend = authMutation({
  args: { id: v.id('attachmentSends') },
  handler: AttachmentSends.discardAttachmentSend,
})

export const _sweepAttachmentSends = internalMutation({
  args: {},
  handler: AttachmentSends.sweepAttachmentSends,
})

export const invokeAgent = authMutation({
  args: { sessionId: v.id('sessions') },
  handler: Chat.invokeAgent,
})

export const resumeAgentMessage = authMutation({
  args: { sessionId: v.id('sessions') },
  handler: Chat.resumeAgentMessage,
})

export const getActiveStream = authQuery({
  args: { sessionId: v.id('sessions') },
  returns: v.union(v.null(), activeStreamValidator),
  handler: Chat.getActiveStream,
})

export const getToolOutputUrl = authQuery({
  args: { messageId: v.id('messages'), toolCallId: v.string() },
  handler: Chat.getToolOutputUrl,
})

export const stopStream = authMutation({
  args: stopStreamArgsValidator.fields,
  handler: Chat.stopStream,
})

export const retryStreamNow = authMutation({
  args: { sessionId: v.id('sessions') },
  handler: Chat.retryStreamNow,
})

export const resetSessionCache = authMutation({
  args: {
    sessionId: v.id('sessions'),
    requestId: v.optional(v.string()),
  },
  handler: Chat.resetSessionCache,
})

export const isCommandQueued = authQuery({
  args: {
    sessionId: v.id('sessions'),
    requestId: v.string(),
  },
  handler: Chat.isCommandQueued,
})

export const approveTool = authMutation({
  args: V.approveToolArgsValidator,
  handler: Chat.approveTool,
})

export const answerQuestions = authMutation({
  args: V.answerQuestionsArgsValidator,
  handler: Chat.answerQuestions,
})

export const acceptYield = authMutation({
  args: resolveYieldArgsValidator,
  handler: Chat.acceptYield,
})

export const pauseYield = authMutation({
  args: yieldRequestArgsValidator,
  handler: Chat.pauseYield,
})

export const cancelYield = authMutation({
  args: yieldRequestArgsValidator,
  handler: Chat.cancelYield,
})

export const compact = authMutation({
  args: {
    sessionId: v.id('sessions'),
    extraInstructions: v.optional(v.string()),
  },
  handler: Chat.compact,
})

export const resetContext = authMutation({
  args: { sessionId: v.id('sessions') },
  handler: Chat.resetContext,
})

export const timeout = authMutation({
  args: { sessionId: v.id('sessions'), duration: v.string() },
  handler: Chat.timeout,
})

export const autoCompact = authMutation({
  args: { sessionId: v.id('sessions') },
  handler: Chat.autoCompact,
})

export const impersonate = authMutation({
  args: {
    sessionId: v.id('sessions'),
    extraInstructions: v.optional(v.string()),
  },
  handler: Chat.impersonate,
})

export const editMessage = authMutation({
  args: V.editMessageArgsValidator.fields,
  handler: Chat.editMessage,
})

export const editMessagePart = authMutation({
  args: V.editMessagePartArgsValidator.fields,
  handler: Chat.editMessagePart,
})

export const deleteMessageParts = authMutation({
  args: V.deleteMessagePartsArgsValidator.fields,
  handler: Chat.deleteMessageParts,
})

export const deleteWorkGroup = authMutation({
  args: V.deleteWorkGroupArgsValidator.fields,
  handler: Chat.deleteWorkGroup,
})

export const deleteMessageAttachment = authMutation({
  args: V.deleteMessageAttachmentArgsValidator.fields,
  handler: Chat.deleteMessageAttachment,
})

export const deleteMessage = authMutation({
  args: {
    messageId: v.id('messages'),
    groupMembers: v.optional(v.array(v.id('messages'))),
  },
  handler: Chat.deleteMessage,
})

export const deleteMessagesFrom = authMutation({
  args: V.deleteMessagesFromArgsValidator.fields,
  handler: Chat.deleteMessagesFrom,
})

export const retryMessage = authMutation({
  args: { messageId: v.id('messages') },
  handler: Chat.retryMessage,
})

export const selectMessageVersion = authMutation({
  args: { messageId: v.id('messages'), version: v.number() },
  handler: Chat.selectMessageVersion,
})

export const listMessageVersions = authQuery({
  args: { messageId: v.id('messages') },
  handler: Chat.listMessageVersions,
})

export const _drainCommandQueue = internalMutation({
  args: { sessionId: v.id('sessions') },
  handler: Chat.drainCommandQueue,
})

export const _expireYield = internalMutation({
  args: { streamId: v.id('streams'), toolCallId: v.string() },
  handler: Chat.expireYield,
})

export const _runScheduledEvent = internalMutation({
  args: { eventId: v.id('scheduledEvents') },
  handler: Chat.runScheduledEvent,
})

export const _beginUserShellWindow = internalMutation({
  args: { messageId: v.id('messages') },
  handler: Chat._beginUserShellWindow,
})

export const _patchUserShell = internalMutation({
  args: userShellPatchArgsValidator.fields,
  handler: Chat._patchUserShell,
})

export const _finishUserShell = internalMutation({
  args: userShellFinishArgsValidator.fields,
  handler: Chat._finishUserShell,
})

export const _reapUserShell = internalMutation({
  args: { messageId: v.id('messages') },
  handler: Chat._reapUserShell,
})

export const changeSummary = authQuery({
  args: { messageId: v.id('messages'), version: v.number() },
  handler: Changes.changeSummary,
})

export const changeDiff = authQuery({
  args: { changeSetId: v.id('changeSets'), fileKey: v.string() },
  handler: Changes.changeDiff,
})

export const restoreChanges = authMutation({
  args: ChangesV.restoreChangesArgsValidator.fields,
  handler: Changes.restoreChanges,
})

export const _prepareChanges = internalMutation({
  args: ChangesV.prepareChangesArgsValidator.fields,
  handler: Changes.prepareChanges,
})

export const _queueChanges = internalMutation({
  args: { streamId: v.id('streams'), generation: v.number() },
  handler: Changes.queueChanges,
})

export const _captureChangesIssue = internalMutation({
  args: { changeSetId: v.id('changeSets'), message: v.string() },
  handler: Changes.captureIssue,
})

export const _publishChanges = internalMutation({
  args: ChangesV.publishChangesArgsValidator.fields,
  handler: Changes.publishChanges,
})
export const _restoreChangesResult = internalMutation({
  args: ChangesV.restoreChangesResultValidator.fields,
  handler: Changes.restoreResult,
})

export const _getChangeSet = internalQuery({
  args: { changeSetId: v.id('changeSets') },
  handler: Changes.getChangeSet,
})

export const _changesFinishContext = internalQuery({
  args: { changeSetId: v.id('changeSets') },
  handler: Changes.finishContext,
})

export const _changesRestoreContext = internalQuery({
  args: ChangesV.changesLocationContextValidator.fields,
  handler: ChangeLocations.restoreContext,
})

export const _markChangesStale = internalMutation({
  args: ChangesV.markChangesStaleValidator.fields,
  handler: ChangeLocations.markChangesStale,
})

export const changeFiles = authQuery({
  args: {
    changeSetId: v.id('changeSets'),
    paginationOpts: paginationOptsValidator,
  },
  handler: Changes.changeFiles,
})

export const _reserveChangesPublication = internalMutation({
  args: ChangesV.reservePublicationArgsValidator.fields,
  handler: Changes.reservePublication,
})

export const _appendChanges = internalMutation({
  args: ChangesV.appendChangesArgsValidator.fields,
  handler: Changes.appendChanges,
})

export const _settleChangesCapture = internalMutation({
  args: { changeSetId: v.id('changeSets') },
  handler: Changes.settleCapture,
})

export const _releaseChangeGroup = internalMutation({
  args: { groupId: v.string() },
  handler: Changes.releaseChangeGroup,
})

export const _changeSetForStream = internalQuery({
  args: { streamId: v.id('streams') },
  handler: (ctx, args) => Changes.forStream(ctx, args.streamId),
})

export const _cleanupChanges = internalMutation({
  args: { sessionId: v.id('sessions') },
  handler: Changes.cleanupChanges,
})

export const _continueChangesFinalization = internalMutation({
  args: ChangesV.continueChangesFinalizationValidator.fields,
  handler: continueFinalization,
})

export const _reconcileFinishedChanges = internalMutation({
  args: { cursor: v.optional(v.string()) },
  handler: reconcileFinishedChanges,
})

export const _readReword = internalQuery({
  args: rewordReadArgs.fields,
  handler: readReword,
})

export const _readRewordHistory = internalQuery({
  args: rewordHistoryArgs.fields,
  handler: readRewordHistory,
})
