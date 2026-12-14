import { advanceWorkDescriptions, startWorkDescriptions, type WorkDescription, workDescriptionDelay } from '@/lib/chat/work-description'
import { expect, test } from 'bun:test'

const source = { messageId: 'live', firstSegment: 1 }

function description(id: string, text = id): WorkDescription {
  return {
    id,
    text,
    messageId: source.messageId,
    segmentIndex: 1,
    kind: id.startsWith('e') ? 'exec' : 'shell',
  }
}

for (
  const [ids, next, remaining] of [
    [['s1', 's2'], 's1', ['s2']],
    [['s1', 'e1'], 'e1', []],
    [['e1', 'e2'], 'e1', ['e2']],
    [['s1', 's2', 's3'], 's2', ['s3']],
    [['e1', 's1', 'e2', 's2'], 'e2', ['s2']],
    [['s1', 's2', 's3', 's4', 's5', 's6'], 's5', ['s6']],
  ] as const
) {
  test(`advances through ${ids.join(', ')} to ${next}`, () => {
    const shown = description('start')
    const descriptions = [shown, ...ids.map((id) => description(id))]
    const initial = startWorkDescriptions([shown], 0)
    const result = advanceWorkDescriptions(initial, descriptions, source, 1500)
    expect(result.selected?.id).toBe(next)
    expect(result.pending.map(({ id }) => id)).toEqual([...remaining])
  })
}

test('uses the selected source deadline across new arrivals and advances immediately after idle', () => {
  const first = description('e1')
  const shell = description('s1')
  const last = description('s2')
  const initial = startWorkDescriptions([first], 0)
  const queued = advanceWorkDescriptions(initial, [first, shell], source, 500)
  const updated = advanceWorkDescriptions(queued, [first, shell, last], source, 1999)
  expect(workDescriptionDelay(updated, 1999)).toBe(1)
  const next = advanceWorkDescriptions(updated, [first, shell, last], source, 2000)
  expect(next.selected).toBe(shell)
  expect(workDescriptionDelay(next, 2000)).toBe(1500)
  const settled = advanceWorkDescriptions(next, [first, shell, last], source, 3500)
  expect(settled.selected).toBe(last)
  expect(workDescriptionDelay(settled, 3500)).toBeUndefined()
  const arrived = description('s3')
  const afterIdle = advanceWorkDescriptions(settled, [arrived], source, 6000)
  expect(afterIdle.selected).toBe(arrived)
})

test('remounts at the latest call and skips old segments, repeated calls and duplicate labels', () => {
  const latest = description('s2', 'Check results')
  const initial = startWorkDescriptions([description('e1'), latest], 0)
  expect(initial.selected).toBe(latest)
  const descriptions = [
    { ...description('old'), segmentIndex: 0 },
    { ...latest, text: 'Updated input' },
    description('s3', 'Check results'),
    description('s4', 'Read output'),
  ]
  const next = advanceWorkDescriptions(initial, descriptions, source, 1500)
  expect(next.selected?.id).toBe('s4')
  expect(next.pending).toEqual([])

  const empty = startWorkDescriptions([], 0)
  const prepended = advanceWorkDescriptions(empty, descriptions.slice(0, 1), source, 0)
  expect(prepended.selected).toBeUndefined()
})

test('prioritizes an earlier exec call whose description becomes available while a shell is pending', () => {
  const shown = description('start')
  const exec = description('exec')
  const shell = description('shell')
  const initial = startWorkDescriptions([shown], 0)
  const queued = advanceWorkDescriptions(initial, [shown, shell], source, 500)
  const next = advanceWorkDescriptions(queued, [shown, exec, shell], source, 1500)
  expect(next.selected).toBe(exec)
  expect(next.pending).toEqual([shell])
})
