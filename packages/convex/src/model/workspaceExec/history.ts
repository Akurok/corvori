'use node'

import * as ToolNames from '@cv/core/tool-names'
import { isMcpResult } from '@cv/core/types/mcp-result'
import { isScriptChild } from '@cv/core/workspace/exec'
import { isFileImageOutput } from '@cv/core/workspace/read-image'
import type { ToolSet, UIMessage } from 'ai'
import { mcpToModelOutput } from '../tool/mcpOutput'
import type { ScriptPart } from './parts'

type ScriptMedia = {
  type: 'file'
  mediaType: string
  filename?: string
  data: { type: 'data'; data: string } | { type: 'url'; url: URL }
}

type ScriptOutput = {
  text: string
  media: ScriptMedia[]
}

function childMedia(child: ScriptPart, omitMedia: boolean): ScriptMedia[] {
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
export function execHistory(
  parts: UIMessage['parts'],
  omitMedia = false,
): UIMessage['parts'] {
  const events = parts as ScriptPart[]
  if (!events.some(part => part.type === ToolNames.EXEC_TOOL_PART_TYPE)) {
    return parts
  }

  return events.filter(part => !isScriptChild(part)).map(part => {
    if (part.type !== ToolNames.EXEC_TOOL_PART_TYPE) {
      return part
    }

    const children = events.filter(child => child.scriptId === part.toolCallId)
    const media = children.flatMap(child => childMedia(child, omitMedia)) // dprint-ignore
    const notes = children.flatMap(child => child.approval?.note ? [child.approval.note] : [])

    if (part.state !== 'output-available' && part.state !== 'output-error') {
      return part
    }

    const annotated = notes.length
      ? { ...part, scriptApprovalNote: notes.join('\n') }
      : part
    const recoveredAnswers = children.filter(child =>
      child.scriptWaitingForInput && child.state === 'output-available'
    ).map(child => ({ question: child.input, answer: child.output }))
    const savedResultIds = part.storedExecResults?.map(ref => `r${ref.number}`)
    if (
      part.state === 'output-error' && !media.length && !recoveredAnswers.length
      && !savedResultIds?.length
    ) return annotated

    const text = part.state === 'output-error'
      ? JSON.stringify({
        error: part.errorText,
        ...(recoveredAnswers.length && { recoveredAnswers }),
        ...(savedResultIds?.length && { savedResultIds }),
      })
      : scriptResultText(part.output, savedResultIds)

    return { ...annotated, state: 'output-available', output: { text, media } }
  }) as UIMessage['parts']
}

function scriptResultText(output: unknown, savedResultIds?: string[]) {
  if (!savedResultIds?.length) {
    return typeof output === 'string' ? output : JSON.stringify(output ?? null)
  }
  let result = output ?? null
  if (typeof output === 'string') {
    try {
      result = JSON.parse(output)
    } catch {
      // An offloaded output may only have its text preview available.
    }
  }
  return JSON.stringify({ result, savedResultIds })
}

export function execHistoryTools(): ToolSet {
  return {
    [ToolNames.EXEC_TOOL_NAME]: {
      toModelOutput: ({ output }: { output: ScriptOutput }) => {
        if (!output.media.length) return { type: 'text', value: output.text }
        return {
          type: 'content',
          value: [
            { type: 'text', text: output.text },
            ...output.media,
          ],
        }
      },
    } as unknown as ToolSet[string],
  }
}
