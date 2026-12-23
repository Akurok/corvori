import { PlusIcon, XIcon } from '@/components/ui/icons'
import { RippleButton } from '@/components/ui/ripple-button'
import { Sidebar, useSidebar } from '@/components/ui/sidebar'
import type { SidebarResize } from '@/components/ui/sidebar-resize'
import { Tabs } from '@/components/ui/tabs'
import { browserUrl } from '@cv/core/browser'
import { Fragment, type ReactNode, useEffect, useRef, useState } from 'react'
import { AddressBar, BrowserPanel, type Grant, useBrowser } from './browser/browser-panel'

type RightSidebarPanelProps = {
  collapsed: ReactNode
  session: ReactNode
  grant?: Grant
  resize: SidebarResize
}

export function RightSidebarPanel(
  { collapsed, session, grant, resize }: RightSidebarPanelProps,
) {
  const { isOpen, open } = useSidebar()
  const { state, image, send, offline, retry } = useBrowser(grant)
  const [draft, setDraft] = useState(false)
  const control = grant?.access === 'control'
  const selected = state?.selected ?? (draft ? 'new' : 'session')
  const tabs = state?.tabs ?? []
  const list = useRef<HTMLDivElement>(null)
  const connected = !!state && !offline
  useEffect(() => {
    if (connected) send({ action: 'visibility', visible: isOpen })
  }, [connected, send, isOpen])
  useEffect(() => {
    list.current?.querySelector('[aria-selected=true]')?.scrollIntoView({
      block: 'nearest',
      inline: 'nearest',
    })
  }, [selected, isOpen])

  function select(value: string) {
    setDraft(value === 'new')
    send({
      action: 'select',
      tabId: value === 'session' || value === 'new' ? undefined : value,
    })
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
      setDraft(false)
      send({ action: 'open', url: url.href })
    }
    document.addEventListener('click', click, true)
    return () => document.removeEventListener('click', click, true)
  }, [control, open, connected, send])

  const content = <Sidebar.Content>{session}</Sidebar.Content>
  return (
    <Sidebar.Panel resize={!connected || selected === 'session' ? undefined : resize}>
      <Sidebar.Collapsed>{collapsed}</Sidebar.Collapsed>
      <Sidebar.Expanded>
        <Sidebar.Header>
          <Sidebar.Toggle />
        </Sidebar.Header>
        {offline && <RippleButton onClick={retry}>Reconnect browser</RippleButton>}
        {grant && state && !offline
          ? (
            <Tabs
              variant='pill'
              value={selected}
              onValueChange={select}
              className='min-h-0 flex-1 items-stretch gap-0'
            >
              <div className='mx-3 mt-2 flex min-w-0 items-center gap-1'>
                <Tabs.List
                  ref={list}
                  aria-label='Session details'
                  className='min-w-0 flex-1 justify-start overflow-x-auto p-1'
                >
                  <Tabs.Trigger value='session' className='h-8 flex-none px-3'>
                    Session
                  </Tabs.Trigger>
                  {tabs.map(({ id, title, url }) => {
                    const name = title || browserUrl(url)?.host || 'Page'
                    return (
                      <Fragment key={id}>
                        <Tabs.Trigger
                          value={id}
                          title={url}
                          className='h-8 min-w-16 flex-none px-3'
                        >
                          <span className='max-w-36 truncate'>{name}</span>
                        </Tabs.Trigger>
                        {control && (
                          <RippleButton
                            aria-label={'Close ' + name}
                            variant='stealth'
                            size='icon'
                            className='size-6 shrink-0'
                            onClick={() => send({ action: 'close', tabId: id })}
                          >
                            <XIcon className='size-3' />
                          </RippleButton>
                        )}
                      </Fragment>
                    )
                  })}
                  {draft && (
                    <Tabs.Trigger value='new' className='h-8 flex-none px-3'>
                      New tab
                    </Tabs.Trigger>
                  )}
                </Tabs.List>
                {control && (
                  <RippleButton
                    aria-label='New tab'
                    variant='stealth'
                    size='icon'
                    className='size-8 shrink-0'
                    onClick={() => select('new')}
                  >
                    <PlusIcon />
                  </RippleButton>
                )}
              </div>
              {state.error && (
                <p role='alert' className='text-destructive px-4 text-sm'>
                  {state.error}
                </p>
              )}
              <Tabs.Panels className='*:flex *:min-h-0 *:flex-col'>
                <Tabs.Content value='session'>{content}</Tabs.Content>
                {draft && (
                  <Tabs.Content value='new' className='justify-center'>
                    <AddressBar
                      active={control}
                      send={input => {
                        setDraft(false)
                        send(input)
                      }}
                    />
                  </Tabs.Content>
                )}
                {tabs.map(({ id }) => (
                  <Tabs.Content key={id} value={id}>
                    {isOpen && selected === id && (
                      <BrowserPanel
                        state={state}
                        grant={grant}
                        send={send}
                        image={image}
                      />
                    )}
                  </Tabs.Content>
                ))}
              </Tabs.Panels>
            </Tabs>
          )
          : content}
      </Sidebar.Expanded>
    </Sidebar.Panel>
  )
}
