/// <reference types="bun-types" />
import { nextStickyBottomState, useAtBottomSticky } from '@/hooks/scroll'
import { afterEach, describe, expect, test } from 'bun:test'
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { setupReactDom } from '~/tests/setup/dom'

setupReactDom()

const state = (
  overrides: Partial<Parameters<typeof nextStickyBottomState>[0]> = {},
) =>
  nextStickyBottomState({
    isStuck: true,
    distanceFromBottom: 0,
    unstickDistance: 160,
    autoScrolling: false,
    suspended: false,
    bottomInset: 0,
    ...overrides,
  })

describe('nextStickyBottomState', () => {
  test('ignores provisional measurements before initial positioning settles', () => {
    expect(state({ distanceFromBottom: 500, suspended: true })).toBe(true)
  })

  test('unsticks when content growth moves the bottom too far away', () => {
    expect(state({ distanceFromBottom: 160 })).toBe(false)
  })

  test('does not unstick during active autoscrolling', () => {
    expect(state({ distanceFromBottom: 500, autoScrolling: true })).toBe(true)
  })

  test('does not treat virtual-keyboard padding as user scrolling', () => {
    expect(state({ distanceFromBottom: 300, bottomInset: 300 })).toBe(true)
    expect(state({ distanceFromBottom: 460, bottomInset: 300 })).toBe(false)
  })

  test('does not reveal an already hidden composer during autoscrolling', () => {
    expect(
      state({
        isStuck: false,
        distanceFromBottom: 500,
        autoScrolling: true,
      }),
    ).toBe(false)
  })

  test('resticks once the viewport reaches the bottom', () => {
    expect(state({ isStuck: false, distanceFromBottom: 19 })).toBe(true)
  })
})

describe('useAtBottomSticky', () => {
  let container: HTMLDivElement | undefined
  let root: Root | undefined

  afterEach(() => {
    act(() => root?.unmount())
    container?.remove()
    root = undefined
    container = undefined
  })

  test('does not re-render callers on scroll events that keep sticky state unchanged', () => {
    let renders = 0
    let latestIsAtBottom = true
    let onScroll: ((e?: Event) => void) | undefined

    function Harness() {
      renders++
      const sticky = useAtBottomSticky(undefined, { unstickDistance: 160 })
      latestIsAtBottom = sticky.isAtBottom
      onScroll = sticky.onScroll
      return null
    }

    container = document.body.appendChild(document.createElement('div'))
    root = createRoot(container)
    act(() => root?.render(createElement(Harness)))
    expect(renders).toBe(1)
    expect(latestIsAtBottom).toBe(true)

    const target = document.createElement('div')
    let scrollTop = 1200
    Object.defineProperties(target, {
      scrollHeight: { value: 2000 },
      clientHeight: { value: 800 },
      scrollTop: { get: () => scrollTop },
    })

    const fireScroll = (nextTop: number) => {
      scrollTop = nextTop
      const event = { currentTarget: target } as unknown as Event
      act(() => onScroll?.(event))
    }

    // Scrolling within the unstick distance must not re-render
    fireScroll(1180)
    fireScroll(1120)
    fireScroll(1060)
    expect(latestIsAtBottom).toBe(true)
    expect(renders).toBe(1)

    // Crossing the unstick threshold triggers one re-render
    fireScroll(1000)
    expect(latestIsAtBottom).toBe(false)
    expect(renders).toBe(2)

    // Scrolling further away must not re-render while unstuck
    fireScroll(800)
    fireScroll(500)
    expect(latestIsAtBottom).toBe(false)
    expect(renders).toBe(2)

    // Returning near bottom triggers one re-render to restick
    fireScroll(1190)
    expect(latestIsAtBottom).toBe(true)
    expect(renders).toBe(3)
  })
})
