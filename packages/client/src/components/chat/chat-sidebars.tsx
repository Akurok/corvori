import { BouncyButton, FadingGradient, Pill, QuickTooltip, RippleButton, type RippleButtonProps, Sidebar, Tooltip, useSidebar } from '@/components/ui'
import { CalendarClockIcon, FileTextIcon, PanelLeftIcon, PanelRightIcon, SearchIcon } from '@/components/ui/icons'
import { useAccountId } from '@/hooks/account-scope'
import { SessionStoreProvider, useActiveSession } from '@/hooks/chat'
import { useNewSession } from '@/hooks/chat/new-session'
import { isDocumentsPath, isTasksPath } from '@/lib/chat/paths'
import { desktopPlatform } from '@/lib/desktop-titlebar'
import { getSidebarState, setSidebarState, type SidebarSide } from '@/lib/ui-settings'
import { cn } from '@/lib/utils'
import { truncate } from '@cv/core/utils/strings'
import { memo, useRef } from 'react'
import { useLocation } from 'wouter'

import type { SidebarShellProps } from '../ui/sidebar'
import { ManageAgentsButton } from './entities/agent/agent-settings'
import { ChatSettingsButton } from './entities/user/user-settings'
import { NotificationInboxButton } from './notifications/notification-inbox'
import { SearchHistoryButton, useChatSearch } from './search'
import { AgentsStrip, JoinSessionButton, NewSessionButton, SessionListView, SessionPanel } from './sessions'
import { UpdateButton } from './update-button'

type ChatSidebarProps = SidebarShellProps

export function ChatSidebars({
  children,
  className,
  ...props
}: ChatSidebarProps) {
  const [path] = useLocation()
  return (
    <Sidebar.Shell className={className} {...props}>
      <LeftSidebar />
      <main className='flex min-w-0 flex-1 flex-col'>
        {desktopPlatform && <WindowTitle />}
        {children}
      </main>
      {!isDocumentsPath(path) && <RightSidebar />}
    </Sidebar.Shell>
  )
}

function WindowTitle() {
  const session = useActiveSession()
  const [path] = useLocation()
  const title = isDocumentsPath(path) ? 'Documents' : isTasksPath(path)
    ? 'Tasks'
    : session?.title || session?.firstMessagePreview || ''

  return (
    <>
      <div
        aria-hidden='true'
        className='pointer-events-none sticky top-0 z-10 h-0 shrink-0'
      >
        <div className='relative h-(--bar-height,0px)'>
          <div className='bg-background absolute inset-x-0 top-0 bottom-3'>
            <FadingGradient
              side='top'
              data-slot='chat-top-fade'
              className='top-full rounded-none'
            />
          </div>
        </div>
      </div>
      <div className='sticky top-0 z-30 h-0 shrink-0'>
        <div
          data-slot='window-title'
          className='text-muted-foreground relative flex items-center text-left text-sm font-medium'
        >
          <span className='truncate' title={title}>{truncate(title, 48)}</span>
        </div>
      </div>
    </>
  )
}

function ChatSidebar({
  side,
  children,
}: {
  side: SidebarSide
  children: React.ReactNode
}) {
  const userId = useAccountId()
  const state = getSidebarState(userId, side)

  return (
    <Sidebar
      side={side}
      width={80}
      defaultPinned={state.pinned}
      onPinnedChange={(pinned) => setSidebarState(userId, side, { pinned })}
      defaultCollapsed={state.collapsed ?? true}
      onCollapsedChange={(collapsed) => setSidebarState(userId, side, { collapsed })}
    >
      <MobileToggle side={side} />
      {children}
    </Sidebar>
  )
}

type WorkspaceButtonProps = RippleButtonProps & { workspace: 'Tasks' | 'Documents' }

function WorkspaceButton(
  { workspace, onClick, className, ...props }: WorkspaceButtonProps,
) {
  const documents = workspace === 'Documents'
  const isActive = documents ? isDocumentsPath : isTasksPath
  const Icon = documents ? FileTextIcon : CalendarClockIcon
  const { isMobile, close } = useSidebar()
  const [path, navigate] = useLocation()

  return (
    <RippleButton
      {...props}
      aria-label={workspace}
      variant='stealth'
      size='icon'
      className={cn(
        'text-muted-foreground hover:text-foreground rounded-full',
        isActive(path) && 'bg-m3-surface-container-high text-foreground',
        className,
      )}
      onClick={(event) => {
        onClick?.(event)
        if (event.defaultPrevented) return
        navigate(documents ? '/documents' : '/tasks')
        if (isMobile) close()
      }}
    >
      <Icon />
    </RippleButton>
  )
}

const LeftSidebar = memo(function LeftSidebar() {
  const newSession = useNewSession()

  return (
    <ChatSidebar side='left'>
      <Sidebar.Panel>
        <Sidebar.Collapsed>
          <Sidebar.Header className='items-center'>
            <QuickTooltip text='Expand' side='right'>
              <Sidebar.Toggle className='text-muted-foreground' />
            </QuickTooltip>
            <QuickTooltip text='New Session' side='right'>
              <NewSessionButton collapsed onClick={newSession} />
            </QuickTooltip>
            <QuickTooltip text='Join Session' side='right'>
              <JoinSessionButton collapsed />
            </QuickTooltip>
          </Sidebar.Header>
          <Sidebar.Footer className='items-center'>
            <Tooltip.Provider delay={200}>
              <UpdateButton side='right' />
              <QuickTooltip text='Documents' side='right'>
                <WorkspaceButton workspace='Documents' />
              </QuickTooltip>
              <QuickTooltip text='Tasks' side='right'>
                <WorkspaceButton workspace='Tasks' />
              </QuickTooltip>
              <QuickTooltip text='Agents' side='right'>
                <ManageAgentsButton />
              </QuickTooltip>
              <QuickTooltip text='Settings' side='right'>
                <ChatSettingsButton />
              </QuickTooltip>
            </Tooltip.Provider>
          </Sidebar.Footer>
        </Sidebar.Collapsed>
        <Sidebar.Expanded>
          <Sidebar.Header>
            <Sidebar.Toggle />
            <div className='grid grid-cols-[1fr_--spacing(18)] gap-2'>
              <NewSessionButton onClick={newSession} />
              <JoinSessionButton />
            </div>
          </Sidebar.Header>
          <Sidebar.Content scrollable={false}>
            <LeftSidebarSessions />
          </Sidebar.Content>
          <Sidebar.Footer className='flex-row items-center gap-1'>
            <Tooltip.Provider delay={200}>
              <QuickTooltip text='Settings' side='top'>
                <ChatSettingsButton />
              </QuickTooltip>
              <QuickTooltip text='Agents' side='top'>
                <ManageAgentsButton />
              </QuickTooltip>
              <QuickTooltip text='Documents' side='top'>
                <WorkspaceButton workspace='Documents' />
              </QuickTooltip>
              <QuickTooltip text='Tasks' side='top'>
                <WorkspaceButton workspace='Tasks' />
              </QuickTooltip>
              <UpdateButton side='top' className='ml-auto' />
            </Tooltip.Provider>
          </Sidebar.Footer>
        </Sidebar.Expanded>
      </Sidebar.Panel>
    </ChatSidebar>
  )
})

function LeftSidebarSessions() {
  const { isOpen } = useSidebar()
  return (
    <SessionStoreProvider>
      <SessionListView streamingEnabled={isOpen} />
    </SessionStoreProvider>
  )
}

const RightSidebar = memo(function RightSidebar() {
  const { available: canSearch } = useChatSearch()

  return (
    <ChatSidebar side='right'>
      <Sidebar.Panel>
        <Sidebar.Collapsed>
          <Sidebar.Header className='items-center'>
            <QuickTooltip text='Expand' side='left'>
              <Sidebar.Toggle className='text-muted-foreground' />
            </QuickTooltip>
          </Sidebar.Header>
          <Sidebar.Content className='items-center'>
            <AgentsStrip />
          </Sidebar.Content>
          <Sidebar.Footer className='items-center'>
            {canSearch && (
              <QuickTooltip text='Search (Ctrl+Shift+F)' side='left'>
                <SearchHistoryButton collapsed />
              </QuickTooltip>
            )}
            <NotificationInboxButton />
          </Sidebar.Footer>
        </Sidebar.Collapsed>
        <Sidebar.Expanded>
          <Sidebar.Header>
            <Sidebar.Toggle />
          </Sidebar.Header>
          <Sidebar.Content>
            <SessionPanel />
          </Sidebar.Content>
        </Sidebar.Expanded>
      </Sidebar.Panel>
    </ChatSidebar>
  )
})

function MobileToggle({ side = 'left' }: { side?: 'left' | 'right' }) {
  const { open, isOpen, isMobile } = useSidebar()
  const { open: openSearch, available: canSearch } = useChatSearch()
  const containerRef = useRef<HTMLDivElement>(null)

  if (!isMobile || isOpen) return null

  const Container = desktopPlatform ? 'div' : Pill
  return (
    <Container
      ref={containerRef}
      data-slot='mobile-nav-toggle'
      data-side={side}
      className={cn('fixed top-2 z-50', side === 'left' ? 'left-2' : 'right-2')}
    >
      <Tooltip.Provider delay={200}>
        {side === 'right' && canSearch && (
          <QuickTooltip text='Search (Ctrl+Shift+F)' side='bottom'>
            <BouncyButton
              onClick={openSearch}
              variant='ghost'
              size='icon'
              className='relative h-10 min-w-15'
            >
              <SearchIcon />
            </BouncyButton>
          </QuickTooltip>
        )}
        {side === 'right' && (
          <NotificationInboxButton
            mobile
            anchor={containerRef}
            className='h-10 min-w-15'
          />
        )}
        <QuickTooltip text='Expand' side='bottom'>
          <BouncyButton
            aria-label={side === 'left' ? 'Open sessions' : 'Open session details'}
            onClick={open}
            variant='ghost'
            size='icon'
            className='relative h-10 min-w-15'
          >
            {side === 'left' ? <PanelLeftIcon /> : <PanelRightIcon />}
          </BouncyButton>
        </QuickTooltip>
      </Tooltip.Provider>
    </Container>
  )
}
