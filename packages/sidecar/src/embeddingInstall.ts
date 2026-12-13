import { downloadBytes, memoryModels, type ModelId } from '@cv/core/memory-model'
import { createHash } from 'node:crypto'
import { createReadStream, createWriteStream } from 'node:fs'
import { mkdir, mkdtemp, rename, rm, stat } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { pipeline } from 'node:stream/promises'
import { setTimeout as delay } from 'node:timers/promises'
import { z } from 'zod'
import { checkBundle, modelInput, modelPath, release } from './embeddings'

export const installInput = modelInput.safeExtend({
  id: z.string().uuid(),
  download: z.boolean(),
})

type Request = z.infer<typeof installInput>
type FileEntry = readonly [string, number, string]
type Status = { bytes: number; ready?: boolean; error?: string; missing?: boolean }
type Job = {
  controller: AbortController
  status: Status
  timer?: NodeJS.Timeout
}
const jobs = new Map<string, Job>()
const stopped = new Set<string>()

export async function* verifiedChunks(
  source: AsyncIterable<Uint8Array>,
  file: FileEntry,
  progress: (n: number) => void,
) {
  const [name, size, checksum] = file
  let bytes = 0
  const hash = createHash('sha256')
  for await (const chunk of source) {
    bytes += chunk.byteLength
    if (bytes > size) throw new Error('Invalid size for ' + name)
    hash.update(chunk)
    progress(chunk.byteLength)
    yield chunk
  }
  if (bytes !== size || hash.digest('hex') !== checksum) {
    throw new Error('Invalid checksum for ' + name)
  }
}

async function verified(model: ModelId, signal: AbortSignal) {
  try {
    for (const file of memoryModels[model].files) {
      const path = join(modelPath(model), file[0])
      if ((await stat(path)).size !== file[1]) return false
      const stream = createReadStream(path, { signal })
      for await (const _chunk of verifiedChunks(stream, file, () => {})) {
        // Consume the stream to verify the cached file.
      }
    }
    return true
  } catch {
    signal.throwIfAborted()
    return false
  }
}

async function downloadFile(root: string, model: ModelId, file: FileEntry, job: Job) {
  const profile = memoryModels[model]
  const url = 'https://huggingface.co/' + profile.repository + '/resolve/'
    + profile.revision + '/' + file[0]
  const signal = AbortSignal.any([job.controller.signal, AbortSignal.timeout(600_000)])
  const response = await fetch(url, { signal })
  if (!response.ok || !response.body) {
    throw new Error('Model download failed (HTTP ' + response.status + ')')
  }
  const target = join(root, file[0])
  await mkdir(dirname(target), { recursive: true })
  const chunks = verifiedChunks(response.body, file, n => job.status.bytes += n)
  await pipeline(chunks, createWriteStream(target), { signal })
}

/** Retries transient Windows EPERM/EBUSY locks. */
async function commitStaging(staging: string, root: string, signal: AbortSignal) {
  for (let attempt = 0;; attempt++) {
    try {
      await rename(staging, root)
      return
    } catch (reason) {
      const code = reason instanceof Error && 'code' in reason ? reason.code : undefined
      const retryable = code === 'EPERM' || code === 'EBUSY'
      if (!retryable || attempt >= 4) throw reason
      await delay(100 * 2 ** attempt, undefined, { signal })
    }
  }
}

async function prepare({ model, download }: Request, job: Job) {
  const root = modelPath(model)
  const { signal } = job.controller
  if (!(await verified(model, signal))) {
    if (!download) {
      job.status.missing = true
      throw new Error('Model files are missing or damaged.')
    }
    await mkdir(dirname(root), { recursive: true })
    const staging = await mkdtemp(root + '-download-')
    try {
      for (const file of memoryModels[model].files) {
        await downloadFile(staging, model, file, job)
      }
      signal.throwIfAborted()
      // Move verified files into place before loading them; transformers.js
      // leaves background FileResponse streams open that block rename on Windows.
      await rm(root, { force: true, recursive: true, maxRetries: 3 })
      await commitStaging(staging, root, signal)
    } finally {
      await rm(staging, { force: true, recursive: true, maxRetries: 3 })
    }
  }
  await checkBundle(model, root, signal)
  job.status = { bytes: downloadBytes(model), ready: true }
}

function failure(reason: unknown) {
  if (!(reason instanceof Error)) return 'Model installation failed.'
  if ('code' in reason && reason.code === 'ENOSPC') {
    return 'Not enough disk space for the model.'
  }
  if (/^(Invalid (checksum|size)|Model (files|download))/.test(reason.message)) {
    return reason.message
  }
  if (/fetch|network|timeout|terminated/i.test(reason.message)) {
    return 'Download interrupted. Check your connection and retry.'
  }
  return 'Could not load the model. Check disk access and CPU compatibility.'
}

export function forgetInstall(id: string) {
  // Cancellation can reach the sidecar before an already dispatched poll.
  if (!stopped.has(id)) {
    stopped.add(id)
    setTimeout(() => stopped.delete(id), 120_000).unref()
  }
  const job = jobs.get(id)
  if (!job) return
  clearTimeout(job.timer)
  job.controller.abort()
  jobs.delete(id)
}

/** Repeated authenticated polls attach to the same transfer. */
export function installStatus(request: Request) {
  const { id } = request
  if (stopped.has(id)) return { bytes: 0, error: 'Setup stopped.' } as Status
  let job = jobs.get(id)
  if (!job) {
    const fresh: Job = { controller: new AbortController(), status: { bytes: 0 } }
    jobs.set(id, fresh)
    void prepare(request, fresh).catch(err => {
      if (!stopped.has(id)) {
        console.error(`Embedding install failed for ${request.model}:`, err)
      }
      fresh.status.error = failure(err)
    })
    job = fresh
  }
  clearTimeout(job.timer)
  job.timer = setTimeout(() => {
    job.controller.abort()
    jobs.delete(id)
  }, 120_000)
  job.timer.unref()
  return job.status
}

export const stopInput = z.object({
  id: z.string().uuid().optional(),
  model: modelInput.shape.model.optional(),
})

export async function stopEmbedding({ id, model }: z.infer<typeof stopInput>) {
  if (id) forgetInstall(id)
  if (model) await release(model)
  return true
}
