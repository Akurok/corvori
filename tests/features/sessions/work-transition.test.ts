import type { MessageRow } from '@/lib/chat/rows'
import { indexWorkRows, projectWorkRows } from '@/lib/chat/work-rows'
import {
  WORK_TRANSITION_MS,
  createWorkExpansionStore,
} from '@/lib/chat/work-state'
import { expect, test } from 'bun:test'

const rows: Extract<MessageRow, { kind: 'group' }>[] = [
  {
    kind: 'group',
    key: 'tool',
    messageId: 'm',
    segmentIndex: 0,
    groupIndex: 0,
    workId: 'work',
  },
]

function project(store: ReturnType<typeof createWorkExpansionStore>) {
  return projectWorkRows(rows, {
    open: store.getSnapshot(),
    transitions: store.getTransitions(),
    jobs: [],
    getMessage: () => null,
    getMetadata: () => undefined,
  })
}

test('retains original rows until the virtualizer finishes closing', () => {
  const store = createWorkExpansionStore()
  store.setOpen('work', true)
  store.setOpen('work', false, new Set(['tool']))
  expect(store.getSnapshot().has('work')).toBe(false)
  expect(project(store)[0]).toBe(rows[0])
  const closing = store.getTransitions().get('work')!
  expect(closing.phase).toBe('closing')
  store.finishClosing('work', closing)
  expect(project(store)).toEqual([])
  expect(store.getTransitions().size).toBe(0)
})

test('a delayed close cannot remove work after reopening or during a later close', () => {
  const store = createWorkExpansionStore()
  store.setOpen('work', true)
  store.setOpen('work', false, new Set(['tool']))
  const firstClose = store.getTransitions().get('work')!
  store.setOpen('work', true, new Set(['tool']))
  store.finishClosing('work', firstClose)
  expect(project(store)[0]).toBe(rows[0])
  expect(store.getTransitions().get('work')?.phase).toBe('opening')
  store.setOpen('work', false, new Set(['tool']))
  const secondClose = store.getTransitions().get('work')!
  store.finishClosing('work', firstClose)
  expect(project(store)[0]).toBe(rows[0])
  store.finishClosing('work', secondClose)
  expect(project(store)).toEqual([])
  expect(store.getTransitions().size).toBe(0)
})

test('nonanimated changes remove rows immediately and cancel a pending animation', () => {
  const store = createWorkExpansionStore()
  store.setOpen('work', true, new Set())
  store.setOpen('work', false)
  expect(project(store)).toEqual([])
  expect(store.getTransitions().size).toBe(0)
})

test('closing does not mount offscreen work rows', () => {
  const store = createWorkExpansionStore()
  store.setOpen('work', true)
  store.setOpen('work', false, new Set())
  expect(project(store)).toEqual([])
  expect(store.getTransitions().size).toBe(0)
  store.setOpen('work', true)
})

test('mounts children before revealing them without changing their row identities', async () => {
  const store = createWorkExpansionStore()
  store.setOpen('work', true, new Set())
  const preparing = store.getTransitions().get('work')!
  expect(preparing.phase).toBe('preparing')
  expect(project(store)[0]).toBe(rows[0])
  store.startOpening('work', preparing)
  expect(store.getTransitions().get('work')?.phase).toBe('opening')
  expect(project(store)[0]).toBe(rows[0])
  await Bun.sleep(WORK_TRANSITION_MS + 50)
  expect(store.getTransitions().size).toBe(0)
  expect(project(store)[0]).toBe(rows[0])
})

test('a delayed preparation callback cannot reopen canceled work', () => {
  const store = createWorkExpansionStore()
  store.setOpen('work', true, new Set())
  const preparing = store.getTransitions().get('work')!
  store.setOpen('work', false, new Set(['tool']))
  store.startOpening('work', preparing)
  expect(project(store)).toEqual([])
  expect(store.getTransitions().size).toBe(0)
})

test('projects only the opening prefix until the visible reveal finishes', () => {
  const store = createWorkExpansionStore()
  const footer = { kind: 'footer', messageId: 'm', key: 'footer' } as const
  const tail = { ...rows[0]!, key: 'tail', messageId: 'later' }
  const index = indexWorkRows([rows[0]!, footer, tail])
  const project = () =>
    index.project(
      store.getSnapshot(),
      store.getProjection(),
      new Map(),
    )

  store.setOpen('work', true, new Set(), { pixels: 36, edge: 'start' })
  const preparing = store.getProjection()
  expect(project()).toEqual([rows[0], footer])
  store.startOpening('work', preparing.get('work')!)
  expect(store.getProjection()).toBe(preparing)
  expect(project()).toEqual([rows[0], footer])

  store.finishOpening('work', store.getTransitions().get('work')!)
  expect(project()).toEqual([rows[0], footer, tail])
  expect(project()[0]).toBe(rows[0]!)
})

test('cancels a staged handoff when work closes and bypasses staging on seek', () => {
  const store = createWorkExpansionStore()
  store.setOpen('work', true, new Set(), { pixels: 36, edge: 'end' })
  store.startOpening('work', store.getProjection().get('work')!)
  const stale = store.getTransitions().get('work')!
  store.setOpen('work', false)
  expect(store.getSnapshot().has('work')).toBe(false)
  expect(store.getProjection().size).toBe(0)

  store.setOpen('work', true, new Set(), { pixels: 36, edge: 'start' })
  const reopened = store.getProjection()
  store.finishOpening('work', stale)
  expect(store.getProjection()).toBe(reopened)
  store.setOpen('work', true)
  expect(store.getSnapshot().has('work')).toBe(true)
  expect(store.getProjection().size).toBe(0)
})

test('budgets tall grouped details from either edge of a work summary', () => {
  const tall = { ...rows[0]!, key: 'tall', estimatedWorkDetailHeight: 160 }
  const first = { ...rows[0]!, key: 'first' }
  const last = { ...rows[0]!, key: 'last' }
  const index = indexWorkRows([first, tall, last])

  for (const edge of ['start', 'end'] as const) {
    const store = createWorkExpansionStore()
    store.setOpen('work', true, new Set(), { pixels: 108, edge })
    const projected = index.project(
      store.getSnapshot(),
      store.getProjection(),
      new Map(),
    )
    expect(projected).toEqual(edge === 'start' ? [first, tall] : [tall, last])
  }
})

test('reversing a close keeps mounted details in a staged opening', () => {
  const store = createWorkExpansionStore()
  const middle = { ...rows[0]!, key: 'middle' }
  const tail = { ...rows[0]!, key: 'tail' }
  const index = indexWorkRows([rows[0]!, middle, tail])
  const mounted = new Set([tail.key])
  store.setOpen('work', true)
  store.setOpen('work', false, mounted)
  const closing = store.getTransitions().get('work')!
  store.setOpen('work', true, mounted, { pixels: 36, edge: 'start' })
  store.finishClosing('work', closing)

  const projected = index.project(
    store.getSnapshot(),
    store.getProjection(),
    new Map(),
  )
  expect(projected).toEqual([rows[0], tail])
  expect(store.getTransitions().get('work')?.phase).toBe('opening')
  store.setOpen('work', true)
})
