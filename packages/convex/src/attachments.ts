import { v } from 'convex/values'

import { internalMutation, internalQuery } from './_generated/server'
import { authMutation, authQuery } from './functions'
import * as Cursors from './model/attachments/cursors'
import * as Attachments from './model/attachments/files'
import * as Transfers from './model/attachments/transfers'
import { previewShares as getSharePreviews } from './model/chat/sharedAttachments'
import { attachmentCursorCall, attachmentImageDimensions, confirmAttachmentWithDimensionsArgsValidator, createGeneratedAttachmentArgsValidator, prepareAttachmentConfirmationArgs, saveAttachmentCursorArgs } from './validators/attachments'
import { advanceCopyPathArgs, attachmentTransferCall, attachmentTransferResult } from './validators/attachmentTransfers'
import { streamExecutionArgsValidator } from './validators/streams'

export const generateUploadUrl = authMutation({
  args: {},
  handler: Attachments.generateUploadUrl,
})

export const _prepareConfirmation = internalQuery({
  args: prepareAttachmentConfirmationArgs.fields,
  handler: Attachments.prepareConfirmation,
})

export const _confirmWithDimensions = internalMutation({
  args: confirmAttachmentWithDimensionsArgsValidator.fields,
  handler: Attachments.confirmWithDimensions,
})

export const getUrl = authQuery({
  args: { attachmentId: v.id('attachments') },
  handler: Attachments.getUrl,
})

export const get = authQuery({
  args: { attachmentId: v.id('attachments') },
  handler: Attachments.get,
})

export const _get = internalQuery({
  args: { attachmentId: v.id('attachments') },
  handler: Attachments._get,
})

export const _getToolFile = internalQuery({
  args: { ...streamExecutionArgsValidator.fields, attachmentId: v.string() },
  handler: Attachments.getToolFile,
})

export const _createGenerated = internalMutation({
  args: createGeneratedAttachmentArgsValidator.fields,
  handler: Attachments._createGenerated,
})

export const listBySession = authQuery({
  args: { sessionId: v.id('sessions') },
  handler: Attachments.listBySession,
})

export const remove = authMutation({
  args: { attachmentId: v.id('attachments') },
  handler: Attachments.remove,
})

export const getUrlMap = authQuery({
  args: { ids: v.array(v.string()) },
  handler: Attachments.getUrlMap,
})

export const previewShares = authQuery({
  args: { urls: v.array(v.string()) },
  handler: getSharePreviews,
})

export const pruneOrphans = internalMutation({
  args: {},
  handler: Attachments.pruneOrphans,
})

export const _readCursor = internalQuery({
  args: attachmentCursorCall.fields,
  handler: Cursors.read,
})

export const _saveCursor = internalMutation({
  args: saveAttachmentCursorArgs.fields,
  handler: Cursors.save,
})

export const _pruneCursors = internalMutation({
  args: {},
  handler: Cursors.prune,
})

const transferExecution = {
  ...streamExecutionArgsValidator.fields,
  id: v.id('attachmentTransfers'),
}

export const _beginTransfer = internalMutation({
  args: attachmentTransferCall.fields,
  handler: Transfers.begin,
})

export const _assertTransfer = internalQuery({
  args: { ...transferExecution, path: v.string() },
  handler: Transfers.assertTransfer,
})

export const _advanceCopyPath = internalMutation({
  args: advanceCopyPathArgs.fields,
  handler: Transfers.advanceCopyPath,
})

export const _finishCopy = internalMutation({
  args: { ...transferExecution, result: attachmentTransferResult },
  handler: (ctx, { id, result, ...execution }) =>
    Transfers.finishCopy(ctx, id, execution, result),
})

export const _finishPublish = internalMutation({
  args: {
    ...transferExecution,
    storageId: v.id('_storage'),
    filename: v.string(),
    mediaType: v.string(),
    imageDimensions: v.optional(attachmentImageDimensions),
  },
  handler: (ctx, { id, streamId, generation, ...file }) =>
    Transfers.finishPublish(ctx, id, { streamId, generation }, file),
})

export const _getTransfer = internalQuery({
  args: { id: v.id('attachmentTransfers') },
  handler: Transfers.getTransfer,
})

export const _cleanTransfer = internalMutation({
  args: { id: v.id('attachmentTransfers') },
  handler: (ctx, { id }) => Transfers.markCleaned(ctx, id),
})

export const _discardTransferUpload = internalMutation({
  args: { id: v.id('attachmentTransfers'), storageId: v.id('_storage') },
  handler: (ctx, { id, storageId }) =>
    Transfers.discardUpload(ctx, id, storageId),
})

export const _abandonTransfer = internalMutation({
  args: transferExecution,
  handler: (ctx, { id, ...execution }) =>
    Transfers.abandonTransfer(ctx, id, execution),
})
