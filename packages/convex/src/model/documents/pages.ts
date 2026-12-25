import { paragraph } from '@cv/core/documents'
import type { Id } from '../../_generated/dataModel'
import { error } from '../../errors'
import type { AuthMutationCtx, AuthQueryCtx } from '../../functions'
import { generateId } from '../../lib/utils'
import type { Update } from '../../validators/documents'
import { activate, link } from '../session/agents'
import { grantMembership } from '../session/memberships'
import { requireOwnedAgent } from '../session/sessionAccess'
import { create as createSession } from '../session/sessions'
import { ancestry, context, members, owner, type PageId, profile, requirePage } from './access'
import { head, store } from './content'
import { prepareMove } from './ordering'
import { retain } from './retention'
import { retireConversations } from './retire'
import { writingPreferences } from './writingSources'

export async function create(ctx: AuthMutationCtx, title: string, parentId?: PageId) {
  const parent = parentId && await requirePage(ctx, parentId, ctx.userId)
  const now = Date.now()
  const documentId = await ctx.db.insert('documents', {
    title: title.trim().slice(0, 250) || 'Untitled',
    ownerId: parent?.ownerId ?? ctx.userId,
    parentId,
    updatedAt: now,
    archived: false,
    position: now,
    preview: '',
  })
  const chunks = await store(ctx, documentId, [paragraph()])
  await ctx.db.insert('documentHeads', { documentId, revision: 0, preview: '', chunks })
  return documentId
}

export async function update(ctx: AuthMutationCtx, args: Update) {
  const { documentId, parentId, agentId, ...changes } = args
  const page = await requirePage(ctx, documentId, ctx.userId, true)
  const patch: Partial<typeof page> = { ...changes, updatedAt: Date.now() }
  if (changes.label !== undefined) patch.label = changes.label.trim().slice(0, 120)
  if (changes.icon !== undefined) {
    patch.icon = Array.from(changes.icon).slice(0, 12).join('')
  }
  if (changes.instructions && changes.instructions.length > 16000) {
    error('Instructions too long', 400)
  }
  if (changes.cover && changes.cover.length > 4096) error('Cover URL too long', 400)
  if (changes.title !== undefined) {
    patch.title = changes.title.trim().slice(0, 250) || 'Untitled'
  }
  if (changes.cover && !/^https?:\/\/|^asset:/.test(changes.cover)) {
    error('Invalid image URL', 400)
  }
  if (
    parentId !== undefined || changes.archived !== undefined || agentId !== undefined
    || changes.position !== undefined
  ) {
    await owner(ctx, documentId)
  }
  if (agentId !== undefined) {
    if (agentId) await requireOwnedAgent(ctx, agentId)
    patch.agentId = agentId ?? undefined
  }
  if (parentId !== undefined) {
    await prepareMove(ctx, page, parentId)
    patch.parentId = parentId ?? undefined
  }
  if (changes.archived) await retireConversations(ctx, page)
  await ctx.db.patch(documentId, patch)
}

export async function duplicate(ctx: AuthMutationCtx, id: PageId) {
  const page = await requirePage(ctx, id, ctx.userId)
  const current = await head(ctx, id)
  const documentId = await ctx.db.insert('documents', {
    ownerId: ctx.userId,
    title: page.title + ' copy',
    position: Date.now(),
    archived: false,
    icon: page.icon,
    cover: page.cover,
    updatedAt: Date.now(),
    preview: page.preview,
  })
  await retain(ctx, current.chunks)
  await ctx.db.insert('documentHeads', {
    documentId,
    chunks: current.chunks,
    preview: current.preview,
    revision: 0,
  })
  for (const asset of await assets(ctx, id)) {
    const { storageId, name, key } = asset
    await ctx.db.insert('documentAssets', { documentId, storageId, name, key })
  }
  return documentId
}

async function assets(ctx: AuthQueryCtx, id: PageId) {
  return ctx.db.query('documentAssets').withIndex('page', q => q.eq('documentId', id))
    .collect()
}

export async function details(ctx: AuthQueryCtx, id: PageId) {
  const page = await requirePage(ctx, id, ctx.userId)
  const config = await context(ctx, page)
  const people = await Promise.all([...config.audience].map(user => profile(ctx, user)))
  const history = await ctx.db.query('documentHistory').withIndex('page',
    q => q.eq('documentId', id)).order('desc').take(50)
  const current = await head(ctx, id)
  return {
    page,
    people,
    chunks: current.chunks,
    revision: current.revision,
    writing: await writingPreferences(ctx, page),
    effectiveAgent: config.agentId,
    instructions: config.instructions,
    checkpoints: history.map(({ _id, title, _creationTime }) => ({
      _id,
      title,
      _creationTime,
    })),
  }
}

async function digest(token: string) {
  const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(token))
  return Array.from(new Uint8Array(bytes), n => n.toString(16).padStart(2, '0')).join('')
}

export async function invite(ctx: AuthMutationCtx, documentId: PageId, revoke: boolean) {
  await owner(ctx, documentId)
  const previous = await ctx.db.query('documentInvites').withIndex('page',
    q => q.eq('documentId', documentId)).collect()
  for (const row of previous) await ctx.db.delete(row._id)
  if (revoke) return null
  const token = generateId() + generateId()
  await ctx.db.insert('documentInvites', { documentId, hash: await digest(token) })
  return token
}

export async function join(ctx: AuthMutationCtx, token: string) {
  const hash = await digest(token)
  const invite = await ctx.db.query('documentInvites').withIndex('token',
    q => q.eq('hash', hash)).unique()
  if (!invite) error('Invitation expired', 404)
  const { documentId } = invite
  const trail = await ancestry(ctx, documentId)
  if (trail.some(row => row.archived)) error('Page archived', 409)
  if (!(await members(ctx, trail)).has(ctx.userId)) {
    await retireConversations(ctx, trail[0])
    await ctx.db.insert('documentGrants', { documentId, userId: ctx.userId })
  }
  return documentId
}

export async function removeMember(
  ctx: AuthMutationCtx,
  documentId: PageId,
  userId: Id<'users'>,
) {
  const page = await owner(ctx, documentId)
  const grants = await ctx.db.query('documentGrants').withIndex('page',
    q => q.eq('documentId', documentId)).collect()
  const grant = grants.find(row => row.userId === userId)
  if (!grant) error('Remove inherited access on the parent page', 409)
  await retireConversations(ctx, page)
  await ctx.db.delete(grant._id)
}

export async function conversation(
  ctx: AuthMutationCtx,
  documentId: PageId,
  selection?: Id<'agents'> | null,
) {
  const page = await requirePage(ctx, documentId, ctx.userId)
  if (page.sessionId && await ctx.db.get(page.sessionId)) return page.sessionId
  const { agentId, audience } = await context(ctx, page)
  const owner = await ctx.db.get(page.ownerId)
  if (!owner) error('Owner missing', 404)
  const chosen = selection === undefined ? agentId : selection
  const agent = selection
    ? await requireOwnedAgent(ctx, selection)
    : chosen && await ctx.db.get(chosen)
  const { sessionId } = await createSession({
    ...ctx,
    userId: owner._id,
    subject: owner.subject,
    role: owner.role,
  }, {
    title: page.title,
    activeAgentId: agent && agent.ownerId === owner._id ? agent._id : undefined,
    documentId,
  })
  for (const userId of audience) {
    if (userId !== owner._id) {
      await grantMembership(ctx, {
        userId,
        sessionId,
        role: 'member',
        hidden: true,
      })
    }
  }
  // Session membership checks require the page to point back to this session.
  await ctx.db.patch(documentId, { sessionId })
  if (selection && agent && agent.ownerId !== owner._id) {
    await link(ctx, { sessionId, agentId: selection })
    await activate(ctx, { sessionId, agentId: selection })
  }
  return sessionId
}
