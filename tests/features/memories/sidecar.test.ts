import { memoryModels } from '@cv/core/memory-model'
import { normalized, project, referenceDirections } from '@cv/sidecar/embeddingCalibration'
import { forgetInstall, installStatus, verifiedChunks } from '@cv/sidecar/embeddingInstall'
import { createEmbeddingService, EmbeddingCache, embeddingInput, inferenceQueue } from '@cv/sidecar/embeddings'
import { expect, test } from 'bun:test'
import { rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { createTempDirectory } from '~/tests/helpers/temp-directory'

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

test('EmbeddingCache enforces LRU eviction, defensive copies, and per-model clearing', () => {
  const cache = new EmbeddingCache(2)
  cache.set('granite:rev:query:a', [1, 0])
  cache.set('harrier:rev:query:b', [0, 1])

  // Refresh granite entry so harrier becomes least-recently used.
  const hit = cache.get('granite:rev:query:a')
  expect(hit).toEqual([1, 0])
  hit![0] = 99
  expect(cache.get('granite:rev:query:a')).toEqual([1, 0])

  cache.set('granite:rev:query:c', [0.5, 0.5])
  expect(cache.get('harrier:rev:query:b')).toBeUndefined()
  expect(cache.size).toBe(2)

  cache.clearModel('granite')
  expect(cache.size).toBe(0)
})

test('referenceDirections stops calibration when checkAborted throws', async () => {
  let calls = 0
  await expect(
    referenceDirections(
      async () => {
        calls += 1
        return calls === 1 ? [1, 0, 0] : [0, 1, 0]
      },
      () => {
        if (calls >= 2) throw new Error('aborted')
      },
    ),
  ).rejects.toThrow('aborted')
  expect(calls).toBe(2)
})

test('embedding service offloads to worker, caches hits, warms via checkBundle, and honors abort/release', async () => {
  const dir = await createTempDirectory('embedding-worker-')
  const workerPath = join(dir, 'mock-worker.ts')
  const modelRoot = join(dir, 'granite-root')
  await writeFile(
    workerPath,
    `import { parentPort, workerData } from 'node:worker_threads'
const cancelSlot = workerData?.cancelBuffer ? new Int32Array(workerData.cancelBuffer) : undefined
const cancelled = new Set<number>()
const loaded = new Map<string, number>()
let loads = 0
let embeds = 0

function isCancelled(id: number) {
  return cancelled.has(id) || (cancelSlot ? Atomics.load(cancelSlot, 0) === id : false)
}

let queue = Promise.resolve()
parentPort?.on('message', (msg) => {
  if (msg.type === 'cancel') {
    cancelled.add(msg.id)
    return
  }
  queue = queue.then(async () => {
    try {
      if (msg.type === 'release') {
        loaded.delete(msg.model)
        parentPort?.postMessage({ type: 'reply', id: msg.id, ok: true })
        return
      }
      if (msg.type === 'check') {
        if (!loaded.has(msg.model)) {
          loads += 1
          if (msg.retain) loaded.set(msg.model, loads)
        }
        parentPort?.postMessage({ type: 'reply', id: msg.id, ok: true })
        return
      }
      if (msg.type === 'embed') {
        if (msg.text === 'slow') {
          for (let i = 0; i < 40; i += 1) {
            if (isCancelled(msg.id)) {
              parentPort?.postMessage({ type: 'reply', id: msg.id, ok: false, error: 'aborted', aborted: true })
              return
            }
            await new Promise((r) => setTimeout(r, 10))
          }
        }
        if (!loaded.has(msg.model)) {
          loads += 1
          loaded.set(msg.model, loads)
        }
        embeds += 1
        parentPort?.postMessage({ type: 'reply', id: msg.id, ok: true, vector: [loads, embeds] })
      }
    } finally {
      cancelled.delete(msg.id)
    }
  })
})
`,
  )

  const service = createEmbeddingService({
    workerUrl: pathToFileURL(workerPath),
    resolveModelPath: () => modelRoot,
  })
  const revision = memoryModels.granite.revision
  try {
    // checkBundle against the active root warms the encoder inside the worker.
    await service.checkBundle('granite', modelRoot, new AbortController().signal)

    // First embed reuses the warmed encoder (loads === 1, embeds === 1).
    const first = await service.embed({
      model: 'granite',
      revision,
      kind: 'query',
      text: 'hello',
    })
    expect(first).toEqual([1, 1])

    // Identical embed returns from LRU cache without hitting the worker.
    const cached = await service.embed({
      model: 'granite',
      revision,
      kind: 'query',
      text: 'hello',
    })
    expect(cached).toEqual([1, 1])

    // Release clears both LRU cache and worker encoder, forcing a fresh load.
    await service.release('granite')
    const afterRelease = await service.embed({
      model: 'granite',
      revision,
      kind: 'query',
      text: 'hello',
    })
    expect(afterRelease).toEqual([2, 2])

    // Abort cancels an in-flight worker call promptly.
    const abort = new AbortController()
    const slow = service.embed(
      { model: 'granite', revision, kind: 'query', text: 'slow' },
      abort.signal,
    )
    setTimeout(() => abort.abort(new Error('cancelled')), 25)
    await expect(slow).rejects.toThrow('cancelled')
  } finally {
    await service.shutdown()
    await rm(dir, { force: true, recursive: true })
  }
})
