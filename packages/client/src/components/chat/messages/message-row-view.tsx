import { CodeAppearanceContext } from '@/components/markdown/code-appearance'
import { useActiveSession, useAttachmentIds, useChatMessage, useIsMessageStreaming, useMessageAppearance, useMessageStore, useUserProfile } from '@/hooks/chat'
import { useAuthorProfile } from '@/hooks/chat/author-profile'
import type { MessageRecord, PartMetadata } from '@/lib/chat'
import { canMutateMessage, extractTextFromMessage, isEditableMessage, messageStructureSignature, useScopedAppearance } from '@/lib/chat'
import type { PartGroup } from '@/lib/chat/parts'
import { type MessageRow, segmentGroupsFor } from '@/lib/chat/rows'
import { messageDisplayRole } from '@/lib/chat/sender-groups'
import { isReasoningUIPart, isTextUIPart } from '@/lib/chat/ui-parts'
import type { ReasoningAddress } from '@/lib/chat/work-layout'
import { cn, isTouchDevice } from '@/lib/utils'
import type { ReasoningPart } from '@cv/convex/model/chat/types'
import { replyQuotesFor } from '@cv/core/reply-quote'
import { toDisplayName } from '@cv/core/utils/names'
import type { UIMessage } from 'ai'
import { memo, useContext, useMemo, useRef, useSyncExternalStore } from 'react'

import { ChangesSummary } from './changes/changes-summary'
import { ContextDivider } from './context-divider'
import { MessageContextMenu } from './context-menu/message-context-menu'
import { GrowOnly } from './grow-only'
import { HiddenChip } from './hidden-chip'
import { LivePlanBlock } from './live-plan-block'
import { MessageContext } from './message-context'
import { MessageFooter } from './message-footer'
import { MessageHeader } from './message-header'
import { highlightTargetForRow, useMessageHighlightRef } from './message-highlight-context'
import { VirtualizedRowsContext } from './message-list/message-list-context'
import { NoteGroupBlock } from './note-group-block'
import { PresenceNotice } from './presence-notice'
import { type HeaderThought, ReasoningHeader } from './reasoning-header'
import { RenderGroup } from './render-group'
import { MessageReplyReferences } from './reply-references'
import { WorkBlock } from './work-block'

export type MessageRowViewProps = {
  row: MessageRow
}

export const MessageRowView = memo(function MessageRowView({
  row,
}: MessageRowViewProps) {
  const { message, messageMeta, partMeta } = useChatMessage(row.messageId)

  if (!message) return null

  if (row.kind === 'note-group') return <NoteGroupBlock row={row} />

  if (row.kind === 'hidden') {
    return (
      <HiddenChip
        message={message}
        record={messageMeta}
        placement={row.placement}
      />
    )
  }

  if (row.kind === 'presence') {
    return <PresenceNotice message={message} record={messageMeta} />
  }

  const group = row.kind === 'group'
    ? segmentGroupsFor(message, messageMeta).find(
      (slice) => slice.segmentIndex === row.segmentIndex,
    )?.groups[row.groupIndex]
    : undefined

  return (
    <RowShell
      message={message}
      messageMeta={messageMeta}
      row={row}
      naturalHeight={group?.type === 'files'
        || row.kind === 'plan'
        || row.kind === 'changes'}
    >
      {row.kind === 'context-reset'
        ? <ContextResetRow messageId={message.id} />
        : row.kind === 'header'
        ? <HeaderRow row={row} message={message} messageMeta={messageMeta} />
        : row.kind === 'reply'
        ? (
          <MessageReplyReferences
            messageId={message.id}
            quotes={replyQuotesFor(messageMeta)}
          />
        )
        : row.kind === 'plan'
        ? (
          <LivePlanBlock
            id={row.presentationId}
            row={row}
            message={message}
            record={messageMeta}
          />
        )
        : row.kind === 'group'
        ? (
          <GroupRow
            row={row}
            group={group}
            message={message}
            messageMeta={messageMeta}
            partMeta={partMeta}
          />
        )
        : row.kind === 'work'
        ? (
          <WorkBlock
            row={row}
            message={message}
            record={messageMeta}
            toolErrors={partMeta?.toolErrors}
          />
        )
        : row.kind === 'changes'
        ? <ChangesRow message={message} messageMeta={messageMeta} />
        : row.kind === 'footer' && !row.summary
        ? <MessageFooter row={row} message={message} messageMeta={messageMeta} />
        : null}
    </RowShell>
  )
})

function ContextResetRow({ messageId }: { messageId: string }) {
  const ref = useMessageHighlightRef(messageId)

  return (
    <div
      ref={ref}
      data-slot='context-reset'
      data-message-id={messageId}
      className='chat-transcript-full-width'
    >
      <ContextDivider label='Context reset' />
    </div>
  )
}

type RowShellProps = {
  message: UIMessage
  messageMeta?: MessageRecord
  row: MessageRow
  naturalHeight: boolean
  children: React.ReactNode
}

function RowShell({
  message,
  messageMeta,
  row,
  naturalHeight,
  children,
}: RowShellProps) {
  const rowRef = useRef<HTMLDivElement>(null)
  // The header's row includes the gutter, even when the text column stays fixed.
  const headerWidthRef = row.kind === 'header' ? rowRef : undefined
  const session = useActiveSession()
  const profile = useUserProfile()
  const isStreaming = useIsMessageStreaming(message.id)
  const structureSig = useMemo(
    () => messageStructureSignature(message),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [message.parts],
  )

  // Release retained height when a group changes shape or the header replaces
  // its reasoning, including when the last thinking part is deleted.
  let growKey
  switch (row.kind) {
    case 'group':
      growKey = `${messageMeta?.selectedVersion}:${isStreaming}:${structureSig}:${
        row.promotedToolCallIds?.join() ?? ''
      }`
      break
    case 'header': {
      const latest = row.reasoning?.at(-1)
      growKey = `${messageMeta?.selectedVersion}:${
        row.reasoning?.length ?? 0
      }:${latest?.messageId}:${latest?.segmentIndex}:${latest?.groupIndex}`
      break
    }
    default:
      growKey = messageMeta?.selectedVersion
  }

  const canMutate = canMutateMessage(message, messageMeta, session, profile)
  const canEdit = useMemo(
    () => canMutate && isEditableMessage(message),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [message.parts.length, canMutate],
  )

  const content = useMemo(
    () => extractTextFromMessage(message),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [message.parts],
  )

  const messageCtx = useMemo(
    () => ({ id: message.id, canEdit, canMutate, content }),
    [message.id, canEdit, canMutate, content],
  )

  const role = messageDisplayRole(message, messageMeta)
  const { look, code } = useMessageAppearance(role, messageMeta)
  const appearanceClass = useScopedAppearance(look)

  const roleClass = role === 'user' ? 'user' : role === 'system' ? 'sys' : 'ai'

  const contentRow = (
    <div
      ref={headerWidthRef}
      data-slot='message-row'
      data-role={role}
      data-message-id={message.id}
      className={cn(
        'relative z-10 flex min-w-0 flex-col items-start',
        row.kind === 'header' ? 'chat-message-header-row' : 'w-full',
        // Keep long presses from selecting transcript text on mobile
        isTouchDevice() && 'select-none',
        roleClass,
      )}
    >
      {row.kind === 'footer' || naturalHeight
        ? children
        : (
          <GrowOnly growKey={growKey} widthRef={headerWidthRef}>
            {children}
          </GrowOnly>
        )}
    </div>
  )
  const inner = row.kind === 'plan' || row.kind === 'header'
    ? contentRow
    : (
      <MessageContextMenu
        message={message}
        record={messageMeta}
        row={row}
        canMutate={canMutate}
      >
        {contentRow}
      </MessageContextMenu>
    )

  const scoped = appearanceClass
    ? (
      <div data-slot='appearance-scope' className={appearanceClass}>
        {inner}
      </div>
    )
    : inner

  return (
    <MessageContext.Provider value={messageCtx}>
      {code
        ? (
          <CodeAppearanceContext.Provider value={code}>
            {scoped}
          </CodeAppearanceContext.Provider>
        )
        : scoped}
    </MessageContext.Provider>
  )
}

type HeaderRowProps = {
  row: Extract<MessageRow, { kind: 'header' }>
  message: UIMessage
  messageMeta?: MessageRecord
}

function HeaderRow({ row, message, messageMeta }: HeaderRowProps) {
  const { showBackgrounds } = useContext(VirtualizedRowsContext)
  const highlightRef = useMessageHighlightRef(message.id)
  const avatarHighlightRef = useMessageHighlightRef(
    showBackgrounds ? null : message.id,
  )
  const role = messageDisplayRole(message, messageMeta)
  const timestamp = messageMeta?._creationTime

  const thoughts = useHeaderThoughts(row.reasoning)
  const authorProfile = useAuthorProfile(
    role === 'system' ? undefined : messageMeta?.sender,
  ) // prettier-ignore

  const sender = {
    name: toDisplayName(
      role === 'system' ? undefined : messageMeta?.senderName,
      role === 'system' ? 'System' : undefined,
    ),
    avatarId: authorProfile?.avatarId,
  }

  return (
    <div
      ref={highlightRef}
      data-slot='message-highlight-target'
      className={cn(
        'max-w-full min-w-0',
        thoughts.length > 0 ? 'w-full' : 'w-fit',
      )}
    >
      {thoughts.length > 0
        ? (
          <ReasoningHeader
            sender={sender}
            role={role}
            avatarRef={avatarHighlightRef}
            recalledMemories={messageMeta?.metadata?.recalledMemories}
            timestamp={timestamp}
            openKey={`${row.messageId}:v${
              messageMeta?.selectedVersion ?? 1
            }:header-reasoning`}
            row={row}
            thoughts={thoughts}
          />
        )
        : (
          <MessageHeader
            sender={sender}
            role={role}
            avatarRef={avatarHighlightRef}
            recalledMemories={messageMeta?.metadata?.recalledMemories}
            timestamp={timestamp}
            gutter
          />
        )}
    </div>
  )
}

type HeaderThoughtSource = {
  part: ReasoningPart
  message: UIMessage
  record?: MessageRecord
  segmentIndex: number
  groupIndex: number
}

function useHeaderThoughts(
  addresses: readonly ReasoningAddress[] | undefined,
): HeaderThought[] {
  const store = useMessageStore()
  const session = useActiveSession()
  const profile = useUserProfile()
  const cacheRef = useRef<{
    addresses: readonly ReasoningAddress[] | undefined
    entries: { message?: UIMessage; record?: MessageRecord }[]
    result: HeaderThoughtSource[]
  }>({ addresses: undefined, entries: [], result: [] })

  const sources = useSyncExternalStore(store.subscribe, () => {
    const cache = cacheRef.current
    if (!addresses?.length) {
      if (cache.result.length === 0) return cache.result
      cache.addresses = addresses
      cache.entries = []
      cache.result = []
      return cache.result
    }

    let unchanged = cache.addresses === addresses
      && cache.entries.length === addresses.length
    const nextEntries = addresses.map((address, index) => {
      const message = store.getMessage(address.messageId) ?? undefined
      const record = store.getMessageMetadata(address.messageId)
      if (
        unchanged
        && (cache.entries[index]?.message !== message
          || cache.entries[index]?.record !== record)
      ) {
        unchanged = false
      }
      return { message, record }
    })

    if (unchanged) return cache.result

    const result: HeaderThoughtSource[] = []
    for (const [index, address] of addresses.entries()) {
      const { message, record } = nextEntries[index]!
      if (!message) continue
      const slice = segmentGroupsFor(message, record).find(
        (candidate) => candidate.segmentIndex === address.segmentIndex,
      )
      const group = slice?.groups[address.groupIndex]
      if (group?.type !== 'single' || !isReasoningUIPart(group.part)) continue
      result.push({
        part: group.part,
        message,
        record,
        segmentIndex: address.segmentIndex,
        groupIndex: address.groupIndex,
      })
    }

    cache.addresses = addresses
    cache.entries = nextEntries
    cache.result = result
    return result
  })

  return useMemo(
    () =>
      sources.map((item) => ({
        ...item,
        canMutate: canMutateMessage(item.message, item.record, session, profile),
      })),
    [sources, session, profile],
  )
}

type GroupRowProps = {
  row: Extract<MessageRow, { kind: 'group' }>
  group?: PartGroup
  message: UIMessage
  messageMeta?: MessageRecord
  partMeta?: PartMetadata
}

function GroupRow({
  row,
  group,
  message,
  messageMeta,
  partMeta,
}: GroupRowProps) {
  const attachmentIds = useAttachmentIds(
    group?.type === 'files' ? message : null,
  )
  const segment = messageMeta?.segments.find(
    ({ index }) => index === row.segmentIndex,
  )
  const highlightRef = useMessageHighlightRef(
    highlightTargetForRow(message.id, row),
  )

  if (!group) return null

  const inWorkGroup = Boolean(row.workId && !row.promotedToolCallIds)
  const isFullWidth = row.summary && group.type === 'single' && isTextUIPart(group.part)

  return (
    <div
      data-slot='message-group'
      className={cn(
        'w-full max-w-full wrap-break-word',
        inWorkGroup && 'pl-(--work-row-inset)',
      )}
    >
      <div
        ref={highlightRef}
        data-slot='message-highlight-target'
        className={cn(
          'min-w-0',
          isFullWidth ? 'chat-transcript-full-width' : 'w-full',
        )}
      >
        <RenderGroup
          message={message}
          type={messageMeta?.type}
          group={row.promotedToolCallIds && group.type === 'tools'
            ? {
              ...group,
              parts: group.parts.filter((part) =>
                row.promotedToolCallIds!.includes(part.toolCallId)
              ),
            }
            : group}
          segmentIndex={row.segmentIndex}
          linkPreviews={segment?.linkPreviews}
          groupIndex={row.groupIndex}
          version={messageMeta?.selectedVersion ?? 1}
          attachmentIds={attachmentIds}
          partMeta={partMeta}
        />
      </div>
    </div>
  )
}

function ChangesRow({
  message,
  messageMeta,
}: {
  message: UIMessage
  messageMeta?: MessageRecord
}) {
  const highlightRef = useMessageHighlightRef(message.id)
  const isStreaming = useIsMessageStreaming(message.id)
  if (isStreaming || !messageMeta?.hasChanges) return null
  const selectedVersion = messageMeta.selectedVersion ?? 1

  return (
    <div ref={highlightRef} className='w-full min-w-0'>
      <ChangesSummary
        key={`${message.id}:${selectedVersion}`}
        messageId={message.id}
        version={selectedVersion}
      />
    </div>
  )
}
