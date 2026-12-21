import type { FolderWorkspace } from '@cv/core/types/workspace'
import { applyEdits, createUnifiedDiff, detectLineEnding, isUnchangedWrite, normalizeToLf, restoreLineEndings, stripBom } from '@cv/core/workspace/edit'
import { isCanonicalPathAllowed } from '@cv/core/workspace/path-policy'
import { assertPersonalScope } from '@cv/core/workspace/personal'
import type { FileImageOutput } from '@cv/core/workspace/read-image'
import { createHash } from 'node:crypto'
import { mkdir, stat, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { z } from 'zod'

import { workspaceRoots } from '../../checkpoints/group'
import { checkpoints } from '../../checkpoints/manager'
import { sameScopes } from '../../checkpoints/scope'
import { readImagePreview } from '../../files/read-image'
import { readOptionalEditBytes, readOptionalEditSnapshot } from '../../files/read-snapshot'
import { readTextPage } from '../../files/read-text'
import { runAuxiliaryWrite } from '../../shell/auxiliary-write'
import { resolveShellDirectory, sandboxDirectoryScope, shellWriteScopes } from '../../shell/directory'
import { prepareAuxiliaryShell } from '../../shell/sandbox/auxiliary'
import { resolveShellCommand } from '../../shell/scoped-command'
import { assertCheckpointTarget, resolveToolPath } from './access'
import { runCommand } from './command'
import { withFilesystemOperation, workspaceContextSchema } from './context'
import { assertFileContentAccess, fileWriteRoots } from './file-access'
import { resolveFileToolPath, selectFileToolScope } from './file-path'
import { requireWorkspace } from './resolve-workspace'
import { checkScopedPaths } from './scoped-checks'

export { requireWorkspace } from './resolve-workspace'

export const previewDiffSchema = z.object({
  sessionId: z.string(),
  workspaceId: z.string(),
  workspace: workspaceContextSchema,
  filePath: z.string(),
  allowedPaths: z.array(z.string()).optional(),
  content: z.string().optional(),
  edits: z
    .array(z.object({ oldText: z.string(), newText: z.string() }))
    .optional(),
})

type WorkspaceRead =
  | ({ path: string } & Awaited<ReturnType<typeof readTextPage>>)
  | (FileImageOutput & { content?: never })

/** Checks the canonical target used for I/O when a remembered grant authorized the call. */
function assertRequiredGrant(
  input: { requirePathGrant?: true; allowedPaths?: string[] },
  target: { allowed: boolean; absolutePath: string },
) {
  if (!input.requirePathGrant) {
    return
  }
  if (
    !target.allowed
    || !isCanonicalPathAllowed(target.absolutePath, input.allowedPaths ?? [])
  ) {
    throw new Error('The path changed and requires fresh approval.')
  }
}

/** Checks path access on the canonical target that will be written. */
function assertFileMutationAccess(
  input: Parameters<typeof assertRequiredGrant>[0] & {
    allowOutsideWorkspace?: boolean
  },
  target: Awaited<ReturnType<typeof resolveFileToolPath>>,
) {
  assertRequiredGrant(input, target)
  if (target.forbidden && !target.allowed && !input.allowOutsideWorkspace) {
    throw new Error('Editing this .git path requires explicit path approval.')
  }
}

async function readWorkspaceFileImpl(input: {
  sessionId: string
  workspaceId: string
  workspace?: FolderWorkspace
  filePath: string
  allowedPaths?: string[]
  allowOutsideWorkspace?: boolean
  requirePathGrant?: true
  approvedTarget?: string
  approvedSensitivePath?: string
  unrestrictedFiles?: boolean
  offset?: number
  limit?: number
  byteOffset?: number
}): Promise<WorkspaceRead> {
  const workspace = await requireWorkspace(
    input.sessionId,
    input.workspaceId,
    input.workspace,
  )
  const target = await resolveExistingFile(
    workspace.root,
    input.filePath,
    input.allowedPaths,
    workspace.roots,
    workspace.grantRoot,
    input.allowOutsideWorkspace,
  )
  assertRequiredGrant(input, target)
  assertPersonalScope(input.workspace, target.absolutePath)

  await assertFileContentAccess(input, target)

  const image = await readImagePreview(target.absolutePath, input)
  if (image) return { path: target.relativePath, ...image }

  return {
    path: target.relativePath,
    ...(await readTextPage(target.absolutePath, input)),
  }
}

type FileMutationInput = {
  sessionId: string
  workspaceId: string
  workspace?: FolderWorkspace
  filePath: string
  allowedPaths?: string[]
  allowOutsideWorkspace?: boolean
  requirePathGrant?: true
  approvedTarget?: string
  approvedSensitivePath?: string
  unrestrictedFiles?: boolean
  signal?: AbortSignal
}

async function prepareFileMutation(
  input: FileMutationInput,
  resolve: typeof resolveFileToolPath,
) {
  const workspace = await requireWorkspace(
    input.sessionId,
    input.workspaceId,
    input.workspace,
  )
  const roots = await fileWriteRoots(workspace.roots)
  const resolveTarget = async () => {
    input.signal?.throwIfAborted()
    const target = await resolve(workspace.root, input.filePath, input.allowedPaths,
      roots, workspace.grantRoot, input.allowOutsideWorkspace)
    assertFileMutationAccess(input, target)
    await assertFileContentAccess(input, target)
    assertPersonalScope(input.workspace, target.absolutePath)
    return target
  }
  const target = await resolveTarget()
  return {
    workspace,
    target,
    async revalidate() {
      if ((await resolveTarget()).absolutePath !== target.absolutePath) {
        throw new Error(
          'The edit target changed. Resolve the file again before editing it.',
        )
      }
    },
  }
}

function snapshotHash(bytes: Buffer | undefined) {
  return bytes && createHash('sha256').update(bytes).digest('hex')
}

async function writeWorkspaceFileImpl(input: FileMutationInput & { content: string }) {
  const { workspace, target, revalidate } = await prepareFileMutation(input,
    resolveFileToolPath)
  const baseline = snapshotHash(await readOptionalEditBytes(target.absolutePath))

  return checkpoints().write(
    input.sessionId,
    [target.absolutePath],
    async (writer) => {
      await revalidate()
      const current = await readOptionalEditBytes(target.absolutePath)
      if (snapshotHash(current) !== baseline) {
        throw new Error(
          `${target.relativePath} changed while waiting to write. Read it again before replacing it.`,
        )
      }
      const previousContent = current?.toString('utf8')

      // Reject empty diffs
      if (
        previousContent !== undefined
        && isUnchangedWrite(previousContent, input.content)
      ) {
        throw new Error(
          `No changes made to ${target.relativePath}. The file already contains this content.`,
        )
      }

      await writer.trackFile(target.absolutePath, input.workspace)
      await assertCheckpointTarget(
        workspace.root,
        target.absolutePath,
        target.external,
      )
      input.signal?.throwIfAborted()
      await mkdir(path.dirname(target.absolutePath), { recursive: true })
      input.signal?.throwIfAborted()
      await writeFile(target.absolutePath, input.content, 'utf-8')

      return {
        path: target.relativePath,
        bytes: Buffer.byteLength(input.content),
        diff: capDiff(
          createUnifiedDiff(
            target.relativePath,
            normalizeToLf(stripBom(previousContent ?? '').text),
            normalizeToLf(stripBom(input.content).text),
          ),
        ),
      }
    },
    { signal: input.signal },
  )
}

async function editWorkspaceFileImpl(
  input: FileMutationInput & {
    edits: Array<{ oldText: string; newText: string }>
  },
) {
  const { workspace, target, revalidate } = await prepareFileMutation(input,
    resolveExistingFile)

  return checkpoints().write(
    input.sessionId,
    [target.absolutePath],
    async (writer) => {
      await revalidate()
      const previousContent = await readOptionalEditSnapshot(
        target.absolutePath,
      )
      const { bom, text } = stripBom(previousContent ?? '')
      const ending = detectLineEnding(text)
      const baseContent = normalizeToLf(text)
      const newContent = applyEdits(
        baseContent,
        input.edits,
        target.relativePath,
      )

      await writer.trackFile(target.absolutePath, input.workspace)
      await assertCheckpointTarget(
        workspace.root,
        target.absolutePath,
        target.external,
      )
      input.signal?.throwIfAborted()
      await writeFile(
        target.absolutePath,
        bom + restoreLineEndings(newContent, ending),
        'utf-8',
      )

      return {
        path: target.relativePath,
        edits: input.edits.length,
        diff: capDiff(
          createUnifiedDiff(target.relativePath, baseContent, newContent),
        ),
      }
    },
    { signal: input.signal },
  )
}

/** Simulate a unified diff for the given input. */
async function previewWorkspaceDiffImpl(
  input: z.infer<typeof previewDiffSchema>,
): Promise<{ diff: string; path?: string }> {
  const workspace = await requireWorkspace(
    input.sessionId,
    input.workspaceId,
    input.workspace,
  )

  try {
    if (input.edits?.length) {
      const target = await resolveExistingFile(
        workspace.root,
        input.filePath,
        input.allowedPaths,
        workspace.roots,
        workspace.grantRoot,
      )
      assertPersonalScope(input.workspace, target.absolutePath)
      await assertFileContentAccess(input, target)
      const previousContent = await readOptionalEditSnapshot(
        target.absolutePath,
      )
      const baseContent = normalizeToLf(stripBom(previousContent ?? '').text)
      const newContent = applyEdits(
        baseContent,
        input.edits,
        target.relativePath,
      )

      return {
        path: target.relativePath,
        diff: capDiff(
          createUnifiedDiff(target.relativePath, baseContent, newContent),
        ),
      }
    }

    if (input.content !== undefined) {
      const target = await resolveFileToolPath(
        workspace.root,
        input.filePath,
        input.allowedPaths,
        workspace.roots,
        workspace.grantRoot,
      )
      assertPersonalScope(input.workspace, target.absolutePath)
      await assertFileContentAccess(input, target)
      const previousContent = await readOptionalEditSnapshot(
        target.absolutePath,
      )
      const baseContent = normalizeToLf(stripBom(previousContent ?? '').text)
      const newContent = normalizeToLf(stripBom(input.content).text)

      return {
        path: target.relativePath,
        diff: capDiff(
          createUnifiedDiff(target.relativePath, baseContent, newContent),
        ),
      }
    }
  } catch {
    // No-op, client will use a fallback
  }

  return { diff: '' }
}

type WorkspaceCommand = {
  sessionId: string
  workspaceId: string
  workspace?: FolderWorkspace
  command: string
  cwd?: string
  allowedPaths?: string[]
  timeout?: number
  allowSandboxNetworkAccess?: boolean
  signal?: AbortSignal
}

async function resolveWorkspaceCommand(input: WorkspaceCommand) {
  const directory = await resolveShellDirectory(input)
  const command = input.workspace
    ? await resolveShellCommand({ ...input, workspace: input.workspace })
    : input.command
  const roots = input.workspace
    ? await workspaceRoots(input.sessionId, input.workspace)
    : directory.roots
  const authority = await sandboxDirectoryScope(input, directory)
  const scopes = shellWriteScopes(
    roots,
    directory.environment,
    authority.grantedPaths,
  )
  return { directory, command, roots, authority, scopes }
}

async function runWorkspaceCommandImpl(input: WorkspaceCommand) {
  const { directory, command, roots, authority, scopes } = await resolveWorkspaceCommand(
    input,
  )
  const cwd = directory.cwd
  const environment = directory.environment
  const job = await prepareAuxiliaryShell({
    ...input,
    command,
    ...authority,
    cwd,
    environment,
  }, roots)

  return runAuxiliaryWrite({
    ...input,
    job,
    scopes,
    home: environment.AGENT_DIR,
    async revalidate() {
      const current = await resolveWorkspaceCommand(input)
      if (
        current.directory.cwd !== cwd || current.command !== command
        || !sameScopes(scopes, current.scopes)
      ) {
        throw new Error('Shell workspace changed while waiting to launch')
      }
    },
  }, ({ trackJob }) => runCommand({
    command,
    cwd,
    timeoutSeconds: input.timeout ?? 30,
    signal: input.signal,
    environment,
    prepared: job?.prepared,
    trackJob,
  }))
}

export async function resolveExistingFile(
  root: string,
  filePath: string,
  allowedPaths?: string[],
  roots?: string[],
  grantRoot?: string,
  allowOutsideWorkspace = false,
) {
  const target = await resolveFileToolPath(
    root,
    filePath,
    allowedPaths,
    roots,
    grantRoot,
    allowOutsideWorkspace,
  )
  const fileStat = await stat(target.absolutePath)
  if (!fileStat.isFile()) throw new Error('Path is not a file')
  return target
}

/** Browsing and mentions remain confined to the workspace. */
export async function resolveExistingPath(
  root: string,
  filePath: string,
  roots?: string[],
) {
  const target = await resolveToolPath(root, filePath, [], roots)
  const pathStat = await stat(target.absolutePath)
  return {
    ...target,
    isDirectory: pathStat.isDirectory(),
    isFile: pathStat.isFile(),
  }
}

const MAX_DIFF_BYTES = 50_000

function capDiff(diff: string): string {
  if (diff.length <= MAX_DIFF_BYTES) return diff
  return `${diff.slice(0, MAX_DIFF_BYTES)}\n[diff truncated]`
}

export function readWorkspaceFile(
  input: Parameters<typeof readWorkspaceFileImpl>[0],
) {
  return withFilesystemOperation(input,
    () => readWorkspaceFileImpl(selectFileToolScope(input)))
}

export function writeWorkspaceFile(
  input: Parameters<typeof writeWorkspaceFileImpl>[0],
) {
  return withFilesystemOperation(input,
    () => writeWorkspaceFileImpl(selectFileToolScope(input)))
}

export function editWorkspaceFile(
  input: Parameters<typeof editWorkspaceFileImpl>[0],
) {
  return withFilesystemOperation(input,
    () => editWorkspaceFileImpl(selectFileToolScope(input)))
}

export function previewWorkspaceDiff(
  input: Parameters<typeof previewWorkspaceDiffImpl>[0],
) {
  return withFilesystemOperation(input,
    () => previewWorkspaceDiffImpl(selectFileToolScope(input)))
}

export function runWorkspaceCommand(
  input: Parameters<typeof runWorkspaceCommandImpl>[0],
) {
  return withFilesystemOperation(input, () => runWorkspaceCommandImpl(input))
}

export function checkFlaggedPaths(
  input: Parameters<typeof checkScopedPaths>[0],
) {
  return withFilesystemOperation(input, () => checkScopedPaths(input))
}
