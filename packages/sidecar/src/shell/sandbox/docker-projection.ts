import { constants, createWriteStream, type Stats } from 'node:fs'
import { lstat, mkdir, open, readdir, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { pipeline } from 'node:stream/promises'

import { assertPlainPath, isMissing } from '../../agent-files/storage'
import { installFile } from '../../checkpoints/install'
import { captureFile, sameFile } from '../../checkpoints/snapshot'
import { CheckpointStorage } from '../../checkpoints/storage'
import type { FileState } from '../../checkpoints/types'
import { canonicalPath, isOutside } from '../../mcp/workspace/access'
import type { GitWorktree } from './worktrees'

export type ProjectionPolicy = {
  roots: string[]
  readExceptions: string[]
  hidden: string[]
  writable: string[]
  readonly: string[]
  worktrees?: GitWorktree[]
}

type Entry = { target: string; state: FileState }
type Manifest = Map<string, Entry>
type Change = { target: string; before?: FileState; after?: FileState }
type Visitor = (source: string, target: string, info: Stats) => Promise<void>

export type TrackDockerEdit = (target: string) => Promise<void>
type CoordinateDockerEdits = (
  targets: string[],
  apply: (track?: TrackDockerEdit, signal?: AbortSignal) => Promise<void>,
) => Promise<void>
export type DockerPublisher = (
  track?: TrackDockerEdit,
  coordinate?: CoordinateDockerEdits,
) => Promise<void>

const MAX_ENTRIES = 50_000
const MAX_BYTES = 512 * 1024 * 1024

const hostPathKey = (target: string) =>
  process.platform === 'win32' ? target.toLowerCase() : target

/** Keep projected roots in a separate tree from the content store and host workspace. */
export function dockerGuestPath(target: string) {
  if (process.platform !== 'win32') {
    return `/mnt/host${target}`
  }
  if (!/^[a-z]:\\/i.test(target)) {
    throw new Error('Docker sandbox requires a local Windows drive')
  }
  return `/mnt/${target[0]!.toLowerCase()}${target.slice(2).replaceAll('\\', '/')}`
}

function worktreeLinks(worktrees: GitWorktree[]) {
  const links = new Map<string, string>()
  for (const { root, gitDir, commonDir } of worktrees) {
    const pointer = path.join(root, '.git')
    if (gitDir !== pointer) {
      links.set(hostPathKey(pointer), 'gitdir: ' + dockerGuestPath(gitDir))
    }
    if (gitDir !== commonDir) {
      links.set(hostPathKey(path.join(gitDir, 'gitdir')), dockerGuestPath(pointer))
      links.set(
        hostPathKey(path.join(gitDir, 'commondir')),
        dockerGuestPath(commonDir),
      )
    }
  }
  return links
}

function contained(roots: string[], target: string) {
  return roots.some((root) => !isOutside(root, target))
}

function readable(policy: ProjectionPolicy, target: string) {
  return policy.hidden.every((deny) => {
    if (isOutside(deny, target)) return true
    return policy.readExceptions.some(
      (root) =>
        isOutside(root, deny)
        && !isOutside(deny, root)
        && !isOutside(root, target),
    )
  })
}

function writable(policy: ProjectionPolicy, target: string) {
  const protectedName = /(^|[\\/])(?:\.git|\.gitignore|node_modules|\.venv)([\\/]|$)/i
  return (
    !protectedName.test(target)
    && contained(policy.writable, target)
    && !contained(policy.readonly, target)
    && readable(policy, target)
  )
}

function checkName(name: string) {
  const invalid = /[<>:"/\\|?*\p{Cc}]|[. ]$/u // dprint-ignore
  const reserved = /^(?:CON|PRN|AUX|NUL|CONIN\$|CONOUT\$|CLOCK\$|COM[0-9¹²³]|LPT[0-9¹²³])$/i
  if (invalid.test(name) || reserved.test(name.split('.')[0]!.trimEnd())) { // dprint-ignore
    throw new Error('Docker sandbox encountered an unsupported Windows filename')
  }
}

async function walk(
  source: string,
  target: string,
  include: (target: string) => boolean,
  visit: Visitor,
  publishing: boolean,
) {
  const pending = [{ source, target }]
  let visited = 0
  while (pending.length) {
    if (++visited > MAX_ENTRIES) {
      throw new Error('Docker workspace exceeds the entry limit')
    }
    const item = pending.pop()!
    if (!include(item.target)) continue
    await assertPlainPath(path.dirname(item.source))
    const info = await lstat(item.source).catch((error: unknown) => {
      if (!isMissing(error)) throw error
    })
    if (!info) continue
    if (info.isFile() && info.nlink === 1) {
      await visit(item.source, item.target, info)
      continue
    }
    if (!info.isDirectory()) {
      if (publishing) {
        throw new Error('Docker sandbox cannot publish links or special files')
      }
      continue
    }
    await visit(item.source, item.target, info)
    await assertPlainPath(item.source)
    for (const name of await readdir(item.source)) {
      checkName(name)
      pending.push({
        source: path.join(item.source, name),
        target: path.join(item.target, name),
      })
    }
  }
}

async function capture(
  storage: CheckpointStorage,
  source: string,
  target: string,
  files: Manifest,
) {
  const state = await captureFile(storage, source)
  if (!state || state.symlink) {
    throw new Error('Docker workspace file changed during capture')
  }
  files.set(hostPathKey(target), { target, state })
  return state
}

function changes(before: Manifest, after: Manifest, policy: ProjectionPolicy) {
  const result: Change[] = []
  for (const key of new Set([...before.keys(), ...after.keys()])) {
    const original = before.get(key)
    const next = after.get(key)
    if (
      original?.state.hash === next?.state.hash
      && original?.target === next?.target
    ) {
      continue
    }
    const target = original?.target ?? next!.target
    if (original && next && original.target !== next.target) {
      throw new Error('Docker sandbox cannot publish a case-only rename')
    }
    if (!writable(policy, target)) {
      throw new Error('Docker sandbox changed a protected workspace file')
    }
    result.push({ target, before: original?.state, after: next?.state })
  }
  return result
}

async function checkUnchanged(storage: CheckpointStorage, item: Change) {
  const canonical = await canonicalPath(item.target)
  if (hostPathKey(canonical) !== hostPathKey(item.target)) {
    throw new Error(
      `Docker workspace target resolves to a different path: ${item.target}`,
    )
  }
  const current = await captureFile(storage, item.target)
  if (!sameFile(current, item.before)) {
    throw new Error(`Workspace changed during the Docker job: ${item.target}`)
  }
}

/** Verify all edits before publishing, and restore completed writes if a later one fails. */
async function publishChanges(
  storage: CheckpointStorage,
  edits: Change[],
  track?: TrackDockerEdit,
  signal?: AbortSignal,
) {
  for (const edit of edits) {
    await checkUnchanged(storage, edit)
    await track?.(edit.target)
  }
  signal?.throwIfAborted()
  const started: Change[] = []
  try {
    for (const edit of edits) {
      await checkUnchanged(storage, edit)
      started.push(edit)
      await installFile(storage, edit.target, edit.after)
    }
  } catch (error) {
    for (const edit of started.reverse()) {
      const current = await captureFile(storage, edit.target)
      if (sameFile(current, edit.after)) {
        await installFile(storage, edit.target, edit.before)
      }
    }
    throw error
  }
}

/** Copy a read-only input without the checkpoint store's per-file limit. */
async function copyInput(source: string, target: string, info: Stats) {
  const flags = constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK
  const file = await open(source, flags)
  try {
    const before = await file.stat()
    if (
      !before.isFile()
      || before.nlink !== 1
      || before.ino !== info.ino
      || before.dev !== info.dev
      || before.size !== info.size
    ) {
      throw new Error('Workspace file changed during capture')
    }
    await mkdir(path.dirname(target), { recursive: true })
    const stream = file.createReadStream({ end: before.size, autoClose: false })
    await pipeline(
      stream,
      createWriteStream(target, { flags: 'wx', mode: before.mode & 0o777 }),
    )
    const after = await file.stat()
    if (
      stream.bytesRead !== before.size
      || after.mtimeMs !== before.mtimeMs
      || after.ctimeMs !== before.ctimeMs
    ) {
      throw new Error('Workspace file changed during capture')
    }
  } finally {
    await file.close()
  }
}

/** Give a sandbox copies of authorized, regular files without mounting their host paths. */
export async function projectDockerWorkspace(
  temporary: string,
  policy: ProjectionPolicy,
  discardChanges = false,
) {
  const view = path.join(temporary, 'workspace')
  const storage = new CheckpointStorage(path.join(temporary, 'contents'))
  const original: Manifest = new Map()
  const copied = new Set<string>()
  const roots = [...new Set([...policy.roots, ...policy.readExceptions])]
  const links = worktreeLinks(policy.worktrees ?? [])

  const staged = (target: string) =>
    path.join(view, ...dockerGuestPath(target).split('/').slice(2))

  const include = (target: string) =>
    isOutside(temporary, target)
    && readable(policy, target)
    && !/(^|[\\/])(?:node_modules|\.venv)([\\/]|$)/i.test(target)

  let bytes = 0
  for (const root of roots) {
    await walk(
      root,
      root,
      include,
      async (source, target, info) => {
        const copy = staged(target)
        if (info.isDirectory()) {
          await mkdir(copy, { recursive: true })
          return
        }
        const key = hostPathKey(target)
        if (original.has(key) || copied.has(key)) return
        bytes += info.size
        if (bytes > MAX_BYTES) {
          throw new Error('Docker workspace exceeds the byte limit')
        }
        const pointer = links.get(key)
        if (pointer !== undefined) {
          await mkdir(path.dirname(copy), { recursive: true })
          await writeFile(copy, pointer + '\n', { flag: 'wx' })
          if (!discardChanges) await capture(storage, copy, target, original)
          copied.add(key)
          return
        }
        if (discardChanges) {
          await copyInput(source, copy, info)
          copied.add(key)
          return
        }
        const state = await capture(storage, source, target, original)
        if (state.size !== info.size) {
          throw new Error('Workspace file changed during capture')
        }
        await installFile(storage, copy, state)
      },
      false,
    )
  }

  return {
    staged,
    async publish(track?: TrackDockerEdit, coordinate?: CoordinateDockerEdits) {
      if (discardChanges) {
        throw new Error('This workspace copy cannot publish changes')
      }
      const final: Manifest = new Map()
      let bytes = 0
      for (const root of roots) {
        await walk(
          staged(root),
          root,
          () => true,
          async (source, target, info) => {
            if (info.isDirectory() || final.has(hostPathKey(target))) return
            const state = await capture(storage, source, target, final)
            bytes += state.size
            if (bytes > MAX_BYTES) {
              throw new Error('Docker workspace exceeds the byte limit')
            }
          },
          true,
        )
      }
      const edits = changes(original, final, policy)
      if (!edits.length) return
      const apply = (track?: TrackDockerEdit, signal?: AbortSignal) =>
        publishChanges(storage, edits, track, signal)
      await (coordinate
        ? coordinate(edits.map((edit) => edit.target), apply)
        : apply(track))
    },
  }
}
