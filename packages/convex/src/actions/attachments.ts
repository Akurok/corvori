'use node'

import { action } from '../_generated/server'
import type { ConfirmedAttachment } from '../model/attachments/confirmUpload'
import { confirmAttachmentArgsValidator, confirmImageUploadArgsValidator } from '../validators/attachments'

export const confirm = action({
  args: confirmAttachmentArgsValidator.fields,
  handler: async (ctx, args): Promise<ConfirmedAttachment> => {
    const { confirmUpload } = await import('../model/attachments/confirmUpload')
    return confirmUpload(ctx, args)
  },
})

export const confirmImage = action({
  args: confirmImageUploadArgsValidator.fields,
  handler: async (ctx, args): Promise<ConfirmedAttachment> => {
    const { sessionId, storageId, filename, pendingSend } = args
    const { confirmUpload } = await import('../model/attachments/confirmUpload')
    return confirmUpload(ctx, { sessionId, storageId, filename, pendingSend })
  },
})
