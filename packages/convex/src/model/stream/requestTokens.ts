'use node'

import type { ModelMessage, ToolResultOutput } from '@ai-sdk/provider-utils'
import type { ToolSet } from 'ai'

import { estimateTokens, utf8ByteLength } from '../context'
import type { ToolReplay } from '../tool/sessionTools'

export type RequestToEstimate = {
  systemPrompt?: string
  messages: ModelMessage[]
  tools: ToolSet
  toolReplay?: ToolReplay
}

type TokenChunk = {
  text: string
  overhead: number
  upper: number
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
  if (request.toolReplay?.wireDefinitions) {
    return request.toolReplay.wireDefinitions
  }
  const { toolDefinitions } = await import('../tool/definitions')
  return toolDefinitions(request.tools)
}

type ToolDefinition = Awaited<ReturnType<typeof requestToolDefinitions>>[number]

function formatToolDefinition({ name, description, inputSchema }: ToolDefinition) {
  return `${name}\n${description ?? ''}\n${inputSchema}`
}

export function estimateToolTokens(tool: ToolDefinition) {
  return estimateTokens(formatToolDefinition(tool))
}

function tokenChunk(text: string, overhead = 0): TokenChunk {
  return { text, overhead, upper: overhead + utf8ByteLength(text) }
}

function sumUpper(chunks: TokenChunk[]) {
  let total = 0
  for (const item of chunks) total += item.upper
  return total
}

async function countUntilThreshold(chunks: TokenChunk[], threshold: number) {
  let tokens = 0
  for (const item of chunks) {
    if (tokens >= threshold) return tokens
    tokens += item.overhead + (await estimateTokens(item.text))
  }
  return tokens
}

async function exceedsThreshold(
  chunks: TokenChunk[],
  threshold: number,
  upperTotal: number,
  initialTokens = 0,
) {
  let tokens = initialTokens
  let remainingUpper = upperTotal
  for (const item of chunks) {
    if (tokens >= threshold) return true
    if (tokens + remainingUpper < threshold) return false
    tokens += item.overhead + (await estimateTokens(item.text))
    remainingUpper -= item.upper
  }
  return tokens >= threshold
}

/** Estimates input as prepared, including the tool definitions sent by dispatch. */
export async function reachesCompactionThreshold(
  request: RequestToEstimate,
  contextWindow: number,
) {
  const threshold = contextThreshold(contextWindow)
  const prefixChunks = [
    tokenChunk(request.systemPrompt ?? ''),
    ...request.messages.map((message) => tokenChunk(messageText(message), 5)),
  ]
  const prefixUpper = sumUpper(prefixChunks)

  if (prefixUpper < threshold) {
    const tools = (await requestToolDefinitions(request)).map((tool) =>
      tokenChunk(formatToolDefinition(tool))
    )
    const totalUpper = prefixUpper + sumUpper(tools)
    if (totalUpper < threshold) return false
    return exceedsThreshold([...prefixChunks, ...tools], threshold, totalUpper)
  }

  const prefixTokens = await countUntilThreshold(prefixChunks, threshold)
  if (prefixTokens >= threshold) return true

  const tools = (await requestToolDefinitions(request)).map((tool) =>
    tokenChunk(formatToolDefinition(tool))
  )
  const toolUpper = sumUpper(tools)
  if (prefixTokens + toolUpper < threshold) return false
  return exceedsThreshold(tools, threshold, toolUpper, prefixTokens)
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
    data
    && typeof data === 'object'
    && 'type' in data
    && data.type === 'text'
    && 'text' in data
  ) {
    return typeof data.text === 'string' ? data.text : ''
  }
  return ''
}
