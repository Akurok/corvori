import { memoryModels } from '@cv/core/memory-model'
import { normalized, project } from '@cv/sidecar/embeddingCalibration'
import { forgetInstall, installStatus, verifiedChunks } from '@cv/sidecar/embeddingInstall'
import { embeddingInput, inferenceQueue } from '@cv/sidecar/embeddings'
import { expect, test } from 'bun:test'

test('interactive and normal embedding work precedes queued rebuilds', async () => {
  const queue = inferenceQueue()
  const order: string[] = []
  const record = async (name: string) => {
    order.push(name)
  }
  await Promise.all([
    queue(2, () => record('running')),
    queue(2, () => record('rebuild')),
    queue(1, () => record('edit')),
    queue(0, () => record('search')),
  ])
  expect(order).toEqual(['running', 'search', 'edit', 'rebuild'])
})

test('reference projection preserves unit length even for identical text', () => {
  const reference = [1, 0, 0]
  expect(project(reference, [reference])).toEqual(reference)
  const result = project(normalized([2, 3, 4]), [reference])
  expect(result[0]).toBe(0)
  expect(Math.hypot(...result)).toBeCloseTo(1)
  expect(() => normalized([0, 0])).toThrow('Invalid embedding')
})

test('a late poll cannot restart a canceled download', () => {
  const id = crypto.randomUUID()
  forgetInstall(id)
  const status = installStatus({
    id,
    model: 'granite',
    revision: memoryModels.granite.revision,
    download: true,
  })
  expect(status.error).toBeDefined()
  expect(status.bytes).toBe(0)
})

test('rejects unknown revisions, oversized files and same-length corruption', async () => {
  expect(
    embeddingInput.safeParse({
      kind: 'query',
      text: 'a',
      model: 'granite',
      revision: 'other',
    }).success,
  ).toBe(false)
  const hash = 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad'
  async function verify(text: string) {
    async function* chunks() {
      yield Buffer.from(text)
    }
    const stream = verifiedChunks(chunks(), ['model', 3, hash], () => {})
    for await (const _chunk of stream) { /* consume the entire file */ }
  }
  await verify('abc')
  await expect(verify('abd')).rejects.toThrow('checksum')
  await expect(verify('abcd')).rejects.toThrow('size')
})
