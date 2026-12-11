'use node'

import { v } from 'convex/values'
import { internalAction } from '../_generated/server'
import { pathRecheckValidator } from '../validators/approvals'
import { streamExecutionArgsValidator } from '../validators/streams'

export const _releaseExecScript = internalAction({
  args: { id: v.string(), bootId: v.string() },
  handler: async (_ctx, ref) => {
    const { postSidecar } = await import('../model/sidecar')
    await postSidecar('/workspace/exec/cancel', ref)
  },
})

export const _probeExecScripts = internalAction({
  args: streamExecutionArgsValidator.fields,
  handler: async (ctx, args) => {
    const { probe } = await import('../model/workspaceExec/probe')
    await probe(ctx, args)
  },
})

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
