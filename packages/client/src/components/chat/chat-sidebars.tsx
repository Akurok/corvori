import {
  BouncyButton,
  Pill,
  QuickTooltip,
  RippleButton,
  Sidebar,
  useSidebar,
} from '@/components/ui'
import { useAccountId } from '@/hooks/account-scope'
import { SessionStoreProvider } from '@/hooks/chat'
import { useNewSession } from '@/hooks/chat/new-session'
import {
  type SidebarSide,
  getSidebarState,
  setSidebarState,
} from '@/lib/ui-settings'
import { cn } from '@/lib/utils'
import {
  CalendarClockIcon,
  FileTextIcon,
  PanelLeftIcon,
  PanelRightIcon,
  SearchIcon,
} from '@/components/ui/icons'
import { memo } from 'react'
import { useLocation } from 'wouter'

import type { SidebarShellProps } from '../ui/sidebar'
import { ManageAgentsButton } from './entities/agent/agent-settings'
import { ChatSettingsButton } from './entities/user/user-settings'
import { NotificationInboxButton } from './notifications/notification-inbox'
import { SearchHistoryButton, useChatSearch } from './search'
import {
  AgentsStrip,
  JoinSessionButton,
  NewSessionButton,
  SessionListView,
  SessionPanel,
} from './sessions'
import { UpdateButton } from './update-button'

type ChatSidebarProps = SidebarShellProps

export function ChatSidebars({
  children,
  className,
  ...props
}: ChatSidebarProps) {
  const [path] = useLocation()
  const editing = path.startsWith('/documents/')
    && import.meta.env.VITE_DOCUMENTS === 'true'

  return (
    <Sidebar.Shell className={className} {...props}>
      <LeftSidebar />
      <main className="flex min-w-0 flex-1 flex-col">{children}</main>
      {!editing && <RightSidebar />}
    </Sidebar.Shell>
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
      onCollapsedChange={(collapsed) =>
        setSidebarState(userId, side, { collapsed })
      }
    >
      <MobileToggle side={side} />
      {children}
    </Sidebar>
  )
}

function DocumentsButton({ collapsed = false }: { collapsed?: boolean }) {
  const [path, navigate] = useLocation()
  const { isMobile, close } = useSidebar()
  if (import.meta.env.VITE_DOCUMENTS !== 'true') return null
  return (
    <RippleButton
      aria-label='Documents'
      variant={path.startsWith('/documents') ? 'primary' : 'stealth'}
      size={collapsed ? 'icon' : 'default'}
      className={collapsed ? '' : 'w-full font-bold'}
      onClick={() => {
        navigate('/documents')
        if (isMobile) close()
      }}
    >
      <FileTextIcon />
      {!collapsed && 'Documents'}
    </RippleButton>
  )
}

function TasksButton({ collapsed = false }: { collapsed?: boolean }) {
  const { isMobile, close } = useSidebar()
  const [, navigate] = useLocation()
  return (
    <RippleButton
      aria-label="Tasks"
      variant="stealth"
      size={collapsed ? 'icon' : 'default'}
      className={cn(
        'text-muted-foreground rounded-full',
        !collapsed && 'h-11 w-full font-bold',
      )}
      onClick={() => {
        navigate('/tasks')
        if (isMobile) close()
      }}
    >
      <CalendarClockIcon />
      {!collapsed && 'Tasks'}
    </RippleButton>
  )
}

const LeftSidebar = memo(function LeftSidebar() {
  const newSession = useNewSession()

  return (
    <ChatSidebar side="left">
      <Sidebar.Panel>
        <Sidebar.Collapsed>
          <Sidebar.Header className="items-center">
            <QuickTooltip text="Expand" side="right">
              <Sidebar.Toggle className="text-muted-foreground" />
            </QuickTooltip>
            <QuickTooltip text="New Session" side="right">
              <NewSessionButton collapsed onClick={newSession} />
            </QuickTooltip>
            <QuickTooltip text="Join Session" side="right">
              <JoinSessionButton collapsed />
            </QuickTooltip>
          </Sidebar.Header>
          <Sidebar.Footer className="items-center">
            <UpdateButton collapsed />
            <DocumentsButton collapsed />
            <QuickTooltip text="Tasks" side="right">
              <TasksButton collapsed />
            </QuickTooltip>
            <QuickTooltip text="Manage Agents" side="right">
              <ManageAgentsButton collapsed />
            </QuickTooltip>
            <QuickTooltip text="Settings" side="right">
              <ChatSettingsButton collapsed />
            </QuickTooltip>
          </Sidebar.Footer>
        </Sidebar.Collapsed>
        <Sidebar.Expanded>
          <Sidebar.Header>
            <Sidebar.Toggle />
            <div className="grid grid-cols-[1fr_--spacing(18)] gap-2">
              <NewSessionButton onClick={newSession} />
              <JoinSessionButton />
            </div>
          </Sidebar.Header>
          <Sidebar.Content scrollable={false}>
            <LeftSidebarSessions />
          </Sidebar.Content>
          <Sidebar.Footer>
            <UpdateButton />
            <DocumentsButton />
            <TasksButton />
            <ManageAgentsButton />
            <ChatSettingsButton />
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
    <ChatSidebar side="right">
      <Sidebar.Panel>
        <Sidebar.Collapsed>
          <Sidebar.Header className="items-center">
            <QuickTooltip text="Expand" side="left">
              <Sidebar.Toggle className="text-muted-foreground" />
            </QuickTooltip>
          </Sidebar.Header>
          <Sidebar.Content className="items-center">
            <AgentsStrip />
          </Sidebar.Content>
          <Sidebar.Footer className="items-center">
            {canSearch && (
              <QuickTooltip text="Search (Ctrl+Shift+F)" side="left">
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

  if (!isMobile || isOpen) return null

  return (
    <Pill
      data-slot="mobile-nav-toggle"
      className={cn('fixed top-2 z-50', side === 'left' ? 'left-2' : 'right-2')}
    >
      {side === 'right' && canSearch && (
        <BouncyButton
          onClick={openSearch}
          variant="ghost"
          size="icon"
          className="relative h-10 min-w-15"
        >
          <SearchIcon />
        </BouncyButton>
      )}
      {side === 'right' && (
        <NotificationInboxButton className="h-10 min-w-15" />
      )}
      <BouncyButton
        onClick={open}
        variant="ghost"
        size="icon"
        className="relative h-10 min-w-15"
      >
        {side === 'left' ? <PanelLeftIcon /> : <PanelRightIcon />}
      </BouncyButton>
    </Pill>
  )
}
