import { SettingsAlert } from '@/components/ui/settings-alert'
import { Sidebar, useSidebar } from '@/components/ui/sidebar'
import type { SidebarResize } from '@/components/ui/sidebar-resize'
import { useIsDarkMode } from '@/hooks/theme'
import { type BrowserColorScheme, browserUrl } from '@cv/core/browser'
import { type ReactNode, useEffect, useEffectEvent, useId, useLayoutEffect, useState } from 'react'
import { AddressBar, BrowserPanel, type Grant, useBrowser } from './browser/browser-panel'
import { NewTabIntro } from './browser/browser-status'
import { BrowserTabBar, nextTabAfterClose, resolveSelectedTab, sidebarPanelId, sidebarTabId, type TabSelectionIntent, visibleBrowserTabs } from './browser/browser-tabs'

const emptyIds: readonly string[] = []

type RightSidebarPanelProps = {
  collapsed: ReactNode
  headerActions?: ReactNode
  session: ReactNode
  grant?: Grant
  resize: SidebarResize
}

export function RightSidebarPanel(
  { collapsed, headerActions, session, grant, resize }: RightSidebarPanelProps,
) {
  const { isOpen, open } = useSidebar()
  const { state, epoch, image, clearFrame, send } = useBrowser(grant)
  const [intentState, setIntentState] = useState<TabSelectionIntent & { epoch: number }>()
  const [closing, setClosing] = useState<{ epoch: number; ids: string[] }>()
  const idPrefix = useId()
  const control = grant?.access === 'control'
  const serverSelected = state?.selected
  const tabs = state?.tabs ?? []
  const connected = !!state
  const intent = intentState?.epoch === epoch ? intentState : undefined
  const closingIds = closing?.epoch === epoch ? closing.ids : emptyIds
  const visibleTabs = visibleBrowserTabs(connected, tabs, closingIds)
  const selected = resolveSelectedTab(connected, serverSelected, visibleTabs, intent)
  const draft = control && selected === 'new'
  const colorScheme: BrowserColorScheme = useIsDarkMode() ? 'dark' : 'light'

  const syncColorScheme = useEffectEvent((scheme: BrowserColorScheme) => {
    send({ action: 'colorScheme', colorScheme: scheme })
  })

  useLayoutEffect(() => {
    if (connected) send({ action: 'visibility', visible: isOpen })
  }, [connected, send, isOpen])

  useEffect(() => {
    if (connected && control) syncColorScheme(colorScheme)
  }, [connected, control, colorScheme])

  function setIntent(next?: TabSelectionIntent) {
    setIntentState(next ? { ...next, epoch } : undefined)
  }

  function select(value: string) {
    const wake = value !== 'session' && value !== 'new' && state?.sleeping
    if (value === selected && !wake) return
    if (value === 'session') {
      setIntent(serverSelected === undefined ? undefined : {
        base: serverSelected,
        target: 'session',
      })
      if (serverSelected !== undefined) send({ action: 'select', tabId: undefined })
      return
    }
    if (value === 'new') {
      setIntent({ base: serverSelected, target: 'new' })
      if (serverSelected !== undefined) send({ action: 'select', tabId: undefined })
      return
    }
    setIntent(serverSelected === value ? undefined : {
      base: serverSelected,
      target: value,
    })
    send({ action: 'select', tabId: value })
  }

  function close(tabId: string) {
    setClosing(current => {
      const base = current?.epoch === epoch ? current.ids : []
      const live = base.filter(id => tabs.some(tab => tab.id === id))
      return { epoch, ids: live.includes(tabId) ? live : [...live, tabId] }
    })
    if (tabId === selected) {
      const target = nextTabAfterClose(visibleTabs, tabId)
      if (target) setIntent({ base: serverSelected, target })
    }
    send({ action: 'close', tabId })
  }

  useEffect(() => {
    if (!control || !connected) return
    function click(event: MouseEvent) {
      if (
        event.defaultPrevented || event.button !== 0 || event.ctrlKey || event.metaKey
        || event.shiftKey || event.altKey
      ) return
      if (!(event.target instanceof Element)) return
      const link = event.target.closest<HTMLAnchorElement>(
        '[data-slot="message-row"] a[href]:not([download])',
      )
      if (!link || link.closest('[data-attachment-name]')) return
      const url = browserUrl(link.getAttribute('href') ?? '')
      if (!url || url.href.length > 4096) return
      event.preventDefault()
      event.stopPropagation()
      open()
      send({ action: 'open', url: url.href })
    }
    document.addEventListener('click', click, true)
    return () => document.removeEventListener('click', click, true)
  }, [control, open, connected, send])

  const content = <Sidebar.Content>{session}</Sidebar.Content>
  const activeTab = visibleTabs.find(tab => tab.id === selected)

  return (
    <Sidebar.Panel resize={!connected || selected === 'session' ? undefined : resize}>
      <Sidebar.Collapsed>{collapsed}</Sidebar.Collapsed>
      <Sidebar.Expanded>
        <Sidebar.Header>
          <Sidebar.Toggle>{headerActions}</Sidebar.Toggle>
        </Sidebar.Header>
        {grant && state
          ? (
            <div className='flex min-h-0 flex-1 flex-col'>
              <BrowserTabBar
                idPrefix={idPrefix}
                tabs={visibleTabs}
                selected={selected}
                draft={draft}
                control={control}
                isOpen={isOpen}
                onSelect={select}
                onClose={close}
                onReorder={(tabId, index) => send({ action: 'reorder', tabId, index })}
                onNewTab={() => select('new')}
              />
              {state.error && (
                <SettingsAlert
                  inline
                  variant='error'
                  dismissible={false}
                  className='mx-3 mt-2 bg-transparent'
                  contentClassName='rounded-xl'
                >
                  <p role='alert'>{state.error}</p>
                </SettingsAlert>
              )}
              {selected === 'session' && (
                <div
                  role='tabpanel'
                  id={sidebarPanelId(idPrefix, 'session')}
                  aria-labelledby={sidebarTabId(idPrefix, 'session')}
                  className='flex min-h-0 flex-1 flex-col'
                >
                  {content}
                </div>
              )}
              {draft && (
                <div
                  role='tabpanel'
                  id={sidebarPanelId(idPrefix, 'new')}
                  aria-labelledby={sidebarTabId(idPrefix, 'new')}
                  className='flex min-h-0 flex-1 flex-col items-center justify-center gap-4 p-6'
                >
                  <NewTabIntro />
                  <AddressBar active={control} send={send} />
                </div>
              )}
              {activeTab && isOpen && (
                <div
                  role='tabpanel'
                  id={sidebarPanelId(idPrefix, activeTab.id)}
                  aria-labelledby={sidebarTabId(idPrefix, activeTab.id)}
                  className='flex min-h-0 flex-1 flex-col'
                >
                  <BrowserPanel
                    state={state}
                    tab={activeTab}
                    grant={grant}
                    send={send}
                    image={image}
                    clearFrame={clearFrame}
                  />
                </div>
              )}
            </div>
          )
          : content}
      </Sidebar.Expanded>
    </Sidebar.Panel>
  )
}
