import { useMessageStore } from '@/hooks/chat/messages'
import { useActiveSession } from '@/hooks/chat/session'
import { useStreamStore } from '@/hooks/chat/stream'
import { flattenWindowPages } from '@/lib/chat/message-window-pages'
import { attachmentPartSelection, type PartAddress } from '@/lib/chat/parts'
import { api } from '@cv/convex/_generated/api'
import type { Id } from '@cv/convex/_generated/dataModel'
import type { DeleteMessageAttachmentArgs, DeleteMessagePartsArgs, DeleteMessagesFromArgs, DeleteWorkGroupArgs } from '@cv/convex/validators/messages'
import { isMessageContent, matchesPartSelection, partRemovalFilter } from '@cv/core/transcript-parts'
import { linkPreviewUrls } from '@cv/core/utils/markdown-links'
import { serializedSize } from '@cv/core/utils/size'
import type { OptimisticLocalStore } from 'convex/browser'
import { useMutation } from 'convex/react'
import type { FunctionReturnType } from 'convex/server'
import { useCallback } from 'react'

type WindowMessage = FunctionReturnType<
  typeof api.chat.messagesWindow
>['page'][number]

export function useAbortStream() {
  const session = useActiveSession()
  const streamStore = useStreamStore()

  const stopMutation = useMutation(api.chat.stopStream).withOptimisticUpdate(
    (store, { sessionId, execution }) => {
      if (!execution) return
      const args = { sessionId }
      const stream = store.getQuery(api.chat.getActiveStream, args)
      if (
        stream?._id !== execution.streamId
        || stream.generation !== execution.generation
      ) {
        return
      }
      store.setQuery(api.chat.getActiveStream, args, {
        ...stream,
        status: 'stopping',
      })
    },
  )

  return useCallback(() => {
    const stream = streamStore.getStream()
    if (!session || stream?.status === 'stopping') return
    stopMutation({
      sessionId: session._id,
      execution: stream
        ? { streamId: stream._id, generation: stream.generation }
        : undefined,
    }).catch(console.error)
  }, [session, stopMutation, streamStore])
}

export function useDeleteMessage() {
  const messageStore = useMessageStore()
  const deleteMutation = useMutation(
    api.chat.deleteMessage,
  ).withOptimisticUpdate((store, { messageId, groupMembers = [] }) => {
    const selected = new Set([messageId, ...groupMembers])
    updateMessagePages(store,
      (page) => page.filter((message) => !selected.has(message._id)))
  })

  return useCallback(
    async (id: string, groupMembers?: string[]) => {
      await deleteMutation({
        messageId: id as Id<'messages'>,
        groupMembers: groupMembers as Id<'messages'>[] | undefined,
      })
      for (const member of [id, ...(groupMembers ?? [])]) {
        messageStore.evict(member)
      }
    },
    [deleteMutation, messageStore],
  )
}

export function useDeleteMessagesFrom() {
  const deleteMutation = useMutation(
    api.chat.deleteMessagesFrom,
  ).withOptimisticUpdate((store, { messageId, from }) => {
    const queries = store.getAllQueries(api.chat.messagesWindow)
    const owner = queries.find(({ value }) =>
      value?.page.some(
        (message) =>
          message._id === messageId
          && (!from
            || matchesPartSelection(
              message.selectedVersion,
              message.segments,
              from.addresses,
              from.expected,
            )),
      )
    )
    const anchor = owner?.value?.page.find(
      (message) => message._id === messageId,
    )
    if (!owner || !anchor) return
    const start = from?.addresses[0]
    const remove = partRemovalFilter([], start)

    for (const query of queries) {
      if (!query.value || query.args.sessionId !== owner.args.sessionId) {
        continue
      }
      const previous = query.value.page
      const last = previous.at(-1)
      if (!last || last.position < anchor.position) continue
      if (
        start
        && last._id === anchor._id
        && last.segments.at(-1)!.segmentIndex < start.segmentIndex
      ) {
        continue
      }
      const page = previous.flatMap((message) => {
        if (message.position < anchor.position) return [message]
        if (message._id !== messageId || !from) return []
        return retainedMessageParts(message, remove, false)
      })
      store.setQuery(api.chat.messagesWindow, query.args, {
        ...query.value,
        page,
        hasNewer: false,
        atTail: true,
        hasMoreInRange: false,
      })
    }
  })

  return useCallback(
    (id: string, from?: DeleteMessagesFromArgs['from']) =>
      deleteMutation({ messageId: id as Id<'messages'>, from }),
    [deleteMutation],
  )
}

export function useEditMessage() {
  const messageStore = useMessageStore()
  const editMutation = useMutation(api.chat.editMessage).withOptimisticUpdate(
    (store, { messageId, content }) => {
      if (content === undefined) return
      if (!content.trim()) {
        updateMessagePages(store,
          (page) => page.filter((message) => message._id !== messageId))
        return
      }

      updateMessagePages(store, (page) =>
        page.map((message) => {
          if (message._id !== messageId) return message
          const parts = [{ type: 'text', text: content }]
          const saved = message.segments.flatMap(
            (segment) => segment.linkPreviews ?? [],
          )
          const previews = saved.length
            ? linkPreviewUrls(content)
              .map((url) => saved.find((entry) => entry.url === url))
              .filter((entry) => entry !== undefined)
            : []
          const sizeBytes = serializedSize(parts)
            + (previews.length ? serializedSize(previews) : 0)
          return {
            ...message,
            segments: [
              {
                segmentIndex: 0,
                parts,
                sizeBytes,
                ...(previews.length && { linkPreviews: previews }),
              },
            ],
            sizeBytes,
            hasOlderSegments: false,
            hasNewerSegments: false,
          }
        }))
    },
  )

  return useCallback(
    async (id: string, content?: string, removeReplyQuote?: true) => {
      const deleted = await editMutation({
        messageId: id as Id<'messages'>,
        content,
        removeReplyQuote,
      })
      if (deleted) messageStore.evict(id)
    },
    [editMutation, messageStore],
  )
}

export function useEditMessagePart() {
  const messageStore = useMessageStore()
  const editMutation = useMutation(
    api.chat.editMessagePart,
  ).withOptimisticUpdate(
    (store, { messageId, segmentIndex, partIndex, text }) => {
      if (!text.trim()) {
        removeMessagePartsFromPages(store, {
          messageId,
          addresses: [{ segmentIndex, partIndex }],
        })
        return
      }
      updateMessagePages(store,
        (page) =>
          page.map((message) =>
            message._id === messageId
              ? {
                ...message,
                segments: message.segments.map((segment) =>
                  segment.segmentIndex === segmentIndex
                    ? {
                      ...segment,
                      parts: segment.parts.map((part, i) =>
                        i === partIndex
                          ? { ...(part as object), text }
                          : part
                      ),
                    }
                    : segment
                ),
              }
              : message
          ))
    },
  )

  return useCallback(
    async (
      id: string,
      address: PartAddress,
      text: string,
      removeReplyQuote?: true,
    ) => {
      const deleted = await editMutation({
        messageId: id as Id<'messages'>,
        segmentIndex: address.segmentIndex,
        partIndex: address.partIndex,
        text,
        removeReplyQuote,
      })
      if (deleted) messageStore.evict(id)
    },
    [editMutation, messageStore],
  )
}

export function useDeleteMessageParts() {
  const messageStore = useMessageStore()
  const deleteMutation = useMutation(
    api.chat.deleteMessageParts,
  ).withOptimisticUpdate(removeMessagePartsFromPages)

  return useCallback(
    async (args: DeleteMessagePartsArgs) => {
      if (await deleteMutation(args)) messageStore.evict(args.messageId)
    },
    [deleteMutation, messageStore],
  )
}

export function useDeleteMessageAttachment() {
  const messageStore = useMessageStore()
  const remove = useMutation(
    api.chat.deleteMessageAttachment,
  ).withOptimisticUpdate((store, args) => {
    removeMessagePartsFromPages(store, {
      messageId: args.messageId,
      ...attachmentPartSelection(args),
    })
  })

  return useCallback(
    async (args: DeleteMessageAttachmentArgs) => {
      if (await remove(args)) messageStore.evict(args.messageId)
    },
    [messageStore, remove],
  )
}

export function useDeleteWorkGroup() {
  const messageStore = useMessageStore()
  const remove = useMutation(api.chat.deleteWorkGroup).withOptimisticUpdate(
    removeWorkGroupFromPages,
  )

  return useCallback(
    async (args: DeleteWorkGroupArgs) => {
      for (const id of await remove(args)) messageStore.evict(id)
    },
    [messageStore, remove],
  )
}

export function useRetryMessage() {
  const retry = useMutation(api.chat.retryMessage)

  return useCallback(
    (id: string) => {
      retry({ messageId: id as Id<'messages'> }).catch(console.error)
    },
    [retry],
  )
}

export function useSelectMessageVersion() {
  const select = useMutation(api.chat.selectMessageVersion)

  return useCallback(
    (id: string, version: number) => {
      select({ messageId: id as Id<'messages'>, version }).catch(console.error)
    },
    [select],
  )
}

function removeMessagePartsFromPages(
  store: OptimisticLocalStore,
  { messageId, addresses, from, expected }: DeleteMessagePartsArgs,
) {
  const remove = partRemovalFilter(addresses, from)
  updateMessagePages(store, (page) =>
    page.flatMap((message) => {
      if (message._id !== messageId) return [message]
      if (
        expected
        && !matchesPartSelection(
          message.selectedVersion,
          message.segments,
          addresses,
          expected,
        )
      ) return [message]
      return retainedMessageParts(message, remove, message.hasNewerSegments)
    }))
}

function removeWorkGroupFromPages(
  store: OptimisticLocalStore,
  { selections }: DeleteWorkGroupArgs,
) {
  const pages = store.getAllQueries(api.chat.messagesWindow)
    .flatMap(({ value }) => value ?? [])
  const messages = new Map(
    flattenWindowPages(pages).map((message) => [message._id, message]),
  )
  const removals = new Map<string, ReturnType<typeof partRemovalFilter>>()

  for (const { messageId, segments } of selections) {
    const message = messages.get(messageId)
    if (!message) return
    const matches = segments.every(({ addresses, expected }) =>
      matchesPartSelection(
        message.selectedVersion,
        message.segments,
        addresses,
        expected,
      )
    )
    if (!matches) return
    const addresses = segments.flatMap((segment) => segment.addresses)
    removals.set(messageId, partRemovalFilter(addresses))
  }

  updateMessagePages(store, (page) => page.flatMap((message) => {
    const remove = removals.get(message._id)
    return remove
      ? retainedMessageParts(message, remove, message.hasNewerSegments)
      : [message]
  }))
}

function retainedMessageParts(
  message: WindowMessage,
  remove: (segment: number, index: number) => boolean,
  hasNewerSegments: boolean,
): WindowMessage[] {
  const segments = message.segments.flatMap((segment) => {
    const parts = segment.parts.filter(
      (_, i) => !remove(segment.segmentIndex, i),
    )
    if (!parts.length) return []
    if (parts.length === segment.parts.length) return [segment]
    return [
      {
        ...segment,
        parts,
        sizeBytes: serializedSize(parts) + serializedSize(segment.linkPreviews),
      },
    ]
  })
  if (!segments.length) return []
  if (
    !message.hasOlderSegments
    && !hasNewerSegments
    && !segments.some((s) => s.parts.some(isMessageContent))
  ) return []
  return [
    {
      ...message,
      segments,
      hasNewerSegments,
      sizeBytes: segments.reduce((sum, s) => sum + s.sizeBytes, 0),
    },
  ]
}

function updateMessagePages(
  store: OptimisticLocalStore,
  updatePage: (page: WindowMessage[]) => WindowMessage[],
) {
  for (const query of store.getAllQueries(api.chat.messagesWindow)) {
    const value = query.value
    if (!value) continue
    const page = updatePage(value.page)
    if (page === value.page) continue
    store.setQuery(api.chat.messagesWindow, query.args, { ...value, page })
  }
}
