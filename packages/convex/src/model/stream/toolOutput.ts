import * as ToolNames from '@cv/core/tool-names'
import { isMcpResult, mcpResultPreview } from '@cv/core/types/mcp-result'
import {
  type FileImageMetadata,
  isFileImageOutput,
} from '@cv/core/workspace/read-image'

import type { Doc, Id } from '../../_generated/dataModel'
import type { StoredExecResult } from '../workspaceExec/resultRefs'

/** Size threshold for tool outputs to be offloaded as blobs to the storage. */
export const OFFLOAD_THRESHOLD = 8_000

/** Detects fields that Convex can't store inline in a JSON tool result. */
export function hasReservedOutputKeys(value: unknown): boolean {
  if (!value || typeof value !== 'object') return false
  return Object.entries(value).some(([key, child]) =>
    key.startsWith('$') || hasReservedOutputKeys(child)
  )
}

const PREVIEW_STRING_HEAD = 1_500
const PREVIEW_STRING_TAIL = 1_500
const PREVIEW_TERM_TAIL = 8_000
const PREVIEW_MARKER = '\n[... truncated, load full output ...]\n'

type ToolPartRecord = {
  type: string
  state?: string
  output?: unknown
  preliminary?: boolean
  toolCallId?: string
  outputRef?: Id<'_storage'>
  storedExecResults?: StoredExecResult[]
}

function asRecord(part: unknown): ToolPartRecord | null {
  if (typeof part !== 'object' || part === null) return null
  if (
    !('type' in part) ||
    typeof (part as { type: unknown }).type !== 'string'
  ) {
    return null
  }
  return part as ToolPartRecord
}

export function isCompletedMemoryUpdate(
  part: unknown,
): part is ToolPartRecord & { toolCallId: string } {
  const record = asRecord(part)
  return record?.type === ToolNames.UPDATE_MEMORY_TOOL_PART_TYPE
    && record.state === 'output-available'
    && !record.preliminary
    && typeof record.toolCallId === 'string'
}

/** Discard old memory text when its tool call is removed from the chat. */
export function retainedMemorySnapshots(
  snapshots: Doc<'messageContents'>['memorySnapshots'],
  parts: unknown[],
) {
  if (!snapshots?.length) return
  const calls = new Set(
    parts.filter(isCompletedMemoryUpdate).map(part => part.toolCallId),
  )
  const kept = snapshots.filter(snapshot => calls.has(snapshot.callId))
  return kept.length ? kept : undefined
}

/** Matches both a live filesystem image and its compact stored part. */
export function isFileImagePart(
  part: unknown,
): part is ToolPartRecord & { output: FileImageMetadata } {
  const record = asRecord(part)
  return (
    record?.type === ToolNames.READ_FILE_TOOL_PART_TYPE &&
    record.state === 'output-available' &&
    (record.output as { kind?: unknown } | null)?.kind === 'image'
  )
}

export function withoutFileImageBytes<T>(part: T): T {
  if (!isFileImagePart(part) || !isFileImageOutput(part.output)) return part
  return { ...part, output: fileImagePreview(part.output) }
}

function fileImagePreview(output: FileImageMetadata & { base64: string }) {
  const { base64: _base64, ...metadata } = output
  return metadata
}

export function isOffloadableToolPart(part: unknown): part is ToolPartRecord {
  const record = asRecord(part)
  return Boolean(
    record &&
    record.type.startsWith('tool-') &&
    record.state === 'output-available' &&
    record.output !== undefined &&
    record.preliminary !== true &&
    typeof record.toolCallId === 'string' &&
    !record.outputRef &&
    !isPendingShellOutput(record),
  )
}

function isPendingShellOutput(record: ToolPartRecord) {
  if (
    record.type !== ToolNames.SHELL_TOOL_PART_TYPE &&
    record.type !== ToolNames.SHELL_OUTPUT_TOOL_PART_TYPE
  )
    return false
  const output = record.output as { waitUntil?: unknown } | null
  return typeof output?.waitUntil === 'number'
}

export function hasOutputRef(
  part: unknown,
): part is ToolPartRecord & { outputRef: Id<'_storage'> } {
  return Boolean(asRecord(part)?.outputRef)
}

export function serializeToolOutput(output: unknown): string {
  return JSON.stringify(output)
}

/** Compact replacement output for fallback render. */
export function makeOutputPreview(output: unknown, partType?: string): unknown {
  if (partType === ToolNames.SEARCH_MEMORIES_TOOL_PART_TYPE && Array.isArray(output)) {
    return { count: output.length, truncated: true }
  }
  if (isMcpResult(output)) return mcpResultPreview(output)
  if (isFileImageOutput(output)) return fileImagePreview(output)
  if (typeof output === 'string') return truncateString(output)
  if (!output || typeof output !== 'object') return output

  const record = output as Record<string, unknown>
  const next: Record<string, unknown> = { ...record, truncated: true }

  for (const [key, value] of Object.entries(record)) {
    if (typeof value !== 'string') continue
    if (key === 'term' && typeof record.termOffset === 'number') {
      next.term = value.slice(-PREVIEW_TERM_TAIL)
      next.termOffset =
        record.termOffset + (value.length - (next.term as string).length)
      continue
    }
    next[key] = truncateString(value)
  }

  return next
}

/** Signature of every tool part's lifecycle state. */
export function toolStateSignature(parts: unknown[]): string {
  const entries: string[] = []
  for (const part of parts) {
    const record = asRecord(part)
    if (!record) continue
    if (!record.type.startsWith('tool-') && record.type !== 'dynamic-tool') {
      continue
    }
    entries.push(
      `${record.toolCallId}:${record.state}:${record.preliminary === true}`,
    )
  }
  return entries.join('|')
}

export function collectToolOutputStorageIds(
  parts: unknown[],
): Id<'_storage'>[] {
  const ids: Id<'_storage'>[] = []
  for (const part of parts) {
    if (hasOutputRef(part)) ids.push(part.outputRef)
    const record = asRecord(part)
    if (record?.type === ToolNames.EXEC_TOOL_PART_TYPE) {
      for (const ref of record.storedExecResults ?? []) ids.push(ref.storageId)
    }
  }
  return ids
}

function truncateString(
  value: string,
  head = PREVIEW_STRING_HEAD,
  tail = PREVIEW_STRING_TAIL,
): string {
  if (value.length <= head + tail + PREVIEW_MARKER.length) return value
  return value.slice(0, head) + PREVIEW_MARKER + value.slice(-tail)
}
