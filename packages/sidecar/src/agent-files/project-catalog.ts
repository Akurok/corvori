import { isSkillName } from '@cv/core/skills/names'
import { selectCatalog } from '@cv/core/skills/selection'
import type { SkillCatalogEntry, SkillCatalogSlice } from '@cv/core/skills/types'
import { createHash } from 'node:crypto'
import { opendir, realpath } from 'node:fs/promises'
import path from 'node:path'
import { z } from 'zod'

import { mapConcurrent, PlainPathCache } from '../checkpoints/concurrency'
import { readSkillCatalogMetadata } from './metadata'
import { inside, isMissing } from './storage'

const PROJECT_SCAN_CONCURRENCY = 24

type ProjectCatalogOptions = {
  plainPaths?: PlainPathCache
  includeCanonicalDirectory?: boolean
}

export const projectCatalogSchema = z.object({
  root: z.string().min(1),
  label: z.string(),
  agentDir: z.string().optional(),
  offset: z.number().int().nonnegative(),
  limit: z.number().int().min(0).max(10_000),
  search: z.string().max(64).optional(),
  exactName: z.string().refine(isSkillName).optional(),
  characterBudget: z.number().int().nonnegative().optional(),
})

/** Scans one enabled source, returning bounded entries and a complete digest. */
export async function projectSkillCatalog(
  input: z.infer<typeof projectCatalogSchema>,
  options?: ProjectCatalogOptions,
): Promise<SkillCatalogSlice> {
  const root = path.resolve(input.root, '.agents', 'skills')
  const selection = selectCatalog(input)
  const hash = createHash('sha256')
  const plainPaths = options?.plainPaths ?? new PlainPathCache()
  const includeCanonical = options?.includeCanonicalDirectory ?? false

  if (input.agentDir && inside(path.resolve(input.agentDir), root)) {
    return { entries: [], total: 0, fingerprint: hash.digest('hex') }
  }

  try {
    await plainPaths.assert(root)
    const names = input.exactName
      ? [input.exactName]
      : await skillDirectories(root)
    const canonicalRoot = includeCanonical && names.length && !input.exactName
      ? await realpath(root)
      : undefined
    const scanned = await mapConcurrent(
      names,
      PROJECT_SCAN_CONCURRENCY,
      (name) =>
        projectEntry(root, name, input.label, plainPaths, {
          includeCanonical,
          canonicalRoot,
        }),
    )
    for (const entry of scanned) {
      if (!entry) continue
      hash.update(JSON.stringify(entry))
      selection.add(entry)
    }
  } catch (error) {
    if (!isMissing(error)) {
      const entry = unavailable(root, '.agents/skills', input.label, error)
      hash.update(JSON.stringify(entry))
      selection.add(entry)
    }
  }
  return {
    entries: selection.entries,
    total: selection.total(),
    fingerprint: hash.digest('hex'),
  }
}

async function skillDirectories(root: string) {
  const names: string[] = []
  for await (const entry of await opendir(root)) {
    if (entry.isDirectory() || entry.isSymbolicLink()) names.push(entry.name)
    if (names.length > 5000) {
      throw new Error('Project skill directory capacity exceeds 5,000 entries')
    }
  }
  return names.sort()
}

async function projectEntry(
  root: string,
  name: string,
  label: string,
  plainPaths: PlainPathCache,
  canonical: { includeCanonical: boolean; canonicalRoot?: string },
): Promise<SkillCatalogEntry | null> {
  const directory = path.join(root, name)
  try {
    const metadata = await readSkillCatalogMetadata(directory, { plainPaths })
    if (metadata.name !== name) {
      throw new Error('Skill name must match its directory')
    }
    const canonicalDirectory = canonical.includeCanonical
      ? canonical.canonicalRoot
        ? path.join(canonical.canonicalRoot, name)
        : await realpath(directory)
      : undefined
    return {
      ...metadata,
      ...(canonicalDirectory && { canonicalDirectory }),
      path: path.join(directory, 'SKILL.md'),
      origin: `Project: ${label}`,
    }
  } catch (error) {
    if (isMissing(error)) return null
    return unavailable(directory, name, label, error)
  }
}

function unavailable(
  directory: string,
  name: string,
  label: string,
  error: unknown,
): SkillCatalogEntry {
  const code = error && typeof error === 'object' && 'code' in error
    ? String(error.code)
    : undefined
  return {
    name,
    description: '',
    path: path.join(directory, 'SKILL.md'),
    origin: `Project: ${label}`,
    error: code
      ? `Skill files unavailable (${code})`
      : error instanceof Error
      ? error.message.slice(0, 300)
      : 'Skill unavailable',
  }
}
