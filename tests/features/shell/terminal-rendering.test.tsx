/// <reference types="bun-types" />
import { DeferredShellOutput } from '@/components/chat/messages/tools/deferred-shell-output'
import { Collapsible } from '@/components/ui/collapsible'
import { TerminalText } from '@/components/ui/terminal-text'
import type { TerminalHandle } from '@/components/ui/terminal-view'
import { useTerminalFeed } from '@/hooks/terminal-feed'
import { afterEach, expect, test } from 'bun:test'
import { act, StrictMode, useRef } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { setupReactDom } from '~/tests/setup/dom'

setupReactDom()

let root: Root | null = null

afterEach(() => {
  act(() => root?.unmount())
  root = null
  document.body.replaceChildren()
})

function TerminalHarness({ term }: { term: string }) {
  const handle = useRef<TerminalHandle>(null)
  const resetFeed = useTerminalFeed(handle, term, 0)

  return <TerminalText ref={handle} onReady={resetFeed} />
}

test.each(['', '$ eslint\r\n'])(
  'renders output once through StrictMode replay, updates, and remounts (initial=%j)',
  async (initial) => {
    const container = document.createElement('div')
    document.body.append(container)
    root = createRoot(container)

    const render = async (term: string, key = 'original') => {
      await act(async () => {
        root?.render(
          <StrictMode>
            <TerminalHarness key={key} term={term} />
          </StrictMode>,
        )
      })
    }
    const lines = () =>
      [...container.querySelectorAll('pre > div')].map(
        (line) => line.textContent,
      )

    await render(initial)
    expect(lines()).toEqual(initial ? ['$ eslint', ''] : [''])

    const updated = `${initial}done\r\n`
    const expected = initial ? ['$ eslint', 'done', ''] : ['done', '']
    await render(updated)
    expect(lines()).toEqual(expected)

    await render(updated, 'remounted')
    expect(lines()).toEqual(expected)
  },
)

test('DeferredShellOutput mounts when IntersectionObserver batches a later intersecting entry', async () => {
  const originalObserver = globalThis.IntersectionObserver
  const originalRect = HTMLElement.prototype.getBoundingClientRect
  let notify: IntersectionObserverCallback | undefined
  let observed = false

  class FakeIntersectionObserver {
    constructor(callback: IntersectionObserverCallback) {
      notify = callback
    }
    observe() {
      observed = true
    }
    disconnect() {}
    unobserve() {}
    takeRecords() {
      return []
    }
    root = null
    rootMargin = ''
    thresholds = []
  }

  globalThis.IntersectionObserver =
    FakeIntersectionObserver as unknown as typeof IntersectionObserver
  HTMLElement.prototype.getBoundingClientRect = () =>
    ({ top: 2000, bottom: 2040 }) as DOMRect

  try {
    const container = document.createElement('div')
    document.body.append(container)
    root = createRoot(container)

    await act(async () => {
      root?.render(
        <Collapsible open>
          <DeferredShellOutput>
            <div data-slot='mounted-output'>ready</div>
          </DeferredShellOutput>
        </Collapsible>,
      )
    })

    expect(observed).toBe(true)
    expect(container.querySelector('[data-slot="mounted-output"]')).toBeNull()

    await act(async () => {
      notify?.(
        [
          { isIntersecting: false } as IntersectionObserverEntry,
          { isIntersecting: true } as IntersectionObserverEntry,
        ],
        {} as IntersectionObserver,
      )
      await new Promise((resolve) => requestAnimationFrame(resolve))
    })

    expect(
      container.querySelector('[data-slot="mounted-output"]')?.textContent,
    ).toBe('ready')
  } finally {
    globalThis.IntersectionObserver = originalObserver
    HTMLElement.prototype.getBoundingClientRect = originalRect
  }
})

test('TerminalText shows emptyLabel until output arrives', async () => {
  const container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)

  const render = async (term: string, emptyLabel?: string) => {
    await act(async () => {
      root?.render(<TerminalTextWithLabel term={term} emptyLabel={emptyLabel} />)
    })
  }

  await render('', '(waiting for output…)')
  expect(container.querySelector('[data-slot="terminal-empty"]')?.textContent).toBe(
    '(waiting for output…)',
  )
  expect(container.querySelector('pre')?.classList.contains('hidden')).toBe(true)

  await render('hello\r\n')
  expect(container.querySelector('[data-slot="terminal-empty"]')).toBeNull()
  expect(container.querySelector('pre')?.classList.contains('hidden')).toBe(false)
  expect(container.querySelector('pre')?.textContent).toContain('hello')
})

function TerminalTextWithLabel({
  term,
  emptyLabel,
}: {
  term: string
  emptyLabel?: string
}) {
  const handle = useRef<TerminalHandle>(null)
  const resetFeed = useTerminalFeed(handle, term, 0)

  return <TerminalText ref={handle} onReady={resetFeed} emptyLabel={emptyLabel} />
}
