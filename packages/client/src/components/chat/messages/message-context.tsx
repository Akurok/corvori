import { createOptionalContext } from '@/hooks/context'

export type MessageContextValue = {
  id: string
  canEdit: boolean
  canMutate?: boolean
  content: string
}

export const [MessageContext, useMessage] =
  createOptionalContext<MessageContextValue>()
