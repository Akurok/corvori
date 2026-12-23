import { memoryModels, type ModelId } from '@cv/core/memory-model'
import { parentPort, workerData } from 'node:worker_threads'

import { type CalibrationBasis, normalized, project, referenceDirections } from './embeddingCalibration'

export type EmbeddingKind = 'query' | 'passage'

export type EmbeddingWorkerRequest =
  | {
    type: 'embed'
    id: number
    model: ModelId
    root: string
    kind: EmbeddingKind
    text: string
  }
  | {
    type: 'check'
    id: number
    model: ModelId
    root: string
    retain: boolean
  }
  | {
    type: 'release'
    id: number
    model: ModelId
  }
  | {
    type: 'cancel'
    id: number
  }

export type EmbeddingWorkerReply =
  | { type: 'reply'; id: number; ok: true; vector?: number[] }
  | { type: 'reply'; id: number; ok: false; error: string; aborted?: boolean }

type LoadedEncoder = {
  root: string
  revision: string
  dispose: () => Promise<void>
  run: (kind: EmbeddingKind, text: string) => Promise<number[]>
}

class CancelledError extends Error {
  readonly aborted = true
  constructor() {
    super('Embedding request aborted')
  }
}

const cancelBuffer = (
  workerData as { cancelBuffer?: SharedArrayBuffer } | null | undefined
)?.cancelBuffer
const cancelSlot = cancelBuffer ? new Int32Array(cancelBuffer) : undefined
const cancelledIds = new Set<number>()
const encoders = new Map<ModelId, LoadedEncoder>()
const basisCache = new Map<string, CalibrationBasis>()

function basisKey(model: ModelId, revision: string, root: string): string {
  return `${model}:${revision}:${root}`
}

function throwIfCancelled(id: number) {
  if (
    cancelledIds.has(id)
    || (cancelSlot && Atomics.load(cancelSlot, 0) === id)
  ) {
    throw new CancelledError()
  }
}

async function loadEncoder(
  model: ModelId,
  root: string,
  checkAborted: () => void,
): Promise<LoadedEncoder> {
  checkAborted()
  const { AutoModel, AutoTokenizer } = await import('@huggingface/transformers')
  checkAborted()
  const profile = memoryModels[model]
  const tokenizer = await AutoTokenizer.from_pretrained(root, {
    local_files_only: true,
  })
  checkAborted()
  const encoder = await AutoModel.from_pretrained(root, {
    local_files_only: true,
    device: 'cpu',
    dtype: profile.dtype,
    session_options: { intraOpNumThreads: 2 },
  })

  async function encode(kind: EmbeddingKind, text: string) {
    checkAborted()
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
    checkAborted()
    const key = basisKey(model, profile.revision, root)
    let basis = basisCache.get(key)
    if (!basis) {
      basis = await referenceDirections(encode, checkAborted)
      basisCache.set(key, basis)
    }
    const activeBasis = basis
    return {
      root,
      revision: profile.revision,
      dispose: async () => {
        await encoder.dispose()
      },
      async run(kind: EmbeddingKind, text: string) {
        return project(await encode(kind, text), activeBasis[kind])
      },
    }
  } catch (reason) {
    await encoder.dispose()
    throw reason
  }
}

async function releaseModel(model: ModelId) {
  const existing = encoders.get(model)
  encoders.delete(model)
  const prefix = `${model}:`
  for (const key of basisCache.keys()) {
    if (key.startsWith(prefix)) basisCache.delete(key)
  }
  await existing?.dispose()
}

async function handleCheck(
  request: Extract<EmbeddingWorkerRequest, { type: 'check' }>,
  checkAborted: () => void,
) {
  const { model, root, retain } = request
  const revision = memoryModels[model].revision
  const existing = encoders.get(model)
  if (existing && existing.root === root && existing.revision === revision) {
    checkAborted()
    await existing.run('query', 'Where do I live?')
    checkAborted()
    return
  }

  const encoder = await loadEncoder(model, root, checkAborted)
  try {
    checkAborted()
    await encoder.run('query', 'Where do I live?')
    checkAborted()
  } catch (reason) {
    basisCache.delete(basisKey(model, revision, root))
    await encoder.dispose()
    throw reason
  }

  if (retain) {
    if (existing) await existing.dispose()
    encoders.set(model, encoder)
  } else {
    await encoder.dispose()
  }
}

async function handleEmbed(
  request: Extract<EmbeddingWorkerRequest, { type: 'embed' }>,
  checkAborted: () => void,
): Promise<number[]> {
  const { model, root, kind, text } = request
  const revision = memoryModels[model].revision
  let encoder = encoders.get(model)
  if (!encoder || encoder.root !== root || encoder.revision !== revision) {
    if (encoder) {
      encoders.delete(model)
      await encoder.dispose()
    }
    encoder = await loadEncoder(model, root, checkAborted)
    encoders.set(model, encoder)
  }
  checkAborted()
  return encoder.run(kind, text)
}

async function processRequest(
  request: Exclude<EmbeddingWorkerRequest, { type: 'cancel' }>,
): Promise<EmbeddingWorkerReply> {
  const checkAborted = () => throwIfCancelled(request.id)
  try {
    if (request.type === 'release') {
      await releaseModel(request.model)
      return { type: 'reply', id: request.id, ok: true }
    }
    if (request.type === 'check') {
      await handleCheck(request, checkAborted)
      return { type: 'reply', id: request.id, ok: true }
    }
    const vector = await handleEmbed(request, checkAborted)
    return { type: 'reply', id: request.id, ok: true, vector }
  } catch (reason) {
    const aborted = reason instanceof CancelledError
    const error = reason instanceof Error ? reason.message : String(reason)
    return { type: 'reply', id: request.id, ok: false, error, aborted }
  } finally {
    cancelledIds.delete(request.id)
  }
}

let queue = Promise.resolve()

parentPort?.on('message', (message: EmbeddingWorkerRequest) => {
  if (message.type === 'cancel') {
    cancelledIds.add(message.id)
    return
  }
  queue = queue.then(async () => {
    const reply = await processRequest(message)
    parentPort?.postMessage(reply)
  })
})
