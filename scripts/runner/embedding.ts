import { MEMORY_MODEL_DIRECTORY, MEMORY_MODEL_REVISION } from '@cv/core/memory-model'
import { createHash } from 'node:crypto'
import { createWriteStream } from 'node:fs'
import { mkdir, mkdtemp, rename, rm, stat } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { pipeline } from 'node:stream/promises'

const files = [
  [
    'config.json',
    792,
    'b509e517b78bc01ce8fba4827592354df3fd1b3e077fe663fb58b6b7bddd0751',
  ],
  [
    'tokenizer_config.json',
    418,
    'efb5c0d09722e5fe59a462cd2a9976ee216d55b037597d997cd3fe833216da15',
  ],
  [
    'tokenizer.json',
    17082660,
    '62c24cdc13d4c9952d63718d6c9fa4c287974249e16b7ade6d5a85e7bbb75626',
  ],
  [
    'onnx/model_quantized.onnx',
    561768762,
    '0a8d65db9a36f810ba5da15249f13145fcdc7890e6656f1fd38cd8b7c4db1fca',
  ],
] as const

/** Installs immutable, verified files atomically and reuses them across releases. */
export async function ensureEmbeddingModel(dataDir: string) {
  const root = join(dataDir, MEMORY_MODEL_DIRECTORY)
  for (const [file, size, checksum] of files) {
    const destination = join(root, file)
    if ((await stat(destination).catch(() => null))?.size === size) continue
    const parent = dirname(destination)
    await mkdir(parent, { recursive: true })
    const staging = await mkdtemp(join(parent, '.download-'))
    try {
      console.log(
        `Downloading E5-large ${file} (${Math.ceil(size / 1e6)} MB)...`,
      )
      const url =
        `https://huggingface.co/Xenova/multilingual-e5-large/resolve/${MEMORY_MODEL_REVISION}/${file}`
      const response = await fetch(url)
      if (!response.ok || !response.body) {
        throw new Error(`Model download failed (${response.status}): ${file}`)
      }
      const hash = createHash('sha256')
      const temp = join(staging, 'asset')
      await pipeline(response.body, async function*(chunks) {
        for await (const chunk of chunks) {
          hash.update(chunk)
          yield chunk
        }
      }, createWriteStream(temp))
      if (hash.digest('hex') !== checksum) {
        throw new Error(`Invalid model checksum: ${file}`)
      }
      await rename(temp, destination)
    } finally {
      await rm(staging, { recursive: true, force: true })
    }
  }
}
