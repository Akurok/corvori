import { ElementScrollTarget } from '@/lib/scroll-target'
import { Scroller } from '@/lib/scroller'
import { afterEach, beforeEach, describe, expect, spyOn, test } from 'bun:test'
import { setupDom } from '~/tests/setup/dom'

setupDom()

let scroller: Scroller
let content: HTMLDivElement
let scrollHeight: number
let mutate: () => void
let resize: () => void
let intersect: () => void
let scrollFrame: FrameRequestCallback | null
let restore: () => void

function mockContentObservers() {
  const originalMutation = globalThis.MutationObserver
  const originalResize = globalThis.ResizeObserver
  globalThis.MutationObserver = class {
    constructor(callback: MutationCallback) {
      mutate = () => callback([], this)
    }
    observe() {}
    disconnect() {}
    takeRecords = () => []
  }
  globalThis.ResizeObserver = class {
    constructor(callback: ResizeObserverCallback) {
      resize = () => callback([], this)
    }
    observe() {}
    unobserve() {}
    disconnect() {}
  }
  return () => {
    globalThis.MutationObserver = originalMutation
    globalThis.ResizeObserver = originalResize
  }
}

function mockIntersectionObserver() {
  const original = globalThis.IntersectionObserver
  globalThis.IntersectionObserver = class {
    constructor(callback: IntersectionObserverCallback) {
      intersect = () =>
        callback([{ isIntersecting: true } as IntersectionObserverEntry], this)
    }
    observe() {}
    unobserve() {}
    disconnect() {}
    takeRecords = () => []
    root = null
    rootMargin = ''
    scrollMargin = ''
    thresholds = [0]
  }
  return () => {
    globalThis.IntersectionObserver = original
  }
}

function mockScrollObservers() {
  const restoreContent = mockContentObservers()
  const restoreIntersection = mockIntersectionObserver()
  const animation = spyOn(
    globalThis,
    'requestAnimationFrame',
  ).mockImplementation((callback) => {
    scrollFrame = callback
    return 1
  })
  const cancel = spyOn(globalThis, 'cancelAnimationFrame').mockImplementation(
    () => {
      scrollFrame = null
    },
  )
  return () => {
    restoreContent()
    restoreIntersection()
    animation.mockRestore()
    cancel.mockRestore()
  }
}

beforeEach(async () => {
  content = document.createElement('div')
  scrollHeight = 2000
  Object.defineProperties(content, {
    scrollHeight: { get: () => scrollHeight },
    clientHeight: { value: 800 },
  })
  restore = mockScrollObservers()
  scroller = new Scroller({ bottomInset: 200 })
  scroller.setElements(
    new ElementScrollTarget(content),
    content,
    document.createElement('div'),
  )
  scroller.setReady(true)
  await Promise.resolve()
})

afterEach(() => {
  scroller.dispose()
  restore()
})

describe('streaming scroll holds', () => {
  test.each(['mutation', 'resize'] as const)(
    'expanding thinking and scrolling stays put on the next %s before sentinel observation',
    (event) => {
      scroller.holdPosition()
      scroller.shiftInProgress = true
      scrollHeight += 1000
      scroller.shiftInProgress = false
      content.dispatchEvent(new WheelEvent('wheel', { deltaY: -100 }))
      content.scrollTop = 900
      scrollHeight += 20
      if (event === 'mutation') mutate()
      else resize()
      expect(content.scrollTop).toBe(900)
      expect(scroller.autoScrolling).toBe(false)
    },
  )

  test('scrolling up before sentinel observation cancels the initial snap', () => {
    content.dispatchEvent(new WheelEvent('wheel', { deltaY: -100 }))
    content.scrollTop = 900
    scrollHeight += 20
    mutate()
    expect(content.scrollTop).toBe(900)
  })

  test('holding after sentinel observation still blocks streamed growth', async () => {
    intersect()
    await Promise.resolve()
    scroller.holdPosition()
    content.scrollTop = 900
    scrollHeight += 20
    mutate()
    expect(content.scrollTop).toBe(900)
    expect(scroller.autoScrolling).toBe(false)
  })
})

describe('following streamed output', () => {
  test('anchors the bottom while following through a transcript expansion', async () => {
    scroller.keepFollowingOnLayout = true
    intersect()
    await Promise.resolve()

    const trigger = document.createElement('button')
    trigger.setAttribute('aria-expanded', 'false')
    content.append(trigger)
    trigger.addEventListener('click', () => scroller.holdLayoutPosition())
    scrollHeight += 120
    trigger.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }))
    window.dispatchEvent(new PointerEvent('pointerup'))
    trigger.click()
    scrollHeight += 240
    resize()
    expect(content.scrollTop).toBe(1560)
    expect(scroller.coordinator.kind).toBe('follow')
  })

  test('holds the top for reading when requested during follow', async () => {
    scroller.keepFollowingOnLayout = true
    intersect()
    await Promise.resolve()

    scroller.holdLayoutPosition('top')
    scrollHeight += 240
    resize()

    expect(content.scrollTop).toBe(1200)
    expect(scroller.autoScrolling).toBe(false)
  })

  test('compensates shrink remeasurement until the user scrolls away', async () => {
    intersect()
    await Promise.resolve()

    scrollHeight -= 200
    content.scrollTop = 1000
    resize()
    scrollHeight += 160
    resize()
    expect(content.scrollTop).toBe(1160)

    content.dispatchEvent(new WheelEvent('wheel', { deltaY: -100 }))
    content.scrollTop = 1060
    scrollHeight += 80
    resize()
    expect(content.scrollTop).toBe(1060)
    expect(scroller.autoScrolling).toBe(false)
  })

  test('keeps following after an extra downward wheel event at the bottom', async () => {
    scroller.setImmediate(true)
    intersect()
    await Promise.resolve()

    content.dispatchEvent(new WheelEvent('wheel', { deltaY: -300 }))
    content.scrollTop = 900
    content.dispatchEvent(new Event('scroll'))
    expect(scroller.autoScrolling).toBe(false)

    content.dispatchEvent(new WheelEvent('wheel', { deltaY: 300 }))
    content.scrollTop = 1200
    content.dispatchEvent(new Event('scroll'))
    expect(scroller.autoScrolling).toBe(true)

    content.dispatchEvent(new WheelEvent('wheel', { deltaY: 100 }))
    scrollHeight += 240
    resize()
    scrollFrame?.(performance.now())

    expect(scroller.autoScrolling).toBe(true)
    expect(content.scrollTop).toBe(1440)
  })

  test('resumes paused follow on downward wheel input at the bottom without movement', () => {
    scroller.holdPosition()
    content.dispatchEvent(new WheelEvent('wheel', { deltaY: 100 }))
    expect(scroller.autoScrolling).toBe(true)
  })

  test('keeps follow paused during a reveal near the bottom', () => {
    content.scrollTop = 1000
    content.dispatchEvent(new Event('scroll'))
    scroller.holdPosition()

    content.scrollTop = 1150
    content.dispatchEvent(new Event('scroll'))
    expect(scroller.autoScrolling).toBe(false)

    content.dispatchEvent(new WheelEvent('wheel', { deltaY: 100 }))
    content.scrollTop = 1200
    content.dispatchEvent(new Event('scroll'))
    expect(scroller.autoScrolling).toBe(true)
  })
})

describe('pagination scroll holds', () => {
  test.each(['sentinel', 'movement', 'queued-follow'] as const)(
    'does not replace pagination ownership when triggered by %s',
    async (trigger) => {
      if (trigger === 'queued-follow') scroller.unlockScroll(true)
      scroller.shiftInProgress = true
      const current = scroller.coordinator.checkpoint()

      if (trigger === 'sentinel') intersect()
      if (trigger === 'movement') {
        content.scrollTop = 1100
        content.dispatchEvent(new Event('scroll'))
        content.scrollTop = 1200
        content.dispatchEvent(new Event('scroll'))
      }
      await Promise.resolve()

      expect(scroller.autoScrolling).toBe(false)
      expect(current()).toBe(true)
      expect(content.scrollTop).toBe(1200)
    },
  )
})

describe('collapsing layout ownership', () => {
  test('a user toggle supersedes an in-progress scroll restore', () => {
    const restore = scroller.coordinator.begin('restore')!
    scroller.holdLayoutPosition()

    expect(restore.isCurrent()).toBe(false)
    expect(scroller.coordinator.kind).toBe('layout')
    expect(content.style.overflowAnchor).toBe('none')
  })

  test('restores the offset after temporary shrinkage and releases on user input', () => {
    scroller.keepFollowingOnLayout = true
    content.scrollTop = 1000
    scroller.holdLayoutPosition()
    expect(scroller.coordinator.kind).toBe('layout')
    expect(content.style.overflowAnchor).toBe('none')

    scrollHeight = 700
    content.scrollTop = 0
    resize()
    expect(content.scrollTop).toBe(0)

    scrollHeight = 2000
    mutate()
    expect(content.scrollTop).toBe(1000)

    content.dispatchEvent(new WheelEvent('wheel', { deltaY: -100 }))
    content.scrollTop = 900
    scrollHeight += 200
    resize()
    expect(content.scrollTop).toBe(900)
    expect(scroller.coordinator.kind).toBeNull()
    expect(content.style.overflowAnchor).toBe('')
  })

  test('holds the bottom through growth, a second toggle, and shrinkage', () => {
    scroller.holdLayoutPosition()
    scrollHeight += 200
    scroller.holdLayoutPosition()
    resize()
    expect(content.scrollTop).toBe(1400)

    scrollHeight -= 100
    mutate()
    expect(content.scrollTop).toBe(1300)

    content.dispatchEvent(new WheelEvent('wheel', { deltaY: -100 }))
    content.scrollTop = 1100
    scrollHeight += 200
    resize()
    expect(content.scrollTop).toBe(1100)
    expect(scroller.coordinator.kind).toBeNull()
  })

  test('supports holding the top at the bottom for inline editing', () => {
    scroller.holdLayoutPosition('top')
    scrollHeight += 200
    resize()
    expect(content.scrollTop).toBe(1200)
  })
})

describe('bottom navigation ownership', () => {
  test.each(['mutation', 'resize'] as const)(
    'compensates late content growth before the next frame on %s',
    (event) => {
      scroller.coordinator.begin('navigate', { exclusive: true })
      scroller.scrollToBottom(true)
      scrollHeight += 320
      if (event === 'mutation') mutate()
      else resize()
      expect(content.scrollTop).toBe(1520)
      expect(scroller.coordinator.exclusive).toBe(true)
    },
  )

  test.each([true, false])(
    'keeps anchoring disabled throughout immediate navigation when follow is %s',
    (enabled) => {
      scroller.enabled = enabled
      const operation = scroller.coordinator.begin('navigate', {
        exclusive: true,
      })!
      scroller.scrollToBottom(true)
      expect(content.scrollTop).toBe(1200)
      expect(content.style.overflowAnchor).toBe('none')

      scrollHeight += 200
      scroller.scrollToBottom(true)
      expect(content.scrollTop).toBe(1400)
      expect(scroller.coordinator.exclusive).toBe(true)

      operation.finish()
      scroller.unlockScroll(true)
      expect(scroller.coordinator.exclusive).toBe(false)
    },
  )

  test.each([-100, 100])(
    'wheel input (%d) releases exclusive navigation and browser anchoring',
    (deltaY) => {
      const operation = scroller.coordinator.begin('navigate', {
        exclusive: true,
      })!
      scroller.scrollToBottom(true)
      content.dispatchEvent(new WheelEvent('wheel', { deltaY }))
      expect(operation.isCurrent()).toBe(false)
      expect(scroller.coordinator.exclusive).toBe(false)
      expect(content.style.overflowAnchor).toBe('')
      expect(scroller.autoScrolling).toBe(false)
    },
  )
})

describe('keyboard bottom compensation', () => {
  test.each([true, false])(
    'keeps the tail visible when follow is %s',
    (enabled) => {
      scroller.enabled = enabled
      scrollHeight += 300
      scroller.setBottomInset(500)
      expect(content.scrollTop).toBe(1500)
    },
  )

  test('preserves a position earlier in history', () => {
    content.scrollTop = 600
    scrollHeight += 300
    scroller.setBottomInset(500)
    expect(content.scrollTop).toBe(600)
  })

  test('does not compensate twice when the browser already scrolled', () => {
    scrollHeight += 300
    content.scrollTop = 1500
    scroller.setBottomInset(500)
    expect(content.scrollTop).toBe(1500)
  })

  test('honors an explicit hold near the bottom', () => {
    scroller.holdPosition()
    scrollHeight += 300
    scroller.setBottomInset(500)
    expect(content.scrollTop).toBe(1200)
  })
})
