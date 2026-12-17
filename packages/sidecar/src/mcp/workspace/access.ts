import { approvalPathSyntaxError, type CheckedPath, isPathAllowed, isPathForbidden } from '@cv/core/workspace/path-policy'
import { lstat, realpath } from 'node:fs/promises'
import path from 'node:path'

import { assertInside } from './paths'

export type PathGrant = { absolutePath: string; explicitGit: boolean }

/** Resolve symlinks before interpreting subsequent `..` segments. */
export async function canonicalPath(candidate: string): Promise<string> {
  const root = path.parse(candidate).root
  const segments = candidate.slice(root.length).split(path.sep)
  if (!root) return canonicalPathSegments(root, segments)

  let current = root
  const pending: string[] = []

  const flush = async () => {
    if (!pending.length) return
    current = await canonicalNoParent(path.join(current, ...pending))
    pending.length = 0
  }

  for (const segment of segments) {
    if (!segment || segment === '.') continue
    if (segment === '..') {
      await flush()
      current = path.dirname(current)
      continue
    }
    pending.push(segment)
  }

  await flush()
  return current
}

/** Resolves a path without `..` segments via direct realpath, walking up only on ENOENT. */
async function canonicalNoParent(target: string): Promise<string> {
  try {
    return await realpath(target)
  } catch (error) {
    if (!isMissing(error)) throw error
  }

  const tail: string[] = []
  let current = target
  while (true) {
    let exists = true
    try {
      await lstat(current)
    } catch (error) {
      if (!isMissing(error)) throw error
      exists = false
    }
    if (exists) {
      // A dangling symlink must fail here instead of becoming a new file.
      const resolved = await realpath(current)
      return tail.length ? path.join(resolved, ...tail.reverse()) : resolved
    }
    const parent = path.dirname(current)
    if (parent === current) {
      return tail.length ? path.join(current, ...tail.reverse()) : current
    }
    tail.push(path.basename(current))
    current = parent
  }
}

/** Fallback segment-by-segment canonicalization for relative candidates. */
async function canonicalPathSegments(
  root: string,
  segments: string[],
): Promise<string> {
  let current = root
  for (const segment of segments) {
    if (!segment || segment === '.') continue
    if (segment === '..') {
      current = path.dirname(current)
      continue
    }
    current = path.join(current, segment)
    try {
      await lstat(current)
    } catch (error) {
      if (isMissing(error)) continue
      throw error
    }
    current = await realpath(current)
  }
  return current
}

/** Locate the first symlink under root in a normalized relative path. */
export async function firstSymlink(
  root: string,
  relativePath: string,
): Promise<string | undefined> {
  let current = root
  for (const segment of relativePath.split(path.sep)) {
    current = path.join(current, segment)
    try {
      if ((await lstat(current)).isSymbolicLink()) return current
    } catch (error) {
      if (isMissing(error)) return
      throw error
    }
  }
}

function isMissing(error: unknown): boolean {
  return (
    typeof error === 'object'
    && error !== null
    && 'code' in error
    && error.code === 'ENOENT'
  )
}

export function pathCandidate(root: string, input: string): string {
  return path.isAbsolute(input) ? input : `${root}${path.sep}${input}`
}

export function isOutside(root: string, target: string): boolean {
  const relative = path.relative(root, target)
  return (
    relative === '..'
    || relative.startsWith(`..${path.sep}`)
    || path.isAbsolute(relative)
  )
}

export function displayPath(root: string, target: string): string {
  return isOutside(root, target)
    ? target
    : path.relative(root, target).split(path.sep).join('/') || '.'
}

/** Invalid or unavailable entries confer no permissions. */
export async function resolvePathGrants(
  root: string,
  entries: string[],
): Promise<PathGrant[]> {
  const valid = entries.filter((entry) => !approvalPathSyntaxError(entry))
  if (!valid.length) return []

  const resolved = await Promise.all(
    valid.map(async (entry): Promise<PathGrant | null> => {
      try {
        const absolutePath = await canonicalPath(pathCandidate(root, entry))
        return { absolutePath, explicitGit: isPathForbidden(entry) }
      } catch {
        // Resolution failures never establish a grant
        return null
      }
    }),
  )
  return resolved.filter((grant): grant is PathGrant => grant !== null)
}

export async function inspectPath(
  root: string,
  input: string,
  grants: PathGrant[],
  roots: string[] = [root],
): Promise<CheckedPath> {
  const absolutePath = await canonicalPath(pathCandidate(root, input))
  const forbidden = isPathForbidden(input) || isPathForbidden(absolutePath)
  const allowed = grants.some(
    (grant) =>
      (!forbidden || grant.explicitGit)
      && isPathAllowed(absolutePath.split(path.sep).join('/'), [
        grant.absolutePath.split(path.sep).join('/'),
      ]),
  )
  return {
    path: displayPath(root, absolutePath),
    absolutePath,
    inputPath: displayPath(root, path.resolve(root, input)),
    outside: roots.every((source) => isOutside(source, absolutePath)),
    forbidden,
    allowed,
  }
}

/** Requires a saved path grant or authorization for this invocation to leave the workspace. */
export async function resolveToolPath(
  root: string,
  input: string,
  allowedPaths: string[] = [],
  roots?: string[],
  grantRoot?: string,
  allowOutsideWorkspace = false,
) {
  const grants = await resolvePathGrants(grantRoot ?? root, allowedPaths)
  const target = await inspectPath(root, input, grants, roots)
  const requiresPathApproval = target.outside && !target.allowed && !allowOutsideWorkspace
  if (requiresPathApproval) {
    throw new Error(
      'Path escapes the configured workspace, add an explicit path approval to access it',
    )
  }
  return {
    allowed: target.allowed,
    forbidden: target.forbidden,
    absolutePath: target.absolutePath,
    relativePath: target.path,
    external: isOutside(root, target.absolutePath),
  }
}

/** Restore only the original canonical checkpoint target, never a substituted symlink. */
export async function assertCheckpointTarget(
  root: string,
  target: string,
  external: boolean,
) {
  const current = await canonicalPath(target)
  if (current !== target) {
    throw new Error('Checkpoint target changed through a symlink')
  }
  if (!external) assertInside(root, current)
}
