import { MAX_APPROVAL_PATHS } from '@cv/core/limits'
import { directShellFileTargets } from '@cv/core/shell/direct-file-access'
import { isSensitivePath } from '@cv/core/workspace/sensitive-path'
import { stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { dirname, isAbsolute, resolve } from 'node:path'

import { checkPaths } from '../../mcp/workspace/check-paths'
import { expandHome } from '../../mcp/workspace/paths'
import type { ShellEnvironment } from '../launch'

const directoryVariable =
  /^\$(?:\{(HOME|SESSION_DIR|WORKSPACE_DIR|AGENT_DIR)\}|(HOME|SESSION_DIR|WORKSPACE_DIR|AGENT_DIR))(?=\/|$)/
const dynamic = /[$`*?[\]{}]/

function expand(path: string, values: Record<string, string | undefined>) {
  return expandHome(
    path.replace(directoryVariable,
      (match, braced, bare) => values[braced ?? bare] ?? match),
  )
}

type Review = {
  sensitive: Set<string>
  aliases: Set<string>
}

function isDirectory(path: string) {
  return stat(path).then(info => info.isDirectory(), () => false)
}

async function inspectTarget(
  review: Review,
  cwd: string | undefined,
  path: string,
) {
  if (!cwd && !isAbsolute(path)) {
    if (isSensitivePath(path) || /[*?[{]/.test(path)) {
      throw new Error(
        'Cannot resolve a sensitive file after a dynamic directory change. Use cwd or an absolute path.',
      )
    }
    return
  }
  const root = cwd ?? dirname(path)
  const checked = await checkPaths(root, { paths: [path] })
  for (const item of checked.resolved) {
    if (item.sensitive || review.aliases.has(item.absolutePath)) {
      review.sensitive.add(item.absolutePath)
    }
  }
  if (!checked.complete && isSensitivePath(path)) {
    throw new Error(
      'Cannot resolve the sensitive file. Use a literal path or a scoped cwd.',
    )
  }
}

/** Collect sensitive files in shell order without executing the command. */
export async function directSensitivePaths(
  command: string,
  cwd: string,
  environment?: ShellEnvironment,
  aliases = new Set<string>(),
) {
  const values = { HOME: homedir(), ...environment }
  const review: Review = { sensitive: new Set(), aliases }
  let count = 0
  let base: string | undefined = cwd
  for (const step of directShellFileTargets(command)) {
    if (step.cd !== undefined) {
      const path = step.cd && expand(step.cd, values)
      base = path && !dynamic.test(path) && (base || isAbsolute(path))
        ? resolve(base ?? cwd, path)
        : undefined
      if (base && step.mayContinueOnFailure && !await isDirectory(base)) base = undefined
      continue
    }
    count += step.targets.length
    if (count > MAX_APPROVAL_PATHS) {
      throw new Error(
        'Too many direct shell paths. Split the command into smaller calls.',
      )
    }
    for (const target of step.targets) {
      await inspectTarget(review, base, expand(target, values))
    }
  }
  return [...review.sensitive].sort()
}
