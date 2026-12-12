import { memoryModels } from '@cv/core/memory-model'
import type { skillsDatabase } from '../../helpers/skills-db'

export function readyIndex(db: ReturnType<typeof skillsDatabase>) {
  const selected = {
    model: 'granite' as const,
    modelRevision: memoryModels.granite.revision,
    generation: 'original',
  }
  db.rows('memorySettings').push({
    _id: 'config',
    selected,
    enabled: true,
    installed: [selected.modelRevision],
  })
  return selected
}
