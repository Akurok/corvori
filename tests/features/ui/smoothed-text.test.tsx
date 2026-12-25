import { FadingText } from '@/components/ui/fading-text'
import { useSmoothedText } from '@/hooks/chat/smoothed-text'
import { isInCodeBlock, splitAtLastBlock } from '@/lib/markdown/helpers'
import { describe, expect, spyOn, test } from 'bun:test'
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { setupReactDom } from '~/tests/setup/dom'

setupReactDom()

function Harness({ text, live }: { text: string; live: boolean }) {
  const display = useSmoothedText(text, live)
  return <FadingText {...display} />
}

test('animates each batch and fully reveals a short update during silence', () => {
  let nextId = 0
  const frames = new Map<number, FrameRequestCallback>()
  const request = spyOn(globalThis, 'requestAnimationFrame').mockImplementation(
    (callback) => {
      frames.set(++nextId, callback)
      return nextId
    },
  )
  const cancel = spyOn(globalThis, 'cancelAnimationFrame').mockImplementation(
    (id) => {
      frames.delete(id)
    },
  )
  const host = document.createElement('div')
  const root = createRoot(host)
  const render = (text: string, live = true) =>
    act(() => root.render(<Harness text={text} live={live} />))
  const advance = (ms: number) => {
    const pending = [...frames.values()]
    frames.clear()
    act(() => pending.forEach((frame) => frame(performance.now() + ms)))
  }

  try {
    render('')
    render('Hi')
    advance(16)
    expect(host.textContent).toBe('H')
    const first = host.firstElementChild
    expect(first?.textContent).toBe('H')
    advance(60)
    expect(host.textContent).toBe('Hi')
    expect(host.firstElementChild).toBe(first)
    expect(frames.size).toBe(0)

    const text = 'Hi there, here is a longer batch.'
    render(text)
    advance(90)
    expect(host.textContent?.length).toBeGreaterThan(2)
    expect(host.textContent?.length).toBeLessThan(text.length)
    render(text, false)
    expect(host.textContent?.length).toBeLessThan(text.length)
    advance(500)
    expect(host.textContent).toBe(text)
    expect(frames.size).toBe(0)
    render(text + ' Edited.', false)
    expect(host.textContent).toBe(text + ' Edited.')
    expect(host.childElementCount).toBe(0)
  } finally {
    act(() => root.unmount())
    request.mockRestore()
    cancel.mockRestore()
  }
})

describe('splitAtLastBlock and isInCodeBlock', () => {
  test('tracks fence parity without regex allocations', () => {
    expect(isInCodeBlock('')).toBe(false)
    expect(isInCodeBlock('```ts\nconst x = 1')).toBe(true)
    expect(isInCodeBlock('```ts\nconst x = 1\n```')).toBe(false)
    expect(isInCodeBlock('````')).toBe(true)
    expect(isInCodeBlock('``````')).toBe(false)
  })

  test('splits at the last paragraph break outside fenced code blocks', () => {
    expect(splitAtLastBlock('single paragraph')).toEqual(['', 'single paragraph'])
    expect(splitAtLastBlock('first\n\nsecond')).toEqual(['first\n\n', 'second'])
    expect(splitAtLastBlock('intro\n\n```ts\na\n\nb\n\nc')).toEqual([
      'intro\n\n',
      '```ts\na\n\nb\n\nc',
    ])
    expect(splitAtLastBlock('```ts\na\n\nb')).toEqual(['', '```ts\na\n\nb'])
    expect(splitAtLastBlock('a\n\n```ts\n1\n\n2\n```\n```js\n3\n\n4')).toEqual([
      'a\n\n',
      '```ts\n1\n\n2\n```\n```js\n3\n\n4',
    ])
    expect(
      splitAtLastBlock('a\n\n```ts\n1\n\n2\n```\n\nmiddle\n\n```js\n3\n\n4'),
    ).toEqual(['a\n\n```ts\n1\n\n2\n```\n\nmiddle\n\n', '```js\n3\n\n4'])
    expect(splitAtLastBlock('```ts\n1\n```\n\nafter')).toEqual([
      '```ts\n1\n```\n\n',
      'after',
    ])
  })
})
