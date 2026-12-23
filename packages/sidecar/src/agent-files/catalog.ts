import { realpath } from 'node:fs/promises'
import path from 'node:path'
import type { z } from 'zod'

import { mapConcurrent, PlainPathCache } from '../checkpoints/concurrency'
import { withAgentFiles } from './access'
import { readSkillCatalogMetadata } from './metadata'
import { skillCopy } from './operations'
import type { catalogSchema } from './schemas'
import { resolveHome } from './storage'

const METADATA_CONCURRENCY = 24

export async function skillMetadata(input: z.infer<typeof catalogSchema>) {
  return withAgentFiles(input.homeId ?? input.agentId, async () => {
    const home = await resolveHome(
      input.ownerId,
      input.originAgentId ?? input.agentId,
      input.path,
    )
    const plainPaths = new PlainPathCache()
    await plainPaths.assert(home)
    const entries = await mapConcurrent(
      input.names,
      METADATA_CONCURRENCY,
      async (name) => {
        const absolutePath = skillCopy(home, name)
        const filename = path.join(absolutePath, 'SKILL.md')
        try {
          const metadata = await readSkillCatalogMetadata(absolutePath, {
            plainPaths,
          })
          if (metadata.name !== name) {
            throw new Error('Skill name must match its directory')
          }
          return {
            ...metadata,
            canonicalDirectory: await realpath(absolutePath),
            path: filename,
          }
        } catch (error) {
          return {
            name,
            description: '',
            path: filename,
            error: metadataError(error),
          }
        }
      },
    )
    return { entries }
  })
}

function metadataError(error: unknown) {
  if (error && typeof error === 'object' && 'code' in error) {
    return `Skill files unavailable (${String(error.code)})`
  }
  return error instanceof Error ? error.message : 'Skill metadata unavailable'
}
