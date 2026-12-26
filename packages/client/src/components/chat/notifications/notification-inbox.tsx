import { BouncyButton, Popover, QuickTooltip, RippleButton, Tabs } from '@/components/ui'
import { BellIcon, BroomIcon, MailOpenIcon } from '@/components/ui/icons'
import { OverlayScrollArea } from '@/components/ui/overlay-scroll-area'
import { isPendingNotification, type NotificationItem } from '@/lib/chat/notification-ui'
import { cn } from '@/lib/utils'
import { useRef } from 'react'
import { Virtualizer } from 'virtua'

import { NotificationAvatar } from './notification-avatar'
import { notificationActionLabel, NotificationMessageContent } from './notification-message'
import { useNotifications } from './notification-provider'
import { NotificationSettings } from './notification-settings'

/** The sidebar trigger and durable Unread/Read inbox popover. */
export function NotificationInboxButton({
  className,
  mobile = false,
  side = mobile ? 'bottom' : 'left',
  active = true,
  anchor,
}: {
  className?: string
  mobile?: boolean
  side?: 'left' | 'bottom'
  active?: boolean
  anchor?: React.ComponentProps<typeof Popover.Content>['anchor']
}) {
  const notifications = useNotifications()
  const unreadCount = notifications.unreadCount
  const ariaLabel = `Notifications${unreadCount ? `, ${unreadCount} unread` : ''}`
  const trigger = mobile
    ? (
      <BouncyButton
        variant='ghost'
        size='icon'
        aria-label={ariaLabel}
        className={cn('relative overflow-visible', className)}
      />
    )
    : (
      <RippleButton
        variant='stealth'
        size='icon'
        aria-label={ariaLabel}
        className={cn('text-muted-foreground overflow-visible', className)}
      />
    )

  return (
    <Popover
      open={active && notifications.inboxOpen}
      onOpenChange={(open) => {
        if (active || !open) notifications.setInboxOpen(open)
      }}
    >
      <QuickTooltip text='Notifications' side={side}>
        <Popover.Trigger render={trigger}>
          <BellIcon />
          {unreadCount > 0 && (
            <span className='bg-m3-error text-m3-on-error absolute top-0.5 right-0.5 flex min-w-4 items-center justify-center rounded-full px-1 text-[10px] leading-4 font-bold'>
              {unreadCount > 99 ? '99+' : unreadCount}
            </span>
          )}
        </Popover.Trigger>
      </QuickTooltip>
      <Popover.Content
        side={side}
        align='end'
        anchor={anchor}
        className='h-[min(28rem,calc(100dvh-2rem))] w-96 gap-0 overflow-hidden p-0'
      >
        <Tabs
          variant='hug'
          value={notifications.inboxTab}
          onValueChange={notifications.setInboxTab}
          className='min-h-0 flex-1 gap-0'
        >
          <Tabs.List className='h-11 shrink-0 overflow-hidden'>
            <Tabs.Trigger value='unread'>Unread</Tabs.Trigger>
            <Tabs.Trigger value='read'>Read</Tabs.Trigger>
          </Tabs.List>
          <Tabs.Panels>
            <Tabs.Content value='unread' className='h-full'>
              <NotificationPanel
                action={
                  <div className='flex w-full items-center justify-between gap-2'>
                    <RippleButton
                      variant='input'
                      size='sm'
                      disabled={!notifications.unread.some((item) => !item.attention)}
                      onClick={notifications.markAllRead}
                    >
                      <MailOpenIcon /> Mark all as read
                    </RippleButton>
                    <NotificationSettings />
                  </div>
                }
              >
                <NotificationList
                  items={notifications.unread}
                  empty='No unread notifications'
                  unread
                  footer={notifications.canLoadMore
                    ? (
                      <RippleButton
                        variant='stealth'
                        size='sm'
                        onClick={notifications.loadMore}
                      >
                        Load more
                      </RippleButton>
                    )
                    : undefined}
                />
              </NotificationPanel>
            </Tabs.Content>
            <Tabs.Content value='read' className='h-full'>
              <NotificationPanel
                action={
                  <RippleButton
                    variant='input'
                    size='sm'
                    disabled={notifications.read.length === 0}
                    onClick={notifications.clearRead}
                  >
                    <BroomIcon /> Clear all read
                  </RippleButton>
                }
              >
                <NotificationList
                  items={notifications.read}
                  empty='No read notifications'
                />
              </NotificationPanel>
            </Tabs.Content>
          </Tabs.Panels>
        </Tabs>
      </Popover.Content>
    </Popover>
  )
}

/** Keeps the action and optional footer fixed while only the list scrolls. */
function NotificationPanel({
  action,
  children,
}: {
  action: React.ReactNode
  children: React.ReactNode
}) {
  return (
    <div className='flex h-full min-h-0 flex-col gap-2'>
      <div className='flex h-11 shrink-0 items-center justify-start px-3 pt-3'>
        {action}
      </div>
      {children}
    </div>
  )
}

function NotificationList({
  items,
  empty,
  unread = false,
  footer,
}: {
  items: NotificationItem[]
  empty: string
  unread?: boolean
  footer?: React.ReactNode
}) {
  const scrollRef = useRef<HTMLDivElement>(null)

  if (items.length === 0) {
    return (
      <div className='text-muted-foreground flex min-h-0 flex-1 items-center justify-center px-2 pb-2 text-sm'>
        {empty}
      </div>
    )
  }

  const rows = items.map((notification) => (
    <div key={notification._id} className='pb-1'>
      <NotificationRow notification={notification} unread={unread} />
    </div>
  ))
  if (footer) {
    rows.push(
      <div key='load-more' className='pt-1'>
        {footer}
      </div>,
    )
  }

  return (
    <OverlayScrollArea
      ref={scrollRef}
      fadeBottom
      className='relative min-h-0 flex-1 overscroll-contain'
      contentClassName='px-2 pt-px pb-2'
    >
      <Virtualizer scrollRef={scrollRef}>{rows}</Virtualizer>
    </OverlayScrollArea>
  )
}

function NotificationRow({
  notification,
  unread,
}: {
  notification: NotificationItem
  unread: boolean
}) {
  const { openSession, markRead } = useNotifications()
  const showMarkRead = unread && !isPendingNotification(notification)

  return (
    <div
      data-notification-id={notification._id}
      className={cn(
        'row-hover:bg-m3-surface-container-high group flex items-center rounded-lg',
        !unread && 'text-muted-foreground',
        notification.attention && 'bg-m3-primary/8 ring-m3-primary/15 ring-1',
      )}
    >
      <Popover.Close
        render={
          <RippleButton
            data-row-trigger=''
            variant='plain'
            size={null}
            aria-label={notificationActionLabel(notification)}
            className={cn(
              'h-auto min-w-0 flex-1 items-start justify-start gap-2 rounded-lg p-2 text-left text-sm font-normal whitespace-normal',
              showMarkRead && 'pr-1.5',
            )}
            onClick={() => openSession(notification)}
          />
        }
      >
        <NotificationAvatar
          notification={notification}
          className={cn(!unread && 'opacity-70')}
        />
        <NotificationMessageContent notification={notification} inbox />
      </Popover.Close>
      {showMarkRead && (
        <RippleButton
          variant='stealth'
          size='icon-sm'
          className='mr-1 shrink-0'
          aria-label={notification.requestState === 'expired'
            ? 'Acknowledge expired request'
            : `Mark notification from ${notification.actorName} as read`}
          title='Mark as read'
          onClick={() => markRead(notification)}
        >
          <MailOpenIcon />
        </RippleButton>
      )}
    </div>
  )
}
