import { v } from 'convex/values'
import { internal } from './_generated/api'
import { internalMutation, internalQuery } from './_generated/server'
import { error } from './errors'
import { authMutation, authQuery } from './functions'
import { generateId } from './lib/utils'
import { context, library, requireMediaAccess, requirePage } from './model/documents/access'
import * as content from './model/documents/content'
import { cleanup, deletePermanently as destroy } from './model/documents/deletion'
import { movePage } from './model/documents/ordering'
import * as pages from './model/documents/pages'
import { reclaim } from './model/documents/retention'
import { review as resolve } from './model/documents/review'
import { discard, stage as stageContent } from './model/documents/staging'
import { execute, targets as findTargets } from './model/documents/tools'
import { assertSources, saveReferences, sourcesVisible, writingChunk, writingPlan } from './model/documents/writingSources'
import { _getProviderForModel } from './model/provider/providers'
import { findUserBySubject } from './model/users'
import * as V from './validators/documents'

const documentId = v.id('documents')
const userId = v.id('users')
const page = { documentId }
export const targets = authQuery({
  args: { sessionId: v.id('sessions'), query: v.string() },
  handler: (ctx, args) => findTargets(ctx, args.sessionId, args.query, ctx.userId),
})
export const list = authQuery({ args: {}, handler: ctx => library(ctx, ctx.userId) })
export const get = authQuery({
  args: page,
  handler: (ctx, args) => pages.details(ctx, args.documentId),
})
export const create = authMutation({
  args: { title: v.string(), parentId: v.optional(documentId) },
  handler: (ctx, args) => pages.create(ctx, args.title, args.parentId),
})
export const update = authMutation({ args: V.updateArgs.fields, handler: pages.update })
export const move = authMutation({ args: V.moveArgs.fields, handler: movePage })
export const deletePermanently = authMutation({
  args: page,
  handler: (ctx, { documentId }) => destroy(ctx, documentId),
})
export const _cleanup = internalMutation({
  args: page,
  handler: (ctx, { documentId }) => cleanup(ctx, documentId),
})
export const _reclaim = internalMutation({ args: V.reclaimArgs.fields, handler: reclaim })
export const duplicate = authMutation({
  args: page,
  handler: (ctx, args) => pages.duplicate(ctx, args.documentId),
})
export const invite = authMutation({
  args: { ...page, revoke: v.boolean() },
  handler: (ctx, args) => pages.invite(ctx, args.documentId, args.revoke),
})
export const join = authMutation({
  args: { token: v.string() },
  handler: (ctx, args) => pages.join(ctx, args.token),
})
export const removeMember = authMutation({
  args: { ...page, userId },
  handler: (ctx, args) => pages.removeMember(ctx, args.documentId, args.userId),
})
export const conversation = authMutation({
  args: { ...page, agentId: v.optional(v.union(v.id('agents'), v.null())) },
  handler: (ctx, args) => pages.conversation(ctx, args.documentId, args.agentId),
})
export const read = authQuery({ args: V.windowArgs.fields, handler: content.readWindow })
export const stage = authMutation({ args: V.stageArgs.fields, handler: stageContent })
export const _discard = internalMutation({
  args: { id: v.id('documentStages') },
  handler: (ctx, { id }) => discard(ctx, id),
})
export const locate = authQuery({
  args: { ...page, uid: v.string() },
  handler: async (ctx, { documentId, uid }) => {
    await requirePage(ctx, documentId, ctx.userId)
    const current = await content.head(ctx, documentId)
    return content.locate(ctx, current, uid)
  },
})
export const save = authMutation({ args: V.saveArgs.fields, handler: content.save })
export const restore = authMutation({
  args: { id: v.id('documentHistory') },
  handler: (ctx, args) => content.restore(ctx, args.id),
})
export const checkpoint = authMutation({
  args: { ...page, title: v.string() },
  handler: async (ctx, args) => {
    await requirePage(ctx, args.documentId, ctx.userId)
    return content.checkpoint(ctx, await content.head(ctx, args.documentId), ctx.userId,
      args.title)
  },
})
export const review = authMutation({ args: V.reviewArgs.fields, handler: resolve })
export const suggestions = authQuery({
  args: page,
  handler: async (ctx, { documentId }) => {
    await requirePage(ctx, documentId, ctx.userId)
    return ctx.db.query('documentProposals').withIndex('page',
      q => q.eq('documentId', documentId)).order('desc').take(50)
  },
})
export const presence = authQuery({
  args: page,
  handler: async (ctx, { documentId }) => {
    await requirePage(ctx, documentId, ctx.userId)
    return ctx.db.query('documentPresence').withIndex('page',
      q => q.eq('documentId', documentId)).collect()
  },
})
export const cursor = authMutation({
  args: V.presenceArgs.fields,
  handler: async (ctx, args) => {
    await requirePage(ctx, args.documentId, ctx.userId)
    const previous = await ctx.db.query('documentPresence').withIndex('page',
      q => q.eq('documentId', args.documentId).eq('userId', ctx.userId)).unique()
    const data = { ...args, userId: ctx.userId, time: Date.now() }
    if (previous) await ctx.db.patch(previous._id, data)
    else await ctx.db.insert('documentPresence', data)
  },
})
export const _asset = internalQuery({
  args: V.assetRead.fields,
  handler: async (ctx, { documentId, subject, key }) => {
    const user = await findUserBySubject(ctx, subject)
    if (!user) error('Profile missing', 403)
    await requireMediaAccess(ctx, documentId, user._id, key)
    const asset = key
      ? await ctx.db.query('documentAssets').withIndex('asset',
        q => q.eq('documentId', documentId).eq('key', key)).unique()
      : null
    return { userId: user._id, storageId: asset?.storageId }
  },
})
export const _attach = internalMutation({
  args: V.assetArgs.fields,
  handler: async (ctx, { userId, ...args }) => {
    await requirePage(ctx, args.documentId, userId)
    const key = generateId()
    await ctx.db.insert('documentAssets', { ...args, key })
    return 'asset:' + key
  },
})
export const references = authMutation({
  args: V.referenceArgs.fields,
  handler: saveReferences,
})
export const _writingPlan = internalQuery({
  args: V.planArgs.fields,
  handler: writingPlan,
})
export const _writingChunk = internalQuery({
  args: V.chunkArgs.fields,
  handler: writingChunk,
})
export const _checkSources = internalQuery({
  args: V.sourceArgs.fields,
  handler: (ctx, { documentId, userId, sources }) =>
    assertSources(ctx, documentId, userId, sources),
})
export const _writingContext = internalQuery({
  args: V.writingContext.fields,
  handler: async (ctx, args) => {
    const user = await findUserBySubject(ctx, args.subject)
    if (!user) error('Profile missing', 403)
    const page = await requirePage(ctx, args.documentId, user._id)
    const credentials = await _getProviderForModel(ctx, {
      ownerId: user._id,
      modelId: args.modelId,
    })
    if (!credentials?.model || credentials.model.available === false) {
      error('Model unavailable', 409)
    }
    return {
      credentials,
      instructions: (await context(ctx, page)).instructions,
      userId: user._id,
    }
  },
})
export const _partial = internalMutation({
  args: V.partialArgs.fields,
  handler: async (ctx, args) => {
    await assertSources(ctx, args.documentId, args.userId, args.sources)
    const row = await ctx.db.query('documentCompletions').withIndex('key',
      q => q.eq('userId', args.userId).eq('key', args.key)).unique()
    if (row && row.documentId !== args.documentId) error('Stream already in use', 409)
    if (row) await ctx.db.patch(row._id, { text: args.text, sources: args.sources })
    else {
      const id = await ctx.db.insert('documentCompletions', args)
      await ctx.scheduler.runAfter(3600000, internal.documents._clearPartial, { id })
    }
  },
})
export const _clearPartial = internalMutation({
  args: { id: v.id('documentCompletions') },
  handler: async (ctx, { id }) => {
    if (await ctx.db.get(id)) await ctx.db.delete(id)
  },
})
export const partial = authQuery({
  args: { ...page, key: v.string() },
  handler: async (ctx, args) => {
    await requirePage(ctx, args.documentId, ctx.userId)
    const row = await ctx.db.query('documentCompletions').withIndex('key',
      q => q.eq('userId', ctx.userId).eq('key', args.key)).unique()
    if (row?.documentId !== args.documentId) return ''
    return await sourcesVisible(ctx, args.documentId, row.sources) ? row.text : ''
  },
})

export const _tool = internalMutation({ args: V.toolArgs.fields, handler: execute })
