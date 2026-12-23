import { isSkillName } from '@cv/core/skills/names'
import type { SkillMetadata } from '@cv/core/skills/types'
import { SKILL_HEADER_READ_BYTES } from '@cv/core/skills/types'
import type { Stats } from 'node:fs'
import { lstat, open } from 'node:fs/promises'
import path from 'node:path'

import type { PlainPathCache } from '../checkpoints/concurrency'
import { skillFrontmatter } from './frontmatter'
import { assertPlainPath } from './storage'

const MAX_METADATA_CACHE_ENTRIES = 2048
const RACY_STAT_MS = 20

type CachedMetadata = {
  metadata: SkillMetadata
  revision: string
  readAt: number
}

const metadataCache = new Map<string, CachedMetadata>()

/** Reads only the bounded frontmatter prefix, irrespective of the skill's body size. */
export async function readSkillMetadata(
  root: string,
  options?: { plainPaths?: PlainPathCache },
): Promise<SkillMetadata> {
  return (await readMetadata(root, options)).metadata
}

/** Includes file identity so body edits invalidate catalog context without reading the body. */
export async function readSkillCatalogMetadata(
  root: string,
  options?: { plainPaths?: PlainPathCache },
) {
  const { metadata, revision } = await readMetadata(root, options)
  return { ...metadata, revision }
}

function fileRevision(value: Stats) {
  return JSON.stringify([
    value.dev,
    value.ino,
    value.size,
    value.mtimeMs,
    value.ctimeMs,
  ])
}

function getCachedMetadata(
  filename: string,
  info: Stats,
  revision: string,
): CachedMetadata | null {
  const cached = metadataCache.get(filename)
  if (!cached || cached.revision !== revision) return null
  const racyThreshold = cached.readAt - RACY_STAT_MS
  if (info.mtimeMs >= racyThreshold || info.ctimeMs >= racyThreshold) {
    return null
  }
  metadataCache.delete(filename)
  metadataCache.set(filename, cached)
  return cached
}

function setCachedMetadata(
  filename: string,
  entry: CachedMetadata,
) {
  metadataCache.delete(filename)
  if (metadataCache.size >= MAX_METADATA_CACHE_ENTRIES) {
    const oldest = metadataCache.keys().next().value
    if (oldest !== undefined) metadataCache.delete(oldest)
  }
  metadataCache.set(filename, entry)
}

async function readMetadata(
  root: string,
  options?: { plainPaths?: PlainPathCache },
) {
  const resolvedRoot = path.resolve(root)
  const filename = path.join(resolvedRoot, 'SKILL.md')
  if (options?.plainPaths) await options.plainPaths.assert(resolvedRoot)
  else await assertPlainPath(resolvedRoot)

  const info = await lstat(filename)
  if (info.isSymbolicLink()) {
    throw new Error(`Symlink is not supported: ${filename}`)
  }
  if (!info.isFile()) throw new Error('SKILL.md must be a regular file')

  const statRevision = fileRevision(info)
  const cached = getCachedMetadata(filename, info, statRevision)
  if (cached) {
    return { metadata: cached.metadata, revision: cached.revision }
  }

  const readAt = Date.now()
  const file = await open(filename, 'r')

  try {
    const before = await file.stat()
    if (!before.isFile()) throw new Error('SKILL.md must be a regular file')

    const readSize = Math.min(before.size, SKILL_HEADER_READ_BYTES)
    const buffer = Buffer.alloc(readSize)
    const { bytesRead } = readSize
      ? await file.read(buffer, 0, readSize, 0)
      : { bytesRead: 0 }
    const after = await file.stat()

    const beforeRevision = fileRevision(before)
    const afterRevision = fileRevision(after)
    if (beforeRevision !== afterRevision) {
      throw new Error('Skill changed while reading metadata')
    }

    const metadata = parseSkillMetadata(
      buffer.subarray(0, bytesRead).toString('utf8'),
    )
    setCachedMetadata(filename, {
      metadata,
      revision: afterRevision,
      readAt,
    })
    return { metadata, revision: afterRevision }
  } finally {
    await file.close()
  }
}

export function parseSkillMetadata(text: string): SkillMetadata {
  const header = text
    .replace(/^\uFEFF/, '')
    .match(/^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/)
  if (!header) {
    throw new Error(
      'SKILL.md requires YAML frontmatter within the metadata read budget',
    )
  }

  const document = skillFrontmatter(header[1])
  if (document.errors.length) throw new Error('Invalid skill YAML frontmatter')

  const metadata = document.toJS({ maxAliasCount: 0 }) as Record<string, unknown> | null // prettier-ignore
  const name = metadata?.name
  const description = metadata?.description
  if (!isSkillName(name)) {
    throw new Error(
      'Skill name must use lowercase letters, numbers and single hyphens (maximum 64 characters)',
    )
  }

  if (
    typeof description !== 'string'
    || !description.trim()
    || [...description].length > 1024
  ) {
    throw new Error('Skill description must contain 1–1024 characters')
  }

  return { name, description }
}
