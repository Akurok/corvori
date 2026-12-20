type ContextNoteMessage = {
  _id: string
  role?: string
  type?: string
  hidden?: boolean
  extra?: object
}

export const CONTEXT_NOTE_TYPES = [
  'skills',
  'workspace',
  'mcp',
  'capabilities',
  'sandbox',
  'mode',
] as const

/** Places each note before the turn or assistant output that first consumed it. */
export function orderContextNotes<T extends ContextNoteMessage>(
  messages: T[],
): T[] {
  return placeContextNotes(messages, (message, inTurn) => [...inTurn, message])
}

function contextNoteAnchor(message: ContextNoteMessage) {
  if (!isContextNote(message.type) || !message.extra) return undefined
  if (!('anchorMessageId' in message.extra)) return undefined
  const anchor = message.extra.anchorMessageId
  return typeof anchor === 'string' ? anchor : undefined
}

/** Identifies immutable context prepared before a provider invocation. */
export function isContextNote(type: string | undefined) {
  return CONTEXT_NOTE_TYPES.some((contextType) => contextType === type)
}

/** Splits provider history at the exact settled step where a note was first consumed. */
export function contextNoteSegments<T extends ContextNoteMessage & { parts: unknown[] }>(
  messages: T[],
): T[] {
  return placeContextNotes(messages, splitContextParts)
}

function placeContextNotes<T extends ContextNoteMessage>(
  messages: T[],
  placeInTurn: (message: T, notes: T[]) => T[],
): T[] {
  const { anchored, remaining } = partitionContextNotes(messages)
  const result: T[] = []
  for (const message of remaining) {
    if (isLivePreTurnNote(message)) {
      insertBeforeTrailingUserInput(result, [message])
      continue
    }
    const notes = anchored.get(message._id)
    if (!notes) {
      result.push(message)
      continue
    }
    const preTurn = notes.filter((note) => anchorOffset(note) === 0)
    const inTurn = notes.filter((note) => anchorOffset(note) > 0)
    if (preTurn.length) insertBeforeTrailingUserInput(result, preTurn)
    if (inTurn.length) result.push(...placeInTurn(message, inTurn))
    else result.push(message)
  }
  return result
}

function isUserInput(message: ContextNoteMessage) {
  return message.role === 'user' && !message.type && !message.hidden
}

function isLivePreTurnNote(message: ContextNoteMessage) {
  return Boolean(contextNoteAnchor(message)) && anchorOffset(message) === 0
}

function insertBeforeTrailingUserInput<T extends ContextNoteMessage>(
  result: T[],
  notes: T[],
) {
  let index = result.length
  while (index > 0 && isUserInput(result[index - 1])) index--
  result.splice(index, 0, ...notes)
}

function splitContextParts<T extends ContextNoteMessage & { parts: unknown[] }>(
  message: T,
  notes: T[],
) {
  const result: T[] = []
  let position = 0
  for (const note of notes.sort((a, b) => anchorOffset(a) - anchorOffset(b))) {
    const end = Math.min(message.parts.length, anchorOffset(note))
    if (end > position) {
      result.push({ ...message, parts: message.parts.slice(position, end) })
    }
    result.push(note)
    position = end
  }
  if (position < message.parts.length) {
    result.push({ ...message, parts: message.parts.slice(position) })
  }
  return result
}

function partitionContextNotes<T extends ContextNoteMessage>(messages: T[]) {
  const ids = new Set(messages.map((message) => message._id))
  const anchored = new Map<string, T[]>()
  const remaining = messages.filter((message) => {
    const anchor = contextNoteAnchor(message)
    if (!anchor || !ids.has(anchor)) return true
    anchored.set(anchor, [...(anchored.get(anchor) ?? []), message])
    return false
  })
  return { anchored, remaining }
}

function anchorOffset(note: ContextNoteMessage) {
  const count = note.extra && 'anchorPartCount' in note.extra
    ? note.extra.anchorPartCount
    : 0
  return typeof count === 'number' && count >= 0 ? count : 0
}
