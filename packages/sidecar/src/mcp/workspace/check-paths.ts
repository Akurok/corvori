import type { PathCheckResult } from '@cv/core/workspace/path-policy'
import path from 'node:path'
import { glob } from 'tinyglobby'

import { inspectPath, resolvePathGrants } from './access'
import { expandHome } from './paths'

const MAX_GLOB_MATCHES = 256
const GLOB_CHARS = /[*?[\]{}]/
const SAFE_DEVICE_PATHS = new Set([
  '/dev/null',
  '/dev/stdin',
  '/dev/stdout',
  '/dev/stderr',
  '/dev/tty',
])

/** Resolve paths against allowlist grants and identify sensitive paths that still need approval. */
export async function checkPaths(
  root: string,
  input: PathCheckInput,
  roots: string[] = [root],
  grantRoot = root,
): Promise<PathCheckResult> {
  const grants = await resolvePathGrants(grantRoot, input.allowedPaths ?? [])

  const result: PathCheckResult = {
    uncovered: [],
    resolved: [],
    complete: true,
  }

  for (const candidate of input.paths) {
    try {
      const shellExpansion = !input.literal
      if (shellExpansion && /\$/.test(candidate)) {
        throw new Error('Dynamic path')
      }
      const candidates = await expandCandidate(root, expandHome(candidate), input)
      for (const value of candidates) {
        // These special devices retain their existing shell exemption
        if (shellExpansion && SAFE_DEVICE_PATHS.has(path.resolve(root, value))) {
          continue
        }
        result.resolved.push(await inspectPath(root, value, grants, roots))
      }
    } catch {
      result.complete = false
      result.uncovered.push(candidate)
    }
  }
  for (const item of result.resolved) {
    if ((item.sensitive || ((item.outside || item.forbidden) && !item.allowed))) {
      result.uncovered.push(item.path)
    }
  }
  result.uncovered = [...new Set(result.uncovered)]
  return result
}

type PathCheckInput = {
  paths: string[]
  allowedPaths?: string[]
  literal?: boolean
}

async function expandCandidate(
  root: string,
  candidate: string,
  { literal }: PathCheckInput,
): Promise<string[]> {
  if (literal || !GLOB_CHARS.test(candidate)) return [candidate]

  const matches = await glob(candidate, {
    cwd: root,
    absolute: true,
    dot: true,
    onlyFiles: false,
    followSymbolicLinks: false,
  })
  if (matches.length > MAX_GLOB_MATCHES) {
    throw new Error('Too many glob matches')
  }

  // An unmatched pattern is still a possible literal operand
  return matches.length ? matches : [candidate]
}
