import { isOutside } from '../mcp/workspace/access'

export type CheckpointScope = {
  path: string
  excludes?: string[]
}

export const pathScopes = (paths: string[]): CheckpointScope[] =>
  paths.map((path) => ({ path }))

export function contains(scope: CheckpointScope, target: string) {
  return (
    !isOutside(scope.path, target)
    && !scope.excludes?.some((path) => !isOutside(path, target))
  )
}

export function overlaps(left: CheckpointScope[], right: CheckpointScope[]) {
  return left.some((a) =>
    right.some((b) => {
      const nested = isOutside(a.path, b.path) ? a.path : b.path
      return contains(a, nested) && contains(b, nested)
    })
  )
}

export function sameScopes(left: CheckpointScope[], right: CheckpointScope[]) {
  return left.length === right.length
    && left.every((scope) => right.some((other) => sameScope(scope, other)))
    && right.every((scope) => left.some((other) => sameScope(scope, other)))
}

export function sameScope(a: CheckpointScope, b: CheckpointScope) {
  return a.path === b.path
    && (a.excludes ?? []).join('\0') === (b.excludes ?? []).join('\0')
}
