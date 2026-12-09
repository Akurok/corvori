import type { CheckpointScans } from './coordination'
import { captureScopes, mergeBaseline } from './group'
import { type CheckpointScope, sameScope } from './scope'
import { snapshot } from './snapshot'
import type { CheckpointStorage } from './storage'
import type { CaptureGroup } from './types'

/** Adds directory baselines while preserving files already owned by the turn. */
export async function extendBaseline(
  storage: CheckpointStorage,
  scans: CheckpointScans,
  group: CaptureGroup,
  requested: CheckpointScope[],
) {
  const existing = captureScopes(group)
  const added = requested.filter((scope) =>
    !existing.some((other) => sameScope(scope, other))
  )
  if (!added.length) return

  const captured = await scans.run('begin', () => snapshot(storage, added))
  mergeBaseline(group, captured.files)
  group.issues.push(...captured.issues)
  group.excluded.push(...captured.excluded)
  group.unavailable = [...(group.unavailable ?? []), ...captured.unavailable]
  group.scopes = [...existing, ...added]
  group.roots = [...new Set([...group.roots, ...added.map((scope) => scope.path)])]
}
