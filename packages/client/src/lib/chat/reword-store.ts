import { APP_ID } from '@cv/core/const'
import { resolveRewordContext, type RewordContext, type RewordContextLimit } from '@cv/core/reword'
import type { ReasoningEffort } from '@cv/core/types'

import { createAccountLocalStorage } from '../local-storage-store'

export type RewordSettings = {
  modelId: string
  effort?: ReasoningEffort
  context: RewordContext
}

type RewordStore = {
  chats?: Record<
    string,
    Omit<RewordSettings, 'context'> & {
      context: RewordContext | RewordContextLimit
    }
  >
  recents?: string[]
}

export const rewordStore = createAccountLocalStorage<RewordStore>(
  `${APP_ID}-reword`,
)

export function readRewordSettings(userId: string, sessionId: string) {
  const saved = rewordStore(userId).get().chats?.[sessionId]
  return saved && { ...saved, context: resolveRewordContext(saved.context) }
}

export function rememberRewordSettings(
  userId: string,
  sessionId: string,
  settings: RewordSettings,
) {
  rewordStore(userId).update(({ chats }) => ({
    chats: { ...chats, [sessionId]: settings },
  }))
}

export function rememberRewordPrompt(userId: string, value: string) {
  const prompt = value.trim()
  if (!prompt) return
  rewordStore(userId).update(({ recents = [] }) => ({
    recents: [prompt, ...recents.filter((item) => item !== prompt)].slice(0, 10),
  }))
}
