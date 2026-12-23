import { resolve } from 'node:path'
export function previewWorker(name: string) {
  const dir = process.env.CORVORI_WORKER_DIR
    ?? resolve(process.env.CHAT_DATA_DIR || '.data', 'build/sidecar')
  return resolve(dir, name + '-preview.js')
}
