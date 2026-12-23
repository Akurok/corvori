import { Sidebar, useSidebar } from '@/components/ui/sidebar'
import type { SidebarResize } from '@/components/ui/sidebar-resize'
import { Tabs } from '@/components/ui/tabs'
import { type ReactNode, useState } from 'react'

type RightSidebarPanelProps = {
  collapsed: ReactNode
  session: ReactNode
  browser?: ReactNode
  resize: SidebarResize
}

export function RightSidebarPanel({
  collapsed,
  session,
  browser,
  resize,
}: RightSidebarPanelProps) {
  const { isOpen } = useSidebar()
  const [tab, setTab] = useState('session')
  const showBrowser = !!browser && tab === 'browser'
  const content = <Sidebar.Content>{session}</Sidebar.Content>

  return (
    <Sidebar.Panel resize={showBrowser ? resize : undefined}>
      <Sidebar.Collapsed>{collapsed}</Sidebar.Collapsed>
      <Sidebar.Expanded>
        <Sidebar.Header>
          <Sidebar.Toggle />
        </Sidebar.Header>
        {browser
          ? (
            <Tabs
              variant='pill'
              value={tab}
              onValueChange={setTab}
              className='min-h-0 flex-1 items-stretch gap-0'
            >
              <Tabs.List
                aria-label='Session details'
                className='mx-5 mt-2 w-auto max-w-70 shrink-0 p-1'
              >
                <Tabs.Trigger value='session' className='h-8'>Session</Tabs.Trigger>
                <Tabs.Trigger value='browser' className='h-8'>Browser</Tabs.Trigger>
              </Tabs.List>
              <Tabs.Panels className='*:flex *:min-h-0 *:flex-col'>
                <Tabs.Content value='session'>{content}</Tabs.Content>
                <Tabs.Content value='browser'>
                  {isOpen && showBrowser && browser}
                </Tabs.Content>
              </Tabs.Panels>
            </Tabs>
          )
          : content}
      </Sidebar.Expanded>
    </Sidebar.Panel>
  )
}
