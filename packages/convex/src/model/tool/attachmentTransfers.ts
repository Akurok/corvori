'use node'

import { stableStringify } from '@cv/core/stable-json'
import * as ToolNames from '@cv/core/tool-names'
import { TOOL_DESCRIPTIONS } from '@cv/core/types/tool-descriptions'
import { attachFileFields, copyAttachmentFields } from '@cv/core/types/workspace-tools'
import { suffixFilename } from '@cv/core/utils/attachment-names'
import { parseScopedPath } from '@cv/core/workspace/scoped-path'
import { isSensitivePath } from '@cv/core/workspace/sensitive-path'

import { internal } from '../../_generated/api'
import type { Doc, Id } from '../../_generated/dataModel'
import type { ActionCtx } from '../../_generated/server'
import { ToolError } from '../../errors'
import { fileToolPath, isUnrestrictedAccess } from '../../lib/tool/approval'
import type { StreamExecutionArgs } from '../../validators/streams'
import { type TransferResult, transferTarget } from '../attachments/transfers'
import { postSidecar } from '../sidecar'
import { findAttachment } from './attachments'
import type { WorkspaceToolContext } from './context'
import type { FilesystemCall } from './executionApprovals'
import { approvalsForFilesystemCall } from './filesystemApprovals'
import { bindPathArguments } from './mcpArguments'
import { fileNeedsApproval } from './paths'
import { liveScopedWorkspace, resolveFilesystemArguments } from './scopedArguments'

type Operation = Doc<'attachmentTransfers'>

type CopyInput = { reference: string; destination?: string }

type PublishInput = { path: string; filename?: string }

type Invocation = {
  ctx: ActionCtx
  execution: StreamExecutionArgs
  callId: string
  binding?: Operation['binding']
  signal?: AbortSignal
}

export async function createAttachmentTransferTool(
  name: Operation['kind'],
  ctx: ActionCtx,
  execution: StreamExecutionArgs,
  context?: WorkspaceToolContext,
) {
  const [{ tool }, { z }] = await Promise.all([import('ai'), import('zod')])

  const approval = async (
    input: unknown,
    toolCallId: string,
    preview: boolean,
  ) => authorizeTransferPath(ctx, execution, name, input, toolCallId, preview, context)

  if (name === ToolNames.COPY_ATTACHMENT_TOOL_NAME) {
    return tool({
      description: TOOL_DESCRIPTIONS[ToolNames.COPY_ATTACHMENT_TOOL_NAME],
      inputSchema: z.strictObject(copyAttachmentFields),
      needsApproval: async (input, { toolCallId }) =>
        (await approval(input, toolCallId, true)).needsApproval,
      execute: async (input, { toolCallId, abortSignal }) =>
        copyAttachment(
          {
            ctx,
            execution,
            callId: toolCallId,
            signal: abortSignal,
            binding: (await approval(input, toolCallId, false)).binding,
          },
          input,
        ),
    })
  }

  return tool({
    description: TOOL_DESCRIPTIONS[ToolNames.ATTACH_FILE_TOOL_NAME],
    inputSchema: z.strictObject(attachFileFields),
    needsApproval: async (input, { toolCallId }) =>
      (await approval(input, toolCallId, true)).needsApproval,
    execute: async (input, { toolCallId, abortSignal }) =>
      attachFile(
        {
          ctx,
          execution,
          callId: toolCallId,
          signal: abortSignal,
          binding: (await approval(input, toolCallId, false)).binding,
        },
        input,
      ),
  })
}

async function authorizeTransferPath(
  ctx: ActionCtx,
  execution: StreamExecutionArgs,
  name: Operation['kind'],
  input: unknown,
  toolCallId: string,
  preview: boolean,
  context?: WorkspaceToolContext,
) {
  const write = name === ToolNames.COPY_ATTACHMENT_TOOL_NAME
  if (write && await context?.isPlanMode?.()) {
    throw new ToolError('Plan mode requires read-only file access')
  }
  const path = fileToolPath(name, input)
  if (!path) return { needsApproval: false }

  const parsed = parseScopedPath(path)
  // The transfer endpoint resolves session paths itself and rejects host bindings.
  const session = parsed.scope === 'session'
  if (session && !isSensitivePath(parsed.path)) return { needsApproval: false }

  if (!context?.messageId) {
    throw new ToolError('An authorized chat is required for this transfer')
  }

  const call = { id: toolCallId, name, input }
  const unscoped = !parsed.explicit

  const live = await liveScopedWorkspace(ctx, execution, unscoped || session)
  const { needsApproval, ...options } = await transferPathApproval({
    ...context,
    ...live,
  }, call, path, preview)

  const [resolved] = await resolveFilesystemArguments(live, [path], {
    ...options,
    allowUnscoped: unscoped,
  })
  if (!resolved) throw new ToolError('Attachment transfer path is unavailable')

  if (session) return { needsApproval }
  const { authority, ...target } = resolved
  const binding = {
    path: target.path,
    root: target.root,
    authority: stableStringify(authority),
  }
  await bindPathArguments({ ctx, execution, messageId: context.messageId }, {
    toolCallId,
    target: name,
    input,
    args: binding,
    authority: [authority],
  }, needsApproval)

  return { needsApproval, binding }
}

async function transferPathApproval(
  context: WorkspaceToolContext,
  call: FilesystemCall,
  path: string,
  preview: boolean,
) {
  const read = call.name === ToolNames.ATTACH_FILE_TOOL_NAME
  const check = (scope: WorkspaceToolContext) =>
    fileNeedsApproval(path, scope, read ? 'read' : 'write')
  const needsApproval = preview && await check(context)
  const policy = preview
    ? await context.approvals?.()
    : await approvalsForFilesystemCall(context, call, check)
  const manual = !preview && await context.manuallyApproved?.(call)
  if (
    !preview && !manual
    && await check({ ...context, approvals: async () => policy })
  ) throw new ToolError('This attachment transfer still needs path approval')

  return {
    needsApproval,
    allowedPaths: policy?.paths,
    inspect: read || preview || manual || isUnrestrictedAccess(policy),
    inspectSensitive: preview,
    approvedSensitivePath: manual
      ? (await context.pathPolicy?.(call))?.sensitivePaths?.[0]
      : undefined,
    unrestrictedFiles: isUnrestrictedAccess(policy),
  }
}

const DEFAULT_COPY_DIRECTORY = 'session://attachments/'

type CopyOutcome = { status: 'committed' | 'occupied' }
type CopyCheckpoint = { result: TransferResult } | { outcome: CopyOutcome }

async function copyAttachment(
  call: Invocation,
  input: CopyInput,
): Promise<TransferResult> {
  const { ctx, execution } = call
  const { file, reference } = await findAttachment(
    ctx,
    input.reference,
    execution,
  )
  const filename = safeFilename(file.filename)
  const destination = fileToolPath(ToolNames.COPY_ATTACHMENT_TOOL_NAME, input)
  const operation = await begin(
    call,
    ToolNames.COPY_ATTACHMENT_TOOL_NAME,
    [reference, input.destination],
    destination ?? DEFAULT_COPY_DIRECTORY + filename,
  )
  if (operation.result) return operation.result

  await stageCopy(call, operation, file)
  const result = await commitCopy(
    call,
    operation,
    {
      reference,
      filename: file.filename,
      byteLength: file.byteLength,
      mediaType: file.mediaType,
    },
    input.destination === undefined ? filename : undefined,
  )

  // Remove the private hard link before a subsequent tool can publish this file.
  await postSidecar('/session-files/cleanup-transfer', {
    operationId: operation._id,
    discardUpload: false,
  }).catch(() => {})
  return result
}

async function stageCopy(
  { ctx, signal }: Invocation,
  operation: Operation,
  file: Pick<Doc<'attachmentFiles'>, 'storageId' | 'byteLength'>,
) {
  const url = await ctx.storage.getUrl(file.storageId)
  if (!url) throw new ToolError('Attachment data is no longer available')
  await postSidecar(
    '/session-files/stage-copy',
    { ...transferTarget(operation), url, byteLength: file.byteLength },
    signal,
  )
}

async function commitCopy(
  call: Invocation,
  operation: Operation,
  result: TransferResult,
  autoFilename?: string,
): Promise<TransferResult> {
  const { ctx, execution, signal } = call
  let current = operation

  for (;;) {
    signal?.throwIfAborted()
    if (current.result) return current.result

    const path = current.path!
    const args = { ...execution, id: current._id }
    const checkpoint = await commitCopyCandidate(call, current, path)
    if ('result' in checkpoint) return checkpoint.result

    const { outcome } = checkpoint
    if (outcome.status === 'committed') {
      return ctx.runMutation(internal.attachments._finishCopy, {
        ...args,
        result: { ...result, path },
      })
    }
    if (outcome.status !== 'occupied') {
      throw new ToolError('Could not confirm the attachment copy')
    }
    if (!autoFilename) {
      await ctx.runMutation(internal.attachments._abandonTransfer, args)
      throw new ToolError('The destination file already exists')
    }

    current = await ctx.runMutation(internal.attachments._advanceCopyPath, {
      ...args,
      previousPath: path,
      nextPath: nextCopyPath(path, autoFilename),
    })
  }
}

async function commitCopyCandidate(
  { ctx, execution, signal }: Invocation,
  operation: Operation,
  path: string,
): Promise<CopyCheckpoint> {
  const args = { ...execution, id: operation._id, path }

  const commit = () =>
    postSidecar<CopyOutcome>(
      '/session-files/commit-copy',
      transferTarget(operation),
      signal,
    )

  const saved = await ctx.runQuery(internal.attachments._assertTransfer, args)
  if (saved) return { result: saved }

  let outcome
  try {
    outcome = await commit()
  } catch {
    signal?.throwIfAborted()
    const result = await ctx.runQuery(
      internal.attachments._assertTransfer,
      args,
    )
    if (result) return { result }
    outcome = await commit()
  }
  signal?.throwIfAborted()
  return { outcome }
}

function nextCopyPath(path: string, filename: string) {
  const candidate = path.slice(DEFAULT_COPY_DIRECTORY.length)
  const dot = filename.lastIndexOf('.')
  const stemLength = dot > 0 ? dot : filename.length
  const extensionLength = filename.length - stemLength
  const previous = candidate === filename
    ? 1
    : Number(
      candidate.slice(stemLength + 1, candidate.length - extensionLength),
    )
  return DEFAULT_COPY_DIRECTORY + suffixFilename(filename, previous + 1)
}

async function attachFile(
  call: Invocation,
  input: PublishInput,
): Promise<TransferResult> {
  const { ctx, execution, signal } = call

  const operation = await begin(
    call,
    ToolNames.ATTACH_FILE_TOOL_NAME,
    [input.path, input.filename],
    input.path,
  )
  if (operation.result) return operation.result

  return runTransfer(call, operation, async () => {
    const url = await ctx.storage.generateUploadUrl()
    const uploaded = await postSidecar<{
      storageId: Id<'_storage'>
      filename: string
      mediaType: string
    }>(
      '/session-files/publish',
      {
        ...transferTarget(operation),
        url,
        filename: input.filename,
      },
      signal,
    )
    signal?.throwIfAborted()
    const imageDimensions = await publishedImageDimensions(ctx, uploaded)
    signal?.throwIfAborted()
    return ctx.runMutation(internal.attachments._finishPublish, {
      ...execution,
      id: operation._id,
      ...uploaded,
      imageDimensions,
    })
  })
}

async function publishedImageDimensions(
  ctx: ActionCtx,
  { storageId, mediaType }: { storageId: Id<'_storage'>; mediaType: string },
) {
  if (!mediaType.startsWith('image/')) return

  const { readStoredAttachmentImageDimensions } = await import(
    '../attachments/imageDimensions'
  )
  return readStoredAttachmentImageDimensions(ctx.storage, storageId)
}

async function runTransfer(
  { ctx, execution, signal }: Invocation,
  operation: Operation,
  transfer: () => Promise<TransferResult>,
) {
  try {
    return await transfer()
  } catch (error) {
    signal?.throwIfAborted()
    await ctx
      .runMutation(internal.attachments._abandonTransfer, {
        ...execution,
        id: operation._id,
      })
      .catch(() => {})
    throw error
  }
}

function begin(
  { ctx, execution, callId, binding }: Invocation,
  kind: Operation['kind'],
  args: unknown[],
  path: string,
) {
  return ctx.runMutation(internal.attachments._beginTransfer, {
    ...execution,
    callId,
    kind,
    request: JSON.stringify(args),
    path,
    binding,
  })
}

function safeFilename(value: string) {
  const name = value.replace(/[/\\:\p{Cc}]/gu, '_')
  return name.trim() && name !== '.' && name !== '..' ? name : 'attachment'
}
