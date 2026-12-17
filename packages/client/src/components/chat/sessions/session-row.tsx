import { ConfirmDialog, ContextMenu, RippleButton, Tooltip, useOptionalSidebar } from '@/components/ui'
import { BotIcon, CopyIcon, DownloadIcon, EyeIcon, EyeOffIcon, FolderInputIcon, PencilIcon, PinIcon, PinOffIcon, TrashIcon, UserIcon } from '@/components/ui/icons'
import { useAccountId } from '@/hooks/account-scope'
import { useSession, useSessionIsActive, useSessionIsStreaming } from '@/hooks/chat'
import { useSessionPrewarm } from '@/hooks/chat/session-prewarm'
import { useHoverScroll } from '@/hooks/hover-scroll'
import type { SessionParticipant } from '@/lib/chat'
import { triggerJsonDownload } from '@/lib/chat/io'
import { sessionPath } from '@/lib/chat/paths'
import { toastError } from '@/lib/notifications'
import { setSelectedSessionFolder } from '@/lib/ui-settings'
import { formatRelativeTime } from '@/lib/utils'
import { cn } from '@/lib/utils'
import { api } from '@cv/convex/_generated/api'
import type { Id } from '@cv/convex/_generated/dataModel'
import { useDraggable } from '@dnd-kit/core'
import { useAction, useMutation } from 'convex/react'
import { memo, useState } from 'react'
import { useLocation } from 'wouter'

import { SessionAvatar } from './session-avatar'
import { SessionFolderDialog } from './session-folder-dialog'

interface SessionRowProps {
  id: string
  groupKey: string
  showFolder?: boolean
  dropPending?: boolean
  hasUnreadNotification: boolean
  rename: (id: string) => void
}

export const SessionRow = memo(function SessionRow({
  id,
  groupKey,
  showFolder,
  dropPending,
  hasUnreadNotification,
  rename,
}: SessionRowProps) {
  const [moving, setMoving] = useState(false)
  const pin = useMutation(api.sessionFolders.pin)
  const item = useSession(id)
  const userId = useAccountId()
  const [confirmDeleteOpen, setConfirmDeleteOpen] = useState(false)
  const isActive = useSessionIsActive(id)
  const isStreaming = useSessionIsStreaming(id)
  const [, navigate] = useLocation()
  const sidebar = useOptionalSidebar()
  const removeSession = useMutation(api.sessions.remove)
  const duplicateSession = useAction(api.actions.sessions.duplicate)
  const setHidden = useMutation(api.sessions.setHidden)
  const exportSession = useAction(api.actions.sessions.exportOne)
  const displayTitle = item?.title || item?.firstMessagePreview || 'New chat'

  const { setNodeRef, listeners, attributes } = useDraggable({
    id: `session:${groupKey}:${id}`,
    disabled: dropPending,
    data: { kind: 'session', sessionId: id, groupKey, owned: item?.owned },
  })

  const {
    ref: titleRef,
    start: scrollTitle,
    stop: resetTitle,
  } = useHoverScroll(displayTitle)
  const prewarm = useSessionPrewarm(
    id as Id<'sessions'>,
    item?.activeAgentId,
    isActive,
  )

  if (!item) return null

  function handleSelect() {
    setSelectedSessionFolder(userId, item?.folderId ?? null)
    navigate(sessionPath(id))
    sidebar?.close()
  }

  async function handleDelete() {
    await removeSession({ sessionId: id as Id<'sessions'> })
  }

  async function handleDuplicate() {
    if (!item) return
    try {
      const { sessionId } = await duplicateSession({
        sessionId: id as Id<'sessions'>,
      })
      navigate(sessionPath(sessionId))
      sidebar?.close()
    } catch (err) {
      toastError(err, 'Could not duplicate session')
    }
  }

  async function handleToggleHidden() {
    await setHidden({
      sessionId: id as Id<'sessions'>,
      hidden: !item?.hidden,
    })
  }

  async function handleExport() {
    if (!item) return
    try {
      const archive = await exportSession({ sessionId: id as Id<'sessions'> })
      triggerJsonDownload(archive.session.title, archive)
    } catch (err) {
      toastError(err, 'Could not export session')
    }
  }

  const timestamp = item.lastMessageAt ?? item._creationTime
  const showPreview = Boolean(item.title) && Boolean(item.lastMessagePreview)

  return (
    <>
      <ContextMenu>
        <ContextMenu.Trigger className='w-full'>
          <Tooltip>
            <Tooltip.Trigger
              render={
                <RippleButton
                  ref={setNodeRef}
                  {...listeners}
                  {...attributes}
                  variant='stealth'
                  className={cn(
                    'h-auto w-full flex-col items-stretch gap-0.5 rounded-md px-2 py-2 select-none',
                    isActive && 'bg-m3-surface-container-high',
                  )}
                  onClick={handleSelect}
                  onPointerDown={(event) => {
                    prewarm.immediate()
                    listeners?.onPointerDown?.(event)
                  }}
                  onFocus={prewarm.immediate}
                  onHoverStart={() => {
                    scrollTitle()
                    prewarm.schedule()
                  }}
                  onHoverEnd={() => {
                    resetTitle()
                    prewarm.cancel()
                  }}
                >
                  <span className='flex w-full items-center gap-1.5'>
                    <SessionStatusDot
                      unread={hasUnreadNotification}
                      streaming={isStreaming}
                    />
                    {item.hidden && <EyeOffIcon className='text-muted-foreground' />}
                    <span
                      ref={titleRef}
                      className='min-w-0 flex-1 truncate text-start'
                    >
                      {displayTitle}
                    </span>
                  </span>

                  {!item.pinned && showFolder && (
                    <span className='text-muted-foreground truncate text-start text-xs'>
                      {item.folderPath ?? item.folderName ?? 'No folder'}
                    </span>
                  )}
                  <span className='text-muted-foreground flex w-full items-center gap-1.5 text-xs'>
                    {item.participants.length > 0 && (
                      <ParticipantStack participants={item.participants} />
                    )}
                    <span className='shrink-0'>
                      {formatRelativeTime(timestamp)}
                    </span>
                    {showPreview && (
                      <>
                        <span className='shrink-0'>•</span>
                        <span className='min-w-0 flex-1 truncate text-start font-normal'>
                          {item.lastMessagePreview}
                        </span>
                      </>
                    )}
                  </span>
                </RippleButton>
              }
            />
            <Tooltip.Content>{displayTitle}</Tooltip.Content>
          </Tooltip>
        </ContextMenu.Trigger>

        <ContextMenu.Content className='min-w-32'>
          <ContextMenu.Item
            disabled={dropPending}
            onSelect={() =>
              void pin({
                sessionId: id as Id<'sessions'>,
                pinned: !item.pinned,
              }).catch(toastError)}
          >
            {item.pinned ? <PinOffIcon /> : <PinIcon />}
            {item.pinned ? 'Unpin' : 'Pin'}
          </ContextMenu.Item>
          <ContextMenu.Item
            disabled={dropPending}
            onSelect={() => setMoving(true)}
          >
            <FolderInputIcon />
            Move to…
          </ContextMenu.Item>
          <ContextMenu.Item onSelect={() => rename(id)}>
            <PencilIcon />
            Rename…
          </ContextMenu.Item>
          <ContextMenu.Item onSelect={handleDuplicate}>
            <CopyIcon />
            Duplicate
          </ContextMenu.Item>
          <ContextMenu.Item onSelect={handleExport}>
            <DownloadIcon />
            Export
          </ContextMenu.Item>
          <ContextMenu.Item onSelect={handleToggleHidden}>
            {item.hidden ? <EyeIcon /> : <EyeOffIcon />}
            {item.hidden ? 'Unhide' : 'Hide'}
          </ContextMenu.Item>
          <ContextMenu.Separator />
          <ContextMenu.Item
            variant='destructive'
            onSelect={() => setConfirmDeleteOpen(true)}
          >
            <TrashIcon />
            Delete
          </ContextMenu.Item>
        </ContextMenu.Content>
      </ContextMenu>
      {moving && (
        <SessionFolderDialog
          sessionId={id as Id<'sessions'>}
          folderId={item.folderId}
          shared={!item.owned}
          onClose={() => setMoving(false)}
        />
      )}
      <ConfirmDialog
        open={confirmDeleteOpen}
        onOpenChange={setConfirmDeleteOpen}
        variant='destructive'
        title='Delete session?'
        description='This session and its messages will be deleted.'
        confirmText='Delete'
        onConfirm={handleDelete}
      />
    </>
  )
})

/** Distinguishes unread activity from a currently streaming turn. */
function SessionStatusDot({
  unread,
  streaming,
}: {
  unread: boolean
  streaming: boolean
}) {
  if (!unread && !streaming) return null

  const label = unread && streaming
    ? 'Unread, streaming'
    : unread
    ? 'Unread'
    : 'Streaming'
  return (
    <span
      aria-label={label}
      className={cn(
        'size-2 shrink-0 animate-pulse rounded-full',
        unread ? 'bg-primary' : 'bg-muted-foreground/40',
      )}
    />
  )
}

function ParticipantStack({
  participants,
}: {
  participants: SessionParticipant[]
}) {
  const shown = participants.slice(0, 3)
  const extra = participants.length - shown.length

  return (
    <span className='flex shrink-0 items-center -space-x-1.5'>
      {shown.map((participant) => (
        <SessionAvatar
          key={participant.id}
          avatarId={participant.avatarId}
          size='xs'
          className='ring-m3-surface ring-2'
          fallbackIcon={participant.kind === 'agent'
            ? <BotIcon />
            : <UserIcon />}
        />
      ))}
      {extra > 0 && <span className='pl-2.5'>+{extra}</span>}
    </span>
  )
}
