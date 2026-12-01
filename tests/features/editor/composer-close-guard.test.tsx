import { useComposerCloseGuard } from '@/hooks/chat/composer-close-guard'
import { afterEach, expect, spyOn, test } from 'bun:test'
import { act } from 'react'
import { type Root, createRoot } from 'react-dom/client'
import { setupReactDom } from '~/tests/setup/dom'

setupReactDom()

let root: Root | null = null

afterEach(() => {
  act(() => root?.unmount())
  root = null
})

function Probe({ hasContent }: { hasContent: boolean }) {
  useComposerCloseGuard(hasContent)
  return null
}

function attemptsUnload() {
  const event = new Event('beforeunload', { cancelable: true })
  window.dispatchEvent(event)
  return event.defaultPrevented
}

test('registers the guard only while the composer has content', () => {
  root = createRoot(document.createElement('div'))
  const listen = spyOn(window, 'addEventListener')
  try {
    act(() => root?.render(<Probe hasContent={false} />))
    expect(listen.mock.calls.some(([event]) => event === 'beforeunload')).toBe(
      false,
    )
    expect(attemptsUnload()).toBe(false)

    act(() => root?.render(<Probe hasContent />))
    expect(attemptsUnload()).toBe(true)

    act(() => root?.render(<Probe hasContent={false} />))
    expect(attemptsUnload()).toBe(false)

    act(() => root?.render(<Probe hasContent />))
    act(() => root?.unmount())
    root = null
    expect(attemptsUnload()).toBe(false)
  } finally {
    listen.mockRestore()
  }
})
