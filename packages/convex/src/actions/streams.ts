'use node'

import { internalAction } from '../_generated/server'
import { pathRecheckValidator } from '../validators/approvals'
import { streamExecutionArgsValidator } from '../validators/streams'

export const _stream = internalAction({
  args: streamExecutionArgsValidator.fields,
  handler: async (ctx, args) => {
    const { _stream } = await import('../model/stream/engine')
    return _stream(ctx, args)
  },
})

export const _recheckPaths = internalAction({
  args: pathRecheckValidator.fields,
  handler: async (ctx, args) => {
    const { recheckPaths } = await import('../model/chat/pathRecheckAction')
    return recheckPaths(ctx, args)
  },
})
