'use node'

import { isMcpResult } from '@cv/core/types/mcp-result'
import { isFileImageOutput } from '@cv/core/workspace/read-image'
import type { UIMessage } from 'ai'

import { internal } from '../../_generated/api'
import type { Id } from '../../_generated/dataModel'
import type { ActionCtx } from '../../_generated/server'
import type { StreamExecutionArgs, TrackStreamOutputArgs } from '../../validators/streams'
import { generatedFileCacheKey, isGeneratedFilePart, parseDataUrl } from './generatedFiles'
import { hasReservedOutputKeys, isFileImagePart, isOffloadableToolPart, makeOutputPreview, OFFLOAD_THRESHOLD, serializeToolOutput, withoutFileImageBytes } from './toolOutput'

export type OffloadOptions = {
  toolCache: Map<string, unknown>
  fileCache: Map<string, unknown>
  streamId: Id<'streams'>
  generation: number
  messageId: Id<'messages'>
  sessionId: Id<'sessions'>
  uploaderId: Id<'users'>
}

/** Move heavy inline payloads (tool outputs, generated files) into storage. */
export async function offloadLargeParts(
  ctx: ActionCtx,
  parts: UIMessage['parts'],
  opts: OffloadOptions,
): Promise<UIMessage['parts']> {
  const afterTools = await offloadToolOutputs(
    ctx,
    parts,
    opts.toolCache,
    { streamId: opts.streamId, generation: opts.generation },
    opts.messageId,
  )
  return offloadGeneratedFiles(ctx, afterTools, opts.fileCache, opts)
}

/**
 * Strip AI-generated images out of the message and store them as attachments,
 * leaving an `attachment:<id>` reference.
 */
export async function offloadGeneratedFiles(
  ctx: ActionCtx,
  parts: UIMessage['parts'],
  cache: Map<string, unknown>,
  opts: Pick<
    OffloadOptions,
    'streamId' | 'generation' | 'messageId' | 'sessionId' | 'uploaderId'
  >,
): Promise<UIMessage['parts']> {
  const result = await Promise.all(
    parts.map(async (part) => {
      if (!isGeneratedFilePart(part)) return part

      const key = generatedFileCacheKey(part.url)
      const cached = cache.get(key)
      if (cached) return cached

      const parsed = parseDataUrl(part.url)
      if (!parsed) return part

      const mediaType = part.mediaType ?? parsed.mediaType
      const { readAttachmentImageDimensions } = await import(
        '../attachments/imageDimensions'
      )
      const imageDimensions = await readAttachmentImageDimensions(parsed.bytes)

      const storageId = await ctx.storage.store(
        new Blob([parsed.bytes], { type: mediaType }),
      )

      const stored = await ctx.runMutation(
        internal.attachments._createGenerated,
        {
          streamId: opts.streamId,
          generation: opts.generation,
          messageId: opts.messageId,
          sessionId: opts.sessionId,
          uploaderId: opts.uploaderId,
          storageId,
          mediaType,
          filename: part.filename ?? '',
          imageDimensions,
        },
      )

      if (!stored) return part
      const { attachmentId, filename } = stored
      const compact = {
        type: 'file' as const,
        url: `attachment:${attachmentId}`,
        attachmentId,
        mediaType,
        filename,
      }
      cache.set(key, compact)
      return compact
    }),
  )
  return result as UIMessage['parts']
}

const checkedInlineOutputs = new WeakMap<Map<string, unknown>, Map<string, unknown>>()

function inlineCacheFor(cache: Map<string, unknown>) {
  let checked = checkedInlineOutputs.get(cache)
  if (!checked) {
    checked = new Map<string, unknown>()
    checkedInlineOutputs.set(cache, checked)
  }
  return checked
}

/** Stores large or Convex-incompatible tool outputs as JSON blobs. */
export async function offloadToolOutputs(
  ctx: ActionCtx,
  parts: UIMessage['parts'],
  cache: Map<string, unknown>,
  execution: StreamExecutionArgs,
  messageId: Id<'messages'>,
): Promise<UIMessage['parts']> {
  const inlineChecked = inlineCacheFor(cache)
  const result = await Promise.all(
    parts.map(async (part) => {
      if (!isOffloadableToolPart(part)) return part

      const { toolCallId, output } = part as {
        toolCallId: string
        output: unknown
      }

      const cached = cache.get(toolCallId)
      if (cached) return cached
      if (
        inlineChecked.has(toolCallId)
        && Object.is(inlineChecked.get(toolCallId), output)
      ) {
        return part
      }

      const serialized = serializeToolOutput(output)
      const hasImage = isFileImagePart(part) && isFileImageOutput(output)
      const needsStorage = hasImage || serialized.length > OFFLOAD_THRESHOLD
      const reservedMcpKeys = isMcpResult(output) && hasReservedOutputKeys(output)
      if (!needsStorage && !reservedMcpKeys) {
        inlineChecked.set(toolCallId, output)
        return part
      }

      const outputRef = await storeTrackedToolOutput(
        ctx,
        { ...execution, messageId },
        new Blob([serialized], { type: 'application/json' }),
      )
      if (!outputRef && !reservedMcpKeys) return withoutFileImageBytes(part)
      const preview = makeOutputPreview(output, part.type)
      const compact = { ...part, output: preview, outputRef }
      if (!outputRef) return compact
      inlineChecked.delete(toolCallId)
      cache.set(toolCallId, compact)
      return compact
    }),
  )
  return result as UIMessage['parts']
}

export async function storeTrackedToolOutput(
  ctx: ActionCtx,
  args: Omit<TrackStreamOutputArgs, 'storageId'>,
  blob: Blob,
) {
  const storageId = await ctx.storage.store(blob)
  if (await trackToolOutput(ctx, { ...args, storageId })) return storageId
}

async function trackToolOutput(ctx: ActionCtx, args: TrackStreamOutputArgs) {
  try {
    return await ctx.runMutation(internal.streams._trackOffloadedOutput, args)
  } catch (error) {
    await ctx.storage.delete(args.storageId).catch(() => {})
    throw error
  }
}
