import { blockText, CHUNK_BYTES, chunkBlocks, chunkWindow, describeBlocks, encoder, mergeBlocks, paragraph } from '@cv/core/documents'
import { expect, test } from 'bun:test'

test('an uninterrupted 100k-word manuscript loads bounded chunks with adjacent context', () => {
  const prose = 'She crossed the quiet harbor and paused by the gate. '
  const blocks = Array.from({ length: 5000 }, () => paragraph(prose.repeat(2)))
  const chunks = chunkBlocks(blocks)
  expect(chunks.length).toBeGreaterThan(7)
  const heights = chunks.map(group => {
    expect(encoder.encode(JSON.stringify(group)).length).toBeLessThanOrEqual(CHUNK_BYTES)
    return group.length * 84
  })
  expect(chunks.reduce((count, group) => count + describeBlocks(group).words, 0)).toEqual(
    100000,
  )
  const { start, end } = chunkWindow(heights, 210000, 900)
  expect(start).toBeGreaterThan(0)
  expect(end - start).toBeLessThanOrEqual(4)
  expect(chunks.flat()).toEqual(blocks)
})

test('rebase concurrent edits, insertions, movements and reject conflicting text or deletion', () => {
  const a = paragraph('hello world')
  const b = paragraph('second')
  const c = paragraph('new')
  const local = paragraph('hello new world', a.attrs!.uid)
  const remote = paragraph('hello world!', a.attrs!.uid)
  const merged = mergeBlocks([a, b], [b, local], [remote, c, b])
  expect(merged?.map(blockText)).toEqual(['second', 'hello new world!', 'new'])
  expect(mergeBlocks([a, b], [b], [remote, b])).toBeUndefined()
  expect(
    mergeBlocks([a], [paragraph('goodbye', a.attrs!.uid)], [
      paragraph('xyz', a.attrs!.uid),
    ]),
  ).toBeUndefined()
})
