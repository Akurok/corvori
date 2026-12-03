'use node'

import { isProgramChild, PROGRAM_PART, PROGRAM_TOOL } from '@cv/core/workspace/program'
import { type FileImageOutput, isFileImageOutput } from '@cv/core/workspace/read-image'
import type { ToolSet, UIMessage } from 'ai'
import type { CellPart } from './parts'

type ProgramOutput = { text: string; images: FileImageOutput[] }

/** Collapses child rows into the single result expected by the provider. */
export function programHistory(parts: UIMessage['parts']): UIMessage['parts'] {
  const events = parts as CellPart[]
  if (!events.some(part => part.type === PROGRAM_PART)) return parts
  return events.filter(part => !isProgramChild(part)).map(part => {
    if (part.type !== PROGRAM_PART || !part.bootId) return part
    const children = events.filter(child => child.programId === part.toolCallId)
    const images = children.flatMap(child =>
      child.state === 'output-available' && isFileImageOutput(child.output)
        ? [child.output]
        : []
    )
    const notes = children.flatMap(child =>
      child.approval?.note ? [child.approval.note] : []
    )
    if (part.state !== 'output-available' && part.state !== 'output-error') {
      return part
    }
    const annotated = notes.length
      ? { ...part, programApprovalNote: notes.join('\n') }
      : part
    if (part.state === 'output-error' && !images.length) return annotated
    const text = part.state === 'output-error'
      ? JSON.stringify({ error: part.errorText })
      : typeof part.output === 'string'
      ? part.output
      : JSON.stringify(part.output ?? null)
    return { ...annotated, state: 'output-available', output: { text, images } }
  }) as UIMessage['parts']
}

export function programHistoryTools(): ToolSet {
  return {
    [PROGRAM_TOOL]: {
      toModelOutput: ({ output }: { output: unknown }) => {
        const value = output as Partial<ProgramOutput> | null
        if (typeof value?.text !== 'string' || !Array.isArray(value.images)) {
          return { type: 'text', value: JSON.stringify(output ?? null) }
        }
        if (!value.images.length) return { type: 'text', value: value.text }
        return {
          type: 'content',
          value: [
            { type: 'text', text: value.text },
            ...value.images.map(image => ({
              type: 'file' as const,
              mediaType: image.mediaType,
              data: { type: 'data' as const, data: image.base64 },
            })),
          ],
        }
      },
    } as unknown as ToolSet[string],
  }
}
