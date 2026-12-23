import { useRequestLogSnapshot } from '@/hooks/chat/request-log'
import { afterEach, expect, test } from 'bun:test'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { setupDom } from '~/tests/setup/dom'

setupDom()
const previousActEnvironment = (globalThis as Record<string, unknown>)
  .IS_REACT_ACT_ENVIRONMENT
let root: Root | undefined
afterEach(() => {
  act(() => root?.unmount())
  root = undefined
  ;(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT =
    previousActEnvironment
})

test('keeps the request log URL in the same snapshot until reopened', () => {
  ;(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true
  const container = document.createElement('div')
  root = createRoot(container)
  const first = { logUrl: 'first' }
  const next = { logUrl: 'next' }
  function Probe({
    value,
    open,
  }: {
    value: typeof first | undefined
    open: boolean
  }) {
    const snapshot = useRequestLogSnapshot(value, open)
    return <output>{snapshot ? snapshot.logUrl : 'waiting'}</output>
  }
  act(() => root?.render(<Probe value={undefined} open />))
  expect(container.textContent).toBe('waiting')
  act(() => root?.render(<Probe value={first} open />))
  expect(container.textContent).toBe('first')
  act(() => root?.render(<Probe value={next} open />))
  expect(container.textContent).toBe('first')
  act(() => root?.render(<Probe value={next} open={false} />))
  act(() => root?.render(<Probe value={next} open />))
  expect(container.textContent).toBe('next')
})
