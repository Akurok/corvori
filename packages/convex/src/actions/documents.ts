'use node'

import type { WritingResult } from '@cv/core/document-writing'
import { action } from '../_generated/server'
import { generationArgs, writingArgs } from '../validators/documents'

export const write = action({
  args: writingArgs.fields,
  handler: async (ctx, args): Promise<string> =>
    (await import('../model/documents/writing')).write(ctx, args),
})

export const generate = action({
  args: generationArgs.fields,
  handler: async (ctx, args): Promise<WritingResult> =>
    (await import('../model/documents/generate')).generate(ctx, args),
})
