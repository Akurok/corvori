export const REWORD_CONTEXT_STOPS = [
  0,
  2048,
  4096,
  8192,
  16384,
  32768,
  65536,
  'full',
] as const

export type RewordContextLimit = typeof REWORD_CONTEXT_STOPS[number]

export type RewordContext = {
  before: RewordContextLimit
  after: RewordContextLimit
  includeFullMessage: boolean
}

export const DEFAULT_REWORD_CONTEXT: RewordContext = {
  before: 0,
  after: 0,
  includeFullMessage: false,
}

/** Preserves the earlier-message limit from the original one-sided control. */
export function resolveRewordContext(
  context: RewordContext | RewordContextLimit = 0,
): RewordContext {
  return typeof context === 'object'
    ? context
    : { ...DEFAULT_REWORD_CONTEXT, before: context }
}

export const MAX_REWORD_SELECTION_CHARS = 32_000
