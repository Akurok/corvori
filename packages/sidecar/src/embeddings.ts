import { MEMORY_MODEL_DIRECTORY, MEMORY_VECTOR_DIMENSIONS } from '@cv/core/memory-model'
import { resolve } from 'node:path'
import { z } from 'zod'

export const embeddingInput = z.object({
  kind: z.enum(['query', 'passage']),
  text: z.string().trim().min(1).max(8192),
})

async function loadEncoder() {
  const { pipeline } = await import('@huggingface/transformers')
  const root = resolve(process.env.CHAT_DATA_DIR ?? '.data', MEMORY_MODEL_DIRECTORY)
  return pipeline('feature-extraction', root, {
    local_files_only: true,
    device: 'cpu',
    dtype: 'q8',
    session_options: { intraOpNumThreads: 2 },
  })
}

let encoder: ReturnType<typeof loadEncoder> | undefined

export async function embed({ kind, text }: z.infer<typeof embeddingInput>) {
  encoder ??= loadEncoder().catch((err) => {
    encoder = undefined
    throw err
  })
  const run = await encoder
  const input = kind === 'query' ? `query: ${text}` : text
  const result = await run(input, {
    pooling: 'cls',
    normalize: true,
  })
  const vector = Array.from(result.data, Number)
  if (
    vector.length !== MEMORY_VECTOR_DIMENSIONS || !vector.every(Number.isFinite)
  ) throw new Error('Invalid embedding')

  return vector
}
