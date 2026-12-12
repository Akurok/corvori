import { MEMORY_QUERY_LIMIT, memoryModels, type ModelId, modelIds } from '@cv/core/memory-model'
import { resolve } from 'node:path'
import { z } from 'zod'
import { normalized, project, referenceDirections } from './embeddingCalibration'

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
  return resolve(process.env.CHAT_DATA_DIR ?? '.data', 'models',
    memoryModels[model].revision)
}

async function loadEncoder(model: ModelId, root = modelPath(model)) {
  const { AutoModel, AutoTokenizer } = await import('@huggingface/transformers')
  const profile = memoryModels[model]
  const tokenizer = await AutoTokenizer.from_pretrained(root, { local_files_only: true })
  const encoder = await AutoModel.from_pretrained(root, {
    local_files_only: true,
    device: 'cpu',
    dtype: profile.dtype,
    session_options: { intraOpNumThreads: 2 },
  })
  async function encode(kind: Input['kind'], text: string) {
    const input = kind === 'query' ? profile.queryPrefix + text : text
    const result = await encoder(tokenizer(input, { truncation: true }))
    const tensor = result[profile.output]
    // Granite needs the CLS token. Harrier already returns one sentence vector.
    const dims = tensor?.dims
    const rank = profile.output === 'sentence_embedding' ? 2 : 3
    if (dims?.length !== rank || dims.at(-1) !== profile.dimensions) {
      throw new Error('Unexpected embedding shape')
    }
    const vector = Array.from(tensor.data.slice(0, profile.dimensions), Number)
    return normalized(vector)
  }
  try {
    const basis = await referenceDirections(encode)
    return {
      dispose: () => encoder.dispose(),
      async run(kind: Input['kind'], text: string) {
        return project(await encode(kind, text), basis[kind])
      },
    }
  } catch (reason) {
    await encoder.dispose()
    throw reason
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
        const run = queues.find(queue => queue.length)?.shift()
        if (!run) return
        await run()
      }
    } finally {
      busy = false
    }
  }

  return function schedule<T>(priority: 0 | 1 | 2, task: () => Promise<T>) {
    return new Promise<T>((resolve, reject) => {
      queues[priority].push(async () => {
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

const schedule = inferenceQueue()
// A release invalidates queued requests even if they haven't reached inference.
const epochs: Record<ModelId, number> = { harrier: 0, granite: 0 }
const encoders = new Map<ModelId, Awaited<ReturnType<typeof loadEncoder>>>()

export function release(model: ModelId) {
  epochs[model]++
  return schedule(0, async () => {
    const encoder = encoders.get(model)
    encoders.delete(model)
    await encoder?.dispose()
  })
}

export function checkBundle(model: ModelId, root: string, signal: AbortSignal) {
  return schedule(2, async () => {
    signal.throwIfAborted()
    const encoder = await loadEncoder(model, root)
    try {
      await encoder.run('query', 'Where do I live?')
    } finally {
      await encoder.dispose()
    }
  })
}

export function embed({ kind, model, text, background }: Input, signal?: AbortSignal) {
  const epoch = epochs[model]
  return schedule(kind === 'query' ? 0 : background ? 2 : 1, async () => {
    signal?.throwIfAborted()
    if (epoch !== epochs[model]) throw new Error('Model released')
    const encoder = encoders.get(model) ?? await loadEncoder(model)
    encoders.set(model, encoder)
    signal?.throwIfAborted()
    return encoder.run(kind, text)
  })
}
