import { MEMORY_QUERY_LIMIT, memoryModels, type ModelId, modelIds } from '@cv/core/memory-model'
import { existsSync } from 'node:fs'
import { resolve } from 'node:path'
import { Worker } from 'node:worker_threads'
import { z } from 'zod'

import type { EmbeddingWorkerReply, EmbeddingWorkerRequest } from './embedding-worker'

const MAX_EMBEDDING_CACHE_ENTRIES = 256

export const modelInput = z.object({
  model: z.enum(modelIds),
  revision: z.string(),
}).refine(({ model, revision }) => memoryModels[model].revision === revision)

export const embeddingInput = modelInput.safeExtend({
  kind: z.enum(['query', 'passage']),
  background: z.boolean().optional(),
  text: z.string().trim().min(1).max(MEMORY_QUERY_LIMIT),
})

type Input = z.infer<typeof embeddingInput>

export function modelPath(model: ModelId) {
  return resolve(
    process.env.CHAT_DATA_DIR ?? '.data',
    'models',
    memoryModels[model].revision,
  )
}

/** Bounded LRU cache for projected embedding vectors keyed by model and text. */
export class EmbeddingCache {
  private readonly entries = new Map<string, number[]>()

  constructor(private readonly maxEntries = MAX_EMBEDDING_CACHE_ENTRIES) {}

  get(key: string): number[] | undefined {
    const value = this.entries.get(key)
    if (!value) return undefined
    this.entries.delete(key)
    this.entries.set(key, value)
    return value.slice()
  }

  set(key: string, vector: number[]) {
    if (this.maxEntries <= 0) return
    if (this.entries.has(key)) this.entries.delete(key)
    else if (this.entries.size >= this.maxEntries) {
      const oldest = this.entries.keys().next().value
      if (oldest !== undefined) this.entries.delete(oldest)
    }
    this.entries.set(key, vector.slice())
  }

  clearModel(model: ModelId) {
    const prefix = `${model}:`
    for (const key of this.entries.keys()) {
      if (key.startsWith(prefix)) this.entries.delete(key)
    }
  }

  clear() {
    this.entries.clear()
  }

  get size(): number {
    return this.entries.size
  }
}

export function inferenceQueue() {
  const queues: (() => Promise<void>)[][] = [[], [], []]
  let busy = false
  async function drain() {
    if (busy) return
    busy = true
    try {
      for (;;) {
        const run = queues.find((queue) => queue.length)?.shift()
        if (!run) return
        await run()
      }
    } finally {
      busy = false
    }
  }

  return function schedule<T>(priority: 0 | 1 | 2, task: () => Promise<T>) {
    return new Promise<T>((resolve, reject) => {
      queues[priority]!.push(async () => {
        try {
          resolve(await task())
        } catch (reason) {
          reject(reason)
        }
      })
      void drain()
    })
  }
}

function defaultWorkerUrl(): URL {
  const jsUrl = new URL('./embedding-worker.js', import.meta.url)
  if (existsSync(jsUrl)) return jsUrl
  return new URL('./embedding-worker.ts', import.meta.url)
}

function abortReason(signal?: AbortSignal): unknown {
  return signal?.reason ?? new DOMException('The operation was aborted', 'AbortError')
}

type WorkerCommand =
  | Omit<Extract<EmbeddingWorkerRequest, { type: 'embed' }>, 'id'>
  | Omit<Extract<EmbeddingWorkerRequest, { type: 'check' }>, 'id'>
  | Omit<Extract<EmbeddingWorkerRequest, { type: 'release' }>, 'id'>

type PendingCall = {
  id: number
  resolve: (reply: EmbeddingWorkerReply) => void
  reject: (reason: Error) => void
}

type ServiceOptions = {
  workerUrl?: URL
  cacheSize?: number
  resolveModelPath?: (model: ModelId) => string
}

/** Creates an off-thread embedding service with priority queueing and LRU caching. */
export function createEmbeddingService(options: ServiceOptions = {}) {
  const schedule = inferenceQueue()
  const cache = new EmbeddingCache(options.cacheSize)
  const getModelPath = options.resolveModelPath ?? modelPath
  // A release invalidates queued requests even if they haven't reached inference.
  const epochs: Record<ModelId, number> = { harrier: 0, granite: 0 }
  const cancelBuffer = new SharedArrayBuffer(4)
  const cancelSlot = new Int32Array(cancelBuffer)
  let worker: Worker | undefined
  let pending: PendingCall | undefined
  let nextId = 0

  function resetWorker(reason?: Error) {
    const active = worker
    worker = undefined
    const inflight = pending
    pending = undefined
    if (inflight) {
      inflight.reject(reason ?? new Error('Embedding worker stopped'))
    }
    if (active) void active.terminate().catch(() => {})
  }

  function ensureWorker(): Worker {
    if (worker) return worker
    const created = new Worker(options.workerUrl ?? defaultWorkerUrl(), {
      workerData: { cancelBuffer },
    })
    created.on('message', (reply: EmbeddingWorkerReply) => {
      if (reply.type !== 'reply' || pending?.id !== reply.id) return
      const current = pending
      pending = undefined
      created.unref()
      current.resolve(reply)
    })
    created.on('error', (error) => {
      if (worker === created) {
        resetWorker(error instanceof Error ? error : new Error(String(error)))
      }
    })
    created.on('exit', () => {
      if (worker === created) resetWorker(new Error('Embedding worker stopped'))
    })
    created.unref()
    worker = created
    return created
  }

  async function callWorker(
    request: WorkerCommand,
    signal?: AbortSignal,
  ): Promise<EmbeddingWorkerReply> {
    signal?.throwIfAborted()
    const id = ++nextId
    if (Atomics.load(cancelSlot, 0) === id) Atomics.store(cancelSlot, 0, 0)
    const active = ensureWorker()
    active.ref()

    const onAbort = () => {
      Atomics.store(cancelSlot, 0, id)
      try {
        active.postMessage({ type: 'cancel', id } satisfies EmbeddingWorkerRequest)
      } catch {
        // Worker may already have exited.
      }
    }
    signal?.addEventListener('abort', onAbort, { once: true })

    try {
      return await new Promise<EmbeddingWorkerReply>((resolve, reject) => {
        pending = { id, resolve, reject }
        try {
          active.postMessage({ ...request, id } as EmbeddingWorkerRequest)
        } catch (error) {
          pending = undefined
          active.unref()
          reject(error instanceof Error ? error : new Error(String(error)))
        }
      })
    } finally {
      signal?.removeEventListener('abort', onAbort)
      if (Atomics.load(cancelSlot, 0) === id) Atomics.store(cancelSlot, 0, 0)
    }
  }

  function runQueued<T>(
    priority: 0 | 1 | 2,
    signal: AbortSignal | undefined,
    task: () => Promise<T>,
  ): Promise<T> {
    if (signal?.aborted) return Promise.reject(abortReason(signal))
    return new Promise<T>((resolve, reject) => {
      let settled = false
      const onAbort = () => {
        if (settled) return
        settled = true
        reject(abortReason(signal))
      }
      signal?.addEventListener('abort', onAbort, { once: true })
      void schedule(priority, async () => {
        if (settled || signal?.aborted) return
        try {
          const result = await task()
          if (settled) return
          settled = true
          signal?.removeEventListener('abort', onAbort)
          resolve(result)
        } catch (reason) {
          if (settled) return
          settled = true
          signal?.removeEventListener('abort', onAbort)
          reject(reason)
        }
      })
    })
  }

  function cacheKey({ model, revision, kind, text }: Input): string {
    return `${model}:${revision}:${kind}:${text}`
  }

  function release(model: ModelId) {
    epochs[model]++
    cache.clearModel(model)
    return schedule(0, async () => {
      if (!worker) return
      const reply = await callWorker({ type: 'release', model })
      if (!reply.ok) throw new Error(reply.error)
    })
  }

  function checkBundle(model: ModelId, root: string, signal: AbortSignal) {
    const epoch = epochs[model]
    const resolvedRoot = resolve(root)
    const retain = resolvedRoot === getModelPath(model)
    return runQueued(2, signal, async () => {
      signal.throwIfAborted()
      const keepLoaded = retain && epoch === epochs[model]
      const reply = await callWorker(
        { type: 'check', model, root: resolvedRoot, retain: keepLoaded },
        signal,
      )
      if (!reply.ok) {
        if (reply.aborted || signal.aborted) throw abortReason(signal)
        throw new Error(reply.error)
      }
    })
  }

  function embed(input: Input, signal?: AbortSignal) {
    signal?.throwIfAborted()
    const key = cacheKey(input)
    const cached = cache.get(key)
    if (cached) return Promise.resolve(cached)

    const { kind, model, text, background } = input
    const epoch = epochs[model]
    const root = getModelPath(model)
    const priority = kind === 'query' ? 0 : background ? 2 : 1

    return runQueued(priority, signal, async () => {
      signal?.throwIfAborted()
      if (epoch !== epochs[model]) throw new Error('Model released')
      const warm = cache.get(key)
      if (warm) return warm

      const reply = await callWorker(
        { type: 'embed', model, root, kind, text },
        signal,
      )
      if (!reply.ok) {
        if (reply.aborted || signal?.aborted) throw abortReason(signal)
        throw new Error(reply.error)
      }
      if (epoch !== epochs[model]) throw new Error('Model released')
      if (!reply.vector) throw new Error('Missing embedding vector')
      cache.set(key, reply.vector)
      return reply.vector
    })
  }

  async function shutdown() {
    cache.clear()
    const active = worker
    worker = undefined
    const inflight = pending
    pending = undefined
    if (inflight) inflight.reject(new Error('Embedding worker stopped'))
    if (active) await active.terminate().catch(() => {})
  }

  return { release, checkBundle, embed, shutdown, cache }
}

const defaultService = createEmbeddingService()

export function release(model: ModelId) {
  return defaultService.release(model)
}

export function checkBundle(model: ModelId, root: string, signal: AbortSignal) {
  return defaultService.checkBundle(model, root, signal)
}

export function embed(input: Input, signal?: AbortSignal) {
  return defaultService.embed(input, signal)
}

/** Terminates the background embeddings worker during sidecar shutdown. */
export function shutdownEmbeddings() {
  return defaultService.shutdown()
}
