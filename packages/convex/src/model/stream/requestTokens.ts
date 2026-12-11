'use node'

import type { ModelMessage, ToolResultOutput } from '@ai-sdk/provider-utils'
import type { ToolSet } from 'ai'

import { estimateTokens } from '../context'
import type { ToolReplay } from '../tool/sessionTools'

export type RequestToEstimate = {
  systemPrompt?: string
  messages: ModelMessage[]
  tools: ToolSet
  toolReplay?: ToolReplay
}

export function contextThreshold(contextWindow: number) {
  return Math.ceil(contextWindow * 0.9)
}

export async function estimateMessageTokens(message: ModelMessage) {
  return 5 + (await estimateTokens(messageText(message)))
}

export async function requestToolDefinitions(
  request: Pick<RequestToEstimate, 'toolReplay' | 'tools'>,
) {
  const { toolDefinitions } = await import('../tool/definitions')
  return (
    request.toolReplay?.wireDefinitions ??
    (await toolDefinitions(request.tools))
  )
}

type ToolDefinition = Awaited<ReturnType<typeof requestToolDefinitions>>[number]

export function estimateToolTokens({
  name,
  description,
  inputSchema,
}: ToolDefinition) {
  return estimateTokens(`${name}\n${description ?? ''}\n${inputSchema}`)
}

/** Estimates input as prepared, including the tool definitions sent by dispatch. */
export async function reachesCompactionThreshold(
  request: RequestToEstimate,
  contextWindow: number,
) {
  const threshold = contextThreshold(contextWindow)
  let tokens = await estimateTokens(request.systemPrompt ?? '')
  for (const message of request.messages) {
    if (tokens >= threshold) return true
    tokens += await estimateMessageTokens(message)
  }
  if (tokens >= threshold) return true

  for (const tool of await requestToolDefinitions(request)) {
    tokens += await estimateToolTokens(tool)
    if (tokens >= threshold) return true
  }
  return false
}

function messageText(message: ModelMessage) {
  if (typeof message.content === 'string') return message.content
  return message.content
    .map((part) => {
      switch (part.type) {
        case 'text':
        case 'reasoning':
          return part.text
        case 'file':
          return inlineFileText(part.data)
        case 'tool-call':
          return JSON.stringify({ name: part.toolName, input: part.input })
        case 'tool-result':
          return `${part.toolName}\n${toolOutputText(part.output)}`
        default:
          return ''
      }
    })
    .join('\n')
}

function toolOutputText(output: ToolResultOutput) {
  switch (output.type) {
    case 'text':
    case 'error-text':
      return output.value
    case 'json':
    case 'error-json':
      return JSON.stringify(output.value)
    case 'execution-denied':
      return output.reason ?? ''
    case 'content':
      return output.value
        .map((part) => {
          if (part.type === 'text') return part.text
          if (part.type === 'file') return inlineFileText(part.data)
          return ''
        })
        .join('\n')
  }
}

function inlineFileText(data: unknown) {
  if (
    data &&
    typeof data === 'object' &&
    'type' in data &&
    data.type === 'text' &&
    'text' in data
  ) {
    return typeof data.text === 'string' ? data.text : ''
  }
  return ''
}
