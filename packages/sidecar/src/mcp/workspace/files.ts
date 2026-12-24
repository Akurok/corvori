import { FILE_TEXT_MAX_BYTES } from '@cv/core/const'
import type { WorkspaceFileLink, WorkspaceFileListing } from '@cv/core/types/workspace'
import { detectWorkspaceMediaType, isKnownTextMediaType, MAX_DIR_ENTRIES, WORKSPACE_BINARY_LINK_REASON, WORKSPACE_TEXT_LIMIT_REASON } from '@cv/core/workspace/files'
import { isScopedPath } from '@cv/core/workspace/scoped-path'
import { spawn } from 'node:child_process'
import { readdir, realpath, stat } from 'node:fs/promises'
import path from 'node:path'
import { glob } from 'tinyglobby'
import { z } from 'zod'

import { readFilePrefix } from '../../files/read-text'
import { withFilesystemOperation, workspaceContextSchema } from './context'
import { assertFileContentAccess } from './file-access'
import { resolveFileToolPath } from './file-path'
import { expandHome } from './paths'
import { resolveAlias } from './resolve-aliases'
import { requireWorkspace } from './workspace'

const MAX_INDEX_FILES = 10_000
const GLOB_IGNORES = ['**/.git/**', '**/node_modules/**']
const INDEX_CACHE_TTL_MS = 2_000
const MAX_INDEX_CACHE_ENTRIES = 32
const PATH_COLLATOR = new Intl.Collator()

type CachedIndex = {
  expiresAt: number
  listing: WorkspaceFileListing
}

const indexCache = new Map<string, CachedIndex>()
const indexInflight = new Map<string, Promise<WorkspaceFileListing>>()

export const listWorkspaceFilesSchema = z.object({
  sessionId: z.string(),
  workspaceId: z.string(),
  workspace: workspaceContextSchema,
})

export const listWorkspaceFilesByRootSchema = z.object({
  root: z.string().min(1),
})

export const readWorkspaceFileLinkSchema = z.object({
  sessionId: z.string(),
  workspaceId: z.string(),
  workspace: workspaceContextSchema,
  path: z.string().min(1),
})

/**
 * List workspace files. Prefers `git ls-files` and falls back to globbing
 * for non-git directories.
 */
async function listWorkspaceFilesImpl(
  input: z.infer<typeof listWorkspaceFilesSchema>,
): Promise<WorkspaceFileListing> {
  if (!input.workspace.sessionFiles) return listProjectFiles(input)

  const { agentHome, agentOnly, sessionOnly } = input.workspace
  const scopes = [
    'session://',
    ...(agentHome ? ['agent://'] : []),
    ...(!agentOnly && !sessionOnly ? ['workspace://'] : []),
  ]
  const limit = Math.floor(MAX_INDEX_FILES / scopes.length)

  const listings = await Promise.all(scopes.map(async (scope) => {
    if (scope === 'workspace://') {
      return capListing(await listProjectFiles(input, true), limit)
    }
    const { workspace } = await resolveAlias(input, scope)
    const listing = await indexFiles(workspace.root)
    return capListing({
      ...listing,
      files: listing.files.map((file) => `${scope}${file}`),
    }, limit)
  }))

  return {
    files: listings.flatMap(({ files }) => files),
    truncated: listings.some(({ truncated }) => truncated),
  }
}

function capListing(listing: WorkspaceFileListing, limit: number) {
  return {
    files: listing.files.slice(0, limit),
    truncated: listing.truncated || listing.files.length > limit,
  }
}

async function listProjectFiles(
  input: z.infer<typeof listWorkspaceFilesSchema>,
  scoped = false,
) {
  const workspace = await requireWorkspace(
    input.sessionId,
    input.workspaceId,
    input.workspace,
  )
  const listings = await Promise.all(workspace.roots.map(indexFiles))
  const all = new Map<string, string>()

  for (const [i, listing] of listings.entries()) {
    for (const file of listing.files) {
      const absolute = path.resolve(workspace.roots[i]!, file)
      if (!all.has(absolute)) {
        const display = scoped ? `workspace://${file}` : file
        all.set(absolute, i === 0 ? display : absolute)
      }
    }
  }

  return {
    files: [...all.values()].slice(0, MAX_INDEX_FILES),
    truncated: all.size > MAX_INDEX_FILES || listings.some((l) => l.truncated),
  }
}

/**
 * Like {@link listWorkspaceFiles} but not bound to a session.
 */
export async function listWorkspaceFilesByRoot(
  input: z.infer<typeof listWorkspaceFilesByRootSchema>,
): Promise<WorkspaceFileListing> {
  const root = await realpath(path.resolve(expandHome(input.root)))
  return indexFiles(root)
}

function cloneListing(listing: WorkspaceFileListing): WorkspaceFileListing {
  return { files: listing.files.slice(), truncated: listing.truncated }
}

function storeIndexCache(root: string, listing: WorkspaceFileListing) {
  const now = Date.now()
  if (indexCache.size >= MAX_INDEX_CACHE_ENTRIES) {
    for (const [key, entry] of indexCache) {
      if (entry.expiresAt <= now) indexCache.delete(key)
    }
    while (indexCache.size >= MAX_INDEX_CACHE_ENTRIES) {
      const oldest = indexCache.keys().next().value
      if (oldest === undefined) break
      indexCache.delete(oldest)
    }
  }
  indexCache.set(root, { expiresAt: now + INDEX_CACHE_TTL_MS, listing })
}

async function indexFiles(root: string): Promise<WorkspaceFileListing> {
  const cached = indexCache.get(root)
  if (cached && cached.expiresAt > Date.now()) {
    return cloneListing(cached.listing)
  }

  let pending = indexInflight.get(root)
  if (!pending) {
    pending = computeIndexFiles(root).finally(() => {
      indexInflight.delete(root)
    })
    indexInflight.set(root, pending)
  }
  return cloneListing(await pending)
}

async function computeIndexFiles(root: string): Promise<WorkspaceFileListing> {
  const all = (await gitListFiles(root)) ?? (await globListFiles(root))
  const truncated = all.length > MAX_INDEX_FILES
  const files = (truncated ? all.slice(0, MAX_INDEX_FILES) : all).sort(
    PATH_COLLATOR.compare,
  )
  const listing = { files, truncated }
  storeIndexCache(root, listing)
  return listing
}

/**
 * Read a linked file or directory for context injection. Directories are
 * listed, text is inlined, and binary/large files are base64-encoded.
 */
async function readWorkspaceFileLinkImpl(
  input: z.infer<typeof readWorkspaceFileLinkSchema>,
): Promise<WorkspaceFileLink> {
  if (isScopedPath(input.path)) {
    const { target } = await resolveAlias(input, input.path)
    if (target.forbidden) throw new Error('Path is unavailable for a file link')
    await assertFileContentAccess(input, target)
    return readFileLinkTarget(target)
  }
  const workspace = await requireWorkspace(
    input.sessionId,
    input.workspaceId,
    input.workspace,
  )
  const target = await resolveFileToolPath(
    workspace.root,
    input.path,
    [],
    workspace.roots,
    workspace.grantRoot,
    true,
  )
  await assertFileContentAccess(input, target)
  return readFileLinkTarget(target)
}

async function readFileLinkTarget(
  target: { absolutePath: string; relativePath: string },
) {
  const metadata = await stat(target.absolutePath)
  if (metadata.isDirectory()) return listDirectoryLink(target)
  if (!metadata.isFile()) throw new Error('Path is not a file')
  const mediaType = detectWorkspaceMediaType(target.relativePath)
  return readTextLink(target.absolutePath, target.relativePath, mediaType)
}

async function readTextLink(filename: string, path: string, mediaType: string) {
  const skipped = {
    kind: 'skipped' as const,
    path,
    reason: WORKSPACE_BINARY_LINK_REASON,
  }
  if (
    !isKnownTextMediaType(mediaType) && mediaType !== 'application/octet-stream'
  ) {
    return skipped
  }
  const { buffer, truncated } = await readFilePrefix(filename, FILE_TEXT_MAX_BYTES)
  if (buffer.includes(0)) return skipped
  if (truncated) return { ...skipped, reason: WORKSPACE_TEXT_LIMIT_REASON }

  try {
    const content = new TextDecoder('utf-8', { fatal: true }).decode(buffer)
    return { kind: 'text' as const, path, content, truncated: false }
  } catch {
    return skipped
  }
}

/** Build an `ls`-style listing, marking subdirectories with a trailing slash. */
async function listDirectoryLink(target: {
  absolutePath: string
  relativePath: string
}): Promise<WorkspaceFileLink> {
  const dirents = await readdir(target.absolutePath, { withFileTypes: true })
  const names = dirents
    .map((entry) => (entry.isDirectory() ? `${entry.name}/` : entry.name))
    .sort(PATH_COLLATOR.compare)
  const truncated = names.length > MAX_DIR_ENTRIES

  return {
    kind: 'directory',
    path: target.relativePath,
    entries: truncated ? names.slice(0, MAX_DIR_ENTRIES) : names,
    truncated,
  }
}

function gitListFiles(root: string): Promise<string[] | null> {
  return new Promise((resolve) => {
    const child = spawn(
      'git',
      ['ls-files', '--cached', '--others', '--exclude-standard', '-z'],
      {
        cwd: root,
        env: { ...process.env, GIT_OPTIONAL_LOCKS: '0' },
        stdio: ['ignore', 'pipe', 'ignore'],
        timeout: 10_000,
        windowsHide: true,
      },
    )

    const chunks: Buffer[] = []
    let failed = false
    child.stdout.on('data', (chunk: Buffer) => {
      chunks.push(chunk)
    })
    child.on('error', () => {
      failed = true
      resolve(null)
    })
    child.on('close', (code) => {
      if (failed) return
      if (code !== 0) return resolve(null)
      const stdout = Buffer.concat(chunks).toString('utf8')
      resolve(stdout.split('\0').filter(Boolean))
    })
  })
}

async function globListFiles(root: string): Promise<string[]> {
  try {
    const matches = await glob('**/*', {
      cwd: root,
      dot: true,
      onlyFiles: true,
      ignore: GLOB_IGNORES,
    })
    return matches.map((match) => match.split(path.sep).join('/'))
  } catch {
    return []
  }
}

export function listWorkspaceFiles(
  input: Parameters<typeof listWorkspaceFilesImpl>[0],
) {
  return withFilesystemOperation(input, () => listWorkspaceFilesImpl(input))
}

export function readWorkspaceFileLink(
  input: Parameters<typeof readWorkspaceFileLinkImpl>[0],
) {
  return withFilesystemOperation(input, () => readWorkspaceFileLinkImpl(input))
}
