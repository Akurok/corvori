import {
  type CheckedPath,
  approvalPathSyntaxError,
  isPathAllowed,
  isPathForbidden,
} from '@cv/core/workspace/path-policy'
import { lstat, realpath } from 'node:fs/promises'
import path from 'node:path'

import { assertInside } from './paths'

export type PathGrant = { absolutePath: string; explicitGit: boolean }

/** Resolve symlinks before interpreting subsequent `..` segments. */
export async function canonicalPath(candidate: string): Promise<string> {
  let current = path.parse(candidate).root
  for (const segment of candidate.slice(current.length).split(path.sep)) {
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
    // Resolve each segment separately. Bun may normalize `link/..` too early.
    // A dangling symlink must fail here instead of becoming a new file.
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
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    error.code === 'ENOENT'
  )
}

export function pathCandidate(root: string, input: string): string {
  return path.isAbsolute(input) ? input : `${root}${path.sep}${input}`
}

export function isOutside(root: string, target: string): boolean {
  const relative = path.relative(root, target)
  return (
    relative === '..' ||
    relative.startsWith(`..${path.sep}`) ||
    path.isAbsolute(relative)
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
  const grants: PathGrant[] = []
  for (const entry of entries) {
    if (approvalPathSyntaxError(entry)) continue
    try {
      const absolutePath = await canonicalPath(pathCandidate(root, entry))
      grants.push({ absolutePath, explicitGit: isPathForbidden(entry) })
    } catch {
      // Resolution failures never establish a grant
    }
  }
  return grants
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
      (!forbidden || grant.explicitGit) &&
      isPathAllowed(absolutePath.split(path.sep).join('/'), [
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
  const requiresPathApproval =
    target.outside && !target.allowed && !allowOutsideWorkspace
  if (requiresPathApproval)
    throw new Error(
      'Path escapes the configured workspace, add an explicit path approval to access it',
    )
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
  if (current !== target)
    throw new Error('Checkpoint target changed through a symlink')
  if (!external) assertInside(root, current)
}
