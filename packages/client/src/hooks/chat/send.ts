import { useAccountId } from '@/hooks/account-scope'
import type { ActiveAgent } from '@/hooks/chat/agent'
import { useActiveAgent } from '@/hooks/chat/agent'
import { useUserProfile } from '@/hooks/chat/profile'
import { SessionScope, useActiveSession } from '@/hooks/chat/session'
import { normalizeBrowserUrl } from '@/lib/auth/site-url'
import type { MessageRole, PendingMessage } from '@/lib/chat'
import { analyzeLocalAttachment } from '@/lib/chat/analyze-local-attachment'
import { type FileToUpload, startAttachmentSend } from '@/lib/chat/attachment-send-job'
import type { StagedAttachment } from '@/lib/chat/attachment-send-previews'
import { createOptimisticMessageId, hasMessageSend } from '@/lib/chat/message-uploads'
import type { ReplyTarget, SharedAttachment } from '@/lib/chat/types'
import { uploadAttachmentBlob } from '@/lib/chat/upload-attachment-blob'
import { generateId } from '@/lib/utils'
import { api } from '@cv/convex/_generated/api'
import type { Doc, Id } from '@cv/convex/_generated/dataModel'
import type { MessageSender, ReplyQuote } from '@cv/convex/validators/messages'
import { parseFileMentions } from '@cv/core/mentions/parse'
import { replyQuoteFields } from '@cv/core/reply-quote'
import { parseShellCommand, unescapeShellPrefix } from '@cv/core/shell/command'
import type { WorkspaceLinkSnapshot } from '@cv/core/types/workspace'
import type { FileUIPart } from 'ai'
import type { OptimisticLocalStore } from 'convex/browser'
import { type ReactMutation, useAction, useMutation } from 'convex/react'
import type { FunctionArgs, FunctionReturnType } from 'convex/server'
import { useCallback, useContext } from 'react'

import { SHELL_TOOL_PART_TYPE } from '@cv/core/tool-names'
import { useParticipantNames } from './author-profile'
import { useIsAdmin } from './tools'

type WindowMessage = FunctionReturnType<typeof api.chat.messagesWindow>['page'][number]

type ResolvedFileLink = {
  path: string
  snapshot?: WorkspaceLinkSnapshot<Id<'_storage'>>
}

type SendArgs = FunctionArgs<typeof api.chat.sendMessage> & {
  clientSendId: string
}

type MessageFile = FileUIPart & { attachmentId?: Id<'attachments'> }

type ResolveFileLinks = (args: {
  sessionId: Id<'sessions'>
  paths: string[]
}) => Promise<ResolvedFileLink[]>

export type SubmitChatMessage = (
  message: PendingMessage,
  onOptimisticSend?: (id: string) => void,
) => Promise<Id<'messages'>>

export function useSendMessage() {
  const account = useAccountId()
  const session = useActiveSession()
  const beforeSend = useContext(SessionScope)?.beforeSend
  const profile = useUserProfile()
  const agent = useActiveAgent()
  const { user, assistant } = useParticipantNames(profile?._id, agent)
  const generateUploadUrl = useMutation(api.attachments.generateUploadUrl)
  const confirmAttachment = useAction(api.actions.attachments.confirm)
  const resolveFileLinks = useAction(api.actions.workspaces.resolveFileLinks) // dprint-ignore
  const canResolveFileLinks = useIsAdmin() && !!profile && session?.ownerId === profile._id
  const sendMutation = useMutation(api.chat.sendMessage)
  const begin = useMutation(api.chat.beginAttachmentSend)
  const renew = useMutation(api.chat.renewAttachmentSend)
  const discard = useMutation(api.chat.discardAttachmentSend)

  return useCallback<SubmitChatMessage>(
    async (pending, onOptimisticSend) => {
      if (!session) throw new Error('Chat session is unavailable')
      if (beforeSend) await beforeSend()

      const prepared = await prepareSend({
        pending,
        sessionId: session._id,
        profile,
        agent,
        user,
        assistant,
      })
      const links = captureFileLinks(() =>
        resolveMentionedFileLinks(
          prepared.args.content,
          session._id,
          canResolveFileLinks
            && !parseShellCommand(prepared.args.content),
          resolveFileLinks,
        )
      )
      const { files, args } = prepared
      const deliver = async (
        attachments: StagedAttachment[],
        attachmentSendId?: Id<'attachmentSends'>,
      ) =>
        deliverMessage(sendMutation, prepared, {
          attachments,
          attachmentSendId,
          fileLinks: await links.read(),
        })

      if (!files.length) {
        onOptimisticSend?.(createOptimisticMessageId(args.clientSendId))
        return deliver([])
      }
      return startAttachmentSend({
        account,
        optimistic: optimisticUpload(prepared),
        files,
        register: async () => {
          const registration = await begin({
            sessionId: args.sessionId,
            clientSendId: args.clientSendId,
            occurrenceIds: files.map((file) => file.occurrenceId),
          })
          if ('pendingId' in registration) links.start()
          return registration
        },
        renew: (id) => renew({ id }),
        discard: (id) => discard({ id }),
        store: async (blob, mediaType, signal, progress) => {
          const url = normalizeBrowserUrl(await generateUploadUrl({}))
          if (!url) throw new Error('Upload URL is unavailable')
          return uploadAttachmentBlob(url, blob, mediaType, signal, progress)
        },
        confirm: confirmAttachment,
        deliver: (id, attachments) => deliver(attachments, id),
      })
    },
    [
      account,
      session,
      beforeSend,
      sendMutation,
      generateUploadUrl,
      confirmAttachment,
      resolveFileLinks,
      canResolveFileLinks,
      profile,
      agent,
      user,
      assistant,
      begin,
      renew,
      discard,
    ],
  )
}

type SendSnapshotOptions = {
  pending: PendingMessage
  sessionId: Id<'sessions'>
  profile: Doc<'users'> | null
  agent: ActiveAgent | null
  user?: string | null
  assistant?: string | null
}

async function prepareSend(options: SendSnapshotOptions) {
  const { pending, sessionId, profile, agent, user, assistant } = options
  const clientSendId = generateId()
  const role = pending.role ?? 'user'
  const { replyQuotes } = pending
  const args: SendArgs = {
    sessionId,
    clientSendId,
    content: pending.content.trim(),
    ...(role !== 'user' && { role }),
    ...(pending.silent && { silent: true }),
    ...(replyQuotes?.length && {
      replyReferences: replyQuotes.map(({ target, selection }) => ({
        messageId: target.id,
        ...(selection ? { selection } : target.part && { part: target.part }),
      })),
    }),
  }
  const id = createOptimisticMessageId(clientSendId)
  const sender = optimisticSender(role, profile, agent, id)
  const senderName = (sender.type === 'agent' ? assistant : user) ?? null
  return {
    args,
    parts: pending.files,
    embeddedIds: new Set(pending.embeddedFileIds),
    files: await localFilesForSend(pending, id),
    optimistic: (parts: MessageFile[]) =>
      buildOptimisticMessage(
        args,
        parts,
        { sender, senderName },
        id,
        replyQuotes,
      ),
  }
}

type PreparedSend = Awaited<ReturnType<typeof prepareSend>>

function optimisticUpload({ files, parts, optimistic }: PreparedSend) {
  const local = new Map(
    files.map(({ occurrenceId, url, mediaType, filename }) => [
      occurrenceId,
      { type: 'file', url, mediaType, filename } satisfies MessageFile,
    ]),
  )
  return optimistic(
    parts.map((part) => part.share ? sharedFilePreview(part.share) : local.get(part.id)!),
  )!
}

type Delivery = {
  attachments: StagedAttachment[]
  attachmentSendId?: Id<'attachmentSends'>
  fileLinks?: ResolvedFileLink[]
}

function deliverMessage(
  mutation: ReactMutation<typeof api.chat.sendMessage>,
  prepared: PreparedSend,
  { attachments, attachmentSendId, fileLinks }: Delivery,
) {
  const { args, files, parts, embeddedIds } = prepared
  const confirmed = new Map(
    files.map((file, index) => [file.occurrenceId, attachments[index]]),
  )
  const optimistic = prepared.optimistic(
    parts.map((part) =>
      part.share
        ? sharedFilePreview(part.share)
        : confirmedPart(confirmed.get(part.id)!)
    ),
  )
  const references = parts.map((part) => {
    const embed = embeddedIds.has(part.id)
    return part.share
      ? { shareUrl: part.share.shareUrl, embed }
      : { id: confirmed.get(part.id)!.id, embed }
  })
  return mutation.withOptimisticUpdate((store) => {
    if (optimistic) optimisticallyInsertMessage(store, optimistic)
  })({
    ...args,
    ...(attachmentSendId && { attachmentSendId }),
    ...(references.length && { attachments: references }),
    ...(fileLinks !== undefined && { fileLinks }),
  })
}

/** Snapshots workspace links at send time and reuses them on delivery retry. */
function captureFileLinks(load: () => Promise<ResolvedFileLink[] | undefined>) {
  let snapshot: ReturnType<typeof load> | undefined
  function start() {
    if (!snapshot) {
      snapshot = load()
      void snapshot.catch(() => undefined)
    }
    return snapshot
  }
  return {
    start,
    async read() {
      try {
        return await start()
      } catch (error) {
        snapshot = undefined
        throw error
      }
    },
  }
}

async function localFilesForSend(
  pending: PendingMessage,
  optimisticId: Id<'messages'>,
): Promise<FileToUpload[]> {
  return Promise.all(
    pending.files.filter((part) => !part.share).map(async (part) => {
      const file = pending.originalFiles?.[part.id]
      if (!file) throw new Error('The original attachment is unavailable')
      const { mediaType } = await analyzeLocalAttachment(file)
      return {
        mediaType,
        filename: part.filename ?? file.name,
        occurrenceId: part.id,
        url: `attachment:${optimisticId}:${part.id}`,
        file,
      }
    }),
  )
}

function confirmedPart(
  { id, mediaType, filename }: StagedAttachment,
): MessageFile {
  return {
    type: 'file',
    url: `attachment:${id}`,
    attachmentId: id,
    mediaType,
    filename,
  }
}

function sharedFilePreview({
  mediaType,
  filename,
  url,
}: SharedAttachment): MessageFile {
  return {
    type: 'file',
    mediaType,
    filename,
    url: normalizeBrowserUrl(url) ?? url,
  }
}

async function resolveMentionedFileLinks(
  content: string,
  sessionId: Id<'sessions'>,
  canResolve: boolean,
  resolveFileLinks: ResolveFileLinks,
): Promise<ResolvedFileLink[] | undefined> {
  if (!canResolve) return undefined
  const paths = parseFileMentions(content)
  if (paths.length === 0) return []
  return resolveFileLinks({ sessionId, paths })
}

function buildOptimisticMessage(
  args: SendArgs,
  fileParts: MessageFile[],
  attribution: Pick<WindowMessage, 'sender' | 'senderName'>,
  id: Id<'messages'>,
  replyQuotes?: readonly ReplyTarget[],
) {
  const content = unescapeShellPrefix(args.content).trim()
  if (!content && fileParts.length === 0) return

  const role = args.role ?? 'user'
  // `$ <command>` renders as a shell block
  const command = role === 'user' ? parseShellCommand(args.content) : null
  const quotes: ReplyQuote[] = command ? [] : (
    replyQuotes?.map(({ selection: _selection, ...snapshot }) => snapshot) ?? []
  )

  const parts = command
    ? [
      {
        type: SHELL_TOOL_PART_TYPE,
        toolCallId: args.clientSendId,
        state: 'input-available',
        input: { cmd: command },
      },
    ]
    : [...fileParts, ...(content ? [{ type: 'text', text: content }] : [])]

  return {
    _id: id,
    clientSendId: args.clientSendId,
    _creationTime: Date.now(),
    position: `~${id}`,
    sessionId: args.sessionId,
    role,
    ...attribution,
    // Shell commands run in place and never carry a quote
    ...replyQuoteFields(quotes),
    status: command ? 'processing' : 'done',
    selectedVersion: 1,
    versionCount: 1,
    segments: [{ segmentIndex: 0, parts, sizeBytes: 0 }],
    sizeBytes: 0,
    hasOlderSegments: false,
    hasNewerSegments: false,
  } as unknown as WindowMessage
}

/** Append to the live message windows for this session. */
function optimisticallyInsertMessage(
  store: OptimisticLocalStore,
  doc: WindowMessage,
) {
  for (const query of store.getAllQueries(api.chat.messagesWindow)) {
    const { sessionId, anchor, direction, range } = query.args
    if (sessionId !== doc.sessionId) continue
    const liveQuery = range
      ? !range.upper && direction === 'newer'
      : anchor === null && direction === 'older'
    const value = query.value
    if (!liveQuery || !value?.atTail || hasMessageSend(value.page, doc)) {
      continue
    }
    store.setQuery(api.chat.messagesWindow, query.args, {
      ...value,
      page: [...value.page, doc],
      atTail: true,
    })
  }
}

function optimisticSender(
  role: MessageRole,
  profile: Doc<'users'> | null,
  agent: ActiveAgent | null,
  fallbackId: Id<'messages'>,
): MessageSender {
  if (role === 'assistant' && agent) {
    return { type: 'agent', id: agent._id }
  }

  return {
    type: 'user',
    id: profile?._id ?? (fallbackId as unknown as Id<'users'>),
  }
}
