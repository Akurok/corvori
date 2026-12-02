import type { PartAddress } from '@/lib/chat/parts'
import { parseViewPath, viewSearch } from '@/lib/view'

export type MessageTarget = {
  messageId: string
  sessionId?: string
  segmentIndex?: number
  part?: PartAddress
  toolCallId?: string
}

const keys = [
  'message',
  'messageSegment',
  'messagePart',
  'messageTool',
  'shellMessage',
  'shellSegment',
  'shellCall',
  'shellTime',
]

function clearMessageTarget(params: URLSearchParams) {
  for (const key of keys) params.delete(key)
}

export function hasMessageTarget(params: URLSearchParams) {
  return keys.some((key) => params.has(key))
}

function readIndex(value: string | null) {
  if (value === null || !/^\d+$/.test(value)) return undefined
  const index = Number(value)
  return Number.isSafeInteger(index) ? index : undefined
}

export function readMessageTarget(
  params: URLSearchParams,
): MessageTarget | null {
  const legacy = !params.has('message')
  const messageId = params.get(legacy ? 'shellMessage' : 'message')
  const toolCallId = params.get(legacy ? 'shellCall' : 'messageTool')
    || undefined
  if (!messageId || (legacy && !toolCallId)) return null

  const segmentIndex = readIndex(
    params.get(legacy ? 'shellSegment' : 'messageSegment'),
  )
  const partIndex = legacy ? undefined : readIndex(params.get('messagePart'))
  const part =
    !toolCallId && segmentIndex !== undefined && partIndex !== undefined
      ? { segmentIndex, partIndex }
      : undefined

  return { messageId, segmentIndex, part, toolCallId }
}

export function messagePath(
  sessionId: string,
  search: string,
  target: MessageTarget,
) {
  const destination = target.sessionId ?? sessionId
  const sameSession = destination === sessionId

  const base = new URLSearchParams(sameSession ? search : '')
  base.set('id', destination)
  clearMessageTarget(base)
  base.set('message', target.messageId)

  const segmentIndex = target.part?.segmentIndex ?? target.segmentIndex // dprint-ignore
  if (segmentIndex !== undefined) base.set('messageSegment', String(segmentIndex))
  if (target.part) base.set('messagePart', String(target.part.partIndex))
  if (target.toolCallId) base.set('messageTool', target.toolCallId)

  return (
    '/?' + viewSearch(base.toString(), sameSession ? parseViewPath(search) : [])
  )
}

export function searchWithoutMessageTarget(search: string) {
  const params = new URLSearchParams(search)
  clearMessageTarget(params)
  return viewSearch(params.toString(), parseViewPath(search))
}
