'use node'

import * as ToolNames from '@cv/core/tool-names'
import { isMcpResult } from '@cv/core/types/mcp-result'
import { isProgramChild } from '@cv/core/workspace/program'
import { isFileImageOutput } from '@cv/core/workspace/read-image'
import type { ToolSet, UIMessage } from 'ai'
import { mcpToModelOutput } from '../tool/mcpOutput'
import type { CellPart } from './parts'

type ProgramMedia = {
  type: 'file'
  mediaType: string
  filename?: string
  data: { type: 'data'; data: string } | { type: 'url'; url: URL }
}

type ProgramOutput = {
  text: string
  media: ProgramMedia[]
}

function childMedia(child: CellPart, omitMedia: boolean): ProgramMedia[] {
  if (omitMedia || child.state !== 'output-available') {
    return []
  }
  if (isFileImageOutput(child.output)) {
    const { mediaType, base64 } = child.output
    return [{ type: 'file', mediaType, data: { type: 'data', data: base64 } }]
  }
  if (child.type === ToolNames.READ_ATTACHMENT_TOOL_PART_TYPE && child.output) {
    const attachment = child.output as {
      kind?: string
      url: string
      mediaType: string
      filename: string
    }
    if (attachment.kind === 'media') {
      return [{
        type: 'file',
        mediaType: attachment.mediaType,
        filename: attachment.filename,
        data: { type: 'url', url: new URL(attachment.url) },
      }]
    }
  }
  if (!isMcpResult(child.output)) {
    return []
  }

  const result = mcpToModelOutput({ output: child.output })
  return result.type === 'content'
    ? result.value.filter(item => item.type === 'file')
    : []
}

/** Collapses child rows into the single result expected by the provider. */
export function programHistory(
  parts: UIMessage['parts'],
  omitMedia = false,
): UIMessage['parts'] {
  const events = parts as CellPart[]
  if (!events.some(part => part.type === ToolNames.PROGRAM_PART)) {
    return parts
  }

  return events.filter(part => !isProgramChild(part)).map(part => {
    if (part.type !== ToolNames.PROGRAM_PART || !part.bootId) {
      return part
    }

    const children = events.filter(child => child.programId === part.toolCallId)
    const media = children.flatMap(child => childMedia(child, omitMedia)) // dprint-ignore
    const notes = children.flatMap(child => child.approval?.note ? [child.approval.note] : [])

    if (part.state !== 'output-available' && part.state !== 'output-error') {
      return part
    }

    const annotated = notes.length
      ? { ...part, programApprovalNote: notes.join('\n') }
      : part
    const recoveredAnswers = children.filter(child =>
      child.programWaitingForInput && child.state === 'output-available'
    ).map(child => ({ question: child.input, answer: child.output }))
    if (
      part.state === 'output-error' && !media.length && !recoveredAnswers.length
    ) return annotated

    const text = part.state === 'output-error'
      ? JSON.stringify({
        error: part.errorText,
        ...(recoveredAnswers.length && { recoveredAnswers }),
      })
      : typeof part.output === 'string'
      ? part.output
        : JSON.stringify(part.output ?? null)

    return { ...annotated, state: 'output-available', output: { text, media } }
  }) as UIMessage['parts']
}

export function programHistoryTools(): ToolSet {
  return {
    [ToolNames.EXECUTE_TOOL_NAME]: {
      toModelOutput: ({ output }: { output: unknown }) => {
        const value = output as Partial<ProgramOutput> | null
        if (typeof value?.text !== 'string' || !Array.isArray(value.media)) {
          return { type: 'text', value: JSON.stringify(output ?? null) }
        }
        if (!value.media.length) return { type: 'text', value: value.text }
        return {
          type: 'content',
          value: [
            { type: 'text', text: value.text },
            ...value.media,
          ],
        }
      },
    } as unknown as ToolSet[string],
  }
}
