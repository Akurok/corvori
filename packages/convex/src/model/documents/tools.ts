import { type Block, blockId, blockText, encoder, paragraph, proseContent } from '@cv/core/documents'
import { SEARCH_DOCUMENTS_TOOL_NAME, TASK_TOOL_NAME } from '@cv/core/tool-names'
import { visualizeInput } from '@cv/core/types/visualize'
import { generateId } from '@cv/core/utils/id'
import type { Doc } from '../../_generated/dataModel'
import type { MutationCtx, QueryCtx } from '../../_generated/server'
import { error } from '../../errors'
import type { ToolArgs } from '../../validators/documents'
import { ownsExecution } from '../stream/execution'
import { ancestry, children, context, library, type PageId, sharedPage, type UserId } from './access'
import { audience, bodySummary, conversationPage, readOnly, readSection } from './agentContext'
import { head, load, locate } from './content'
import { create } from './pages'
import { resolve } from './review'

type Session = Doc<'sessions'>
type Stream = Doc<'streams'>

export async function canDelegate(
  ctx: QueryCtx,
  stream: Stream,
  session: Session,
  targets: PageId[],
) {
  const agent = await ctx.db.get(stream.agentId)
  if (
    session.parent || session.settings?.disabled
    || !agent?.tools?.includes(SEARCH_DOCUMENTS_TOOL_NAME)
    || !agent.tools.includes(TASK_TOOL_NAME)
  ) return false
  if (!targets.length || targets.length > 10) return false
  const users = await audience(ctx, session, stream.invokedBy)
  const page = await conversationPage(ctx, session, users)
  const root = page && (await context(ctx, page)).root
  for (const id of targets) {
    if (!ctx.db.normalizeId('documents', id) || !await sharedPage(ctx, id, users)) {
      return false
    }
    if (root && !(await ancestry(ctx, id)).some(page => page._id === root)) return false
  }
  return true
}

export async function targets(
  ctx: QueryCtx,
  sessionId: Session['_id'],
  query: string,
  user: UserId,
) {
  const session = await ctx.db.get(sessionId)
  if (!session || session.parent || session.settings?.disabled) return []
  const users = await audience(ctx, session, user)
  const agent = session.activeAgentId && await ctx.db.get(session.activeAgentId)
  if (!agent?.tools?.includes(SEARCH_DOCUMENTS_TOOL_NAME)) return []
  const page = await conversationPage(ctx, session, users)
  const root = page && (await context(ctx, page)).root
  return discover(ctx, query, user, users, root)
}

async function discover(
  ctx: QueryCtx,
  query: string,
  user: UserId,
  users: UserId[],
  root?: PageId,
) {
  const needle = query.toLocaleLowerCase().trim()
  const pages = (await library(ctx, user)).filter(page => !page.archived)
  const result = []
  const matches = pages.filter(page =>
    [page.title, page.label].some(text => text?.toLocaleLowerCase().includes(needle))
    || needle.includes('/documents/' + page._id) || page._id === needle
    || needle.includes('/')
  )
  matches.sort((a, b) =>
    Number(b.title.toLowerCase() === needle) - Number(a.title.toLowerCase() === needle)
    || b.updatedAt - a.updatedAt
  )
  for (const page of matches) {
    const trail = await ancestry(ctx, page._id)
    if (root && !trail.some(item => item._id === root)) continue
    const path: string[] = []
    for (const item of trail) {
      if (!await sharedPage(ctx, item._id, users)) break
      path.unshift(item.title)
    }
    if (
      needle.includes('/') && !path.join(' / ').toLowerCase().includes(needle)
      && !needle.includes('/documents/' + page._id)
    ) continue
    if (path.length) {
      result.push({ documentId: page._id, title: page.title, path: path.join(' / ') })
    }
    if (result.length >= 10) break
  }
  return result
}

function replacement(args: ToolArgs, original: Block, uid: string): Block {
  if (args.name === 'add_document_asset') {
    const { kind, source, text } = args
    if (kind === 'widget') {
      if (!visualizeInput.safeParse({ title: text, html: source }).success) {
        error('Invalid widget', 400)
      }
    } else if (!source || !/^https?:\/\/|^asset:/.test(source)) {
      error('Invalid asset', 400)
    }
    return { type: 'documentEmbed', attrs: { uid, source, kind, title: text || '' } }
  }
  if (!args.text?.trim() || args.text.length > 64000) {
    error('Provide replacement text', 400)
  }
  const replacing = args.action === 'replace'
  if (replacing && original.type === 'codeBlock') {
    return { ...original, content: [{ type: 'text', text: args.text }] }
  }
  const keepType = replacing
    && (original.type === 'heading' || original.type === 'paragraph')
  const first = keepType ? original : paragraph('', uid)
  const blocks = proseContent(args.text).map((content, index) => ({
    ...(index === 0 ? first : paragraph()),
    content,
  }))
  return blocks.length === 1 ? blocks[0] : { type: 'doc', content: blocks }
}

export async function execute(ctx: MutationCtx, args: ToolArgs) {
  const stream = await ctx.db.get(args.execution.streamId)
  if (!ownsExecution(stream, args.execution)) error('Turn ended', 409)
  const session = await ctx.db.get(stream.sessionId)
  const agent = await ctx.db.get(stream.agentId)
  if (!session || session.settings?.disabled || !agent) error('Session unavailable', 403)
  const user = stream.invokedBy
  const users = await audience(ctx, session, user)
  if (session.documentTargets) {
    const parent = session.parent && await ctx.db.get(session.parent.sessionId)
    if (!parent || !await canDelegate(ctx, stream, parent, session.documentTargets)) {
      error('Document delegation revoked', 403)
    }
  }
  const active = await conversationPage(ctx, session, users)
  const config = active && await context(ctx, active)
  if (!active && !agent.tools?.includes(SEARCH_DOCUMENTS_TOOL_NAME)) {
    error('Document tools disabled', 403)
  }
  if (args.name === SEARCH_DOCUMENTS_TOOL_NAME && !session.documentTargets) {
    return discover(ctx, args.query ?? '', user, users, config?.root)
  }
  const documentId = args.documentId ?? active?._id ?? session.documentTargets?.[0]
  if (!documentId) error('Page unavailable', 403)
  const doc = active?._id === documentId
    ? active
    : await sharedPage(ctx, documentId, users)
  if (!doc) error('Page unavailable', 403)
  if (active && config) {
    const trail = await ancestry(ctx, documentId)
    if (!trail.some(row => row._id === config.root)) {
      const current = await head(ctx, active._id)
      const linked = (await load(ctx, current.chunks)).some(block =>
        blockText(block).includes('/documents/' + documentId)
      )
      if (!linked) error('Outside the page tree', 403)
    }
  } else if (!session.documentTargets?.includes(documentId)) {
    error('Outside delegated scope', 403)
  }
  const current = await head(ctx, documentId)
  const settings = doc === active && config ? config : await context(ctx, doc)
  const meta = {
    documentId,
    title: doc.title,
    revision: current.revision,
    instructions: settings.instructions,
  }
  if (args.name === 'get_document_outline') {
    const childPages = []
    for (const page of await children(ctx, documentId)) {
      if (session.documentTargets && !session.documentTargets.includes(page._id)) continue
      if (await sharedPage(ctx, page._id, users)) {
        childPages.push({ documentId: page._id, title: page.title })
      }
    }
    return {
      ...meta,
      ...bodySummary(current),
      childPages,
      chunks: current.chunks.map(({ headings, count }) => ({ headings, count })),
    }
  }
  if (args.name === 'read_document') {
    return { ...meta, ...await readSection(ctx, current, args.cursor, args.offset) }
  }
  if (readOnly(session, stream)) error('Editing disabled in plan mode', 403)
  const receipt = stream._id + ':' + args.callId
  const previous = await ctx.db.query('documentProposals').withIndex('receipt',
    q => q.eq('receipt', receipt)).unique()
  if (previous) {
    if (previous.documentId !== documentId) error('Tool call already used', 409)
    const link = '/documents/' + documentId
    return {
      status: previous.state === 'accepted' ? 'applied' : previous.state,
      proposal: previous._id,
      link,
      undo: previous.state === 'accepted' ? link + '?undo=' + previous._id : undefined,
    }
  }
  if (args.name === 'create_document') {
    const prior = await ctx.db.query('documentCreations').withIndex('receipt',
      q => q.eq('receipt', receipt)).unique()
    if (prior) return { documentId: prior.documentId }
    const account = await ctx.db.get(user)
    if (!account) error('Account unavailable', 403)
    const id = await create({
      ...ctx,
      userId: user,
      subject: account.subject,
      role: account.role,
    }, args.text || 'Untitled', documentId)
    await ctx.db.insert('documentCreations', { receipt, documentId: id })
    return { documentId: id }
  }
  if (current.revision !== args.revision) error('Read the updated document first', 409)
  const action = args.name === 'add_document_asset' ? 'insert' : args.action
  const index = args.target ? await locate(ctx, current, args.target) : null
  const original = index === null
    ? undefined
    : (await load(ctx, [current.chunks[index]])).find(block =>
      blockId(block) === args.target
    )
  if (!action || !original || !args.target) {
    error('Read and target an existing block', 400)
  }
  const uid = action === 'replace' ? args.target : generateId()
  if (args.name === 'add_document_asset' && args.source?.startsWith('asset:')) {
    const key = args.source.slice(6)
    const asset = await ctx.db.query('documentAssets').withIndex('asset',
      q => q.eq('documentId', documentId).eq('key', key)).unique()
    if (!asset) error('Media unavailable', 403)
  }
  const next = action === 'replace' || action === 'insert'
    ? replacement(args, original, uid)
    : undefined
  const before = JSON.stringify(original)
  const after = next && JSON.stringify(next)
  if (encoder.encode(before).length + encoder.encode(after).length > 950_000) {
    error('This change is too large for one suggestion. Use smaller sections.', 400)
  }
  const id = await ctx.db.insert('documentProposals', {
    documentId,
    action,
    target: args.target,
    after: args.after,
    original: before,
    replacement: after,
    revision: current.revision,
    author: user,
    uid,
    receipt,
    state: 'pending',
  })
  const link = '/documents/' + documentId
  if (
    session.documentCapture && args.immediate && action === 'insert'
    && next?.type === 'paragraph' && !/[\r\n]/.test(args.text ?? '')
  ) {
    await resolve(ctx, documentId, user, [(await ctx.db.get(id))!], 'accept')
    await ctx.db.patch(session._id, { documentCapture: false })
    return { status: 'applied', link: link + '#' + uid, undo: link + '?undo=' + id }
  }
  return { status: 'pending', link: link + '#' + args.target, proposal: id }
}
