import ignore, { type Ignore } from 'ignore'
import { execFile, type ExecFileOptionsWithStringEncoding } from 'node:child_process'
import { constants } from 'node:fs'
import { lstat, open, readdir, readFile, readlink } from 'node:fs/promises'
import path from 'node:path'
import { promisify } from 'node:util'

import { assertPlainPath, isMissing } from '../agent-files/storage'
import { isOutside } from '../mcp/workspace/access'
import { mapConcurrent, PlainPathCache } from './concurrency'
import { type CheckpointScope, contains } from './scope'
import { type CheckpointStorage } from './storage'
import type { FileState, Snapshot } from './types'

const execute = promisify(execFile)
const EXCLUDED = new Set([
  '.git',
  'node_modules',
  '.venv',
  '__pycache__',
  '.cache',
])
const MAX_FILES = 50_000
const MAX_FILE_BYTES = 32 * 1024 * 1024
const MAX_CAPTURE_BYTES = 512 * 1024 * 1024
const CAPTURE_CONCURRENCY = 24

type IgnoreSource = { root: string; rules: Ignore }
type ScanContext = {
  storageRoot: string
  plainPaths: PlainPathCache
  paths: Set<string>
  issues: string[]
  visited: number
  excluded: string[]
  unavailable: string[]
}

export type CaptureFileOptions = {
  plainPaths?: PlainPathCache
  deferDirSync?: boolean
}

export function excludedPath(target: string) {
  return target.split(path.sep).some((segment) => EXCLUDED.has(segment))
}

/** Enumerates tracked and unignored files without truncating silently. */
export async function snapshot(
  storage: CheckpointStorage,
  roots: (string | CheckpointScope)[],
  explicit: string[] = [],
) {
  const plainPaths = new PlainPathCache()
  const context: ScanContext = {
    storageRoot: storage.root,
    plainPaths,
    paths: new Set(),
    issues: [],
    visited: 0,
    excluded: [],
    unavailable: [],
  }

  for (const entry of roots) {
    const scope = typeof entry === 'string' ? { path: entry } : entry
    const root = scope.path
    try {
      await plainPaths.assert(root)
      const indexed = await gitFiles(scope, context)
      if (!indexed) await walk(root, [], scope, context)
    } catch (error) {
      context.issues.push(`${root}: ${String(error)}`)
      context.unavailable.push(root)
    }
  }
  for (const target of explicit) {
    context.paths.add(target)
  }

  const targets = [...context.paths]
    .filter((target) => isOutside(storage.root, target))
    .sort()

  const files: Snapshot = {}
  const unavailable = context.unavailable
  let estimatedBytes = 0
  let total = 0

  type Outcome =
    | { kind: 'ok'; state?: FileState }
    | { kind: 'skipped' }
    | { kind: 'error'; error: unknown }

  const outcomes = await mapConcurrent(
    targets,
    CAPTURE_CONCURRENCY,
    async (target): Promise<Outcome> => {
      if (estimatedBytes > MAX_CAPTURE_BYTES) return { kind: 'skipped' }
      try {
        const state = await captureFile(storage, target, {
          plainPaths,
          deferDirSync: true,
        })
        if (state) estimatedBytes += state.size
        return { kind: 'ok', state }
      } catch (error) {
        return { kind: 'error', error }
      }
    },
  )

  await storage.syncPendingBlobs()

  for (let i = 0; i < targets.length; i++) {
    const target = targets[i]!
    const outcome = outcomes[i]!
    if (outcome.kind === 'skipped' || total > MAX_CAPTURE_BYTES) {
      unavailable.push(target)
      continue
    }
    if (outcome.kind === 'error') {
      context.issues.push(`${target}: ${String(outcome.error)}`)
      unavailable.push(target)
      continue
    }
    if (!outcome.state) continue
    total += outcome.state.size
    if (total > MAX_CAPTURE_BYTES) {
      context.issues.push(
        `${target}: ${String(new Error('Snapshot byte budget exceeded'))}`,
      )
      unavailable.push(target)
      continue
    }
    files[target] = outcome.state
  }

  return {
    files,
    unavailable,
    issues: [...new Set(context.issues)]
      .slice(0, 100)
      .concat(
        context.issues.length > 100
          ? [
            `${context.issues.length - 100} additional capture issues omitted.`,
          ]
          : [],
      ),
    excluded: context.excluded,
  }
}

async function walk(
  root: string,
  parents: IgnoreSource[],
  scope: CheckpointScope,
  scan: ScanContext,
) {
  const sources = await readIgnore(root, parents, scan.plainPaths)
  for (const entry of await readdir(root, { withFileTypes: true })) {
    if (++scan.visited > MAX_FILES) {
      throw new Error('Snapshot file budget exceeded')
    }

    const target = path.join(root, entry.name)
    if (!contains(scope, target)) continue

    const ignored = sources.reduce((previous, { root: base, rules }) => {
      const relative = path.relative(base, target).split(path.sep).join('/')
      const result = rules.test(relative + (entry.isDirectory() ? '/' : ''))
      return result.ignored ? true : result.unignored ? false : previous
    }, false)

    const checkpointStore = !isOutside(scan.storageRoot, target)

    if (ignored || EXCLUDED.has(entry.name) || checkpointStore) {
      scan.excluded.push(target)
      continue
    }
    if (entry.isDirectory()) {
      try {
        await walk(target, sources, scope, scan)
      } catch (error) {
        scan.issues.push(`${target}: ${String(error)}`)
        scan.unavailable.push(target)
      }
    } else if (entry.isFile() || entry.isSymbolicLink()) {
      scan.paths.add(target)
    }
  }
}

async function readIgnore(
  root: string,
  parents: IgnoreSource[],
  plainPaths: PlainPathCache,
) {
  const filename = path.join(root, '.gitignore')
  try {
    await plainPaths.assert(filename)
    const rules = ignore().add(await readFile(filename, 'utf8'))
    return [...parents, { root, rules }]
  } catch (error) {
    if (isMissing(error)) return parents
    throw error
  }
}

async function gitFiles(scope: CheckpointScope, scan: ScanContext) {
  const root = scope.path
  try {
    const options = {
      cwd: root,
      encoding: 'utf8' as const,
      timeout: 10_000,
      maxBuffer: 16 * 1024 * 1024,
      env: { ...process.env, GIT_OPTIONAL_LOCKS: '0' },
      windowsHide: true,
    }
    // Explicit capture roots inside ignored directories use their own ignore rules
    if (await ignoredGitRoot(root, options)) return false

    const [{ stdout }, ignored] = await Promise.all([
      execute(
        'git',
        ['ls-files', '--cached', '--others', '--exclude-standard', '-z'],
        options,
      ),
      execute(
        'git',
        [
          'ls-files',
          '--others',
          '--ignored',
          '--exclude-standard',
          '--directory',
          '-z',
        ],
        options,
      ),
    ])
    scan.excluded.push(
      ...ignored.stdout
        .split('\0')
        .filter(Boolean)
        .map((relative) => path.resolve(root, relative))
        .filter((target) => contains(scope, target)),
    )

    for (const relative of stdout.split('\0').filter(Boolean)) {
      const target = path.resolve(root, relative)
      const checkpointStore = !isOutside(scan.storageRoot, target)
      if (!contains(scope, target) || excludedPath(target) || checkpointStore) {
        continue
      }
      if (scan.paths.size >= MAX_FILES) {
        throw new Error('Snapshot file budget exceeded')
      }
      scan.paths.add(target)
    }
    return true
  } catch (error) {
    const notRepository = (error as { stderr?: string }).stderr?.includes(
      'not a git repository',
    )
    if (notRepository || (error as NodeJS.ErrnoException).code === 'ENOENT') {
      return false
    }
    throw error
  }
}

async function ignoredGitRoot(
  root: string,
  options: ExecFileOptionsWithStringEncoding,
) {
  try {
    await execute('git', ['check-ignore', '-q', '--', root + path.sep], options)
    return true
  } catch (error) {
    if ((error as { code?: number }).code === 1) return false
    throw error
  }
}

/** Captures links themselves and reads regular files without following links. */
export async function captureFile(
  storage: CheckpointStorage,
  target: string,
  options?: CaptureFileOptions,
): Promise<FileState | undefined> {
  const parent = path.dirname(target)
  if (options?.plainPaths) await options.plainPaths.assert(parent)
  else await assertPlainPath(parent)

  let info
  try {
    info = await lstat(target)
  } catch (error) {
    if (isMissing(error)) return undefined
    throw error
  }

  const blobOptions = options?.deferDirSync ? { deferDirSync: true } : undefined

  if (info.isSymbolicLink()) {
    const bytes = await readlink(target, { encoding: 'buffer' })
    const after = await lstat(target)
    if (info.ino !== after.ino || info.ctimeMs !== after.ctimeMs) {
      throw new Error('Symlink changed during snapshot')
    }
    return {
      hash: await storage.blob(bytes, blobOptions),
      size: bytes.length,
      mode: 0o777,
      symlink: true,
    }
  }

  if (!info.isFile() || info.nlink > 1) {
    throw new Error('Unsupported file type or hard link')
  }
  if (info.size > MAX_FILE_BYTES) {
    throw new Error('File exceeds snapshot byte budget')
  }

  const cachedHash = storage.lookupCachedHash(target, info)
  if (cachedHash !== undefined) {
    return {
      hash: cachedHash,
      size: info.size,
      mode: info.mode & 0o777,
    }
  }

  const observedAt = Date.now()
  const file = await open(target, constants.O_RDONLY | constants.O_NOFOLLOW)
  try {
    const before = await file.stat()
    if (before.size > MAX_FILE_BYTES) {
      throw new Error('File exceeds snapshot byte budget')
    }

    const bytes = Buffer.alloc(before.size + 1)
    const { bytesRead } = await file.read(bytes, 0, bytes.length, 0)
    const after = await file.stat()

    const changed = before.size !== bytesRead
      || before.mtimeMs !== after.mtimeMs
      || before.ino !== info.ino
    if (changed) throw new Error('File changed during snapshot')

    const hash = await storage.blob(bytes.subarray(0, bytesRead), blobOptions)
    storage.rememberFileStat(target, after, hash, observedAt)
    return {
      hash,
      size: bytesRead,
      mode: before.mode & 0o777,
    }
  } finally {
    await file.close()
  }
}

export function sameFile(left?: FileState, right?: FileState) {
  return (
    left?.hash === right?.hash
    && left?.mode === right?.mode
    && !!left?.symlink === !!right?.symlink
  )
}
