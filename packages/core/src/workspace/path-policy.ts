import { limitError } from '../limit-errors'
import { MAX_APPROVAL_PATH_BYTES, MAX_APPROVAL_PATHS } from '../limits'
import { utf8ByteLength } from '../utils/size'

const PROTECTED_GIT_ROOT = /^(.*(?:^|\/)\.git)(?:\/|$)/

function protectedGitRoot(normalizedPath: string): string | undefined {
  return PROTECTED_GIT_ROOT.exec(normalizedPath)?.[1]
}

function isNormalizedPathCovered(
  target: string,
  protectedRoot: string | undefined,
  entry: string,
): boolean {
  return (
    isPathWithin(target, entry)
    && (!protectedRoot || isPathWithin(entry, protectedRoot))
  )
}

export function normalizeApprovalPath(value: string): string {
  const absolute = value.startsWith('/')
  const parts: string[] = []
  for (const part of value.split('/')) {
    if (!part || part === '.') continue
    if (part === '..' && parts.length && parts.at(-1) !== '..') parts.pop()
    else if (part === '..' && absolute) continue
    else parts.push(part)
  }
  return `${absolute ? '/' : ''}${parts.join('/')}` || '.'
}

export function isPathForbidden(value: string): boolean {
  return /(^|[\\/])\.git([\\/]|$)/.test(value)
}

/** Exact path or descendant, without granting sibling prefixes. */
export function isPathWithin(value: string, entry: string): boolean {
  if (value === entry) return true
  if (entry === '.') {
    return !value.startsWith('/') && value !== '..' && !value.startsWith('../')
  }
  return value.startsWith(entry.endsWith('/') ? entry : `${entry}/`)
}

/** A grant must explicitly enter every protected .git subtree it covers. */
export function isPathAllowed(value: string, allowed: string[]): boolean {
  const target = normalizeApprovalPath(value)
  const protectedRoot = protectedGitRoot(target)
  return allowed.some((raw) =>
    isNormalizedPathCovered(target, protectedRoot, normalizeApprovalPath(raw))
  )
}

/** Keep explicit .git grants even when an ordinary parent is already present. */
export function foldPaths(paths: string[]): string[] {
  const unique = [...new Set(paths.map(normalizeApprovalPath))]
  const entries = unique.map((path) => ({
    path,
    protectedRoot: protectedGitRoot(path),
  }))
  return entries
    .filter(
      (item) =>
        !entries.some(
          (other) =>
            other.path !== item.path
            && isNormalizedPathCovered(item.path, item.protectedRoot, other.path),
        ),
    )
    .map((item) => item.path)
}

export function approvalPathSyntaxError(value: string): string | null {
  if (!value.trim() || /\p{Cc}/u.test(value)) {
    return 'Enter a non-empty path without control characters.'
  }
  if (/^~|\$/.test(value)) {
    return 'Home and environment variable shorthand are not supported.'
  }
  return null
}

export function approvalPathsError(paths: string[]): string | null {
  if (paths.length > MAX_APPROVAL_PATHS) {
    return limitError('approvalPaths')
  }
  if (approvalPathsBytes(paths) > MAX_APPROVAL_PATH_BYTES) {
    return limitError('approvalPathBytes')
  }
  for (const path of paths) {
    const issue = approvalPathSyntaxError(path)
    if (issue) return issue
  }
  return null
}

export function taskApprovalPathsError(paths: string[], hasWorkspace: boolean) {
  const issue = approvalPathsError(paths)
  if (issue) return issue
  for (const path of paths) {
    const absolute = /^(?:[\\/]|[a-z]:[\\/])/i.test(path)
    if (!absolute && !hasWorkspace) {
      return 'Select a workspace for relative paths.'
    }
    if (path.split(/[\\/]/).includes('..')) {
      return 'Enter a path without parent directory segments.'
    }
    if (path.includes('://')) return 'Enter a literal file or directory path.'
  }
  return null
}

export function approvalPathsBytes(paths: string[]): number {
  return utf8ByteLength(JSON.stringify(paths))
}

/** Remember as much as fits, without failing an approval the user already gave. */
export function capApprovalPaths(paths: string[]): string[] {
  const result: string[] = []
  const seen = new Set<string>()
  // Serialized JSON array starts as "[]" (2 bytes), plus "," between items.
  let bytes = 2

  for (const raw of paths) {
    if (approvalPathSyntaxError(raw)) continue
    const value = normalizeApprovalPath(raw.trim())
    if (seen.has(value)) continue
    if (result.length >= MAX_APPROVAL_PATHS) break
    const separator = result.length > 0 ? 1 : 0
    const nextBytes = bytes + separator + utf8ByteLength(JSON.stringify(value))
    if (nextBytes <= MAX_APPROVAL_PATH_BYTES) {
      result.push(value)
      seen.add(value)
      bytes = nextBytes
    }
  }
  return result
}

export type CheckedPath = {
  path: string
  absolutePath: string
  inputPath: string
  allowed: boolean
  outside: boolean
  forbidden: boolean
  sensitive?: boolean
  writeDirectory?: string
}

export type PathCheckResult = {
  uncovered: string[]
  resolved: CheckedPath[]
  complete: boolean
}

export type PathApprovalStatus = 'forbidden' | 'paths' | 'analysis' | null

/** Resolve every uncovered path before allowing it across workspaces. */
export function canonicalApprovalPaths(result: PathCheckResult | null) {
  if (!result?.complete || !result.uncovered.length) return
  const paths = new Set<string>()
  for (const path of result.uncovered) {
    const matches = new Set(result.resolved
      .filter(item => item.path === path || item.absolutePath === path)
      .map(item => item.absolutePath))
    if (matches.size !== 1) return
    for (const match of matches) paths.add(match)
  }
  return [...paths]
}

export function pathApprovalStatus(
  result: PathCheckResult | null,
): PathApprovalStatus {
  if (!result?.complete) {
    return 'analysis'
  }
  if (result.resolved.some((item) => item.forbidden && !item.allowed)) {
    return 'forbidden'
  }
  return result.uncovered.length ? 'paths' : null
}

function portablePath(path: string) {
  return /^(?:[a-z]:\\|\\\\)/i.test(path) ? path.replaceAll('\\', '/') : path
}

export function isCanonicalPathAllowed(path: string, paths: string[]) {
  return isPathAllowed(portablePath(path), paths.map(portablePath))
}
