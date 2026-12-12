import { MEMORY_MODEL_DIRECTORY, MEMORY_MODEL_REVISION } from '@cv/core/memory-model'
import { createHash } from 'node:crypto'
import { createWriteStream } from 'node:fs'
import { mkdir, mkdtemp, rename, rm, stat } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { pipeline } from 'node:stream/promises'

const files = [
  [
    'config.json',
    971,
    '2e0b386e7a826903b06c301f8d4dde2ac6279f7ccd3ea11f3911019a1ee0bc05',
  ],
  [
    'tokenizer_config.json',
    1340,
    '6f00514620aff01ba8b7291b2394e98daca5be264cb743805232d9ae27494b2a',
  ],
  [
    'tokenizer.json',
    17083009,
    'f1cc44ad7faaeec47241864835473fd5403f2da94673f3f764a77ebcb0a803ec',
  ],
  [
    'onnx/model_quantized.onnx',
    310916060,
    '03d923bb1850ebdccb068e2f3abd8aa43fe81c50d07d037ef103fe3d0fb78e3b',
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
        `Downloading Snowflake Arctic Embed ${file} (${Math.ceil(size / 1e6)} MB)...`,
      )
      const url =
        `https://huggingface.co/Snowflake/snowflake-arctic-embed-m-v2.0/resolve/${MEMORY_MODEL_REVISION}/${file}`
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
